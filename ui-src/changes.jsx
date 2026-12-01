import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, toast } from './api.js';
import { DiffView } from './diff.jsx';
import { FileRow, statusOf } from './files.jsx';

const OP_LABEL = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' };

/**
 * Local changes: unstaged / staged files, the selected file's diff (stage hunks or lines), the
 * commit box, and conflicts while a merge / rebase is in progress.
 * props: repo, status, refresh(), confirm(), onFileMenu(file, staged, event), editor (bool)
 */
export function Changes({ repo, status, refresh, confirm, onFileMenu }) {
  const [sel, setSel] = useState(null); // { path, staged }
  const [diff, setDiff] = useState(null);
  const [split, setSplit] = useState(() => localStorage.getItem('vice-git:split') === '1');
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const diffKey = useRef(0);
  // the Unstaged / Staged split: drag the line between them (Staged starts smaller)
  const [ratio, setRatio] = useState(() => {
    const v = Number(localStorage.getItem('vice-git:lists-ratio'));
    return v > 0.1 && v < 0.9 ? v : 0.7;
  });
  const listsRef = useRef(null);
  const startSplit = (e) => {
    e.preventDefault();
    const box = listsRef.current.getBoundingClientRect();
    let r = ratio;
    const move = (ev) => {
      r = Math.min(0.88, Math.max(0.12, (ev.clientY - box.top) / box.height));
      setRatio(r);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('row-resizing');
      localStorage.setItem('vice-git:lists-ratio', String(r));
    };
    document.body.classList.add('row-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const unstaged = status ? status.unstaged : [];
  const staged = status ? status.staged : [];
  const conflicts = status ? status.conflicts : [];

  // filter: every word must appear in the path
  const [query, setQuery] = useState('');
  const filterRef = useRef(null);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (f) => terms.every((t) => f.path.toLowerCase().includes(t) || (f.orig || '').toLowerCase().includes(t));
  const vUnstaged = terms.length ? unstaged.filter(matches) : unstaged;
  const vStaged = terms.length ? staged.filter(matches) : staged;
  const vConflicts = terms.length ? conflicts.filter(matches) : conflicts;
  const total = unstaged.length + staged.length + conflicts.length;
  const shown = vUnstaged.length + vStaged.length + vConflicts.length;

  // multi-selection inside one list (the list of `sel`): Ctrl+click, Shift+click, Ctrl+A, Shift+arrows
  const [picked, setPicked] = useState(() => new Set());
  const anchor = useRef(null);
  const inList = (isStaged) => !!sel && !sel.conflict && !!sel.staged === isStaged;
  const pickedIn = (isStaged) => (inList(isStaged) ? (isStaged ? vStaged : vUnstaged).filter((f) => picked.has(f.path)) : []);
  /** The files a row action works on: the whole selection when the row is part of it. */
  const targets = (f, isStaged) => {
    const many = pickedIn(isStaged);
    return many.length > 1 && many.some((x) => x.path === f.path) ? many : [f];
  };

  // keep a selection that still exists; else pick the first file
  useEffect(() => {
    if (!status) return;
    const exists = sel && (sel.staged ? staged : sel.conflict ? conflicts : unstaged).some((f) => f.path === sel.path);
    if (exists) return;
    const first = conflicts[0] ? { path: conflicts[0].path, conflict: true } : unstaged[0] ? { path: unstaged[0].path, staged: false } : staged[0] ? { path: staged[0].path, staged: true } : null;
    setSel(first);
    setPicked(new Set(first ? [first.path] : []));
    anchor.current = first ? first.path : null;
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (e, f, isStaged, visible) => {
    const paths = visible.map((x) => x.path);
    const same = inList(isStaged);
    if ((e.ctrlKey || e.metaKey) && same) {
      const next = new Set(picked);
      if (next.has(f.path) && next.size > 1) {
        next.delete(f.path);
        if (sel.path === f.path) setSel({ path: paths.filter((x) => next.has(x)).pop() || [...next].pop(), staged: isStaged });
      } else {
        next.add(f.path);
        setSel({ path: f.path, staged: isStaged });
      }
      anchor.current = f.path;
      setPicked(next);
      return;
    }
    if (e.shiftKey && same && anchor.current && paths.includes(anchor.current)) {
      const a = paths.indexOf(anchor.current);
      const b = paths.indexOf(f.path);
      setPicked(new Set(paths.slice(Math.min(a, b), Math.max(a, b) + 1)));
      setSel({ path: f.path, staged: isStaged });
      return;
    }
    anchor.current = f.path;
    setPicked(new Set([f.path]));
    setSel({ path: f.path, staged: isStaged });
  };

  // keep the focused row in view while moving with the keyboard
  useEffect(() => {
    const el = listsRef.current && listsRef.current.querySelector('.frow.cur');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  // Ctrl+F: filter the changed files
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        filterRef.current && (filterRef.current.focus(), filterRef.current.select());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // load the diff of the selected file (again when the status changes)
  useEffect(() => {
    if (!sel) {
      setDiff(null);
      return;
    }
    const k = ++diffKey.current;
    const f = (sel.staged ? staged : unstaged).find((x) => x.path === sel.path);
    api('diff', repo, sel.path, { staged: !!sel.staged, untracked: !!(f && f.untracked) })
      .then((d) => k === diffKey.current && setDiff(d))
      .catch(() => k === diffKey.current && setDiff(null));
  }, [repo, sel, status]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn) => {
    try {
      await fn();
    } catch {
      /* toast shown */
    }
    refresh();
  };

  // a staged rename also carries its old path (so the old file comes back)
  const pathsOf = (files, withOrig) => files.flatMap((f) => (withOrig && f.orig ? [f.path, f.orig] : [f.path]));
  const stageFiles = (files) => files.length && run(() => api('stage', repo, pathsOf(files, false)));
  const unstageFiles = (files) => files.length && run(() => api('unstage', repo, pathsOf(files, true)));
  const stageFile = (f) => stageFiles([f]);
  const unstageFile = (f) => unstageFiles([f]);
  const discardFiles = async (files, isStaged) => {
    if (!files.length) return;
    const one = files.length === 1;
    const names = files.slice(0, 6).map((f) => f.path.split('/').pop()).join(', ') + (files.length > 6 ? ` and ${files.length - 6} more` : '');
    const added = files.some((f) => f.untracked || (isStaged && f.index === 'A'));
    const ok = await confirm({
      title: one ? `Discard changes in ${names}?` : `Discard changes in ${files.length} files?`,
      body: `${one ? '' : `${names}. `}${isStaged ? 'Staged changes go too. ' : ''}${added ? 'New files are deleted. ' : ''}A copy is kept, so Undo brings everything back.`,
      ok: one ? 'Discard' : `Discard ${files.length} files`,
      danger: true,
    });
    if (!ok) return;
    run(() => api('discard', repo, pathsOf(files, isStaged), { staged: isStaged }));
  };

  // keyboard in a list: arrows move (Shift extends), Ctrl+A all, Space/Enter stage or unstage,
  // Delete discards, Esc keeps only the focused file
  const onListKey = (e, visible, isStaged) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      if (!visible.length) return;
      setPicked(new Set(visible.map((f) => f.path)));
      if (!inList(isStaged) || !visible.some((f) => f.path === sel.path)) setSel({ path: visible[0].path, staged: isStaged });
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!visible.length) return;
      const i = inList(isStaged) ? visible.findIndex((f) => f.path === sel.path) : -1;
      const n = visible[Math.max(0, Math.min(visible.length - 1, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))];
      pick({ shiftKey: e.shiftKey && i >= 0 }, n, isStaged, visible);
      return;
    }
    const files = pickedIn(isStaged);
    if (!files.length) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      isStaged ? unstageFiles(files) : stageFiles(files);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      discardFiles(files, isStaged);
    } else if (e.key === 'Escape' && files.length > 1) {
      setPicked(new Set([sel.path]));
    }
  };

  const onHunk = (action, hi) => {
    if (action === 'discard') {
      confirm({ title: 'Discard this hunk?', body: 'Undo can bring it back.', ok: 'Discard', danger: true }).then((ok) => ok && run(() => api('applyPart', repo, sel.path, { mode: 'discard', hunks: [hi] })));
      return;
    }
    const f = unstaged.find((x) => x.path === sel.path);
    if (f && f.untracked) return run(() => api('stage', repo, [sel.path]));
    run(() => api('applyPart', repo, sel.path, { mode: action, hunks: [hi] }));
  };
  const onLines = (action, lines) => {
    const f = unstaged.find((x) => x.path === sel.path);
    if (f && f.untracked && action === 'stage') {
      toast('Stage the whole new file first; then you can unstage lines.');
      return;
    }
    run(() => api('applyPart', repo, sel.path, { mode: action, lines }));
  };

  const commit = async (push = false) => {
    const message = [summary.trim(), body.trim()].filter(Boolean).join('\n\n');
    if (!message && !amend) return toast('Write a commit message.', true);
    if (!staged.length && !amend) return toast('Nothing staged. Stage files or lines first.', true);
    setBusy(true);
    try {
      await api('commit', repo, { message, amend, push });
      setSummary('');
      setBody('');
      setAmend(false);
      toast(push ? 'Committed and pushed.' : 'Committed.');
    } catch {
      /* toast shown */
    }
    setBusy(false);
    refresh();
  };

  // amend: prefill the last commit's message
  const toggleAmend = async () => {
    if (!amend) {
      try {
        const l = await api('log', repo, { limit: 1, all: false });
        if (l.commits[0] && !summary.trim()) {
          const info = await api('commitInfo', repo, l.commits[0].hash);
          const [first, ...rest] = info.message.split('\n');
          setSummary(first);
          setBody(rest.join('\n').trim());
        }
      } catch {
        /* no commits */
      }
    }
    setAmend((v) => !v);
  };

  const op = status && status.operation;
  const branch = status && status.branch;
  const fileList = (list, isStaged) => {
    const many = pickedIn(isStaged).length > 1;
    return list.map((f) => {
      const cur = inList(isStaged) && sel.path === f.path;
      const isPicked = inList(isStaged) && picked.has(f.path);
      const label = (verb) => {
        const n = targets(f, isStaged).length;
        return n > 1 ? `${verb} ${n} selected files` : verb;
      };
      return (
        <FileRow
          key={(isStaged ? 's:' : 'u:') + f.path}
          path={f.path}
          orig={f.orig}
          status={statusOf(f, isStaged)}
          selected={isPicked}
          className={`${cur ? 'cur' : ''} ${cur && many ? 'cur-many' : ''}`}
          onClick={(e) => pick(e, f, isStaged, list)}
          onDoubleClick={(e) => !(e.ctrlKey || e.metaKey || e.shiftKey) && (isStaged ? unstageFile(f) : stageFile(f))}
          onContextMenu={(e) => {
            e.preventDefault();
            if (!isPicked) pick({}, f, isStaged, list);
            const files = isPicked ? targets(f, isStaged) : [f];
            onFileMenu(files, isStaged, e, {
              stage: () => stageFiles(files),
              unstage: () => unstageFiles(files),
              discard: () => discardFiles(files, isStaged),
            });
          }}
          action={
            <span className="row-actions">
              <button className="ra danger" title={label(isStaged ? 'Discard (staged too)' : 'Discard changes')} onClick={(e) => (e.stopPropagation(), discardFiles(targets(f, isStaged), isStaged))}>
                ↺
              </button>
              <button className="ra" title={label(isStaged ? 'Unstage' : 'Stage')} onClick={(e) => (e.stopPropagation(), isStaged ? unstageFiles(targets(f, isStaged)) : stageFiles(targets(f, isStaged)))}>
                {isStaged ? '−' : '+'}
              </button>
            </span>
          }
        />
      );
    });
  };

  // header actions: the selection when several files are picked, else everything shown
  const listHead = (title, all, visible, isStaged) => {
    const many = pickedIn(isStaged);
    const filtered = terms.length > 0 && visible.length !== all.length;
    // several picked: the header itself turns into the selection bar (rows never move)
    if (many.length > 1)
      return (
        <header className="flist-head picking">
          <span className="pick-count">{many.length} selected</span>
          <span className="grow" />
          <button className="btn xs" onClick={() => (isStaged ? unstageFiles(many) : stageFiles(many))} title="Space">
            {isStaged ? 'Unstage' : 'Stage'}
          </button>
          <button className="btn xs danger" onClick={() => discardFiles(many, isStaged)} title="Delete">
            Discard
          </button>
          <button className="ra" title="Clear selection (Esc)" onClick={() => setPicked(new Set([sel.path]))}>
            ×
          </button>
        </header>
      );
    return (
      <>
        <header className="flist-head" title="Ctrl+click or Shift+click to select several files">
          <span>{title}</span>
          <span className="count">{filtered ? `${visible.length}/${all.length}` : all.length}</span>
          <span className="grow" />
          {visible.length > 0 && (
            <>
              <button className="link-btn danger" title={filtered ? 'Discard the changes of the files shown' : `Discard every ${isStaged ? 'staged' : 'unstaged'} change`} onClick={() => discardFiles(visible, isStaged)}>
                {filtered ? 'Discard shown' : 'Discard all'}
              </button>
              <button
                className="link-btn"
                onClick={() => (filtered ? (isStaged ? unstageFiles(visible) : stageFiles(visible)) : run(() => api(isStaged ? 'unstageAll' : 'stageAll', repo)))}
              >
                {isStaged ? (filtered ? 'Unstage shown' : 'Unstage all') : filtered ? 'Stage shown' : 'Stage all'}
              </button>
            </>
          )}
        </header>
      </>
    );
  };

  return (
    <div className="changes">
      <aside className="ch-side">
        {op && (
          <div className="op-banner">
            <div className="op-title">
              {OP_LABEL[op] || op} in progress{conflicts.length ? ` · ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}` : ' · all resolved'}
            </div>
            <div className="op-actions">
              <button className="btn sm danger" onClick={() => confirm({ title: `Abort the ${op}?`, body: 'Your branch goes back to how it was before.', ok: 'Abort', danger: true }).then((ok) => ok && run(() => api('abortOperation', repo)))}>
                Abort
              </button>
              <button className="btn sm primary" disabled={conflicts.length > 0} onClick={() => run(() => api('continueOperation', repo))}>
                {op === 'merge' ? 'Commit merge' : 'Continue'}
              </button>
            </div>
          </div>
        )}
        {total > 0 && (
          <div className="ch-filter">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={filterRef}
              placeholder="Filter changed files (Ctrl+F)"
              value={query}
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') (setQuery(''), e.currentTarget.blur());
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  const body = listsRef.current && listsRef.current.querySelector('.flist-body');
                  body && body.focus();
                }
              }}
            />
            {query && (
              <>
                <span className="ch-filter-count">{shown}/{total}</span>
                <button className="ra" title="Clear (Esc)" onClick={() => setQuery('')}>
                  ×
                </button>
              </>
            )}
          </div>
        )}
        {vConflicts.length > 0 && (
          <section className="flist">
            <header className="flist-head conflict">
              <span>Conflicts</span>
              <span className="count">{vConflicts.length}</span>
            </header>
            {vConflicts.map((f) => (
              <FileRow
                key={'c:' + f.path}
                path={f.path}
                status="U"
                selected={sel && sel.conflict && sel.path === f.path}
                onClick={() => setSel({ path: f.path, conflict: true })}
                action={
                  <span className="row-actions show">
                    <button className="ra txt" title="Keep your version" onClick={(e) => (e.stopPropagation(), run(() => api('resolve', repo, f.path, 'ours')))}>
                      Ours
                    </button>
                    <button className="ra txt" title="Take the incoming version" onClick={(e) => (e.stopPropagation(), run(() => api('resolve', repo, f.path, 'theirs')))}>
                      Theirs
                    </button>
                  </span>
                }
              />
            ))}
          </section>
        )}
        <div className="lists" ref={listsRef}>
        <section className="flist" style={{ flex: `${ratio} 1 0` }}>
          {listHead('Unstaged', unstaged, vUnstaged, false)}
          <div className="flist-body" tabIndex={0} onKeyDown={(e) => onListKey(e, vUnstaged, false)}>
            {vUnstaged.length ? fileList(vUnstaged, false) : <div className="flist-empty">{!status ? 'Loading…' : unstaged.length ? 'No file matches the filter' : 'No changes'}</div>}
          </div>
        </section>
        <div className="split-handle" onPointerDown={startSplit} onDoubleClick={() => (setRatio(0.7), localStorage.setItem('vice-git:lists-ratio', '0.7'))} title="Drag to resize · double-click to reset" />
        <section className="flist" style={{ flex: `${1 - ratio} 1 0` }}>
          {listHead('Staged', staged, vStaged, true)}
          <div className="flist-body" tabIndex={0} onKeyDown={(e) => onListKey(e, vStaged, true)}>
            {vStaged.length ? fileList(vStaged, true) : <div className="flist-empty">{staged.length ? 'No file matches the filter' : 'Stage files, hunks or lines to commit them'}</div>}
          </div>
        </section>
        </div>
        <div className="commit-box">
          <input
            className="summary"
            placeholder={amend ? 'Amend the last commit' : 'Summary (required)'}
            value={summary}
            maxLength={200}
            onChange={(e) => setSummary(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && commit(false)}
          />
          <textarea className="body" placeholder="Description" value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && commit(false)} />
          <div className="commit-row">
            <label className="check">
              <input type="checkbox" checked={amend} onChange={toggleAmend} /> Amend
            </label>
            <span className={`len ${summary.length > 72 ? 'long' : ''}`}>{summary.length || ''}</span>
            <span className="grow" />
            <button className="btn" disabled={busy || (!staged.length && !amend)} title="Commit, then push" onClick={() => commit(true)}>
              Commit & Push
            </button>
            <button className="btn primary" disabled={busy || (!staged.length && !amend) || (!summary.trim() && !amend)} onClick={() => commit(false)} title="Ctrl+Enter">
              {amend ? 'Amend' : `Commit${branch && branch.head ? ` to ${branch.head}` : ''}`}
            </button>
          </div>
        </div>
      </aside>
      <div className="ch-diff">
        {sel ? (
          <>
            <div className="diff-bar">
              <span className="diff-path">{sel.path}</span>
              <span className={`badge ${sel.staged ? 'staged' : sel.conflict ? 'conflict' : 'unstaged'}`}>{sel.conflict ? 'conflict' : sel.staged ? 'staged' : 'unstaged'}</span>
              {!sel.conflict && pickedIn(!!sel.staged).length > 1 && <span className="muted sel-note">{pickedIn(!!sel.staged).length} files selected</span>}
              <span className="grow" />
              <button className={`seg ${!split ? 'on' : ''}`} onClick={() => (setSplit(false), localStorage.setItem('vice-git:split', '0'))}>
                Unified
              </button>
              <button className={`seg ${split ? 'on' : ''}`} onClick={() => (setSplit(true), localStorage.setItem('vice-git:split', '1'))}>
                Split
              </button>
              <button className="btn sm" onClick={() => api('openFile', repo, sel.path).catch(() => {})}>
                Open
              </button>
            </div>
            <div className="diff-scroll">
              {sel.conflict ? (
                <div className="diff-empty">
                  This file has conflicts. Keep <b>Ours</b> or <b>Theirs</b> on the left, or open it, fix the conflict markers and stage it.
                  <div className="row-gap">
                    <button className="btn" onClick={() => api('openFile', repo, sel.path).catch(() => {})}>
                      Open in editor
                    </button>
                    <button className="btn primary" onClick={() => run(() => api('resolve', repo, sel.path, 'mark'))}>
                      Mark as resolved
                    </button>
                  </div>
                </div>
              ) : (
                <DiffView file={diff} mode={sel.staged ? 'staged' : 'unstaged'} split={split} onHunk={onHunk} onLines={onLines} />
              )}
            </div>
          </>
        ) : (
          <div className="diff-empty big">
            <div className="clean-mark">✓</div>
            <div>Working tree clean</div>
            <div className="muted">{branch && branch.head ? `On ${branch.head}${branch.ahead ? ` · ${branch.ahead} to push` : ''}${branch.behind ? ` · ${branch.behind} to pull` : ''}` : ''}</div>
          </div>
        )}
      </div>
    </div>
  );
}

