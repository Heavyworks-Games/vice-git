import React from 'react';

const STATUS = {
  M: ['M', 'Modified', 'st-m'],
  A: ['A', 'Added', 'st-a'],
  D: ['D', 'Deleted', 'st-d'],
  R: ['R', 'Renamed', 'st-r'],
  C: ['C', 'Copied', 'st-r'],
  T: ['T', 'Type changed', 'st-m'],
  U: ['!', 'Conflict', 'st-u'],
  '?': ['+', 'New (untracked)', 'st-a'],
};

/** A file in a list: status badge, file name, folder (dimmed), optional hover action. */
export function FileRow({ path, status, orig, selected, onClick, onDoubleClick, action, onContextMenu, className = '' }) {
  const [letter, label, cls] = STATUS[status] || [status, status, 'st-m'];
  const i = path.lastIndexOf('/');
  const name = path.slice(i + 1);
  const dir = i > 0 ? path.slice(0, i) : '';
  return (
    <div className={`frow ${selected ? 'sel' : ''} ${className}`} onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu} title={orig ? `${orig} → ${path}` : path}>
      <span className={`st ${cls}`} title={label}>
        {letter}
      </span>
      <span className="fname">{name}</span>
      {dir && (
        <span className="fdir">
          <bdi>{dir}</bdi>
        </span>
      )}
      {action}
    </div>
  );
}

/** The status letter shown for a working-tree entry from `git status`. */
export function statusOf(f, staged) {
  if (f.conflict) return 'U';
  if (f.untracked) return '?';
  return (staged ? f.index : f.work) === '.' ? 'M' : staged ? f.index : f.work;
}
