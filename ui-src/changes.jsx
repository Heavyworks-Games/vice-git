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

  // keep a selection that still exists; else pick the first file
  useEffect(() => {
    if (!status) return;
    const exists = sel && (sel.staged ? staged : sel.conflict ? conflicts : unstaged).some((f) => f.path === sel.path);
    if (exists) return;
    const first = conflicts[0] ? { path: conflicts[0].path, conflict: true } : unstaged[0] ? { path: unstaged[0].path, staged: false } : staged[0] ? { path: staged[0].path, staged: true } : null;
    setSel(first);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const stageFile = (f) => run(() => api('stage', repo, [f.path]));
  const unstageFile = (f) => run(() => api('unstage', repo, [f.path]));
  const discardFile = async (f) => {
    if (!(await confirm({ title: `Discard changes in ${f.path.split('/').pop()}?`, body: 'A copy is kept, so Undo can bring them back.', ok: 'Discard', danger: true }))) return;
    run(() => api('discard', repo, [f.path]));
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
  const fileList = (list, isStaged) =>
    list.map((f) => (
      <FileRow
        key={(isStaged ? 's:' : 'u:') + f.path}
        path={f.path}
        orig={f.orig}
        status={statusOf(f, isStaged)}
        selected={sel && !sel.conflict && sel.path === f.path && !!sel.staged === isStaged}
        onClick={() => setSel({ path: f.path, staged: isStaged })}
        onDoubleClick={() => (isStaged ? unstageFile(f) : stageFile(f))}
        onContextMenu={(e) => {
          e.preventDefault();
          setSel({ path: f.path, staged: isStaged });
          onFileMenu(f, isStaged, e);
        }}
        action={
          <span className="row-actions">
            {!isStaged && (
              <button className="ra danger" title="Discard changes" onClick={(e) => (e.stopPropagation(), discardFile(f))}>
                ↺
              </button>
            )}
            <button className="ra" title={isStaged ? 'Unstage' : 'Stage'} onClick={(e) => (e.stopPropagation(), isStaged ? unstageFile(f) : stageFile(f))}>
              {isStaged ? '−' : '+'}
            </button>
          </span>
        }
      />
    ));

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
        {conflicts.length > 0 && (
          <section className="flist">
            <header className="flist-head conflict">
              <span>Conflicts</span>
              <span className="count">{conflicts.length}</span>
            </header>
            {conflicts.map((f) => (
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
          <header className="flist-head">
            <span>Unstaged</span>
            <span className="count">{unstaged.length}</span>
            <span className="grow" />
            {unstaged.length > 0 && (
              <button className="link-btn" onClick={() => run(() => api('stageAll', repo))}>
                Stage all
              </button>
            )}
          </header>
          <div className="flist-body">{unstaged.length ? fileList(unstaged, false) : <div className="flist-empty">{status ? 'No changes' : 'Loading…'}</div>}</div>
        </section>
        <div className="split-handle" onPointerDown={startSplit} onDoubleClick={() => (setRatio(0.7), localStorage.setItem('vice-git:lists-ratio', '0.7'))} title="Drag to resize · double-click to reset" />
        <section className="flist" style={{ flex: `${1 - ratio} 1 0` }}>
          <header className="flist-head">
            <span>Staged</span>
            <span className="count">{staged.length}</span>
            <span className="grow" />
            {staged.length > 0 && (
              <button className="link-btn" onClick={() => run(() => api('unstageAll', repo))}>
                Unstage all
              </button>
            )}
          </header>
          <div className="flist-body">{staged.length ? fileList(staged, true) : <div className="flist-empty">Stage files, hunks or lines to commit them</div>}</div>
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
