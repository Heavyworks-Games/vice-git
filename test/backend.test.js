'use strict';
// backend.js against real temporary git repositories (mocked `vice` / `electron`).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Module = require('module');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vice-git-test-')));
const storage = {};
const sent = [];
const handlers = {};
const vice = {
  moduleId: 'git',
  dataDir: path.join(root, 'data'),
  ui: { send: (ch, p) => sent.push([ch, p]) },
  storage: { get: (k, f) => (k in storage ? JSON.parse(JSON.stringify(storage[k])) : f), set: (k, v) => (storage[k] = JSON.parse(JSON.stringify(v))) },
  log: () => {},
};
const electron = {
  ipcMain: { handle: (ch, fn) => (handlers[ch] = fn) },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  shell: { openPath: async () => '', showItemInFolder: () => {}, openExternal: async () => {} },
  app: { on: () => {} },
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vice') return vice;
  if (request === 'electron') return electron;
  return origLoad.call(this, request, parent, isMain);
};
const { api } = require('../backend');
const G = require('../lib/git');
const { layout } = require('../lib/graph');

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: '', GIT_COMMITTER_DATE: '' } });
const repo = path.join(root, 'game');
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

test.before(() => {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'core.autocrlf', 'false');
  write('a.txt', ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].join('\n') + '\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
});

test('add a repository (any folder inside it), refuse a plain folder', async () => {
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  const r = await api.addRepo(path.join(repo, 'sub'));
  assert.equal(r.path.toLowerCase(), repo.toLowerCase());
  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain);
  await assert.rejects(api.addRepo(plain), /Not a git repository/);
  const st = await api.state();
  assert.equal(st.repos.length, 1);
  assert.match(st.gitVersion, /git version/);
});

test('status: staged, unstaged, untracked, branch', async () => {
  write('a.txt', read('a.txt').replace('two', 'TWO'));
  write('new/b.txt', 'bee\n');
  const st = await api.status(repo);
  assert.equal(st.branch.head, 'main');
  assert.deepEqual(st.unstaged.map((f) => f.path).sort(), ['a.txt', 'new/b.txt']);
  assert.equal(st.staged.length, 0);
  assert.ok(st.unstaged.find((f) => f.path === 'new/b.txt').untracked);
  const d = await api.diff(repo, 'new/b.txt', { untracked: true });
  assert.equal(d.hunks[0].lines[0].t, '+');
  assert.equal(d.hunks[0].lines[0].s, 'bee');
});

test('stage single lines, then unstage one of them; the working tree is untouched', async () => {
  write('a.txt', ['one', 'TWO', 'three', 'four', 'five', 'six', 'seven', 'EIGHT', 'nine', 'ten', 'eleven'].join('\n') + '\n');
  const d = await api.diff(repo, 'a.txt');
  // find the "+TWO" line and stage only it
  const pick = [];
  d.hunks.forEach((h, hi) => h.lines.forEach((l, li) => (l.t !== ' ' && /TWO|two/.test(l.s) ? pick.push(`${hi}:${li}`) : null)));
  assert.ok(await api.applyPart(repo, 'a.txt', { mode: 'stage', lines: pick }));
  const cached = git(repo, 'diff', '--cached');
  assert.match(cached, /-two\n\+TWO/);
  assert.doesNotMatch(cached, /EIGHT|eleven/);
  // stage the "eleven" hunk as a whole
  const d2 = await api.diff(repo, 'a.txt');
  const hi = d2.hunks.findIndex((h) => h.lines.some((l) => l.s === 'eleven'));
  await api.applyPart(repo, 'a.txt', { mode: 'stage', hunks: [hi] });
  assert.match(git(repo, 'diff', '--cached'), /\+eleven/);
  assert.match(git(repo, 'diff', '--cached'), /\+EIGHT/, 'the hunk with eleven also holds EIGHT (3 lines of context)');
  // unstage just the EIGHT change
  const s = await api.diff(repo, 'a.txt', { staged: true });
  const lines = [];
  s.hunks.forEach((h, hj) => h.lines.forEach((l, li) => (l.t !== ' ' && /eight/i.test(l.s) ? lines.push(`${hj}:${li}`) : null)));
  await api.applyPart(repo, 'a.txt', { mode: 'unstage', lines });
  const cached2 = git(repo, 'diff', '--cached');
  assert.doesNotMatch(cached2, /EIGHT/);
  assert.match(cached2, /\+eleven/);
  assert.match(cached2, /\+TWO/);
  assert.match(read('a.txt'), /EIGHT/, 'working tree keeps everything');
});

