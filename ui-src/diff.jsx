import React, { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Intra-line highlight: for a removed line and the added line that replaces it, the changed middle
 * part (common prefix / suffix trimmed). Returns [before, changed, after].
 */
function splitChange(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [
    [a.slice(0, p), a.slice(p, a.length - s), a.slice(a.length - s)],
    [b.slice(0, p), b.slice(p, b.length - s), b.slice(b.length - s)],
  ];
}

/** Pairs each run of '-' lines with the '+' run right after it (for word highlights and split view). */
function pairUp(lines) {
  const pairs = new Map(); // index -> parts
  for (let i = 0; i < lines.length; ) {
    if (lines[i].t !== '-') {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].t === '-') j++;
    let k = j;
    while (k < lines.length && lines[k].t === '+') k++;
    const n = Math.min(j - i, k - j);
    for (let q = 0; q < n; q++) {
      const a = lines[i + q];
      const b = lines[j + q];
      // only when the lines are similar enough to be "the same line, edited"
      const [pa, pb] = splitChange(a.s, b.s);
      const kept = pa[0].length + pa[2].length;
      if (kept >= Math.min(a.s.length, b.s.length) * 0.35) {
        pairs.set(i + q, pa);
        pairs.set(j + q, pb);
      }
    }
    i = k;
  }
  return pairs;
}

function Text({ s, parts, t }) {
  if (!parts || !parts[1]) return <span className="code">{s || ' '}</span>;
  return (
    <span className="code">
      {parts[0]}
      <mark className={t === '-' ? 'w-del' : 'w-add'}>{parts[1]}</mark>
      {parts[2]}
    </span>
  );
}

/**
 * A file diff with hunk actions and line selection.
 * props: file (parsed diff), mode: 'unstaged' | 'staged' | 'readonly', onHunk(action, hunkIndex),
 * onLines(action, ["h:i"]), split (bool), title, actions (element)
 */
