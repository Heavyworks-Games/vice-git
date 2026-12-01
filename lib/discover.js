'use strict';
// Finds git repositories on this computer so nobody has to add them one by one: the lists other
// tools keep (GitHub Desktop, VS Code / Cursor recent folders, Sourcetree, Fork, GitKraken, Claude
// Code and Codex projects) plus a shallow scan of the usual project folders. Read-only.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const SKIP_DIRS = new Set(['node_modules', '.git', 'Library', 'Temp', 'obj', 'bin', 'build', 'Build', 'Builds', 'Logs', 'AppData', '$Recycle.Bin', 'System Volume Information', 'Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', '.cache', '.npm', '.nuget', '.gradle', '.vscode', '.idea', 'venv', '.venv', '__pycache__', 'Packages', 'PackageCache']);
const PATH_RE = /[A-Za-z]:[\\/](?:[^\x00-\x1f"<>|*?\\/]+[\\/])*[^\x00-\x1f"<>|*?\\/]+/g;

function isRepo(p) {
  try {
    return fs.existsSync(path.join(p, '.git'));
  } catch {
    return false;
  }
}

/** The repository a path is in (walking up a few levels), or null. */
function repoOf(p, maxUp = 6) {
  let cur = p;
  for (let i = 0; i <= maxUp && cur && cur.length > 3; i++) {
    if (isRepo(cur)) return path.normalize(cur);
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

/** Windows paths inside any text (JSON, XML, SQLite, LevelDB pages), decoded the usual ways. */
function pathsInText(text) {
  const t = String(text)
    .replace(/\\\\/g, '\\')
    .replace(/%3A/gi, ':')
    .replace(/%20/g, ' ')
    .replace(/file:\/\/\/([a-z]):/gi, '$1:');
  return (t.match(PATH_RE) || []).map((m) => m.replace(/\//g, '\\'));
}

async function readSafe(file, enc = 'latin1', max = 64 * 1024 * 1024) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size > max) return '';
    return await fsp.readFile(file, enc);
  } catch {
    return '';
  }
}

async function fromFiles(files, { utf16 = false } = {}) {
  const out = new Set();
  for (const f of files) {
    let buf;
    try {
      const st = await fsp.stat(f);
      if (!st.isFile() || st.size > 64 * 1024 * 1024) continue;
      buf = await fsp.readFile(f);
    } catch {
      continue;
    }
    const texts = [buf.toString('latin1'), buf.toString('utf8')];
    if (utf16) texts.push(buf.toString('utf16le'), buf.subarray(1).toString('utf16le'));
    for (const t of texts) for (const p of pathsInText(t)) {
      const r = repoOf(p);
      if (r) out.add(r);
    }
  }
  return out;
}

async function listDir(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Repositories under `root`, `depth` levels down (does not descend into repositories). */
async function scan(root, depth, out, budget) {
  if (budget.left <= 0) return;
  budget.left--;
  if (isRepo(root)) {
    out.add(path.normalize(root));
    return;
  }
  if (depth <= 0) return;
  for (const e of await listDir(root)) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    await scan(path.join(root, e.name), depth - 1, out, budget);
  }
}

/**
 * opts: { home, appData, localAppData, drives: ['D:\\', 'E:\\'], scan: true, exclude: [paths] }
 * Returns [{ path, name, sources: ['GitHub Desktop', ...] }] sorted by name.
 */
async function discover(opts = {}) {
  const home = opts.home || os.homedir();
  const appData = opts.appData || process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = opts.localAppData || process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const found = new Map(); // lower-case real path -> { path, sources }
  const add = (set, source) => {
    for (const p of set) {
      let real = path.normalize(p);
      try {
        real = fs.realpathSync.native(real); // the folder's real spelling (Windows paths ignore case)
      } catch {
        /* keep */
      }
      const k = real.toLowerCase();
      if (!found.has(k)) found.set(k, { path: real, sources: new Set() });
      found.get(k).sources.add(source);
    }
  };
  const dirFiles = async (dir, re) => (await listDir(dir)).filter((e) => e.isFile() && re.test(e.name)).map((e) => path.join(dir, e.name));

  // GitHub Desktop keeps its repository list in IndexedDB (LevelDB files)
  add(await fromFiles(await dirFiles(path.join(appData, 'GitHub Desktop', 'IndexedDB', 'file__0.indexeddb.leveldb'), /\.(ldb|log)$/), { utf16: true }), 'GitHub Desktop');
  // VS Code / Cursor / Windsurf: recently opened folders
  for (const [app, label] of [['Code', 'VS Code'], ['Cursor', 'Cursor'], ['Windsurf', 'Windsurf'], ['Code - Insiders', 'VS Code']]) {
    const g = path.join(appData, app, 'User', 'globalStorage');
    add(await fromFiles([path.join(g, 'storage.json'), path.join(g, 'state.vscdb')]), label);
  }
  // Sourcetree, Fork, GitKraken
  add(await fromFiles([path.join(local, 'Atlassian', 'SourceTree', 'bookmarks.xml'), path.join(local, 'Atlassian', 'SourceTree', 'opentabs.xml')]), 'Sourcetree');
  add(await fromFiles([path.join(local, 'Fork', 'settings.json')]), 'Fork');
  for (const e of await listDir(path.join(home, '.gitkraken', 'profiles'))) {
    if (e.isDirectory()) add(await fromFiles([path.join(home, '.gitkraken', 'profiles', e.name, 'profile')]), 'GitKraken');
  }
  // the folders agents worked in
  add(await fromFiles([path.join(home, '.claude.json')]), 'Claude Code');
  add(await fromFiles([path.join(home, '.codex', 'config.toml')]), 'Codex');

  // a shallow scan of where projects usually live
  if (opts.scan !== false) {
    const budget = { left: opts.scanBudget || 4000 };
    const roots = [
      [path.join(home, 'Documents', 'GitHub'), 2],
      [path.join(home, 'source', 'repos'), 2],
      [path.join(home, 'Documents'), 2],
      [path.join(home, 'Desktop'), 2],
      [path.join(home, 'OneDrive', 'Desktop'), 2],
      [path.join(home, 'OneDrive', 'Documents'), 2],
      [path.join(home, 'Projects'), 2],
      [path.join(home, 'projects'), 2],
      [path.join(home, 'dev'), 2],
      [path.join(home, 'repos'), 2],
      [path.join(home, 'git'), 2],
      [path.join(home, 'Unity Projects'), 2],
      [home, 1],
    ];
    for (const d of opts.drives || defaultDrives(home)) roots.push([d, 3]);
    const scanned = new Set();
    for (const [r, d] of roots) {
      if (scanned.has(r.toLowerCase())) continue;
      scanned.add(r.toLowerCase());
      if (!fs.existsSync(r)) continue;
      const out = new Set();
      await scan(r, d, out, budget);
      add(out, 'On disk');
    }
  }

  const tmp = path.normalize(os.tmpdir()).toLowerCase();
  const exclude = new Set((opts.exclude || []).map((p) => path.normalize(p).toLowerCase()));
  const list = [];
  for (const [low, { path: p, sources: srcs }] of found) {
    if (exclude.has(low)) continue;
    if (!opts.includeTemp && low.startsWith(tmp)) continue; // scratch / test repos
    if (/\\(node_modules|\.cache|\.claude\\plugins|appdata\\local\\npm-cache)\\/i.test(p)) continue;
    if (!opts.includeTemp && /\\appdata\\local\\temp\\/i.test(p)) continue;
    list.push({ path: p, name: path.basename(p), sources: [...srcs].sort((a, b) => (a === 'On disk') - (b === 'On disk') || a.localeCompare(b)) });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.path.localeCompare(b.path));
}

/** Other fixed drives' roots (D:\ ... Z:\) on Windows. */
function defaultDrives(home) {
  if (process.platform !== 'win32') return [];
  const sys = (home || 'C:\\').slice(0, 1).toUpperCase();
  const out = [];
  for (let c = 67; c <= 90; c++) {
    const L = String.fromCharCode(c);
    if (L === sys) continue;
    const root = `${L}:\\`;
    try {
      if (fs.existsSync(root)) out.push(root);
    } catch {
      /* not ready */
    }
  }
  return out;
}

module.exports = { discover, pathsInText, repoOf };