test('discard lines and whole files go to a backup; Undo brings them back', async () => {
  const d = await api.diff(repo, 'a.txt');
  const lines = [];
  d.hunks.forEach((h, hi) => h.lines.forEach((l, li) => (l.t !== ' ' && /eight/i.test(l.s) ? lines.push(`${hi}:${li}`) : null)));
  await api.applyPart(repo, 'a.txt', { mode: 'discard', lines });
  assert.doesNotMatch(read('a.txt'), /EIGHT/);
  assert.match(read('a.txt'), /eight/);
  assert.equal((await api.status(repo)).undo, 'Discard lines');
  await api.undo(repo);
  assert.match(read('a.txt'), /EIGHT/);
  // a whole untracked file
  const r = await api.discard(repo, ['new/b.txt']);
  assert.ok(!fs.existsSync(path.join(repo, 'new/b.txt')));
  assert.ok(fs.existsSync(path.join(r.backup, 'untracked', 'new/b.txt')));
  await api.undo(repo);
  assert.equal(read('new/b.txt'), 'bee\n');
});

test('commit, amend, undo commit keeps the changes staged', async () => {
  await api.stageAll(repo);
  await assert.rejects(api.commit(repo, { message: '  ' }), /Write a commit message/);
  const c = await api.commit(repo, { message: 'Second commit\n\nWith a body.' });
  assert.match(c.hash, /^[0-9a-f]{40}$/);
  assert.equal((await api.status(repo)).files.length, 0);
  const info = await api.commitInfo(repo, c.hash);
  assert.equal(info.message, 'Second commit\n\nWith a body.');
  assert.deepEqual(info.files.map((f) => `${f.status} ${f.path}`).sort(), ['A new/b.txt', 'M a.txt']);
  assert.ok(info.stat.add >= 3);
  const fd = await api.commitDiff(repo, c.hash, 'a.txt');
  assert.ok(fd.hunks.length >= 1);
  // undo the commit: back to staged changes
  const u = await api.undo(repo);
  assert.equal(u.undone, 'Commit');
  const st = await api.status(repo);
  assert.equal(st.staged.length, 2);
  assert.equal(git(repo, 'log', '--format=%s').trim(), 'first');
  await api.commit(repo, { message: 'Second commit' });
});

test('branches: create, switch, merge with a conflict, resolve with ours/theirs, continue', async () => {
  await api.createBranch(repo, 'feature/menu');
  write('a.txt', read('a.txt').replace('three', 'THREE from feature'));
  await api.stageAll(repo);
  await api.commit(repo, { message: 'feature change' });
  await api.checkout(repo, 'main');
  write('a.txt', read('a.txt').replace('three', 'three from main'));
  await api.stageAll(repo);
  await api.commit(repo, { message: 'main change' });
  const refs = await api.refs(repo);
  assert.deepEqual(refs.local.map((b) => b.name).sort(), ['feature/menu', 'main']);
  assert.equal(refs.head, 'main');
  const m = await api.merge(repo, 'feature/menu');
  assert.equal(m.conflicts, true);
  const st = await api.status(repo);
  assert.equal(st.operation, 'merge');
  assert.deepEqual(st.conflicts.map((f) => f.path), ['a.txt']);
  await api.resolve(repo, 'a.txt', 'theirs');
  assert.match(read('a.txt'), /THREE from feature/);
  await api.continueOperation(repo);
  const st2 = await api.status(repo);
  assert.equal(st2.operation, null);
  assert.match(git(repo, 'log', '-1', '--format=%P'), / /, 'a merge commit');
});

test('log + graph: lanes for a merge', async () => {
  const l = await api.log(repo, {});
  assert.ok(l.commits.length >= 5);
  const merge = l.commits.findIndex((c) => c.parents.length === 2);
  assert.ok(merge >= 0);
  assert.ok(l.rows[merge].merge);
  assert.ok(l.width >= 2, 'two lanes');
  assert.ok(l.commits[0].refs.some((r) => r.kind === 'head' && r.name === 'main'));
  // pure layout: linear history stays in lane 0
  const lin = layout([{ hash: 'c', parents: ['b'] }, { hash: 'b', parents: ['a'] }, { hash: 'a', parents: [] }]);
  assert.deepEqual(lin.rows.map((r) => r.col), [0, 0, 0]);
  assert.equal(lin.width, 1);
});

