# Git for Vice

A visual git client inside [Vice](https://github.com/Heavyworks-Games/vice), modelled on the good
desktop clients (Fork, Sublime Merge, Tower, GitKraken): you see what changed, pick exactly what goes
into a commit, and follow your branches as a graph. It uses the git installed on your computer, so
everything stays compatible with the command line, your editor and your agents.

## What it does

- **Local changes**: unstaged / staged files; a diff with word-level highlights, unified or split.
  Stage or discard a **whole file, a hunk, or single lines** (click, shift-click or drag over lines).
  Double-click a file to stage / unstage it.
- **Filter and select several files**: type in the filter box (Ctrl+F) to narrow the lists; Ctrl+click,
  Shift+click, Ctrl+A or Shift+arrows select several files, then Stage / Unstage (Space) or Discard
  (Delete) them together. Each list also has *Stage all* / *Discard all* (or *… shown* while filtering).
  Discarding a staged file throws away its staged changes too; new files are deleted; Undo brings it all back.
- **View on GitHub** (Ctrl+Shift+G): the current branch on GitHub / GitLab / Bitbucket; its menu opens the
  repository, pull requests, issues, Actions or a new pull request. Commits, files and branches have it too.
- **Commit**: summary + description, amend (pre-filled), Commit & Push. Ctrl+Enter commits.
- **History**: every branch as a colored lane graph with branch / tag labels; search messages; click a
  commit for its details, files and diff. Right-click: new branch or tag here, check out, cherry-pick,
  revert, reset (soft / mixed / hard), copy SHA.
- **Branches, remotes, tags, stashes** in the sidebar: double-click to switch; right-click to merge,
  rebase, rename, delete, check out a remote branch, delete it on the remote.
- **Fetch / Pull / Push** with ahead / behind counts and live progress; the first push publishes the
  branch; right-click Push for a force push (with lease).
- **Conflicts**: a banner for a merge / rebase / cherry-pick in progress; keep *ours* or *theirs* per
  file, or open it, fix it and mark it resolved; Abort / Continue.
- **Undo** (Ctrl+Z): commit, amend, merge, pull, rebase, reset, cherry-pick, revert, branch create /
  delete / rename, tag create / delete, stash, stash drop, and discarded files or lines (they are
  backed up first). Undo restores the state before the operation.
- **Repositories are found for you**: the ones GitHub Desktop, VS Code / Cursor, Sourcetree, Fork,
  GitKraken, Claude Code and Codex know about, plus a quick look through the usual project folders
  and other drives. Pick them on first start (or *Add all*), or add one from the switcher with a
  click; you can still add any folder, clone, or create a new one. Open a terminal or the folder in
  one click.

A **Git** button in Vice's title bar opens the tab. Drag the line between *Unstaged* and *Staged*
to resize them. Colors come from the Vice theme. Nothing runs in the background when the tab is closed.

## Development

```sh
npm install
npm run build:ui   # bundles ui-src into ui/dist (committed: Vice installs modules without building)
npm test           # backend tests against real temporary repositories
```

Load it unpacked with `VICE_MODULES_DEV_LOAD=<this folder>` or *Load local folder* in the Module
Library.

## License

Copyright © HeavyWorks Games. All rights reserved.
