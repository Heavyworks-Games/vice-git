'use strict';
// Thin, safe wrapper around the git CLI plus parsers for its machine-readable output.
// Every call runs `git` with an argument array (no shell), in the repository folder.

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const US = '\x1f'; // field separator
const RS = '\x1e'; // record separator

class GitError extends Error {
  constructor(message, { code, stderr, args } = {}) {
    super(message);
    this.code = code;
    this.stderr = stderr;
    this.args = args;
  }
}

function gitEnv() {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0', // never hang on a console prompt (Git Credential Manager still shows its window)
    GIT_OPTIONAL_LOCKS: '0', // status / log must not block the user's own git commands
    LC_ALL: 'C',
    LANG: 'C',
  };
}

const BASE = ['-c', 'core.quotepath=false', '-c', 'color.ui=false', '-c', 'core.pager=cat', '-c', 'i18n.logOutputEncoding=UTF-8'];

/**
 * Run git. Resolves { stdout, stderr }; rejects with GitError (message = git's own error).
 * opts: { input, okCodes = [0], timeout, maxBuffer }
 */
function run(cwd, args, opts = {}) {
  const { input = null, okCodes = [0], timeout = 120_000, maxBuffer = 128 * 1024 * 1024 } = opts;
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...BASE, ...args], { cwd, env: gitEnv(), timeout, maxBuffer, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      if (err && !okCodes.includes(code)) {
        if (err.code === 'ENOENT') return reject(new GitError('Git is not installed (or not on PATH). Install Git for Windows: https://git-scm.com', { code: 'ENOENT' }));
        const msg = String(stderr || stdout || err.message)
          .split(/\r?\n/)
          .map((l) => l.replace(/^(fatal|error): /, ''))
          .filter((l) => l.trim() && !/^hint: /.test(l))
          .slice(0, 6)
          .join('\n');
        return reject(new GitError(msg || `git ${args[0]} failed`, { code, stderr, args }));
      }
      resolve({ stdout, stderr, code });
    });
    if (input != null) {
      child.stdin.end(input);
    }
  });
}

/** Long operations (fetch, push, pull, clone) with progress lines from stderr. */
function runProgress(cwd, args, onLine = () => {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...BASE, ...args], { cwd, env: gitEnv(), windowsHide: true });
    let out = '';
    let err = '';
    let buf = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => {
      const s = d.toString();
      err += s;
      buf += s;
      const parts = buf.split(/[\r\n]+/);
      buf = parts.pop();
      for (const p of parts) if (p.trim()) onLine(p.trim());
    });
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new GitError('Git is not installed (or not on PATH).', { code: 'ENOENT' }) : e));
    child.on('close', (code) => {
      if (code === 0) return resolve({ stdout: out, stderr: err });
      const msg = err
        .split(/\r?\n/)
        .map((l) => l.replace(/^(fatal|error|remote): /, ''))
        .filter((l) => l.trim() && !/^hint: /.test(l) && !/^(Enumerating|Counting|Compressing|Writing|Total|Receiving|Resolving|remote: (Enumerating|Counting|Compressing|Total))/.test(l))
        .slice(-6)
        .join('\n');
      reject(new GitError(msg || `git ${args[0]} failed (${code})`, { code, stderr: err, args }));
    });
  });
}

async function version() {
  const { stdout } = await run(process.cwd(), ['--version']);
  return stdout.trim();
}

/** Top folder of the repository containing `dir`, or null. */
async function toplevel(dir) {
  try {
    const { stdout } = await run(dir, ['rev-parse', '--show-toplevel']);
    return path.normalize(stdout.trim());
  } catch {
    return null;
  }
}

async function gitDir(cwd) {
  const { stdout } = await run(cwd, ['rev-parse', '--absolute-git-dir']);
  return stdout.trim();
}

// ------------------------------------------------------------------ status

const CONFLICT_XY = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

