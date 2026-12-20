# Changelog

## Unreleased

- **Repositories dialog: registering a large repository no longer holds up the dialog.** A repository that is
  registered (*Register*, *Add…*, a scan) is listed at once and read in the background; the dialog shows
  *Loading…* in place of its branch until then. *Enable automatic registration* is ticked or cleared at
  once: switching it on looks for repositories afterwards, switching it off no longer looks for any.
- Git Log: ***Select…* of the Branch filter is a list to tick**, like the one of the User filter: the current
  branch (*HEAD*), the local and remote branches and the tags, with what the filter has ticked. Type to narrow
  the list; Enter without a tick takes the first branch that is left. A hash or a range (`a..b`) is not in the
  list: type it (several separated by commas) and press Enter.
- Git Log: typing a name into *Select…* of the User filter and pressing Enter without ticking anyone takes the
  first user that is left in the list. It cleared the filter.
- ***Restore from Commit Before…*** in the menu of the changed files of a commit, in the Git Log and for the
  files of commits in the Changes view: the selected files become what they were before the commit changed
  them. A file the commit added is moved to the trash, a deleted one comes back, a rename is undone. *Restore
  from Commit…* beside it takes the files as the commit left them.
- Changes view: ***Restore from Commit…* is no longer offered for a comparison of two revisions** (*Compare
  Versions*, two branches), where it took the files of the newer one although the working tree is not part
  of the comparison. It remains for a comparison with the working tree and for the files of commits.
- **Tidier toolbars**: the buttons for the selected files or branches are on the left, the others (*Refresh*,
  *View Options*, *New Branch*, *Fetch*, …) on the right.
  - Branches pane of the Git Log: *Checkout* is new; *Pull*, *Compare with Current*, the favorites and *Navigate
    Log to Selected Branch Head* are in the menu only.
  - *Jump to Source* has a button in the Commit view and above the files of a commit in the Git Log, where it
    replaces *Revert Selected Changes*.
  - The files of a commit can be shown as a list (*View Options*), as in the Commit view and the Changes view.
  - Stash view: *Apply* and *Drop…* are buttons on each stash. *Stash Changes…* and *Unstash Changes…* are no
    longer in its title: they are in the Command Palette, and the Commit view stashes the selected files.
- **Several selected branches or tags in the Branches pane of the Git Log** can be handled together, from the
  menu, the toolbar and with `Delete`:
  - *Delete* deletes them in one step. It asks once, names the branches whose commits would be lost, and the
    notification restores all of them. Remote branches go in one push per remote, tags can be deleted on the
    remote together. The branch that is checked out is left out.
  - *Pull* fast-forwards the local branches with one fetch per remote and names those that have diverged.
  - *Mark as Favorite* marks them all, *Unmark as Favorite* when all of them are marked.
  - *Push to <remote>* pushes several tags in one push.
- The **toolbar of the Branches pane** no longer acts on the first of several selected branches only: *Checkout*
  needs a single one. *HEAD (Current Branch)* selected together with the current branch counts as that one
  branch.
- A **double click on a branch or tag in the Branches pane of the Git Log** (or `Enter`) goes to its commit in
  the log, as *Navigate Log to Selected Branch Head* does, instead of setting the *Branch* filter. The filter
  is set with *Update Branch Filter in Log* of the menu.
- Git Log: the **Repository filter** has *Current* on top, which shows the repository the status bar names
  alone. It stays ticked and the log follows the current repository, until it is unticked or the filter is
  changed or cleared. An icon before the name on the filter button tells that it follows.
- The **HEAD entry of the branches pane** in the Git Log names what is checked out: "HEAD (main)", or
  "HEAD (1a2b3c4d)" with the commit when the HEAD is detached, instead of the fixed "HEAD (Current Branch)".
- The buttons of the notifications after renaming a branch and after a merge are short and no longer name the
  branch: **Rename Remote Branch**, **Rename Local Branch**, **Delete Branch**.
- **Reset Current Branch to Here…** in the menu of a branch or tag, in the Branches pane of the Git Log and in
  the Branches popup: the current branch is moved to that branch or tag, with the same choice of Soft, Mixed,
  Hard or Keep and the same Undo as for a commit of the log.

## 1.0.0

