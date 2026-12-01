import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ago, fullDate, toast } from './api.js';
import { DiffView } from './diff.jsx';
import { FileRow } from './files.jsx';

export const ROW_H = 30;
const LANE_W = 16;
const LANE_COLORS = ['var(--lane-0)', 'var(--lane-1)', 'var(--lane-2)', 'var(--lane-3)', 'var(--lane-4)', 'var(--lane-5)', 'var(--lane-6)', 'var(--lane-7)'];
const laneX = (i) => 10 + i * LANE_W;

/** One row of the commit graph: lanes passing through, lines into / out of the commit dot. */
function GraphCell({ row, width, head, merge }) {
  const w = laneX(Math.max(width - 1, row.col)) + 12;
  const mid = ROW_H / 2;
  const cx = laneX(row.col);
  const path = (s) => {
    const x1 = laneX(s.from);
    const x2 = laneX(s.to);
    if (s.kind === 'pass') return `M${x1} 0 L${x2} ${ROW_H}`;
    if (s.kind === 'in') return x1 === x2 ? `M${x1} 0 L${x2} ${mid}` : `M${x1} 0 C${x1} ${mid * 0.9} ${x2} ${mid * 0.4} ${x2} ${mid}`;
    return x1 === x2 ? `M${x1} ${mid} L${x2} ${ROW_H}` : `M${x1} ${mid} C${x1} ${mid + mid * 0.6} ${x2} ${mid + mid * 0.1} ${x2} ${ROW_H}`;
  };
  return (
    <svg className="graph" width={w} height={ROW_H} viewBox={`0 0 ${w} ${ROW_H}`}>
      {row.segs.map((s, i) => (
        <path key={i} d={path(s)} stroke={LANE_COLORS[s.color % LANE_COLORS.length]} strokeWidth="2" fill="none" strokeLinecap="round" />
      ))}
      {merge ? (
        <circle cx={cx} cy={mid} r="4" fill="var(--bg)" stroke={LANE_COLORS[row.color % LANE_COLORS.length]} strokeWidth="2.2" />
      ) : (
        <circle cx={cx} cy={mid} r={head ? 5.5 : 4.5} fill={LANE_COLORS[row.color % LANE_COLORS.length]} stroke={head ? 'var(--text)' : 'none'} strokeWidth={head ? 2 : 0} />
      )}
    </svg>
  );
}

function RefPills({ refs }) {
  if (!refs || !refs.length) return null;
  return (
    <span className="refs">
      {refs.map((r) => (
        <span key={r.kind + r.name} className={`ref ref-${r.kind}`} title={r.kind === 'head' ? `${r.name} (current branch)` : r.name}>
          {r.kind === 'tag' ? '🏷 ' : ''}
          {r.name}
        </span>
      ))}
    </span>
  );
}

/**
 * The history: a virtualized commit list with the lane graph, and the selected commit's details.
 * props: repo, refreshKey, onMenu(commit, event), headSha, branch (filter), onOpenFile
 */
