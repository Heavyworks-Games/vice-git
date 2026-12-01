'use strict';
// Commit graph layout (Fork / GitKraken style lanes) for a list of commits in topological /
// date order (children before parents). For each row it returns the commit's lane and the line
// segments to draw in that row:
//   { col, color, lanesBefore, lanesAfter, segs: [{ from, to, color, kind }] }
// kind 'pass': a lane passing through (top -> bottom), 'in': a lane ending at the commit dot
// (top -> dot), 'out': from the dot to a parent's lane (dot -> bottom).

const PALETTE = 8; // colors are picked in the UI from a theme palette by index

function layout(commits) {
  const lanes = []; // lane index -> { hash, color } (the commit this lane is waiting for)
  let nextColor = 0;
  const rows = [];
  let maxLanes = 0;
  for (const c of commits) {
    const before = lanes.map((l) => (l ? { ...l } : null));
    // lanes waiting for this commit
    const waiting = [];
    lanes.forEach((l, i) => l && l.hash === c.hash && waiting.push(i));
    let col;
    let color;
    if (waiting.length) {
      col = waiting[0];
      color = lanes[col].color;
    } else {
      col = firstFree(lanes);
      color = nextColor++ % PALETTE;
    }
    const segs = [];
    // incoming: lanes that end here
    for (const i of waiting) segs.push({ from: i, to: col, color: before[i].color, kind: 'in' });
    // the other waiting lanes close
    for (const i of waiting) if (i !== col) lanes[i] = null;
    // parents
    const parents = c.parents || [];
    if (!parents.length) {
      lanes[col] = null;
    } else {
      lanes[col] = { hash: parents[0], color };
      for (let p = 1; p < parents.length; p++) {
        const existing = lanes.findIndex((l) => l && l.hash === parents[p]);
        if (existing >= 0) continue; // drawn as an 'out' segment to that lane below
        const slot = firstFree(lanes, col + 1);
        lanes[slot] = { hash: parents[p], color: nextColor++ % PALETTE };
      }
    }
    // passing lanes (not this commit)
    before.forEach((l, i) => {
      if (!l || l.hash === c.hash) return;
      segs.push({ from: i, to: i, color: l.color, kind: 'pass' });
    });
    // out segments: dot -> each parent's lane
    for (const ph of parents) {
      const j = lanes.findIndex((l) => l && l.hash === ph);
      if (j >= 0) segs.push({ from: col, to: j, color: lanes[j].color, kind: 'out' });
    }
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    maxLanes = Math.max(maxLanes, before.length, lanes.length, col + 1);
    rows.push({ col, color, segs, merge: parents.length > 1 });
  }
  return { rows, width: maxLanes };
}

function firstFree(lanes, from = 0) {
  for (let i = from; i < lanes.length; i++) if (!lanes[i]) return i;
  return Math.max(lanes.length, from);
}

module.exports = { layout, PALETTE };
