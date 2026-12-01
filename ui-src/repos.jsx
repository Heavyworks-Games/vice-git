import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, toast } from './api.js';

const SOURCE_SHORT = { 'GitHub Desktop': 'GitHub Desktop', 'VS Code': 'VS Code', Cursor: 'Cursor', Windsurf: 'Windsurf', Sourcetree: 'Sourcetree', Fork: 'Fork', GitKraken: 'GitKraken', 'Claude Code': 'Claude', Codex: 'Codex', 'On disk': 'Found on disk' };

/** Repositories found on this computer, loaded once per session (refresh on demand). */
export function useFound(enabled) {
  const [found, setFound] = useState(null);
  const [loading, setLoading] = useState(false);
  const load = (refresh = false) => {
    setLoading(true);
    return api('discover', { refresh })
      .then(setFound)
      .catch(() => setFound([]))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    if (enabled) load(false);
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return { found, loading, reload: () => load(true), drop: (paths) => setFound((f) => (f ? f.filter((r) => !paths.includes(r.path)) : f)) };
}

function Row({ r, current, onClick, onRemove, found }) {
  // the folder it is in, shortened from the left ("…\Unity Projects"); a drive root stays "E:\"
  const dir = r.path.slice(0, Math.max(0, r.path.length - r.name.length)).replace(/[\\/]$/, '') || r.path;
  const folder = dir.length <= 3 ? `${dir}\\` : dir.length > 48 ? `…${dir.slice(-47)}` : dir;
  return (
    <div className={`rp-row ${current ? 'current' : ''}`} onClick={onClick} title={r.path}>
      <span className="rp-mono" style={{ '--h': hue(r.name) }}>
        {(r.name.match(/[A-Za-z0-9]/g) || ['?']).slice(0, 2).join('').toUpperCase()}
      </span>
      <span className="rp-names">
        <span className="rp-name">{r.name}</span>
        <span className="rp-path">{folder}</span>
      </span>
      {found && r.sources && (
        <span className="rp-sources">
          {r.sources.slice(0, 2).map((s) => (
            <span key={s} className={`src ${s === 'On disk' ? 'disk' : ''}`}>
              {SOURCE_SHORT[s] || s}
            </span>
          ))}
        </span>
      )}
      {current && <span className="rp-check">✓</span>}
      {onRemove && (
        <button className="rp-x" title="Remove from the list (the folder is not touched)" onClick={(e) => (e.stopPropagation(), onRemove())}>
          ×
        </button>
      )}
      {found && <span className="rp-add">Add</span>}
    </div>
  );
}

function hue(s) {
  let h = 0;
  for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

/**
 * The repository switcher: your repositories, and the ones found on this computer (one click adds).
 * props: anchor {x,y}, repos, current, onPick(path), onClose, onAdded(), onRemove(path), onFolder, onClone, onInit
 */
export function RepoPicker({ anchor, repos, current, onPick, onClose, onAdded, onRemove, onFolder, onClone, onInit }) {
  const [q, setQ] = useState('');
  const { found, loading, reload, drop } = useFound(true);
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => ref.current && !ref.current.contains(e.target) && onClose();
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  const query = q.trim().toLowerCase();
  const match = (r) => !query || r.name.toLowerCase().includes(query) || r.path.toLowerCase().includes(query);
  const mine = repos.filter(match);
  const others = (found || []).filter(match);
  const addAndOpen = async (r) => {
    const added = await api('addRepos', [r.path]).catch(() => []);
    if (added[0]) {
      drop([r.path]);
      onAdded();
      onPick(added[0].path);
      onClose();
    }
  };
  const addAll = async () => {
    const list = others.map((r) => r.path);
    const added = await api('addRepos', list).catch(() => []);
    drop(list);
    onAdded();
    toast(`Added ${added.length} repositor${added.length === 1 ? 'y' : 'ies'}.`);
  };
  return (
    <div className="repo-picker" ref={ref} style={{ left: anchor.x, top: anchor.y }}>
      <div className="rp-search">
        <input autoFocus placeholder="Find a repository…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (mine[0]) (onPick(mine[0].path), onClose());
            else if (others[0]) addAndOpen(others[0]);
          }
        }} />
      </div>
      <div className="rp-scroll">
        {mine.length > 0 && <div className="rp-head">Your repositories</div>}
        {mine.map((r) => (
          <Row key={r.path} r={r} current={r.path === current} onClick={() => (onPick(r.path), onClose())} onRemove={() => onRemove(r.path)} />
        ))}
        <div className="rp-head">
          <span>On this computer</span>
          {found && <span className="rp-count">{others.length}</span>}
          <span className="grow" />
          {loading ? (
            <span className="spinner" />
          ) : (
            <button className="link-btn" title="Look again" onClick={reload}>
              Rescan
            </button>
          )}
          {others.length > 1 && (
            <button className="link-btn" onClick={addAll}>
              Add all
            </button>
          )}
        </div>
        {found && !others.length && <div className="rp-empty">{query ? 'No match.' : 'Nothing new found. Use Add folder below.'}</div>}
        {others.map((r) => (
          <Row key={r.path} r={r} found onClick={() => addAndOpen(r)} />
        ))}
      </div>
      <div className="rp-foot">
        <button className="btn sm" onClick={() => (onClose(), onFolder())}>
          Add folder…
        </button>
        <button className="btn sm" onClick={() => (onClose(), onClone())}>
          Clone…
        </button>
        <button className="btn sm" onClick={() => (onClose(), onInit())}>
          New…
        </button>
      </div>
    </div>
  );
}

