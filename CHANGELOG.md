# Changelog

## Unreleased

- *Include/Exclude Changes in Commit* and the two *Split Chunk and …* entries are no longer in the context
  menu of the editor and of the line numbers. The toolbar button of the diff, the checkboxes in the gutter,
  the links in the hover and the commands remain.
- *Navigate Log to Selected Branch Head*, *Show in Git Log* and the other jumps to a commit that is not loaded
  yet find out how far down the commit is and load the log up to it in one request, instead of one page after
  the other. In a large repository that takes seconds where it took most of a minute, and commits further
  down than 15 pages are reached as well.
- *Rollback…* asks for confirmation once, also when the files are in several repositories. From the Explorer
  it reverts all selected files and folders, including the changes of repositories nested in a folder.
- The annotation entries (*Show Diff*, *Copy Revision Number*, *Annotate Revision*, *Annotate Previous
  Revision*, *Show in Git Log*, *Close Annotations*) are also in the context menu of an annotated editor, so
  they open on the annotations themselves and not only on the line numbers.
- A branch comparison in the Git Log (*Compare with…*, *Compare Branches*) has a *Swap Branches* button in
  its toolbar: it shows the commits of the other branch, those the first one lacks.
- The badge of the Commit view in the activity bar counts unversioned files as well as changed ones
  (ignored files are not counted); its tooltip gives both numbers.
- Context menu entries that cannot be used in the current state are disabled. In the Git Log: rewriting
  commits behind a merge commit, *Fixup…* without local changes, merge, rebase, pull and *Undo Commit…* while
  an operation is in progress, *Edit Source* of a file that is not in the working tree. In the *Git* submenu
  of the editor and the Explorer: *Commit File…*, *Rollback…* and *Add* follow the changes of the file or
  folder, *Resolve Conflicts…* needs conflicts, *Unstash Changes…* a stash, *Pull…* and *Fetch* a remote.
  *Annotate* from the Explorer annotates the file the menu was opened on.
- Fixed: in a remote window (dev container, SSH, WSL) the buttons of the merge editor's result were missing.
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
