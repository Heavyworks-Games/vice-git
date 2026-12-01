import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { api, on, setToast, toast, ago } from './api.js';
import { Changes, StashView } from './changes.jsx';
import { History } from './history.jsx';
import { RepoPicker, Welcome } from './repos.jsx';
import { webLinks } from './web.js';

// ------------------------------------------------------------------ small UI pieces

function Modal({ title, children, onClose, wide }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function AskModal({ title, body, fields, ok = 'OK', danger, onDone }) {
  const [vals, setVals] = useState(() => Object.fromEntries((fields || []).map((f) => [f.name, f.value ?? (f.type === 'checkbox' ? false : '')])));
  const submit = () => onDone(fields && fields.length ? vals : true);
  return (
    <Modal title={title} onClose={() => onDone(null)}>
      {body && <p className="modal-text">{body}</p>}
      {(fields || []).map((f, i) =>
        f.type === 'checkbox' ? (
          <label key={f.name} className="check">
            <input type="checkbox" checked={!!vals[f.name]} onChange={(e) => setVals((v) => ({ ...v, [f.name]: e.target.checked }))} /> {f.label}
          </label>
        ) : f.type === 'select' ? (
          <label key={f.name} className="field-label">
            {f.label}
            <select className="field" value={vals[f.name]} onChange={(e) => setVals((v) => ({ ...v, [f.name]: e.target.value }))}>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label key={f.name} className="field-label">
            {f.label}
            <input
              className="field"
              autoFocus={i === 0}
              value={vals[f.name]}
              placeholder={f.placeholder || ''}
              onChange={(e) => setVals((v) => ({ ...v, [f.name]: e.target.value }))}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
          </label>
        )
      )}
      <div className="buttons">
        <button className="btn" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button className={`btn ${danger ? 'danger-solid' : 'primary'}`} autoFocus={!fields || !fields.length} onClick={submit}>
          {ok}
        </button>
      </div>
    </Modal>
  );
}

function Menu({ menu, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!menu) return undefined;
    const close = (e) => {
      if (ref.current && ref.current.contains(e.target)) return;
      onClose();
    };
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
      window.removeEventListener('blur', onClose);
    };
  }, [menu, onClose]);
  if (!menu) return null;
  const maxY = window.innerHeight - 12;
  const h = menu.items.length * 30 + 12;
  return (
    <div ref={ref} className="menu" style={{ left: Math.min(menu.x, window.innerWidth - 240), top: Math.min(menu.y, maxY - h) }} role="menu">
      {menu.title && <div className="menu-title">{menu.title}</div>}
      {menu.items.map((it, i) =>
        it === '-' ? (
          <div key={i} className="menu-sep" />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={it.danger ? 'danger' : ''}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.run();
            }}
          >
            {it.label}
            {it.hint && <span className="hint">{it.hint}</span>}
          </button>
        )
      )}
    </div>
  );
}

const Icon = ({ name, size = 15 }) => {
  const p = {
    fetch: 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
    pull: 'M12 4v12M7 11l5 5 5-5M5 20h14',
    push: 'M12 20V8M7 13l5-5 5 5M5 4h14',
    branch: 'M6 4v12M18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 4a2 2 0 1 0 0 0ZM18 8c0 6-12 3-12 8',
    stash: 'M4 7h16v4H4zM6 11v8h12v-8M10 15h4',
    undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
    terminal: 'M4 5h16v14H4zM8 9l3 3-3 3M13 15h3',
    folder: 'M3 7h6l2 2h10v10H3z',
    web: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    changes: 'M5 4h10l4 4v12H5zM9 12h6M12 9v6',
    history: 'M12 7v5l3 2M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4',
    plus: 'M12 5v14M5 12h14',
    chev: 'M8 10l4 4 4-4',
    refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
  }[name];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={p} />
    </svg>
  );
};

// ------------------------------------------------------------------ the app