/** First run: the repositories found on this computer, ready to add. */
export function Welcome({ onAdded, onPick, onFolder, onClone, onInit }) {
  const { found, loading } = useFound(true);
  const [picked, setPicked] = useState(null);
  useEffect(() => {
    if (found && picked === null) setPicked(new Set(found.filter((r) => r.sources.some((s) => s !== 'On disk')).map((r) => r.path)));
  }, [found, picked]);
  const add = async () => {
    const list = [...(picked || [])];
    if (!list.length) return;
    const added = await api('addRepos', list).catch(() => []);
    onAdded();
    if (added[0]) onPick(added[0].path);
  };
  return (
    <div className="welcome">
      <h1>Your repositories</h1>
      <p className="muted">Found on this computer — from GitHub Desktop, your editors, your agents' projects and the usual project folders.</p>
      {loading && !found && (
        <div className="welcome-loading">
          <span className="spinner" /> Looking for repositories…
        </div>
      )}
      {found && found.length > 0 && (
        <>
          <div className="welcome-list">
            {found.map((r) => (
              <label key={r.path} className={`wl-row ${picked && picked.has(r.path) ? 'on' : ''}`} title={r.path}>
                <input
                  type="checkbox"
                  checked={!!(picked && picked.has(r.path))}
                  onChange={(e) =>
                    setPicked((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(r.path);
                      else n.delete(r.path);
                      return n;
                    })
                  }
                />
                <span className="wl-name">{r.name}</span>
                <span className="wl-path">{r.path}</span>
                <span className="rp-sources">
                  {r.sources.slice(0, 3).map((s) => (
                    <span key={s} className={`src ${s === 'On disk' ? 'disk' : ''}`}>
                      {SOURCE_SHORT[s] || s}
                    </span>
                  ))}
                </span>
              </label>
            ))}
          </div>
          <div className="row-gap center">
            <button className="btn" onClick={() => setPicked(new Set(found.map((r) => r.path)))}>
              Select all
            </button>
            <button className="btn" onClick={() => setPicked(new Set())}>
              None
            </button>
            <button className="btn primary" disabled={!picked || !picked.size} onClick={add}>
              Add {picked ? picked.size : 0} repositor{picked && picked.size === 1 ? 'y' : 'ies'}
            </button>
          </div>
        </>
      )}
      {found && !found.length && <p className="muted">No repositories found automatically.</p>}
      <div className="row-gap center">
        <button className="btn sm" onClick={onFolder}>
          Add folder…
        </button>
        <button className="btn sm" onClick={onClone}>
          Clone…
        </button>
        <button className="btn sm" onClick={onInit}>
          New repository…
        </button>
      </div>
    </div>
  );
}
