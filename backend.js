'use strict';
// Git for Vice: a visual git client (changes with line staging, commit graph, branches, stashes,
// conflicts, undo). Talks to the system's git CLI; repositories are folders the user adds.

const vice = require('vice');
const { ipcMain, dialog, shell, app } = require('electron');
const fs = require('fs');
const path = require('path');
const G = require('./lib/git');
const { layout } = require('./lib/graph');
const { discover } = require('./lib/discover');

const MAX_DIFF_BYTES = 3 * 1024 * 1024;
const MAX_UNDO = 30;
let discoverCache = null;
/** For tests: where discovery looks (a fake home, no disk scan). */
const discoverOptions = {};

// ------------------------------------------------------------------ settings / repos

function settings() {
  const s = vice.storage.get('settings', {}) || {};
  return { repos: Array.isArray(s.repos) ? s.repos : [], current: s.current || null, view: s.view || {} };
}
function saveSettings(patch) {
  const next = { ...settings(), ...patch };
  vice.storage.set('settings', next);
  return next;
}

const send = (ch, payload) => {
  try {
    vice.ui.send(ch, payload);
  } catch {
    /* no tab open */
  }
};

function repoPath(p) {
  const abs = path.normalize(String(p || ''));
  if (!settings().repos.some((r) => path.normalize(r.path).toLowerCase() === abs.toLowerCase())) throw new Error('Unknown repository. Add it first.');
  return abs;
}

function repoView(r) {
  return { path: r.path, name: r.name || path.basename(r.path), exists: fs.existsSync(r.path) };
}

async function addRepoAt(folder) {
  const dir = path.resolve(String(folder || ''));
  if (!fs.existsSync(dir)) throw new Error(`Folder not found: ${dir}`);
  const top = await G.toplevel(dir);
  if (!top) throw new Error(`Not a git repository: ${dir}`);
  const s = settings();
  if (!s.repos.some((r) => path.normalize(r.path).toLowerCase() === top.toLowerCase())) s.repos.push({ path: top, name: path.basename(top) });
  saveSettings({ repos: s.repos, current: top });
  return repoView({ path: top });
}

// ------------------------------------------------------------------ undo journal (Tower-style)

const journals = new Map(); // repo -> [{ label, kind, data, at }]
function journal(repo) {
  if (!journals.has(repo)) journals.set(repo, []);
  return journals.get(repo);
}
function remember(repo, entry) {
  const j = journal(repo);
  j.push({ ...entry, at: Date.now() });
  if (j.length > MAX_UNDO) j.shift();
  send('undo', { repo, label: entry.label });
}
const lastUndo = (repo) => {
  const j = journal(repo);
  return j.length ? j[j.length - 1].label : null;
};