function App() {
  const [st, setSt] = useState(null); // { repos, current, gitVersion }
  const [repo, setRepo] = useState(null);
  const [status, setStatus] = useState(null);
  const [refs, setRefs] = useState(null);
  const [view, setView] = useState({ kind: 'changes' }); // changes | history | stash
  const [historyKey, setHistoryKey] = useState(0);
  const [busy, setBusy] = useState(null); // { op, line }
  const [menu, setMenu] = useState(null);
  const [modal, setModal] = useState(null);
  const [picker, setPicker] = useState(null); // { x, y } while the repository switcher is open
  const [toastMsg, setToastMsg] = useState(null);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('vice-git:collapsed') || '{}');
    } catch {
      return {};
    }
  });
  const [sideW, setSideW] = useState(() => Math.min(420, Math.max(180, Number(localStorage.getItem('vice-git:side-w')) || 240)));
  const repoRef = useRef(null);
  repoRef.current = repo;

  useEffect(() => {
    setToast((text, bad) => {
      setToastMsg({ text, bad, at: Date.now() });
      setTimeout(() => setToastMsg((t) => (t && Date.now() - t.at >= 3800 ? null : t)), 4000);
    });
  }, []);

  const loadState = useCallback(async () => {
    const s = await api('state').catch(() => null);
    if (!s) return;
    setSt(s);
    setRepo((cur) => (cur && s.repos.some((r) => r.path === cur) ? cur : s.current && s.repos.some((r) => r.path === s.current) ? s.current : s.repos[0] ? s.repos[0].path : null));
  }, []);
  useEffect(() => {
    loadState();
  }, [loadState]);

  const refreshStatus = useCallback(async () => {
    const r = repoRef.current;
    if (!r) return;
    try {
      const s = await window.vice.invoke('api', 'status', r);
      if (repoRef.current === r) setStatus(s);
    } catch {
      /* repo gone or mid-operation: try again on the next tick */
    }
  }, []);
  const refreshRefs = useCallback(async () => {
    const r = repoRef.current;
    if (!r) return;
    try {
      const x = await window.vice.invoke('api', 'refs', r);
      if (repoRef.current === r) setRefs(x);
    } catch {
      /* ignore */
    }
  }, []);
  /** After any operation: everything that may have changed. */
  const refreshAll = useCallback(
    (history = true) => {
      refreshStatus();
      refreshRefs();
      if (history) setHistoryKey((k) => k + 1);
    },
    [refreshStatus, refreshRefs]
  );

  useEffect(() => {
    setStatus(null);
    setRefs(null);
    if (!repo) return undefined;
    api('selectRepo', repo).catch(() => {});
    refreshAll();
    // keep up with edits made elsewhere (editor, terminal, agents): cheap status poll while visible
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') refreshStatus();
    }, 2500);
    const t2 = setInterval(() => {
      if (document.visibilityState === 'visible') refreshRefs();
    }, 10000);
    const focus = () => refreshAll(false);
    window.addEventListener('focus', focus);
    return () => {
      clearInterval(t);
      clearInterval(t2);
      window.removeEventListener('focus', focus);
    };
  }, [repo, refreshAll, refreshStatus, refreshRefs]);

  // HEAD moved (commit elsewhere, pull…): refresh the history too
  const lastHead = useRef(null);
  useEffect(() => {
    const h = status && status.branch ? `${status.branch.head}:${status.branch.oid}` : null;
    if (lastHead.current && h && h !== lastHead.current) setHistoryKey((k) => k + 1);
    lastHead.current = h;
  }, [status]);

  useEffect(() => on('progress', (p) => p.repo === repoRef.current && setBusy((b) => (b ? { ...b, line: p.line } : b))), []);

  const ask = (opts) => new Promise((resolve) => setModal({ kind: 'ask', ...opts, onDone: (v) => (setModal(null), resolve(v)) }));
  const confirm = (opts) => ask(opts).then((v) => !!v);

  /** Runs a git operation with a busy indicator, then refreshes. */
  const op = async (label, fn, { history = true, done } = {}) => {
    setBusy({ op: label, line: '' });
    try {
      const r = await fn();
      if (r && r.conflicts) {
        toast(`${label}: conflicts to resolve.`, true);
        setView({ kind: 'changes' });
      } else if (done) toast(typeof done === 'function' ? done(r) : done);
      return r;
    } catch {
      return null; // toast shown by api()
    } finally {
      setBusy(null);
      refreshAll(history);
    }
  };

  // ------------------------------------------------------------------ actions

  const branch = status && status.branch;
  const fetch = () => op('Fetch', () => api('fetch', repo), { done: 'Fetched.' });
  const pull = () => op('Pull', () => api('pull', repo, {}), { done: 'Pulled.' });
  const push = async (force = false) => {
    if (force && !(await confirm({ title: 'Force push?', body: 'Overwrites the remote branch with yours (safely: only if nobody pushed meanwhile).', ok: 'Force push', danger: true }))) return;
    op('Push', () => api('push', repo, { force }), { done: 'Pushed.', history: true });
  };
  const newBranch = async (start = null) => {
    const v = await ask({ title: start ? 'New branch here' : 'New branch', fields: [{ name: 'name', label: 'Name', placeholder: 'feature/menu' }, { name: 'checkout', type: 'checkbox', label: 'Switch to it', value: true }], ok: 'Create' });
    if (!v || !v.name.trim()) return;
    op('Branch', () => api('createBranch', repo, v.name.trim(), { start, checkout: v.checkout }), { done: `Created ${v.name.trim()}.` });
  };
  const stash = async () => {
    const v = await ask({ title: 'Stash changes', fields: [{ name: 'message', label: 'Message', placeholder: 'What were you doing?' }, { name: 'untracked', type: 'checkbox', label: 'Include new files', value: true }], ok: 'Stash' });
    if (!v) return;
    op('Stash', () => api('stash', repo, { message: v.message, untracked: v.untracked }), { done: 'Stashed.' });
  };
  const undo = () => op('Undo', () => api('undo', repo), { done: (r) => `Undone: ${r.undone}` });
  const addFolder = () => api('addRepo').then((r) => r && (loadState(), setRepo(r.path))).catch(() => {});
  const initRepo = () => api('initRepo').then((r) => r && (loadState(), setRepo(r.path))).catch(() => {});
  const cloneRepo = async () => {
    const v = await ask({ title: 'Clone a repository', fields: [{ name: 'url', label: 'URL', placeholder: 'https://github.com/owner/repo.git' }], ok: 'Choose folder & clone' });
    if (v && v.url.trim()) {
      const r = await op('Clone', () => api('cloneRepo', v.url.trim()), { done: 'Cloned.' });
      if (r) (loadState(), setRepo(r.path));
    }
  };
  const checkout = (name) => op('Switch', () => api('checkout', repo, name), { done: `Switched to ${name}.` });

  // ---- web pages of the remote (GitHub / GitLab / Bitbucket)
  const mainRemote = refs && refs.remoteList ? refs.remoteList.find((r) => r.name === 'origin') || refs.remoteList[0] : null;
  const web = mainRemote && mainRemote.web ? webLinks(mainRemote.web) : null;
  /** { links, branch } for a remote-tracking name like origin/feature (null when it has no web page) */
  const webOfRef = (ref) => {
    const r = ref && refs && refs.remoteList ? refs.remoteList.find((x) => x.web && ref.startsWith(x.name + '/')) : null;
    return r ? { links: webLinks(r.web), branch: ref.slice(r.name.length + 1) } : null;
  };
  const openWeb = (url) => url && api('openUrl', url).catch(() => {});
  const curWeb = webOfRef(branch && branch.upstream);
  // commits and files: the remote the current branch tracks, else origin
  const siteLinks = (curWeb && curWeb.links) || web;
  /** The current branch on the web (the repository when the branch is not published). */
  const viewOnWeb = () => openWeb(curWeb ? curWeb.links.branch(curWeb.branch) : web && web.repo);
  const webMenu = (x, y) => {
    if (!web) return;
    const L = siteLinks;
    setMenu({
      x,
      y,
      title: `On ${L.name}`,
      items: [
        { label: 'Repository', run: () => openWeb(L.repo) },
        { label: curWeb ? `Branch ${curWeb.branch}` : 'This branch (not published yet)', disabled: !curWeb, run: () => openWeb(curWeb.links.branch(curWeb.branch)) },
        { label: `${L.newPullLabel}…`, disabled: !curWeb, run: () => openWeb(curWeb.links.newPull(curWeb.branch)) },
        '-',
        { label: L.pullsLabel, run: () => openWeb(L.pulls) },
        { label: 'Issues', run: () => openWeb(L.issues) },
        ...(L.ci ? [{ label: L.ciLabel, run: () => openWeb(L.ci) }] : []),
        '-',
        { label: 'Copy link', run: () => navigator.clipboard.writeText(curWeb ? curWeb.links.branch(curWeb.branch) : L.repo).then(() => toast('Copied.')) },
      ],
    });
  };

  const branchMenu = (b, e) => {
    e.preventDefault();
    const cur = refs && refs.head;
    setMenu({
      x: e.clientX,
      y: e.clientY,
      title: b.name,
      items: [
        { label: 'Switch to', run: () => checkout(b.name), disabled: b.current },
        { label: `Merge into ${cur || 'current'}`, run: () => op('Merge', () => api('merge', repo, b.name), { done: `Merged ${b.name}.` }), disabled: b.current || !cur },
        { label: `Rebase ${cur || 'current'} onto this`, run: () => confirm({ title: `Rebase ${cur} onto ${b.name}?`, body: 'Rewrites your branch commits on top of it. Undo can reset it.', ok: 'Rebase' }).then((ok) => ok && op('Rebase', () => api('rebase', repo, b.name), { done: 'Rebased.' })), disabled: b.current || !cur },
        '-',
        { label: 'Show only this branch', run: () => setView({ kind: 'history', branch: b.name }) },
        { label: 'New branch from here', run: () => newBranch(b.name) },
        ...(webOfRef(b.upstream)
          ? (() => {
              const w = webOfRef(b.upstream);
              return [
                { label: `View on ${w.links.name}`, run: () => openWeb(w.links.branch(w.branch)) },
                { label: `${w.links.newPullLabel}…`, run: () => openWeb(w.links.newPull(w.branch)) },
              ];
            })()
          : []),
        { label: 'Rename…', run: async () => {
            const v = await ask({ title: `Rename ${b.name}`, fields: [{ name: 'to', label: 'New name', value: b.name }], ok: 'Rename' });
            if (v && v.to.trim() && v.to.trim() !== b.name) op('Rename', () => api('renameBranch', repo, b.name, v.to.trim()));
          } },
        { label: 'Delete…', danger: true, disabled: b.current, run: async () => {
            const v = await ask({ title: `Delete ${b.name}?`, body: 'Undo can bring it back.', fields: [{ name: 'force', type: 'checkbox', label: 'Even if it is not merged', value: false }], ok: 'Delete', danger: true });
            if (v) op('Delete branch', () => api('deleteBranch', repo, b.name, { force: v.force }), { done: `Deleted ${b.name}.` });
          } },
      ],
    });
  };
  const remoteMenu = (rb, e) => {
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      title: rb.name,
      items: [
        { label: 'Check out (track)', run: () => checkout(rb.name) },
        { label: `Merge into ${(refs && refs.head) || 'current'}`, run: () => op('Merge', () => api('merge', repo, rb.name), { done: `Merged ${rb.name}.` }) },
        { label: 'Show only this branch', run: () => setView({ kind: 'history', branch: rb.name }) },
        ...(webOfRef(rb.name) ? [{ label: `View on ${webOfRef(rb.name).links.name}`, run: () => openWeb(webOfRef(rb.name).links.branch(webOfRef(rb.name).branch)) }] : []),
        '-',
        { label: 'Delete on the remote…', danger: true, run: () => confirm({ title: `Delete ${rb.name} on the remote?`, body: 'Everyone loses this branch on the server. This cannot be undone from here.', ok: 'Delete', danger: true }).then((ok) => ok && op('Delete remote branch', () => api('deleteRemoteBranch', repo, rb.name))) },
      ],
    });
  };
  const commitMenu = (c, e) => {
    setMenu({
      x: e.clientX,
      y: e.clientY,
      title: c.subject.slice(0, 60),
      items: [
        { label: 'New branch here…', run: () => newBranch(c.hash) },
        { label: 'New tag here…', run: async () => {
            const v = await ask({ title: 'New tag', fields: [{ name: 'name', label: 'Name', placeholder: 'v1.0.0' }, { name: 'message', label: 'Message (optional)' }], ok: 'Create' });
            if (v && v.name.trim()) op('Tag', () => api('createTag', repo, v.name.trim(), { hash: c.hash, message: v.message }), { done: `Tagged ${v.name.trim()}.` });
          } },
        { label: 'Check out this commit', run: () => confirm({ title: 'Check out this commit?', body: 'You will be on a detached HEAD (not on a branch). Make a branch to keep work you do there.', ok: 'Check out' }).then((ok) => ok && checkout(c.hash)) },
        '-',
        { label: 'Cherry-pick onto current', run: () => op('Cherry-pick', () => api('cherryPick', repo, c.hash), { done: 'Cherry-picked.' }) },
        { label: 'Revert (new commit)', run: () => op('Revert', () => api('revert', repo, c.hash), { done: 'Reverted.' }) },
        { label: 'Reset current branch to here…', danger: true, run: async () => {
            const v = await ask({
              title: `Reset ${(refs && refs.head) || 'HEAD'} to ${c.hash.slice(0, 7)}?`,
              body: 'Undo can bring the branch back.',
              fields: [{ name: 'mode', type: 'select', label: 'Your changes', value: 'mixed', options: [{ value: 'soft', label: 'Soft — keep them staged' }, { value: 'mixed', label: 'Mixed — keep them unstaged' }, { value: 'hard', label: 'Hard — throw them away (a copy is kept for Undo)' }] }],
              ok: 'Reset',
              danger: true,
            });
            if (v) op('Reset', () => api('resetTo', repo, c.hash, v.mode), { done: 'Reset.' });
          } },
        '-',
        ...(siteLinks ? [{ label: `View on ${siteLinks.name}`, run: () => openWeb(siteLinks.commit(c.hash)) }] : []),
        { label: 'Copy SHA', run: () => navigator.clipboard.writeText(c.hash).then(() => toast('Copied.')) },
        { label: 'Copy message', run: () => navigator.clipboard.writeText(c.subject).then(() => toast('Copied.')) },
      ],
    });
  };
  const fileMenu = (files, staged, e, acts) => {
    const f = files[0];
    const one = files.length === 1;
    // a file that exists on the remote: not new, not only added in the index
    const onSite = one && siteLinks && !f.untracked && !(staged && f.index === 'A');
    setMenu({
      x: e.clientX,
      y: e.clientY,
      title: one ? f.path.split('/').pop() : `${files.length} files`,
      items: [
        { label: staged ? 'Unstage' : 'Stage', hint: one ? '' : `${files.length} files`, run: staged ? acts.unstage : acts.stage },
        { label: one ? 'Discard changes…' : `Discard changes in ${files.length} files…`, danger: true, run: acts.discard },
        '-',
        ...(one
          ? [
              { label: 'Open', hint: st && st.editor ? 'in editor' : '', run: () => api('openFile', repo, f.path).catch(() => {}) },
              { label: 'Show in folder', run: () => api('showInFolder', repo, f.path).catch(() => {}) },
            ]
          : []),
        ...(onSite ? [{ label: `View on ${siteLinks.name}`, run: () => openWeb(siteLinks.file(curWeb ? curWeb.branch : 'HEAD', f.orig && staged ? f.orig : f.path)) }] : []),
        { label: one ? 'Copy path' : 'Copy paths', run: () => navigator.clipboard.writeText(files.map((x) => x.path).join('\n')) },
        ...(one && f.untracked ? ['-', { label: `Ignore ${f.path.split('/').pop()}`, run: () => op('Ignore', () => api('ignore', repo, f.path), { history: false, done: 'Added to .gitignore.' }) }, { label: `Ignore all *.${f.path.split('.').pop()}`, run: () => op('Ignore', () => api('ignore', repo, `*.${f.path.split('.').pop()}`), { history: false, done: 'Added to .gitignore.' }) }] : []),
      ],
    });
  };

  // ------------------------------------------------------------------ keyboard

  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && status && status.undo) {
        e.preventDefault();
        undo();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'g' && web) {
        e.preventDefault();
        viewOnWeb();
      } else if (mod && e.key === '1') {
        e.preventDefault();
        setView({ kind: 'changes' });
      } else if (mod && e.key === '2') {
        e.preventDefault();
        setView({ kind: 'history' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ------------------------------------------------------------------ render

  if (!st) return <div className="boot">Loading…</div>;
  if (!st.gitVersion)
    return (
      <div className="empty-app">
        <h1>Git is not installed</h1>
        <p>This module uses the git on your computer. Install Git for Windows, then reopen this tab.</p>
        <button className="btn primary" onClick={() => api('openUrl', 'https://git-scm.com/download/win')}>
          Get Git
        </button>
      </div>
    );

  const repoObj = st.repos.find((r) => r.path === repo);
  const toggle = (k, def = false) =>
    setCollapsed((c) => {
      const n = { ...c, [k]: !(c[k] ?? def) };
      localStorage.setItem('vice-git:collapsed', JSON.stringify(n));
      return n;
    });
  const startDrag = (e) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = sideW;
    let w = w0;
    const move = (ev) => setSideW((w = Math.min(420, Math.max(180, w0 + ev.clientX - x0))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      localStorage.setItem('vice-git:side-w', String(Math.round(w)));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const changeCount = status ? status.files.length : 0;

  return (
    <div className="app">
      <header className="toolbar">
        <button className="repo-pick" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPicker((v) => (v ? null : { x: r.left, y: r.bottom + 4 })); }} title="Switch repository">
          <span className="repo-icon"><Icon name="branch" size={13} /></span>
          <span className="repo-name">{repoObj ? repoObj.name : 'Add a repository'}</span>
          <Icon name="chev" size={13} />
        </button>
        {repo && branch && (
          <button className="branch-pick" title="Switch branch" onClick={(e) => setMenu({ x: e.currentTarget.getBoundingClientRect().left, y: e.currentTarget.getBoundingClientRect().bottom + 4, title: 'Switch branch', items: [...((refs && refs.local) || []).slice(0, 25).map((b) => ({ label: b.name, hint: b.current ? '✓' : ago(b.at), run: () => checkout(b.name), disabled: b.current })), '-', { label: 'New branch…', run: () => newBranch() }] })}>
            <Icon name="branch" size={14} />
            <span>{branch.head || `detached at ${(branch.oid || '').slice(0, 7)}`}</span>
            <Icon name="chev" size={12} />
          </button>
        )}
        {repo && (
          <div className="tool-group">
            <button className="tool" disabled={!!busy} onClick={fetch} title="Fetch all remotes">
              <Icon name="fetch" />
              <span>Fetch</span>
            </button>
            <button className="tool" disabled={!!busy || !branch || !branch.upstream} onClick={pull} title={branch && branch.upstream ? `Pull from ${branch.upstream}` : 'No upstream branch yet'}>
              <Icon name="pull" />
              <span>Pull</span>
              {branch && branch.behind > 0 && <span className="pill">{branch.behind}</span>}
            </button>
            <button className="tool" disabled={!!busy || !branch || !branch.head} onClick={() => push(false)} onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY, items: [{ label: 'Push', run: () => push(false) }, { label: 'Force push (with lease)…', danger: true, run: () => push(true) }] }))} title={branch && branch.upstream ? `Push to ${branch.upstream} (right-click: force)` : 'Publish this branch'}>
              <Icon name="push" />
              <span>{branch && !branch.upstream ? 'Publish' : 'Push'}</span>
              {branch && branch.ahead > 0 && <span className="pill">{branch.ahead}</span>}
            </button>
            <span className="tsep" />
            <button className="tool" disabled={!!busy || !changeCount} onClick={stash} title="Stash changes">
              <Icon name="stash" />
              <span>Stash</span>
            </button>
            <button className="tool" disabled={!!busy || !(status && status.undo)} onClick={undo} title={status && status.undo ? `Undo: ${status.undo} (Ctrl+Z)` : 'Nothing to undo'}>
              <Icon name="undo" />
              <span>{status && status.undo ? `Undo ${status.undo.length > 22 ? status.undo.slice(0, 21) + '…' : status.undo}` : 'Undo'}</span>
            </button>
          </div>
        )}
        <span className="grow" />
        {busy && (
          <span className="busy" title={busy.line}>
            <span className="spinner" />
            {busy.op}
            {busy.line ? ` · ${busy.line.slice(0, 48)}` : '…'}
          </span>
        )}
        {repo && (
          <div className="tool-group">
            {web && (
              <span className="split-tool">
                <button className="tool" title={`${curWeb ? `Open ${curWeb.branch} on ${curWeb.links.name}` : `Open ${web.repo}`} (Ctrl+Shift+G)`} onClick={viewOnWeb} onContextMenu={(e) => (e.preventDefault(), webMenu(e.clientX, e.clientY))}>
                  <Icon name="web" />
                  <span>View on {siteLinks.name}</span>
                </button>
                <button className="tool icon caret" title={`More on ${siteLinks.name}: pull requests, issues…`} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); webMenu(r.right - 220, r.bottom + 4); }}>
                  <Icon name="chev" size={12} />
                </button>
              </span>
            )}
            <button className="tool icon" title="Open a terminal here" onClick={() => api('openTerminal', repo)}>
              <Icon name="terminal" />
            </button>
            <button className="tool icon" title="Open folder" onClick={() => api('openFolder', repo)}>
              <Icon name="folder" />
            </button>
          </div>
        )}
      </header>

      {!repo ? (
        <Welcome onAdded={loadState} onPick={setRepo} onFolder={addFolder} onClone={cloneRepo} onInit={initRepo} />
      ) : (
        <div className="body">
          <aside className="side" style={{ width: sideW }}>
            <div className="side-resizer" onPointerDown={startDrag} onDoubleClick={() => (setSideW(240), localStorage.setItem('vice-git:side-w', '240'))} />
            <nav className="nav">
              <button className={`nav-item ${view.kind === 'changes' ? 'on' : ''}`} onClick={() => setView({ kind: 'changes' })} title="Ctrl+1">
                <Icon name="changes" />
                <span>Local changes</span>
                {changeCount > 0 && <span className="pill">{changeCount}</span>}
              </button>
              <button className={`nav-item ${view.kind === 'history' && !view.branch ? 'on' : ''}`} onClick={() => setView({ kind: 'history' })} title="Ctrl+2">
                <Icon name="history" />
                <span>All commits</span>
              </button>
            </nav>
            <div className="side-scroll">
              <Section id="branches" title="Branches" count={refs ? refs.local.length : null} collapsed={collapsed} toggle={toggle} action={<button className="icon-btn" title="New branch" onClick={() => newBranch()}><Icon name="plus" size={13} /></button>}>
                {(refs ? refs.local : []).map((b) => (
                  <div key={b.name} className={`ref-row ${b.current ? 'current' : ''} ${view.kind === 'history' && view.branch === b.name ? 'on' : ''}`} onDoubleClick={() => !b.current && checkout(b.name)} onClick={() => setView({ kind: 'history', branch: b.name })} onContextMenu={(e) => branchMenu(b, e)} title={`${b.name}${b.upstream ? ` → ${b.upstream}` : ' (not published)'}\nDouble-click to switch`}>
                    <span className="dot" />
                    <span className="ref-name">{b.name}</span>
                    {b.ahead > 0 && <span className="ab up">↑{b.ahead}</span>}
                    {b.behind > 0 && <span className="ab down">↓{b.behind}</span>}
                    {b.gone && <span className="ab gone" title="The remote branch was deleted">gone</span>}
                  </div>
                ))}
              </Section>
              {refs &&
                Object.entries(refs.remotes).map(([remote, list]) => (
                  <Section key={remote} id={`remote:${remote}`} title={remote} sub="remote" count={list.length} collapsed={collapsed} toggle={toggle} defaultCollapsed>
                    {list.map((rb) => (
                      <div key={rb.name} className={`ref-row remote ${view.kind === 'history' && view.branch === rb.name ? 'on' : ''}`} onClick={() => setView({ kind: 'history', branch: rb.name })} onDoubleClick={() => checkout(rb.name)} onContextMenu={(e) => remoteMenu(rb, e)} title={`${rb.name}\nDouble-click to check out`}>
                        <span className="dot" />
                        <span className="ref-name">{rb.short}</span>
                      </div>
                    ))}
                  </Section>
                ))}
              <Section id="tags" title="Tags" count={refs ? refs.tags.length : null} collapsed={collapsed} toggle={toggle} defaultCollapsed>
                {(refs ? refs.tags : []).map((t) => (
                  <div key={t.name} className="ref-row tag" onClick={() => setView({ kind: 'history', branch: t.name })} onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY, title: t.name, items: [{ label: 'Show history', run: () => setView({ kind: 'history', branch: t.name }) }, { label: 'Delete tag', danger: true, run: () => op('Delete tag', () => api('deleteTag', repo, t.name)) }] }))}>
                    <span className="tag-mark">🏷</span>
                    <span className="ref-name">{t.name}</span>
                  </div>
                ))}
              </Section>
              <Section id="stashes" title="Stashes" count={refs ? refs.stashes.length : null} collapsed={collapsed} toggle={toggle}>
                {(refs ? refs.stashes : []).map((s) => (
                  <div key={s.sha} className={`ref-row stash ${view.kind === 'stash' && view.stash.sha === s.sha ? 'on' : ''}`} onClick={() => setView({ kind: 'stash', stash: s })} title={`${s.ref} · ${ago(s.at)}`}>
                    <span className="tag-mark">⧉</span>
                    <span className="ref-name">{s.subject || s.ref}</span>
                    <span className="ab">{ago(s.at)}</span>
                  </div>
                ))}
              </Section>
            </div>
          </aside>
          <main className="main">
            {view.kind === 'changes' && <Changes repo={repo} status={status} refresh={() => refreshAll(true)} confirm={confirm} onFileMenu={fileMenu} />}
            {view.kind === 'history' && <History repo={repo} refreshKey={historyKey} onMenu={commitMenu} headSha={refs && refs.headSha} branch={view.branch} ask={ask} site={siteLinks} />}
            {view.kind === 'stash' && refs && refs.stashes.some((s) => s.sha === view.stash.sha) && (
              <StashView repo={repo} stash={refs.stashes.find((s) => s.sha === view.stash.sha)} confirm={confirm} refresh={(leave) => (refreshAll(true), leave && setView({ kind: 'changes' }))} />
            )}
          </main>
        </div>
      )}

      <Menu menu={menu} onClose={() => setMenu(null)} />
      {picker && (
        <RepoPicker
          anchor={picker}
          repos={st.repos}
          current={repo}
          onPick={setRepo}
          onClose={() => setPicker(null)}
          onAdded={loadState}
          onRemove={(p) => api('removeRepo', p).then(loadState)}
          onFolder={addFolder}
          onClone={cloneRepo}
          onInit={initRepo}
        />
      )}
      {modal && modal.kind === 'ask' && <AskModal {...modal} />}
      {toastMsg && <div className={`toast ${toastMsg.bad ? 'bad' : ''}`}>{toastMsg.text}</div>}
    </div>
  );
}

function Section({ id, title, sub, count, collapsed, toggle, children, action, defaultCollapsed }) {
  const isCollapsed = collapsed[id] ?? !!defaultCollapsed;
  return (
    <section className="sec">
      <header className="sec-head" onClick={() => toggle(id, defaultCollapsed)}>
        <span className={`caret ${isCollapsed ? '' : 'open'}`}>▸</span>
        <span className="sec-title">{title}</span>
        {sub && <span className="sec-sub">{sub}</span>}
        {count != null && <span className="sec-count">{count}</span>}
        <span className="grow" />
        <span onClick={(e) => e.stopPropagation()}>{action}</span>
      </header>
      {!isCollapsed && <div className="sec-body">{children}</div>}
    </section>
  );
}

createRoot(document.getElementById('root')).render(<App />);
