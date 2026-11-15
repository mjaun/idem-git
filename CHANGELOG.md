# Changelog

## Unreleased

- *Compare with Local*, *Compare Versions*, *Show Diff with Working Tree*, *Show Files Diff* and *View* of a
  stash list the files that differ in a new **Changes** view of the activity bar instead of opening the diffs
  of all files at once; clicking a file opens its diff, *Get from Revision* takes the files of the revision.
- With several repositories the Git Log shows the commits of all of them together. The *Repository* filter
  selects any number of repositories and can be cleared; the Branches panel has a node per repository.
- The *Branch*, *User* and *Repository* filters of the Git Log take several values: their menus stay open and
  tick each entry that is clicked. *Update Branch Filter in Log* works with several branches selected.
- *Select in Tree…* of the *Paths* filter has checkboxes to tick the files and folders to filter by, and
  takes paths of several repositories at once.
- Experimental three-pane merge editor (`ideaGit.merge.editor: threePane`): Yours | Result | Theirs made of
  regular editors, so Vim and other editor extensions keep working while merging.

## 0.1.0

Initial version: Commit tool window with changelists, Git Log with IDEA's commit graph, Branches popup,
Push dialog, interactive rebase, conflict resolution, annotate, stash and shelf.