async function headSha(repo) {
  try {
    return (await G.run(repo, ['rev-parse', '--verify', '-q', 'HEAD'])).stdout.trim() || null;
  } catch {
    return null;
  }
}
async function currentBranch(repo) {
  try {
    return (await G.run(repo, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim() || null;
  } catch {
    return null;
  }
}

function backupDir(repo) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(vice.dataDir, 'backups', path.basename(repo).replace(/[^\w.-]/g, '_') + '-' + stamp);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ------------------------------------------------------------------ helpers

async function diffFor(repo, file, { staged = false, untracked = false, context = 3 } = {}) {
  let text;
  if (untracked) {
    const abs = path.join(repo, file);
    const st = fs.statSync(abs);
    if (st.size > MAX_DIFF_BYTES) return { tooLarge: true, size: st.size };
    text = (await G.run(repo, ['diff', '--no-color', '--no-ext-diff', '--no-index', `-U${context}`, '--', process.platform === 'win32' ? 'NUL' : '/dev/null', file], { okCodes: [0, 1] })).stdout;
    text = text.replace(/^--- (NUL|a\/NUL)$/m, '--- /dev/null');
  } else {
    const args = ['diff', '--no-color', '--no-ext-diff', '-M', `-U${context}`];
    if (staged) args.push('--cached');
    args.push('--', file);
    text = (await G.run(repo, args)).stdout;
  }
  if (text.length > MAX_DIFF_BYTES) return { tooLarge: true, size: text.length };
  const parsed = G.parseDiff(text);
  return parsed[0] || { header: [], hunks: [], binary: false, empty: true };
}

async function applyPatch(repo, patch, args) {
  await G.run(repo, ['apply', '--recount', '--whitespace=nowarn', ...args, '-'], { input: patch });
}

function isWin() {
  return process.platform === 'win32';
}

let editorCli;
function findEditorCli() {
  if (editorCli !== undefined) return editorCli;
  editorCli = null;
  const names = isWin() ? ['code.cmd', 'cursor.cmd'] : ['code', 'cursor'];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    for (const n of names) {
      try {
        if (dir && fs.statSync(path.join(dir, n)).isFile()) return (editorCli = path.join(dir, n));
      } catch {
        /* next */
      }
    }
  }
  return editorCli;
}

/** github.com / gitlab / bitbucket web URL of a remote, or null. */
function webUrl(remoteUrl) {
  const u = String(remoteUrl || '').trim();
  let m = /^git@([^:]+):(.+?)(\.git)?$/.exec(u);
  if (m) return `https://${m[1]}/${m[2]}`;
  m = /^(?:https?|ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(\.git)?$/.exec(u);
  if (m) return `https://${m[1]}/${m[2]}`;
  return null;
}

// ------------------------------------------------------------------ the UI api

const api = {
  async state() {
    const s = settings();
    let gitVersion = null;
    try {
      gitVersion = await G.version();
    } catch {
      /* not installed */
    }
    return { repos: s.repos.map(repoView), current: s.current, gitVersion, view: s.view, editor: !!findEditorCli() };
  },
  setView(patch) {
    const s = settings();
    saveSettings({ view: { ...s.view, ...(patch || {}) } });
    return true;
  },
  async addRepo(folder) {
    let dir = folder;
    if (!dir) {
      const r = await dialog.showOpenDialog({ title: 'Add a git repository', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    return addRepoAt(dir);
  },
  async initRepo() {
    const r = await dialog.showOpenDialog({ title: 'Create a repository in this folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    await G.run(r.filePaths[0], ['init', '-b', 'main']);
    return addRepoAt(r.filePaths[0]);
  },
  async cloneRepo(url, parent) {
    const u = String(url || '').trim();
    if (!/^(https?:\/\/|git@|ssh:\/\/)/.test(u)) throw new Error('Give an https:// or git@ URL');
    let dir = parent;
    if (!dir) {
      const r = await dialog.showOpenDialog({ title: 'Clone into this folder', properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    const name = u.replace(/\/+$/, '').split(/[/:]/).pop().replace(/\.git$/, '') || 'repo';
    const target = path.join(dir, name);
    if (fs.existsSync(target)) throw new Error(`${target} already exists`);
    await G.runProgress(dir, ['clone', '--progress', u, target], (line) => send('progress', { repo: target, op: 'Clone', line }));
    return addRepoAt(target);
  },
  /** Repositories found on this computer (other git clients' lists, editors, agents, usual folders) not added yet. */
  async discover({ refresh = false } = {}) {
    const now = Date.now();
    if (refresh || !discoverCache || now - discoverCache.at > 120_000) {
      discoverCache = { at: now, list: await discover(discoverOptions) };
    }
    const added = new Set(settings().repos.map((r) => path.normalize(r.path).toLowerCase()));
    return discoverCache.list.filter((r) => !added.has(path.normalize(r.path).toLowerCase()));
  },
  /** Add several repositories at once (from the found list). */
  async addRepos(paths) {
    const added = [];
    for (const p of Array.isArray(paths) ? paths : []) {
      try {
        added.push(await addRepoAt(p));
      } catch {
        /* moved / no longer a repo: skip */
      }
    }
    return added;
  },
  removeRepo(p) {
    const s = settings();
    const repos = s.repos.filter((r) => path.normalize(r.path).toLowerCase() !== path.normalize(p).toLowerCase());
    saveSettings({ repos, current: s.current && path.normalize(s.current).toLowerCase() === path.normalize(p).toLowerCase() ? (repos[0] || {}).path || null : s.current });
    return true;
  },
  selectRepo(p) {
    saveSettings({ current: repoPath(p) });
    return true;
  },

  // ---- working tree
  async status(p) {
    const repo = repoPath(p);
    const st = await G.status(repo);
    let stashes = 0;
    try {
      stashes = (await G.run(repo, ['stash', 'list', '--format=%gd'])).stdout.split('\n').filter(Boolean).length;
    } catch {
      /* none */
    }
    return { ...st, stashes, undo: lastUndo(repo) };
  },
  async diff(p, file, opts = {}) {
    return diffFor(repoPath(p), String(file), opts || {});
  },
  async stage(p, files) {
    const repo = repoPath(p);
    const list = (Array.isArray(files) ? files : [files]).map(String);
    if (!list.length) return true;
    await G.run(repo, ['add', '-A', '--', ...list]);
    return true;
  },
  async stageAll(p) {
    await G.run(repoPath(p), ['add', '-A']);
    return true;
  },
  async unstage(p, files) {
    const repo = repoPath(p);
    const list = (Array.isArray(files) ? files : [files]).map(String);
    if (await headSha(repo)) await G.run(repo, ['restore', '--staged', '--', ...list]);
    else await G.run(repo, ['rm', '--cached', '-r', '-q', '--', ...list]);
    return true;
  },
  async unstageAll(p) {
    const repo = repoPath(p);
    if (await headSha(repo)) await G.run(repo, ['reset', '-q']);
    else await G.run(repo, ['rm', '--cached', '-r', '-q', '.']);
    return true;
  },
  /**
   * Stage / unstage / discard part of a file: whole hunks (hunks: [i]) or lines (lines: ["h:i"]).
   * mode 'stage' works on the unstaged diff, 'unstage' on the staged one, 'discard' on the unstaged.
   */
  async applyPart(p, file, { mode, hunks = null, lines = null }) {
    const repo = repoPath(p);
    if (!['stage', 'unstage', 'discard'].includes(mode)) throw new Error('mode is stage, unstage or discard');
    const d = await diffFor(repo, String(file), { staged: mode === 'unstage' });
    if (d.tooLarge || d.binary || !d.hunks) throw new Error('This change cannot be split; stage the whole file.');
    const patch = G.buildPatch(d, { mode, hunks, lines: lines ? new Set(lines) : null });
    if (!patch) return false;
    if (mode === 'discard') {
      const dir = backupDir(repo);
      fs.writeFileSync(path.join(dir, 'discarded.patch'), patch);
      await applyPatch(repo, patch, ['--reverse']);
      remember(repo, { label: 'Discard lines', kind: 'patch', data: { patch, dir } });
    } else {
      await applyPatch(repo, patch, mode === 'stage' ? ['--cached'] : ['--cached', '--reverse']);
    }
    return true;
  },
  /**
   * Throw away working-tree changes of files (kept in a backup; Undo brings them back).
   * opts.staged: their staged changes go too (unstaged first, then discarded; new files are deleted).
   */
  async discard(p, files, opts = {}) {
    const repo = repoPath(p);
    const list = [...new Set((Array.isArray(files) ? files : [files]).map(String))];
    if (!list.length) return { backup: null };
    if (opts && opts.staged) {
      if (await headSha(repo)) await G.run(repo, ['restore', '--staged', '--', ...list]);
      else await G.run(repo, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...list]);
    }
    const st = await G.status(repo);
    const untracked = new Set(st.files.filter((f) => f.untracked).map((f) => f.path));
    // only paths git still sees as changed (a staged new file deleted on disk is simply gone now)
    const changed = new Set(st.files.filter((f) => !f.untracked).map((f) => f.path));
    const tracked = list.filter((f) => !untracked.has(f) && changed.has(f));
    const removed = list.filter((f) => untracked.has(f) || [...untracked].some((u) => u.startsWith(f.replace(/\/?$/, '/'))));
    const dir = backupDir(repo);
    let patch = '';
    if (tracked.length) {
      patch = (await G.run(repo, ['diff', '--binary', '--no-color', '--', ...tracked])).stdout;
      fs.writeFileSync(path.join(dir, 'discarded.patch'), patch);
    }
    const moved = [];
    for (const rel of removed) {
      const files2 = [...untracked].filter((u) => u === rel || u.startsWith(rel.replace(/\/?$/, '/')));
      for (const f of files2) {
        const src = path.join(repo, f);
        const dst = path.join(dir, 'untracked', f);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        fs.rmSync(src, { force: true });
        moved.push(f);
      }
    }
    if (tracked.length) await G.run(repo, ['restore', '--worktree', '--', ...tracked]);
    remember(repo, { label: `Discard ${list.length === 1 ? path.basename(list[0]) : list.length + ' files'}`, kind: 'discard', data: { patch, dir, moved } });
    return { backup: dir };
  },
  async commit(p, { message, amend = false, push = false } = {}) {
    const repo = repoPath(p);
    const msg = String(message || '').trim();
    if (!msg && !amend) throw new Error('Write a commit message');
    const before = await headSha(repo);
    const args = ['commit', '--cleanup=strip'];
    if (amend) args.push('--amend');
    if (msg) args.push('-F', '-');
    else args.push('--no-edit');
    await G.run(repo, args, { input: msg ? msg + '\n' : null });
    const after = await headSha(repo);
    remember(repo, { label: amend ? 'Amend commit' : 'Commit', kind: 'commit', data: { before, after } });
    if (push) await api.push(p, {});
    return { hash: after };
  },

  // ---- history
  async log(p, { skip = 0, limit = 400, all = true, branch = null, search = '' } = {}) {
    const repo = repoPath(p);
    if (!(await headSha(repo)) && !(await G.run(repo, ['for-each-ref', '--count=1', 'refs']).then((r) => r.stdout.trim()))) return { commits: [], rows: [], width: 0, more: false };
    const args = ['log', `--format=${G.LOG_FORMAT}`, '--date-order', `--skip=${Number(skip) || 0}`, `-n${Math.min(2000, Number(limit) || 400) + 1}`];
    if (search) {
      args.push('-i', `--grep=${search}`);
    }
    if (branch) args.push(String(branch));
    else if (all) args.push('--branches', '--remotes', '--tags', 'HEAD');
    else args.push('HEAD');
    args.push('--');
    const { stdout } = await G.run(repo, args);
    let commits = G.parseLog(stdout);
    const more = commits.length > (Number(limit) || 400);
    if (more) commits = commits.slice(0, -1);
    const { rows, width } = layout(commits);
    return { commits, rows, width, more };
  },
  async commitInfo(p, hash) {
    const repo = repoPath(p);
    const h = String(hash);
    const fmt = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%B'].join('%x1f');
    const { stdout } = await G.run(repo, ['show', '-s', `--format=${fmt}`, h]);
    const [full, parents, an, ae, at, cn, ce, ct, body] = stdout.split(G.US);
    const ps = parents.split(' ').filter(Boolean);
    const args = ps.length ? ['diff', '--name-status', '-M', '-z', `${ps[0]}`, full] : ['diff-tree', '--root', '--no-commit-id', '-r', '--name-status', '-M', '-z', full];
    const raw = (await G.run(repo, args)).stdout.split('\0').filter((x) => x !== '');
    const files = [];
    for (let i = 0; i < raw.length; i++) {
      const st = raw[i];
      if (/^[RC]/.test(st)) {
        files.push({ status: st[0], orig: raw[i + 1], path: raw[i + 2] });
        i += 2;
      } else {
        files.push({ status: st[0], path: raw[i + 1] });
        i += 1;
      }
    }
    let stat = { add: 0, del: 0 };
    try {
      const ns = (await G.run(repo, ps.length ? ['diff', '--numstat', '-M', ps[0], full] : ['diff-tree', '--root', '--no-commit-id', '-r', '--numstat', full])).stdout;
      for (const l of ns.split('\n')) {
        const m = /^(\d+|-)\t(\d+|-)\t/.exec(l);
        if (m) {
          stat.add += m[1] === '-' ? 0 : +m[1];
          stat.del += m[2] === '-' ? 0 : +m[2];
        }
      }
    } catch {
      stat = null;
    }
    return { hash: full, parents: ps, author: an, email: ae, at: +at * 1000, committer: cn, committerEmail: ce, committedAt: +ct * 1000, message: body.trim(), files, stat };
  },
  async commitDiff(p, hash, file) {
    const repo = repoPath(p);
    const info = await G.run(repo, ['rev-list', '--parents', '-n', '1', String(hash)]);
    const ps = info.stdout.trim().split(' ').slice(1);
    const args = ps.length ? ['diff', '--no-color', '--no-ext-diff', '-M', ps[0], String(hash), '--', String(file)] : ['show', '--no-color', '--format=', String(hash), '--', String(file)];
    const { stdout } = await G.run(repo, args);
    if (stdout.length > MAX_DIFF_BYTES) return { tooLarge: true, size: stdout.length };
    const parsed = G.parseDiff(stdout);
    return parsed.find((f) => f.newPath === file || f.oldPath === file) || parsed[0] || { header: [], hunks: [], empty: true };
  },

  // ---- refs
  async refs(p) {
    const repo = repoPath(p);
    const fmt = ['%(refname)', '%(refname:short)', '%(objectname)', '%(upstream:short)', '%(upstream:track)', '%(HEAD)', '%(committerdate:unix)', '%(subject)'].join('%1f');
    const { stdout } = await G.run(repo, ['for-each-ref', `--format=${fmt}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes', 'refs/tags']);
    const local = [];
    const remotes = {};
    const tags = [];
    for (const line of stdout.split('\n').filter(Boolean)) {
      const [ref, name, sha, upstream, track, head, at, subject] = line.split(G.US);
      if (ref.startsWith('refs/heads/')) {
        const ahead = /ahead (\d+)/.exec(track || '');
        const behind = /behind (\d+)/.exec(track || '');
        local.push({ name, sha, upstream: upstream || null, gone: /gone/.test(track || ''), ahead: ahead ? +ahead[1] : 0, behind: behind ? +behind[1] : 0, current: head === '*', at: +at * 1000, subject });
      } else if (ref.startsWith('refs/remotes/')) {
        if (ref.endsWith('/HEAD')) continue;
        const [remote, ...rest] = name.split('/');
        (remotes[remote] = remotes[remote] || []).push({ name, short: rest.join('/'), sha, at: +at * 1000, subject });
      } else tags.push({ name, sha, at: +at * 1000 });
    }
    const stashes = [];
    try {
      const out = (await G.run(repo, ['stash', 'list', `--format=%gd%x1f%H%x1f%at%x1f%gs`])).stdout;
      for (const l of out.split('\n').filter(Boolean)) {
        const [ref, sha, at, subject] = l.split(G.US);
        stashes.push({ ref, sha, at: +at * 1000, subject: subject.replace(/^(WIP on|On) [^:]+: /, '') });
      }
    } catch {
      /* none */
    }
    let remoteList = [];
    try {
      remoteList = (await G.run(repo, ['remote', '-v'])).stdout
        .split('\n')
        .filter((l) => /\(fetch\)$/.test(l))
        .map((l) => {
          const [name, url] = l.split(/\s+/);
          return { name, url, web: webUrl(url) };
        });
    } catch {
      /* none */
    }
    return { local, remotes, tags, stashes, remoteList, head: await currentBranch(repo), headSha: await headSha(repo) };
  },
  async checkout(p, name) {
    const repo = repoPath(p);
    const before = (await currentBranch(repo)) || (await headSha(repo));
    const n = String(name);
    const locals = (await G.run(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).stdout.split('\n');
    if (locals.includes(n)) await G.run(repo, ['switch', n]);
    else if ((await G.run(repo, ['for-each-ref', '--format=%(refname:short)', `refs/remotes/${n}`])).stdout.trim()) {
      const short = n.split('/').slice(1).join('/');
      if (locals.includes(short)) await G.run(repo, ['switch', short]);
      else await G.run(repo, ['switch', '--track', n]);
    } else await G.run(repo, ['switch', '--detach', n]);
    remember(repo, { label: `Switch to ${n}`, kind: 'checkout', data: { before } });
    return true;
  },
  async createBranch(p, name, { start = null, checkout = true } = {}) {
    const repo = repoPath(p);
    const n = String(name || '').trim();
    if (!n) throw new Error('Name the branch');
    await G.run(repo, ['check-ref-format', '--branch', n]).catch(() => {
      throw new Error(`"${n}" is not a valid branch name`);
    });
    const before = (await currentBranch(repo)) || (await headSha(repo));
    if (checkout) await G.run(repo, ['switch', '-c', n, ...(start ? [String(start)] : [])]);
    else await G.run(repo, ['branch', n, ...(start ? [String(start)] : [])]);
    remember(repo, { label: `Create branch ${n}`, kind: 'createBranch', data: { name: n, before: checkout ? before : null } });
    return true;
  },
  async deleteBranch(p, name, { force = false } = {}) {
    const repo = repoPath(p);
    const n = String(name);
    const sha = (await G.run(repo, ['rev-parse', `refs/heads/${n}`])).stdout.trim();
    await G.run(repo, ['branch', force ? '-D' : '-d', n]);
    remember(repo, { label: `Delete branch ${n}`, kind: 'deleteBranch', data: { name: n, sha } });
    return true;
  },
  async renameBranch(p, from, to) {
    const repo = repoPath(p);
    await G.run(repo, ['branch', '-m', String(from), String(to)]);
    remember(repo, { label: `Rename ${from}`, kind: 'renameBranch', data: { from: String(from), to: String(to) } });
    return true;
  },
  async deleteRemoteBranch(p, remoteRef) {
    const repo = repoPath(p);
    const [remote, ...rest] = String(remoteRef).split('/');
    await G.runProgress(repo, ['push', remote, '--delete', rest.join('/')], (line) => send('progress', { repo, op: 'Delete remote branch', line }));
    return true;
  },
  async merge(p, ref, { noFf = false } = {}) {
    const repo = repoPath(p);
    const before = await headSha(repo);
    try {
      await G.run(repo, ['merge', '--no-edit', ...(noFf ? ['--no-ff'] : []), String(ref)]);
    } catch (err) {
      if (await G.operation(repo)) return { conflicts: true };
      throw err;
    }
    remember(repo, { label: `Merge ${ref}`, kind: 'reset', data: { to: before } });
    return { conflicts: false };
  },
  async rebase(p, onto) {
    const repo = repoPath(p);
    const before = await headSha(repo);
    try {
      await G.run(repo, ['-c', 'core.editor=true', 'rebase', String(onto)]);
    } catch (err) {
      if (await G.operation(repo)) return { conflicts: true };
      throw err;
    }
    remember(repo, { label: `Rebase onto ${onto}`, kind: 'reset', data: { to: before } });
    return { conflicts: false };
  },
  async cherryPick(p, hash) {
    const repo = repoPath(p);
    const before = await headSha(repo);
    try {
      await G.run(repo, ['cherry-pick', String(hash)]);
    } catch (err) {
      if (await G.operation(repo)) return { conflicts: true };
      throw err;
    }
    remember(repo, { label: 'Cherry-pick', kind: 'reset', data: { to: before } });
    return { conflicts: false };
  },
  async revert(p, hash) {
    const repo = repoPath(p);
    const before = await headSha(repo);
    try {
      await G.run(repo, ['revert', '--no-edit', String(hash)]);
    } catch (err) {
      if (await G.operation(repo)) return { conflicts: true };
      throw err;
    }
    remember(repo, { label: 'Revert commit', kind: 'reset', data: { to: before } });
    return { conflicts: false };
  },
  async resetTo(p, hash, mode = 'mixed') {
    const repo = repoPath(p);
    if (!['soft', 'mixed', 'hard'].includes(mode)) throw new Error('mode is soft, mixed or hard');
    const before = await headSha(repo);
    let stash = null;
    if (mode === 'hard') {
      // keep a safety copy of uncommitted work so Undo can bring it back
      stash = (await G.run(repo, ['stash', 'create'])).stdout.trim() || null;
    }
    await G.run(repo, ['reset', `--${mode}`, String(hash)]);
    remember(repo, { label: `Reset (${mode})`, kind: 'reset', data: { to: before, stash } });
    return true;
  },
  async createTag(p, name, { hash = 'HEAD', message = '' } = {}) {
    const repo = repoPath(p);
    const args = ['tag'];
    if (message) args.push('-a', '-m', String(message));
    args.push(String(name), String(hash));
    await G.run(repo, args);
    remember(repo, { label: `Tag ${name}`, kind: 'tag', data: { name: String(name) } });
    return true;
  },
  async deleteTag(p, name) {
    const repo = repoPath(p);
    const sha = (await G.run(repo, ['rev-parse', `refs/tags/${name}`])).stdout.trim();
    await G.run(repo, ['tag', '-d', String(name)]);
    remember(repo, { label: `Delete tag ${name}`, kind: 'deleteTag', data: { name: String(name), sha } });
    return true;
  },

  // ---- remotes
  async fetch(p) {
    const repo = repoPath(p);
    await G.runProgress(repo, ['fetch', '--all', '--prune', '--progress'], (line) => send('progress', { repo, op: 'Fetch', line }));
    return true;
  },
  async pull(p, { rebase = false } = {}) {
    const repo = repoPath(p);
    const before = await headSha(repo);
    try {
      await G.runProgress(repo, ['pull', '--progress', rebase ? '--rebase' : '--no-rebase'], (line) => send('progress', { repo, op: 'Pull', line }));
    } catch (err) {
      if (await G.operation(repo)) return { conflicts: true };
      throw err;
    }
    remember(repo, { label: 'Pull', kind: 'reset', data: { to: before } });
    return { conflicts: false };
  },
  async push(p, { force = false, tags = false } = {}) {
    const repo = repoPath(p);
    const branch = await currentBranch(repo);
    if (!branch) throw new Error('Not on a branch (detached HEAD); create a branch first.');
    const upstream = (await G.run(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { okCodes: [0, 128] })).stdout.trim();
    const args = ['push', '--progress'];
    if (force) args.push('--force-with-lease');
    if (tags) args.push('--follow-tags');
    if (!upstream || upstream === '@{u}') {
      const remotes = (await G.run(repo, ['remote'])).stdout.split('\n').filter(Boolean);
      if (!remotes.length) throw new Error('This repository has no remote. Add one (e.g. origin) first.');
      const remote = remotes.includes('origin') ? 'origin' : remotes[0];
      args.push('-u', remote, branch);
    }
    await G.runProgress(repo, args, (line) => send('progress', { repo, op: 'Push', line }));
    return true;
  },
  async addRemote(p, name, url) {
    await G.run(repoPath(p), ['remote', 'add', String(name), String(url)]);
    return true;
  },

  // ---- stashes
  async stash(p, { message = '', untracked = true, staged = false } = {}) {
    const repo = repoPath(p);
    const args = ['stash', 'push'];
    if (untracked) args.push('--include-untracked');
    if (staged) args.push('--staged');
    if (message) args.push('-m', String(message));
    await G.run(repo, args);
    remember(repo, { label: 'Stash', kind: 'stash', data: {} });
    return true;
  },
  async stashApply(p, ref, { pop = false } = {}) {
    const repo = repoPath(p);
    const sha = (await G.run(repo, ['rev-parse', String(ref)])).stdout.trim();
    try {
      await G.run(repo, ['stash', pop ? 'pop' : 'apply', '--index', String(ref)]);
    } catch (err) {
      if (/conflict/i.test(err.message)) return { conflicts: true };
      // --index fails when the index can't be restored; retry without it
      await G.run(repo, ['stash', pop ? 'pop' : 'apply', String(ref)]);
    }
    if (pop) remember(repo, { label: 'Pop stash', kind: 'restoreStash', data: { sha } });
    return { conflicts: false };
  },
  async stashDrop(p, ref) {
    const repo = repoPath(p);
    const sha = (await G.run(repo, ['rev-parse', String(ref)])).stdout.trim();
    await G.run(repo, ['stash', 'drop', String(ref)]);
    remember(repo, { label: 'Drop stash', kind: 'restoreStash', data: { sha } });
    return true;
  },
  async stashFiles(p, ref) {
    const repo = repoPath(p);
    const out = (await G.run(repo, ['stash', 'show', '--include-untracked', '--name-status', '-z', String(ref)], { okCodes: [0, 1] })).stdout.split('\0').filter(Boolean);
    const files = [];
    for (let i = 0; i < out.length; i += 2) files.push({ status: out[i][0], path: out[i + 1] });
    return files;
  },
  async stashDiff(p, ref, file) {
    const repo = repoPath(p);
    let text = (await G.run(repo, ['stash', 'show', '-p', '--include-untracked', '--no-color', String(ref), '--', String(file)], { okCodes: [0, 1] })).stdout;
    const parsed = G.parseDiff(text);
    return parsed[0] || { header: [], hunks: [], empty: true };
  },

  // ---- conflicts
  async resolve(p, file, side) {
    const repo = repoPath(p);
    if (side === 'ours' || side === 'theirs') await G.run(repo, ['checkout', `--${side}`, '--', String(file)]);
    await G.run(repo, ['add', '--', String(file)]);
    return true;
  },
  async abortOperation(p) {
    const repo = repoPath(p);
    const op = await G.operation(repo);
    if (!op) return false;
    await G.run(repo, [op === 'cherry-pick' ? 'cherry-pick' : op, '--abort']);
    return true;
  },
  async continueOperation(p) {
    const repo = repoPath(p);
    const op = await G.operation(repo);
    if (!op) return false;
    if (op === 'merge') await G.run(repo, ['commit', '--no-edit']);
    else await G.run(repo, ['-c', 'core.editor=true', op, '--continue']);
    return true;
  },

  // ---- undo
  async undo(p) {
    const repo = repoPath(p);
    const e = journal(repo).pop();
    if (!e) throw new Error('Nothing to undo');
    const d = e.data || {};
    switch (e.kind) {
      case 'commit':
        if (d.before) await G.run(repo, ['reset', '--soft', d.before]);
        else await G.run(repo, ['update-ref', '-d', 'HEAD']); // the first commit: back to no commits, changes stay staged
        break;
      case 'reset':
        await G.run(repo, ['reset', '--hard', d.to]);
        if (d.stash) await G.run(repo, ['stash', 'apply', d.stash]).catch(() => {});
        break;
      case 'checkout':
        if (d.before) await G.run(repo, ['switch', ...(/^[0-9a-f]{40}$/.test(d.before) ? ['--detach'] : []), d.before]);
        break;
      case 'createBranch':
        if (d.before) await G.run(repo, ['switch', ...(/^[0-9a-f]{40}$/.test(d.before) ? ['--detach'] : []), d.before]);
        await G.run(repo, ['branch', '-D', d.name]);
        break;
      case 'deleteBranch':
        await G.run(repo, ['branch', d.name, d.sha]);
        break;
      case 'renameBranch':
        await G.run(repo, ['branch', '-m', d.to, d.from]);
        break;
      case 'tag':
        await G.run(repo, ['tag', '-d', d.name]);
        break;
      case 'deleteTag':
        await G.run(repo, ['tag', d.name, d.sha]);
        break;
      case 'stash':
        await G.run(repo, ['stash', 'pop', '--index']).catch(() => G.run(repo, ['stash', 'pop']));
        break;
      case 'restoreStash':
        await G.run(repo, ['stash', 'store', '-m', 'Restored by Undo', d.sha]);
        break;
      case 'patch':
        await applyPatch(repo, d.patch, []);
        break;
      case 'discard':
        if (d.patch) await applyPatch(repo, d.patch, []);
        for (const f of d.moved || []) {
          const dst = path.join(repo, f);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(path.join(d.dir, 'untracked', f), dst);
        }
        break;
      default:
        throw new Error(`Cannot undo ${e.label}`);
    }
    send('undo', { repo, label: lastUndo(repo) });
    return { undone: e.label, next: lastUndo(repo) };
  },

  // ---- open things
  openFile(p, file, line) {
    const repo = repoPath(p);
    const abs = path.join(repo, String(file));
    const cli = findEditorCli();
    if (cli) {
      const { spawn } = require('child_process');
      const c = spawn(cli, ['-g', line ? `${abs}:${line}` : abs], { detached: true, stdio: 'ignore', shell: isWin(), windowsHide: true });
      c.on('error', () => shell.openPath(abs));
      c.unref();
      return true;
    }
    return shell.openPath(abs);
  },
  showInFolder(p, file) {
    const repo = repoPath(p);
    shell.showItemInFolder(file ? path.join(repo, String(file)) : repo);
    return true;
  },
  openFolder(p) {
    return shell.openPath(repoPath(p));
  },
  async openTerminal(p) {
    const repo = repoPath(p);
    if (vice.terminal && typeof vice.terminal.open === 'function') return vice.terminal.open({ tool: 'shell', cwd: repo });
    return shell.openPath(repo);
  },
  openUrl(url) {
    if (!/^https:\/\//.test(String(url))) throw new Error('Only https links');
    return shell.openExternal(String(url));
  },
  async ignore(p, pattern) {
    const repo = repoPath(p);
    const file = path.join(repo, '.gitignore');
    const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    fs.writeFileSync(file, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + String(pattern) + '\n');
    return true;
  },
};

ipcMain.handle('api', async (_event, method, ...args) => {
  const fn = api[method];
  if (typeof fn !== 'function') throw new Error(`Unknown method ${method}`);
  return fn(...args);
});

app.on('before-quit', () => {});

module.exports = { api, journals, discoverOptions }; // for tests