export function DiffView({ file, mode = 'readonly', onHunk, onLines, split = false, wrap = false }) {
  const [sel, setSel] = useState(() => new Set());
  const anchor = useRef(null);
  const dragging = useRef(false);
  useEffect(() => setSel(new Set()), [file]);
  useEffect(() => {
    const up = () => (dragging.current = false);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);
  const pairsPerHunk = useMemo(() => (file && file.hunks ? file.hunks.map((h) => pairUp(h.lines)) : []), [file]);

  if (!file) return <div className="diff-empty">Select a file to see its changes.</div>;
  if (file.tooLarge) return <div className="diff-empty">This change is too large to show ({Math.round(file.size / 1024)} KB).</div>;
  if (file.binary) return <div className="diff-empty">Binary file — no text diff.</div>;
  if (file.empty || !file.hunks || !file.hunks.length) {
    const modeOnly = (file.header || []).some((h) => /^(old|new) mode/.test(h));
    return <div className="diff-empty">{modeOnly ? 'Only the file mode changed.' : 'No changes to show.'}</div>;
  }
  const editable = mode !== 'readonly';
  const keyOf = (hi, li) => `${hi}:${li}`;
  const canPick = (l) => l.t === '+' || l.t === '-';

  const pick = (hi, li, e) => {
    if (!editable) return;
    const k = keyOf(hi, li);
    setSel((cur) => {
      const next = new Set(e.ctrlKey || e.metaKey ? cur : []);
      if (e.shiftKey && anchor.current && anchor.current.hi === hi) {
        const [a, b] = [anchor.current.li, li].sort((x, y) => x - y);
        for (let i = a; i <= b; i++) if (canPick(file.hunks[hi].lines[i])) next.add(keyOf(hi, i));
      } else if ((e.ctrlKey || e.metaKey) && cur.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
    if (!e.shiftKey) anchor.current = { hi, li };
  };
  const dragOver = (hi, li) => {
    if (!dragging.current || !anchor.current || anchor.current.hi !== hi) return;
    const [a, b] = [anchor.current.li, li].sort((x, y) => x - y);
    const next = new Set();
    for (let i = a; i <= b; i++) if (canPick(file.hunks[hi].lines[i])) next.add(keyOf(hi, i));
    setSel(next);
  };

  const lineRow = (h, hi, l, li, pairs) => {
    if (l.t === '\\') {
      return (
        <div key={li} className="dl note">
          <span className="ln" />
          <span className="ln" />
          <span className="sg" />
          <span className="code">{l.s}</span>
        </div>
      );
    }
    const k = keyOf(hi, li);
    const selected = sel.has(k);
    return (
      <div
        key={li}
        className={`dl ${l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'ctx'} ${selected ? 'sel' : ''} ${editable && canPick(l) ? 'pickable' : ''}`}
        onMouseDown={(e) => {
          if (!editable || !canPick(l) || e.button !== 0) return;
          e.preventDefault();
          dragging.current = !e.shiftKey && !e.ctrlKey;
          pick(hi, li, e);
        }}
        onMouseEnter={() => dragOver(hi, li)}
      >
        <span className="ln">{l.o ?? ''}</span>
        <span className="ln">{l.n ?? ''}</span>
        <span className="sg">{l.t === ' ' ? '' : l.t}</span>
        <Text s={l.s} parts={pairs.get(li)} t={l.t} />
      </div>
    );
  };

  /** Split view rows: context on both sides, removed lines left, added lines right. */
  const splitRows = (h, hi, pairs) => {
    const rows = [];
    const L = h.lines;
    for (let i = 0; i < L.length; ) {
      const l = L[i];
      if (l.t === ' ' || l.t === '\\') {
        rows.push([[l, i], [l, i]]);
        i++;
        continue;
      }
      let j = i;
      while (j < L.length && L[j].t === '-') j++;
      let k = j;
      while (k < L.length && L[k].t === '+') k++;
      const n = Math.max(j - i, k - j);
      for (let q = 0; q < n; q++) rows.push([i + q < j ? [L[i + q], i + q] : null, j + q < k ? [L[j + q], j + q] : null]);
      i = Math.max(k, i + 1);
    }
    const cell = (c, side) => {
      if (!c) return <div className="dc empty" />;
      const [l, li] = c;
      const k = keyOf(hi, li);
      const num = side === 'l' ? l.o : l.n;
      const cls = l.t === '+' ? 'add' : l.t === '-' ? 'del' : l.t === '\\' ? 'note' : 'ctx';
      return (
        <div
          className={`dc ${cls} ${sel.has(k) ? 'sel' : ''} ${editable && canPick(l) ? 'pickable' : ''}`}
          onMouseDown={(e) => {
            if (!editable || !canPick(l) || e.button !== 0) return;
            e.preventDefault();
            dragging.current = !e.shiftKey && !e.ctrlKey;
            pick(hi, li, e);
          }}
          onMouseEnter={() => dragOver(hi, li)}
        >
          <span className="ln">{num ?? ''}</span>
          <Text s={l.s} parts={pairs.get(li)} t={l.t} />
        </div>
      );
    };
    return rows.map((r, ri) => (
      <div key={ri} className="drow">
        {cell(r[0], 'l')}
        {cell(r[1], 'r')}
      </div>
    ));
  };

  const hunkActions = (hi) => {
    if (!editable) return null;
    return mode === 'staged' ? (
      <button className="hb" onClick={() => onHunk('unstage', hi)}>
        Unstage hunk
      </button>
    ) : (
      <>
        <button className="hb danger" onClick={() => onHunk('discard', hi)}>
          Discard
        </button>
        <button className="hb primary" onClick={() => onHunk('stage', hi)}>
          Stage hunk
        </button>
      </>
    );
  };

  return (
    <div className={`diff ${split ? 'split' : 'unified'} ${wrap ? 'wrap' : ''}`}>
      {file.oldPath && file.newPath && file.oldPath !== file.newPath && (
        <div className="rename-note">
          Renamed from <b>{file.oldPath}</b>
        </div>
      )}
      {file.hunks.map((h, hi) => (
        <section key={hi} className="hunk">
          <header className="hunk-head">
            <span className="hunk-range">{h.header.replace(/ @@.*$/, ' @@')}</span>
            {h.section && <span className="hunk-section">{h.section}</span>}
            <span className="grow" />
            {hunkActions(hi)}
          </header>
          <div className="hunk-body">{split ? splitRows(h, hi, pairsPerHunk[hi]) : h.lines.map((l, li) => lineRow(h, hi, l, li, pairsPerHunk[hi]))}</div>
        </section>
      ))}
      {editable && sel.size > 0 && (
        <div className="sel-bar">
          <span>
            {sel.size} line{sel.size === 1 ? '' : 's'} selected
          </span>
          {mode === 'staged' ? (
            <button className="btn primary sm" onClick={() => onLines('unstage', [...sel])}>
              Unstage lines
            </button>
          ) : (
            <>
              <button className="btn danger sm" onClick={() => onLines('discard', [...sel])}>
                Discard lines
              </button>
              <button className="btn primary sm" onClick={() => onLines('stage', [...sel])}>
                Stage lines
              </button>
            </>
          )}
          <button className="btn sm" onClick={() => setSel(new Set())}>
            Clear
          </button>
        </div>
      )}
    </div>
  );
}