/** `git status --porcelain=v2 --branch -z` -> { branch, files, counts } */
function parseStatus(text) {
  const branch = { oid: null, head: null, upstream: null, ahead: 0, behind: 0, detached: false };
  const files = [];
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [key, ...rest] = line.slice(2).split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') branch.oid = val === '(initial)' ? null : val;
      else if (key === 'branch.head') {
        branch.head = val === '(detached)' ? null : val;
        branch.detached = val === '(detached)';
      } else if (key === 'branch.upstream') branch.upstream = val;
      else if (key === 'branch.ab') {
        const m = /\+(\d+) -(\d+)/.exec(val);
        if (m) {
          branch.ahead = Number(m[1]);
          branch.behind = Number(m[2]);
        }
      }
      continue;
    }
    const kind = line[0];
    if (kind === '1') {
      const f = line.split(' ');
      const xy = f[1];
      files.push(fileEntry(xy, f.slice(8).join(' ')));
    } else if (kind === '2') {
      const f = line.split(' ');
      const xy = f[1];
      const p = f.slice(9).join(' ');
      const orig = parts[++i];
      files.push({ ...fileEntry(xy, p), orig });
    } else if (kind === 'u') {
      const f = line.split(' ');
      const xy = f[1];
      files.push({ path: f.slice(10).join(' '), index: xy[0], work: xy[1], conflict: true, xy });
    } else if (kind === '?') {
      files.push({ path: line.slice(2), index: '.', work: '?', untracked: true });
    }
  }
  const staged = files.filter((f) => !f.conflict && f.index !== '.' && f.index !== '?');
  const unstaged = files.filter((f) => !f.conflict && (f.work !== '.' || f.untracked));
  const conflicts = files.filter((f) => f.conflict);
  return { branch, files, staged, unstaged, conflicts };
}

function fileEntry(xy, p) {
  return { path: p, index: xy[0], work: xy[1], conflict: CONFLICT_XY.has(xy) };
}