- The extension is published as **`mjaun.idem-git`** (the publisher was `idem-git` before). An installation
  from an earlier `.vsix` is a different extension to VS Code and is not updated: uninstall it and install this
  one. The settings stay.
- The **README shows screenshots** and is arranged by task; the notice on the IntelliJ Platform is reworded.

## 0.7.0

- A **branch comparison in the Git Log shows both directions at once**: the tab "feature ↔ main" lists the
  commits of `feature` that `main` lacks and below them those of `main` that `feature` lacks, each under a
  header with the number of commits that collapses on a click. The filters apply to both lists, and a selection
  stays within one of them. *Swap Branches* is gone.
- **Compare Merge Base with Local** in the menu of a branch or tag and in the Command Palette: the Changes view
  lists what was changed here, committed or not, since the branch and the current one parted. What the branch
  got in the meantime is left out, unlike in *Compare with Local*.
- **Rename… for a remote branch** (`F2`): the branch is renamed on the remote in one push. Local branches that
  track it follow, and renaming the local branch of the same name is offered. It is refused when the name exists
  on the remote or the branch has commits there that were not fetched.
- **Rename… of a local branch** offers to rename its upstream branch of the same name as well.
- **`Ctrl+A` selects the rows of the list that has the focus** (commits, changed files or branches), no longer
  the text of the whole view on top. In a text field, and after a click into the text of the commit details, it
  selects that text.

## 0.6.0

- ***New Branch…* asks in a second step** whether to check out the branch: *Create and Checkout* (Enter) or
  *Create Only*, in place of the toggle button of the name box. The setting `idemGit.newBranch.checkout` is
  removed.
- The **Changes view keeps up to ten comparisons** until they are closed. A selector above the files names the
  one that is shown and lists the others, with *Close Comparison* and *Close All*. The view has a toolbar of its
  own (*Refresh*, *Show Diff*, *Jump to Source*, *Restore the Selected Files from Commit…*, list or tree,
  *Expand All*, *Collapse All*); a click on a file previews its diff, a double click opens it.
- The **Branches popup** always has its *Recent* and *Tags* sections: the settings `idemGit.branches.showRecent`
  and `idemGit.branches.showTags` are removed.
- **Blame** writes the full name of an author by default (`idemGit.blame.names`).
- ***Manage Remotes…*** is also in the **…** menu of the Git Log and, with *Fetch*, in the menu of the empty
  area of the Branches pane.
- **Git Log**:
  - The tab of a branch comparison is titled "feature → main", for the direction it shows.
  - The *User* filter lists the five most recent committers of the current branch below *me*.
  - The *Date* filter picks its range in a calendar in the colours of the theme, with the keyboard too; the
    fields take a typed `YYYY-MM-DD`.
  - The text filter follows what is typed and has a **✕** to clear it. With **Search in Changed Lines Too** the
    text is also looked for in the lines the commits added or removed; in a long history the commits are listed
    as they are found, with the progress at the end of the list.
  - The *Cherry-Pick* toolbar button is gone; the menu of a commit and *Cherry-Pick Commit…* in the Command
    Palette remain.
  - The details pane is hidden and shown with *Hide Details* and *Show Details* in the toolbars, no longer in
    *View Options*.
  - Branches pane: *Pull* of the current branch is named *Pull…* while it asks for the method. *Pull* of a
    branch that is not checked out and is ahead of its upstream or has diverged from it is disabled and says
    why.

## 0.5.0

- The **Command Palette names the operation in progress**: *Abort Merge* and *Commit Merge (Continue)* during a
  merge, *Continue Rebase* and *Abort Rebase* during a rebase, and likewise for a cherry-pick and a revert, in
  place of the two combined commands. A key that is bound to one of those still works.
- The **commands for the file of the editor** say so: *Add File*, *Blame File*, *Show File Diff*, *Show File
  History*, *Compare File with Commit…*, *Compare File with Branch or Tag…*. *Discard Changes…* is split into
  *Discard Changes of File…* and *Discard All Changes…*.
- New in the Command Palette: *Add File to .gitignore*, *Add File to .git/info/exclude*, *Cherry-Pick Commit…*,
  *Revert Commit…*, *Interactively Rebase from Commit…* and *Show Third-Party Notices*.
- Fixed: in the interactive rebase dialog, a Shift selection took the wrong range after a commit was moved past
  the one the selection starts from.