/** A stash: its files and diffs, with Apply / Pop / Drop. */
export function StashView({ repo, stash, refresh, confirm }) {
  const [files, setFiles] = useState(null);
  const [file, setFile] = useState(null);
  const [diff, setDiff] = useState(null);
  useEffect(() => {
    setFiles(null);
    api('stashFiles', repo, stash.ref)
      .then((f) => {
        setFiles(f);
        setFile(f[0] ? f[0].path : null);
      })
      .catch(() => setFiles([]));
  }, [repo, stash.ref]);
  useEffect(() => {
    if (!file) return setDiff(null);
    api('stashDiff', repo, stash.ref, file).then(setDiff).catch(() => setDiff(null));
  }, [repo, stash.ref, file]);
  const act = async (what) => {
    if (what === 'drop' && !(await confirm({ title: 'Drop this stash?', body: 'Undo can bring it back.', ok: 'Drop', danger: true }))) return;
    try {
      const r = await api(what === 'drop' ? 'stashDrop' : 'stashApply', repo, stash.ref, { pop: what === 'pop' });
      if (r && r.conflicts) toast('Applied with conflicts — resolve them in Local changes.', true);
      else toast(what === 'drop' ? 'Stash dropped.' : 'Stash applied.');
    } catch {
      /* toast */
    }
    refresh(what !== 'apply');
  };
  return (
    <div className="changes">
      <aside className="ch-side">
        <div className="stash-head">
          <div className="stash-title">{stash.subject || stash.ref}</div>
          <div className="muted">{stash.ref}</div>
          <div className="row-gap">
            <button className="btn sm primary" onClick={() => act('pop')}>
              Pop
            </button>
            <button className="btn sm" onClick={() => act('apply')}>
              Apply
            </button>
            <button className="btn sm danger" onClick={() => act('drop')}>
              Drop
            </button>
          </div>
        </div>
        <section className="flist grow-list">
          <div className="flist-body">
            {(files || []).map((f) => (
              <FileRow key={f.path} path={f.path} status={f.status} selected={file === f.path} onClick={() => setFile(f.path)} />
            ))}
          </div>
        </section>
      </aside>
      <div className="ch-diff">
        <div className="diff-bar">
          <span className="diff-path">{file}</span>
        </div>
        <div className="diff-scroll">
          <DiffView file={diff} />
        </div>
      </div>
    </div>
  );
}
