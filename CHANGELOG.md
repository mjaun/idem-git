# Changelog

## Unreleased

- With several repositories the Git Log shows the commits of all of them together. The *Repository* filter
  selects any number of repositories and can be cleared; the Branches panel has a node per repository.
- The *Branch*, *User* and *Repository* filters of the Git Log take several values: their menus stay open and
  tick each entry that is clicked. *Update Branch Filter in Log* works with several branches selected.
- *Select in Tree…* of the *Paths* filter opens in a window of its own instead of inside the Git Log, and the
  files and folders to filter by are ticked with checkboxes.
- Experimental three-pane merge editor (`ideaGit.merge.editor: threePane`): Yours | Result | Theirs made of
  regular editors, so Vim and other editor extensions keep working while merging.

## 0.1.0

Initial version: Commit tool window with changelists, Git Log with IDEA's commit graph, Branches popup,
Push dialog, interactive rebase, conflict resolution, annotate, stash and shelf.