## 0.4.0

- **No keyboard shortcuts in VS Code**: the extension binds no keys any more, and the setting
  `idemGit.ideaKeymap` with its *Idem Git Keymap* commands is gone. All commands can be bound in *Keyboard
  Shortcuts*; a key that was bound to an `idemGit.keymap.*` command has to be bound to the command without
  `keymap.`. The keys inside the views of the extension (`Ctrl+Enter`, `Ctrl+D`, `F4`, …) work as before.
- The **three-pane merge editor is the default**: *Merge…* of a file in conflict opens Yours | Result | Theirs.
  `"idemGit.merge.editor": "builtin"` brings back VS Code's merge editor.
- **Stash in the Commit view takes the selected files**, not the checked ones: *Stash the Selected Files…* in
  the toolbar, *Stash Changes…* in the context menu.
- The **context menus** of the Commit view and of a changed file in the details pane of the Log are grouped by
  what the entries do. *Commit File…* is gone from the menu of the Commit view: the checkbox says the same.
- A **tag** has *Compare with 'current'* in its menu, as a branch does.

## 0.3.0

- **Menu of a commit in the Log**:
  - It is grouped by what the entries do: what changes nothing (copy, patch, compare), what changes the current
    branch, then checkout, new branch and new tag.
  - A commit outside the current branch has *Merge into 'current'*, *Rebase 'current' onto* and *Interactively
    Rebase 'current' onto…* in place of the entries that rewrite and push commits, which were disabled there.
  - New: *Delete Branch 'x'* and *Delete Tag 'x'*, *Checkout ▸ origin/branch* (creates the local branch that
    tracks it) and *Compare with 'branch'*.
  - Removed: the submenus of the branches and tags on the commit (the Branches pane has their menus) and *Soft
    Reset to Parent Commit* (*Reset Current Branch to Here…* with *Soft* does the same).
  - *Push All up to Here…* is disabled, with the reason, when there is nothing to push.
- The **menu of a branch or tag** names the current branch, not the one the menu is of: *Merge into 'current'*,
  *Rebase 'current' onto*, *Interactively Rebase 'current' onto…*, *New Branch…*. A detached HEAD is named
  *HEAD*.
- *Show Diff with Working Tree* is called ***Compare with Local***.
- **The registered repositories are no longer workspace settings**: VS Code keeps them per workspace, and
  nothing is written to `.vscode/settings.json`. The settings `idemGit.registeredRepositories` and
  `idemGit.autoRegisterRepositories` are no longer read and can be deleted; a repository that was registered by
  hand has to be added once more in *Repositories…*.
- ***Repositories…***: *Move Up* and *Move Down* (`Alt+Up`, `Alt+Down`) set the order the repositories are
  listed in everywhere, and the *Color* column picks the colour of a repository in the Log.
- **Partial commits**: *Include/Exclude Changes in Commit* is in the menu of the line numbers of the diff and
  acts on the change of that line. The checkboxes follow the editor as it is typed in, before the file is saved.
- *Delete…* in the Commit view is fast with many files.

## 0.2.0

### Changed and removed

- **Changelists are gone**: the Commit view, now named *Local Changes*, lists all changes under one *Changes*
  node, and the checkboxes alone say what a commit takes.
- **The Shelf is gone**: changes are set aside with the Stash. Changes that are still shelved stay in
  `.git/idem-git/shelf/*.patch` and come back with *Apply Patch…*.
- **Git's terms** instead of the IntelliJ Platform's: *Discard Changes…* (Rollback), *Add* (Add to VCS), *Pull*
  (Update Project), *Blame* (Annotate), *Copy Commit Hash*, *Checkout Commit*, *Compare with Commit…*, *Restore
  from Commit*, *Open File at Commit*, *upstream branch*.
- The commands are listed under **Idem Git** in the Command Palette, apart from those of the built-in Git
  extension. Without a repository only the commands that need none are listed.
- The **Git submenu** of the editor, the tab and the Explorer has only what is about the file, and is shown only
  on files and folders under version control. The blame actions are in a *Blame* submenu. The **…** menus of the
  views are gone.
- **A click on a file follows *Workbench › List: Open Mode***: by default it previews the diff. Double click,
  Enter and `Ctrl+D` open it; arrow keys and a right click only select.