async function status(cwd) {
  const { stdout } = await run(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--find-renames']);
  const st = parseStatus(stdout);
  st.operation = await operation(cwd);
  return st;
}

/** A merge / rebase / cherry-pick / revert in progress, or null. */
async function operation(cwd) {
  let dir;
  try {
    dir = await gitDir(cwd);
  } catch {
    return null;
  }
  const has = (p) => fs.existsSync(path.join(dir, p));
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  if (has('MERGE_HEAD')) return 'merge';
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (has('REVERT_HEAD')) return 'revert';
  return null;
}

// ------------------------------------------------------------------ diff

/**
 * Unified diff text (one or more files) -> [{ header: string[], oldPath, newPath, binary, hunks: [
 *   { header, oldStart, oldLines, newStart, newLines, lines: [{ t: ' '|'+'|'-'|'\\', s, o, n }] } ] }]
 */
function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let o = 0;
  let n = 0;
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('diff --git ') || (line.startsWith('diff --cc ') && !hunk)) {
      file = { header: [line], oldPath: null, newPath: null, binary: false, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (!hunk && !line.startsWith('@@')) {
      file.header.push(line);
      if (line.startsWith('--- ')) file.oldPath = line.slice(4) === '/dev/null' ? null : line.slice(4).replace(/^a\//, '');
      else if (line.startsWith('+++ ')) file.newPath = line.slice(4) === '/dev/null' ? null : line.slice(4).replace(/^b\//, '');
      else if (/^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch')) file.binary = true;
      continue;
    }
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      if (!m) continue;
      hunk = { header: line, oldStart: +m[1], oldLines: m[2] == null ? 1 : +m[2], newStart: +m[3], newLines: m[4] == null ? 1 : +m[4], section: m[5].trim(), lines: [] };
      o = hunk.oldStart;
      n = hunk.newStart;
      file.hunks.push(hunk);
      continue;
    }
    const t = line[0];
    if (t === ' ') hunk.lines.push({ t, s: line.slice(1), o: o++, n: n++ });
    else if (t === '-') hunk.lines.push({ t, s: line.slice(1), o: o++, n: null });
    else if (t === '+') hunk.lines.push({ t, s: line.slice(1), o: null, n: n++ });
    else if (t === '\\') hunk.lines.push({ t, s: line.slice(1).trim(), o: null, n: null });
  }
  return files;
}

/**
 * A patch with only the selected lines of a diff (one file), for `git apply`.
 * selection: Set of "h:i" (hunk index : line index), or null for whole hunks listed in `hunks`.
 * mode: 'stage' (apply --cached), 'unstage' (apply --cached --reverse), 'discard' (apply --reverse)
 * Unselected changes: when applying forward, a '-' becomes context and a '+' is dropped; when
 * applying in reverse, a '+' becomes context and a '-' is dropped.
 */
function buildPatch(file, { mode, lines = null, hunks = null }) {
  const reverse = mode === 'unstage' || mode === 'discard';
  const out = [];
  for (const h of file.header) {
    if (h.startsWith('diff --git') || h.startsWith('--- ') || h.startsWith('+++ ') || /^(new|deleted) file mode|^old mode|^new mode|^similarity|^rename (from|to)|^index /.test(h)) out.push(h);
  }
  // header must have ---/+++ lines
  if (!out.some((h) => h.startsWith('--- '))) {
    out.push(`--- ${file.oldPath ? 'a/' + file.oldPath : '/dev/null'}`);
    out.push(`+++ ${file.newPath ? 'b/' + file.newPath : '/dev/null'}`);
  }
  let any = false;
  file.hunks.forEach((h, hi) => {
    if (hunks && !hunks.includes(hi)) return; // not part of the patch
    const body = [];
    let oldCount = 0;
    let newCount = 0;
    let changed = false;
    h.lines.forEach((l, li) => {
      const picked = lines ? lines.has(`${hi}:${li}`) : true;
      if (l.t === ' ') {
        body.push(' ' + l.s);
        oldCount++;
        newCount++;
      } else if (l.t === '\\') {
        body.push('\\ ' + l.s);
      } else if (picked) {
        body.push(l.t + l.s);
        changed = true;
        if (l.t === '-') oldCount++;
        else newCount++;
      } else if ((l.t === '-' && !reverse) || (l.t === '+' && reverse)) {
        body.push(' ' + l.s); // stays as it is: context
        oldCount++;
        newCount++;
      }
      // else: the unselected line doesn't exist on the side the patch starts from: drop it
    });
    if (!changed) return;
    any = true;
    // positions are the original ones; apply with --recount (and git finds shifted hunks)
    out.push(`@@ -${h.oldStart},${oldCount} +${h.newStart},${newCount} @@`);
    out.push(...body);
  });
  if (!any) return null;
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------------ log / graph

const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%s', '%D'].join('%x1f') + '%x1e';

function parseLog(text) {
  return text
    .split(RS)
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [hash, parents, author, email, at, subject, refs] = r.split(US);
      return {
        hash,
        parents: parents ? parents.split(' ').filter(Boolean) : [],
        author,
        email,
        at: Number(at) * 1000,
        subject,
        refs: parseRefs(refs || ''),
      };
    });
}

function parseRefs(d) {
  const out = [];
  for (const raw of d.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (raw.startsWith('HEAD -> ')) {
      out.push({ kind: 'head', name: raw.slice(8) });
    } else if (raw === 'HEAD') out.push({ kind: 'detached', name: 'HEAD' });
    else if (raw.startsWith('tag: ')) out.push({ kind: 'tag', name: raw.slice(5) });
    else if (raw.includes('/') && !raw.startsWith('refs/')) out.push({ kind: 'remote', name: raw });
    else out.push({ kind: 'branch', name: raw });
  }
  return out;
}

module.exports = { run, runProgress, version, toplevel, gitDir, status, parseStatus, operation, parseDiff, buildPatch, parseLog, parseRefs, LOG_FORMAT, GitError, US, RS };