export function History({ repo, refreshKey, onMenu, headSha, branch, ask, site }) {
  const [log, setLog] = useState(null);
  const [limit, setLimit] = useState(400);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(null);
  const [info, setInfo] = useState(null);
  const [file, setFile] = useState(null);
  const [diff, setDiff] = useState(null);
  const [split, setSplit] = useState(false);
  const [scroll, setScroll] = useState(0);
  const [viewH, setViewH] = useState(600);
  const listRef = useRef(null);

  useEffect(() => {
    let live = true;
    api('log', repo, { limit, search, branch: branch || null })
      .then((l) => live && setLog(l))
      .catch(() => live && setLog({ commits: [], rows: [], width: 0 }));
    return () => {
      live = false;
    };
  }, [repo, refreshKey, limit, search, branch]);

  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [log]);

  useEffect(() => {
    if (!selected) return;
    let live = true;
    setInfo(null);
    setFile(null);
    setDiff(null);
    api('commitInfo', repo, selected)
      .then((i) => {
        if (!live) return;
        setInfo(i);
        if (i.files.length) setFile(i.files[0].path);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repo, selected]);

  useEffect(() => {
    if (!selected || !file) return;
    let live = true;
    api('commitDiff', repo, selected, file)
      .then((d) => live && setDiff(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repo, selected, file]);

  const commits = log ? log.commits : [];
  const first = Math.max(0, Math.floor(scroll / ROW_H) - 10);
  const last = Math.min(commits.length, Math.ceil((scroll + viewH) / ROW_H) + 10);
  const graphW = log ? laneX(Math.max(0, log.width - 1)) + 14 : 30;

  const keyNav = (e) => {
    if (!commits.length) return;
    const i = commits.findIndex((c) => c.hash === selected);
    let next = i;
    if (e.key === 'ArrowDown') next = Math.min(commits.length - 1, i + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, i - 1);
    else return;
    e.preventDefault();
    setSelected(commits[next].hash);
    const el = listRef.current;
    const top = next * ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
  };

  const copy = (text) => navigator.clipboard.writeText(text).then(() => toast('Copied.'), () => {});

  return (
    <div className="history">
      <div className="hist-top">
        <div className="hist-toolbar">
          <input className="search" placeholder="Search commit messages…" value={query} onChange={(e) => setQuery(e.target.value)} />
          {branch && <span className="filter-chip">Only {branch}</span>}
          <span className="grow" />
          <span className="muted">{log ? `${commits.length}${log.more ? '+' : ''} commits` : 'Loading…'}</span>
        </div>
        <div className="commit-list" ref={listRef} tabIndex={0} onKeyDown={keyNav} onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
          {log && !commits.length && <div className="diff-empty">{search ? 'No commit matches.' : 'No commits yet.'}</div>}
          <div style={{ height: commits.length * ROW_H, position: 'relative' }}>
            {commits.slice(first, last).map((c, k) => {
              const i = first + k;
              const row = log.rows[i];
              return (
                <div
                  key={c.hash}
                  className={`crow ${selected === c.hash ? 'sel' : ''} ${c.hash === headSha ? 'head' : ''}`}
                  style={{ top: i * ROW_H, height: ROW_H }}
                  onClick={() => setSelected(c.hash)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelected(c.hash);
                    onMenu(c, e);
                  }}
                >
                  <span className="c-graph" style={{ width: graphW }}>
                    <GraphCell row={row} width={log.width} head={c.hash === headSha} merge={c.parents.length > 1} />
                  </span>
                  <span className="c-msg">
                    <RefPills refs={c.refs} />
                    <span className={`c-subject ${c.parents.length > 1 ? 'merge' : ''}`}>{c.subject}</span>
                  </span>
                  <span className="c-author" title={c.email}>
                    <span className="avatar" style={{ '--h': hue(c.email || c.author) }}>
                      {initials(c.author)}
                    </span>
                    {c.author}
                  </span>
                  <span className="c-date" title={fullDate(c.at)}>
                    {ago(c.at)}
                  </span>
                  <span className="c-sha">{c.hash.slice(0, 7)}</span>
                </div>
              );
            })}
          </div>
          {log && log.more && (
            <button className="btn more" onClick={() => setLimit((l) => l + 600)}>
              Load more commits
            </button>
          )}
        </div>
      </div>
      {selected && (
        <div className="commit-detail">
          {!info ? (
            <div className="diff-empty">Loading…</div>
          ) : (
            <>
              <aside className="cd-side">
                <div className="cd-meta">
                  <div className="cd-subject">{info.message.split('\n')[0]}</div>
                  {info.message.includes('\n') && <pre className="cd-body">{info.message.split('\n').slice(1).join('\n').trim()}</pre>}
                  <div className="cd-line">
                    <span className="avatar" style={{ '--h': hue(info.email || info.author) }}>
                      {initials(info.author)}
                    </span>
                    <span>
                      <b>{info.author}</b> · {fullDate(info.at)}
                    </span>
                  </div>
                  <div className="cd-line muted">
                    <button className="sha" title="Copy" onClick={() => copy(info.hash)}>
                      {info.hash.slice(0, 10)}
                    </button>
                    {info.parents.length > 0 && (
                      <span>
                        {' '}
                        ← parent{info.parents.length > 1 ? 's' : ''}{' '}
                        {info.parents.map((p) => (
                          <button key={p} className="sha" onClick={() => setSelected(p)}>
                            {p.slice(0, 7)}
                          </button>
                        ))}
                      </span>
                    )}
                    {site && (
                      <button className="web-link" title={site.commit(info.hash)} onClick={() => api('openUrl', site.commit(info.hash)).catch(() => {})}>
                        View on {site.name} ↗
                      </button>
                    )}
                    {info.stat && (
                      <span className="stat">
                        <span className="plus">+{info.stat.add}</span> <span className="minus">−{info.stat.del}</span>
                      </span>
                    )}
                  </div>
                </div>
                <div className="file-list">
                  {info.files.map((f) => (
                    <FileRow key={f.path} path={f.path} status={f.status} orig={f.orig} selected={file === f.path} onClick={() => setFile(f.path)} />
                  ))}
                </div>
              </aside>
              <div className="cd-diff">
                <div className="diff-bar">
                  <span className="diff-path">{file}</span>
                  <span className="grow" />
                  <button className={`seg ${!split ? 'on' : ''}`} onClick={() => setSplit(false)}>
                    Unified
                  </button>
                  <button className={`seg ${split ? 'on' : ''}`} onClick={() => setSplit(true)}>
                    Split
                  </button>
                </div>
                <div className="diff-scroll">
                  <DiffView file={diff} split={split} />
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function hue(s) {
  let h = 0;
  for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}
export function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