- The IDEA shortcuts apply, and are shown, only while `idemGit.ideaKeymap` is on.

### Repositories and setup

- **Repositories are registered**, as VCS roots are in IDEA. The workspace is scanned when it is opened and when
  a `.git` folder appears, at any depth (`idemGit.repositoryScanMaxDepth`), including submodules. The new
  ***Repositories…*** window has *Add…*, *Register*, *Unregister*, *Rescan* and *Enable automatic registration*.
- **Several repositories**: the status bar names the repository, which is selected by hand or follows the active
  editor (*Auto*). The Git Log shows the commits of all repositories, with a *Repository* filter and a node per
  repository in the Branches pane. The *Git* submenu acts on the repository of its file.
- **Without a repository** the views offer *Create Git Repository…* and *Clone Repository…*. A missing Git is
  told apart, with *Download Git*, *Open Setting* and *Retry*.
- **Without the built-in Git extension**, which a notification at startup offers to disable, Idem Git marks the
  changed files in the Explorer, on tabs and in the breadcrumbs, marks the changed lines in the gutter (with
  *Revert Change*), and adds *Apply* to VS Code's merge editor.
- ***Manage Remotes…*** opens the **Git Remotes** window: the remotes with their URLs, *Add…*, *Edit…* and
  *Remove*.
- New settings: `idemGit.autoFetch` and `idemGit.autoFetchInterval`. The settings are in sections, with every
  choice explained.

### Commit view

- A refresh no longer checks new changes; *Commit…* does. The checked files and the partial commits survive a
  reload, and a block that is left out stays out when it is edited.
- The checkboxes are honoured during a merge, cherry-pick or revert, after a question.
- *Commit* and *Fixup Commit* save the unsaved editors first. *Commit* warns on a detached HEAD, and what a
  refused commit complains about stays in a line above the buttons.
- *Amend* loads the message of the commit it rewrites and names that commit.
- ***Fixup…*** in the Log turns the Commit view into a fixup of the selected commit: *Fixup Commit* folds the
  checked changes into it. *Squash Into…* is removed.
- *Discard* and the Delete key act on the selected files and ask once, listing them. Deleted and discarded added
  files go to the trash.
- **Stash**: *Stash the Checked Files…* in the toolbar; *Stash Changes…* and *Unstash Changes…* in the title of
  the Stash view. A stash lists its untracked files, and its files have the letter and colour of what the stash
  holds.
- ***Add to .gitignore***, also in the *Git* submenu, takes folders, and files that are in the repository (*Stop
  Tracking*).
- **Status letters** (`M`, `A`, `D`, `R`, `C`, `U`, `!`) in all lists of changes, in IDEA's shades: theme
  colours `idemGit.modifiedFileForeground`, `addedFileForeground`, `renamedFileForeground`,
  `untrackedFileForeground`.
- *Commit File…* checks only that file. The badge in the activity bar counts unversioned files too.

### Git Log

- **Columns**: *Author* and *Date* are as wide as their content, and the widths can be dragged.
- **Filters**: *Branch*, *User* and *Repository* take several values. *Date* has more presets and a range.
  *Select in Tree…* of *Paths* opens in an editor tab, with checkboxes. Filters, tabs and the layout survive a
  reload.
- **Navigation**: *Go To Hash/Branch/Tag* keeps the filters and reports a commit they hide. A jump to a commit
  that is not loaded yet loads the log up to it in one request. *Go to Parent / Child Commit* asks which one
  when there are several.
- **Menus**: an entry that cannot be used is disabled and tells why. A menu that is higher than the panel
  scrolls. New: *Interactively Rebase 'current' onto…*, *Merge Selected Commit into 'current'*, *Swap Branches*
  in a comparison, *Show in Changes View*; `F2` edits the message of a commit.
- **Several selected commits** show the files of all of them. A double click on a commit does nothing; in a file
  history it opens the diff.
- **Branches pane**: the upstream branch is shown after the name of a local branch; the search expands what it
  found; *Set as Upstream for 'current'* and *Unset Upstream* are new, *Checkout and Rebase onto…* and *Checkout
  and Pull* removed.
- The **history of a file** is that of the current branch; the *Branch* filter shows other branches. History
  tabs belong to their file, not to its name.