test('stash with message, drop, undo the drop, pop', async () => {
  write('a.txt', read('a.txt') + 'stashed line\n');
  await api.stash(repo, { message: 'wip menu' });
  assert.doesNotMatch(read('a.txt'), /stashed line/);
  let refs = await api.refs(repo);
  assert.equal(refs.stashes[0].subject, 'wip menu');
  const files = await api.stashFiles(repo, refs.stashes[0].ref);
  assert.deepEqual(files.map((f) => f.path), ['a.txt']);
  await api.stashDrop(repo, refs.stashes[0].ref);
  assert.equal((await api.refs(repo)).stashes.length, 0);
  await api.undo(repo);
  refs = await api.refs(repo);
  assert.equal(refs.stashes.length, 1);
  await api.stashApply(repo, refs.stashes[0].ref, { pop: true });
  assert.match(read('a.txt'), /stashed line/);
});

test('delete a branch and undo; tags; reset --hard keeps a safety copy for Undo', async () => {
  await api.deleteBranch(repo, 'feature/menu', { force: true });
  assert.ok(!(await api.refs(repo)).local.some((b) => b.name === 'feature/menu'));
  await api.undo(repo);
  assert.ok((await api.refs(repo)).local.some((b) => b.name === 'feature/menu'));
  await api.createTag(repo, 'v0.1', { message: 'first release' });
  assert.deepEqual((await api.refs(repo)).tags.map((t) => t.name), ['v0.1']);
  const head = git(repo, 'rev-parse', 'HEAD').trim();
  await api.resetTo(repo, 'HEAD~1', 'hard');
  assert.doesNotMatch(read('a.txt'), /stashed line/);
  await api.undo(repo);
  assert.equal(git(repo, 'rev-parse', 'HEAD').trim(), head);
  assert.match(read('a.txt'), /stashed line/, 'uncommitted work came back');
});

test('push sets the upstream on first push; pull; fetch (local bare remote)', async () => {
  const bare = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  await api.addRemote(repo, 'origin', bare);
  await api.stageAll(repo);
  await api.commit(repo, { message: 'before push' });
  await api.push(repo, {});
  let st = await api.status(repo);
  assert.equal(st.branch.upstream, 'origin/main');
  assert.equal(st.branch.ahead, 0);
  // someone else pushes
  const other = path.join(root, 'other');
  git(root, 'clone', '-q', bare, other);
  fs.writeFileSync(path.join(other, 'c.txt'), 'from other\n');
  git(other, 'add', '.');
  git(other, '-c', 'user.name=O', '-c', 'user.email=o@x', 'commit', '-q', '-m', 'other work');
  git(other, 'push', '-q');
  await api.fetch(repo);
  st = await api.status(repo);
  assert.equal(st.branch.behind, 1);
  const p = await api.pull(repo, {});
  assert.equal(p.conflicts, false);
  assert.ok(fs.existsSync(path.join(repo, 'c.txt')));
  assert.ok(sent.some(([ch, x]) => ch === 'progress' && x.op === 'Fetch'));
});

test('parseDiff / buildPatch: an added file and "no newline" markers', () => {
  const text = ['diff --git a/x b/x', 'new file mode 100644', 'index 0000000..1111111', '--- /dev/null', '+++ b/x', '@@ -0,0 +1,2 @@', '+a', '+b', '\\ No newline at end of file', ''].join('\n');
  const [f] = G.parseDiff(text);
  assert.equal(f.oldPath, null);
  assert.equal(f.newPath, 'x');
  assert.equal(f.hunks[0].lines.length, 3);
  const patch = G.buildPatch(f, { mode: 'stage', lines: new Set(['0:0']) });
  assert.match(patch, /\+a\n/);
  assert.doesNotMatch(patch, /\+b/);
});

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