- A stripe runs while commits are loaded, and a failure ends the list with *Retry*.
- A new **Changes view** lists the files of *Compare with Local*, *Compare Versions* and *View* of a stash,
  instead of opening all their diffs.

### Git operations

- **Fetch, Pull and Push** run as a notification with Git's progress and *Cancel*, which stops Git and its
  helpers.
- **Pull** asks for the method with *Always Merge* and *Always Rebase*, and is named *Pull* once the method is
  stored. Local changes in the way of a pull, merge or rebase are stashed and brought back.
- **Local changes around an operation**: only the stash the operation made is popped. When it stops on conflicts
  the changes stay stashed until *Continue* or *Abort*. Cherry-Pick and Revert offer *Stash Changes and Retry*.
- **Failures in plain words**, with the thing to do as a button (*Manage Remotes…*, *Pull…*, *Stash Changes…*).
  Conflicts are announced by the Conflicts window that opens.
- **Destructive actions ask first and can be taken back**: deleting a branch with commits of its own or a tag
  (*Restore*), a hard reset (*Undo*), *Restore from Commit*, *New Branch…* over an existing branch, *Skip
  Commit*, *Squash Commits…*. The old tip is written to the Git console, and *Undo* is refused once the branch
  has moved on.
- *Commit Merge* and *Continue* commit what belongs to the operation; other local changes stay uncommitted.
- *Edit Commit Message…* and *Squash Commits…* in the editor tab keep lines that start with `#`, and closing the
  tab untouched changes nothing.
- *Pull…*, *Merge…*, *Rebase…*, *Stash Changes…* and *Reset HEAD…* number their prompts and have a Back button.
- *Rebase…* takes any revision as the upstream, and with `--interactive` opens the dialog before anything is
  rebased.
- *New Branch…* and *Rename…* check the name while it is typed.
- The **Branches popup** starts with *Fetch* and has *Manage Remotes…*; its entries tell when they cannot be
  used.
- The **Push, Rebase and Conflicts windows** open a diff beside themselves, disable their buttons while Git
  runs, and follow the branch when it moves.

### Merge editor and blame

- **Three-pane merge editor** (experimental, `"idemGit.merge.editor": "threePane"`): Yours | Result | Theirs
  made of regular editors, so Vim and other editor extensions keep working. The words that differ are
  highlighted, a handled change stays as an outline, the actions are in the hover too, and the panes scroll
  together. Closing an unfinished merge asks whether to apply or to cancel.
- **Blame** uses theme colours (`idemGit.blame.color1` … `color5`), newest commit first. Its settings are named
  `idemGit.blame.*`; `idemGit.annotate.*` still counts. Its actions are also in the context menu of the editor.
- Tabs of a file at a commit are named after the commit (`4fc2dbee · app.js`), and such files are read with the
  encoding of the file itself.
- **Keyboard and screen readers**: filter chips, tabs, checkboxes and links are reached with the keyboard;
  lists, trees and menus carry ARIA roles.

### Fixed

- The Git Log could show only its first rows after another panel had been in front.
- Cherry-picking a commit whose changes are in the branch already left the repository in *Cherry-picking*; such
  a commit is skipped.
- *Revert Selected Changes* and *Cherry-Pick Selected Changes* failed as soon as the file had a local change.
- *Stash* of the Commit view also stashed what was staged of other files.
- A failed commit left unversioned files added and unchecked, and lines left out of a partial commit were taken
  by the next one.
- The message of a merge stayed in the Commit view for the next commit.
- Pull by rebase counted the own rebased commits as incoming.
- A force push that the server refuses, and *Push All up to Here…* on a pushed commit, came back to the same
  question for ever.
- Buttons of notifications that have outlived their operation acted on whatever was in progress by then.
- *New Tag…* hung when `tag.gpgSign` is set.
- *Edit Commit Message…* failed on an empty commit.
- A remote whose URL contains a space was missing from the remotes list.
- The `Alt` shortcuts of the interactive rebase window also opened the menus of VS Code.
- In a narrow panel or side bar, buttons were drawn over each other or cut off.
- In a remote window (dev container, SSH, WSL) the buttons of the merge editor's result were missing.

## 0.1.0

Initial version: Commit tool window with changelists, Git Log with IDEA's commit graph, Branches popup, Push
dialog, interactive rebase, conflict resolution, annotate, stash and shelf.