test('discover: repositories from other tools and folders (fake home), add them in one go', async () => {
  const { discoverOptions } = require('../backend');
  const fakeHome = path.join(root, 'home');
  const appData = path.join(fakeHome, 'AppData', 'Roaming');
  const local = path.join(fakeHome, 'AppData', 'Local');
  const r1 = path.join(root, 'proj-one');
  const r2 = path.join(fakeHome, 'Documents', 'GitHub', 'proj-two');
  for (const r of [r1, r2]) {
    fs.mkdirSync(r, { recursive: true });
    git(r, 'init', '-q', '-b', 'main');
  }
  // VS Code's recent folders (a sub folder of the repo) and Claude Code's projects
  fs.mkdirSync(path.join(appData, 'Code', 'User', 'globalStorage'), { recursive: true });
  fs.writeFileSync(path.join(appData, 'Code', 'User', 'globalStorage', 'storage.json'), JSON.stringify({ openedPathsList: { entries: [{ folderUri: 'file:///' + path.join(r1, 'src').split(path.sep).join('/').replace(':', '%3A') }] } }));
  fs.writeFileSync(path.join(fakeHome, '.claude.json'), JSON.stringify({ projects: { [r1]: {}, [path.join(root, 'not-a-repo')]: {} } }));
  Object.assign(discoverOptions, { home: fakeHome, appData, localAppData: local, drives: [], includeTemp: true });
  const list = await api.discover({ refresh: true });
  const one = list.find((r) => r.path.toLowerCase() === r1.toLowerCase());
  const two = list.find((r) => r.path.toLowerCase() === r2.toLowerCase());
  assert.ok(one, 'found from VS Code / Claude');
  assert.deepEqual(one.sources, ['Claude Code', 'VS Code']);
  assert.ok(two, 'found on disk in Documents/GitHub');
  assert.deepEqual(two.sources, ['On disk']);
  assert.ok(!list.some((r) => r.path.toLowerCase() === repo.toLowerCase()), 'already added repos are not offered');
  const added = await api.addRepos([r1, r2, path.join(root, 'gone')]);
  assert.equal(added.length, 2);
  assert.equal((await api.discover()).filter((r) => [r1, r2].map((x) => x.toLowerCase()).includes(r.path.toLowerCase())).length, 0);
});

test('discard several files at once, staged ones too (renames bring the old file back); Undo restores', async () => {
  const r2 = path.join(root, 'bulk');
  fs.mkdirSync(r2, { recursive: true });
  const w = (rel, text) => (fs.mkdirSync(path.dirname(path.join(r2, rel)), { recursive: true }), fs.writeFileSync(path.join(r2, rel), text));
  const rd = (rel) => fs.readFileSync(path.join(r2, rel), 'utf8');
  git(r2, 'init', '-q', '-b', 'main');
  git(r2, 'config', 'core.autocrlf', 'false');
  w('one.txt', 'one\n');
  w('two.txt', 'two\n');
  w('old.txt', 'old\n');
  git(r2, 'add', '-A');
  git(r2, 'commit', '-q', '-m', 'base');
  await api.addRepo(r2);
  // unstaged: two edits and a new file, discarded together
  w('one.txt', 'ONE\n');
  w('two.txt', 'TWO\n');
  w('fresh.txt', 'fresh\n');
  await api.discard(r2, ['one.txt', 'two.txt', 'fresh.txt']);
  assert.equal(rd('one.txt'), 'one\n');
  assert.equal(rd('two.txt'), 'two\n');
  assert.ok(!fs.existsSync(path.join(r2, 'fresh.txt')));
  assert.equal((await api.status(r2)).files.length, 0);
  await api.undo(r2);
  assert.equal(rd('one.txt'), 'ONE\n');
  assert.equal(rd('fresh.txt'), 'fresh\n');
  await api.discard(r2, ['one.txt', 'two.txt', 'fresh.txt']);
  // staged: an edit (with more edits on disk), a new file and a rename
  w('one.txt', 'staged\n');
  w('added.txt', 'added\n');
  git(r2, 'add', 'one.txt', 'added.txt');
  git(r2, 'mv', 'old.txt', 'moved.txt');
  w('one.txt', 'staged and more\n');
  const st = await api.status(r2);
  const ren = st.staged.find((f) => f.path === 'moved.txt');
  assert.equal(ren.orig, 'old.txt');
  await api.discard(r2, ['one.txt', 'added.txt', 'moved.txt', 'old.txt'], { staged: true });
  assert.equal(rd('one.txt'), 'one\n');
  assert.equal(rd('old.txt'), 'old\n');
  assert.ok(!fs.existsSync(path.join(r2, 'added.txt')));
  assert.ok(!fs.existsSync(path.join(r2, 'moved.txt')));
  assert.equal((await api.status(r2)).files.length, 0, 'clean after discarding staged files');
  await api.undo(r2);
  assert.equal(rd('one.txt'), 'staged and more\n');
  assert.equal(rd('added.txt'), 'added\n');
  assert.equal(rd('moved.txt'), 'old\n');
});
