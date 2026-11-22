# Changelog

## Unreleased

- **Selecting no longer opens**: a click, an arrow key or a right click on a file of the Commit view, of the
  Log's details pane or of the Push dialog only selects it. Double click, Enter and `Ctrl+D` show the diff; on a
  file in conflict they open the merge of that file. *View Options → Preview Diff* (off by default) brings the
  preview on selection back.
- Git Log:
  - **Author and Date are as wide as their content**, the subject gets the rest; the reference labels take a
    third of the cell at most, and the branches and details panes give way first when the panel is narrow.
    Column widths can be dragged at the left edge of a header (double click: back to the content's width).
  - Double click on a commit no longer switches the side bar to the Changes view: it does nothing, as in IDEA
    (the files are in the details pane; `Ctrl+D` shows their diff). In a file history double click and Enter
    open the diff of the file.
  - **Go To Hash/Branch/Tag** and the other navigations keep the filters. A commit they hide is reported
    (*… doesn't match the filters*) with **View and Reset Filters** and **View in New Tab**; a commit the log
    lacks is reported as not found.
  - Deleting a branch whose commits are on no other branch or tag **asks first** (*Delete Anyway*, *View
    Commits*); the tip of every deleted branch is written to the Git console.
- Commit view: the **Delete key does what the *Delete* entry does** (it deletes the files after asking; it used
  to discard the changes of tracked files) and deletes the selected changelist. `Cmd+Alt+Z` works on macOS.
- Keyboard and screen readers: filter chips, log tabs (arrow keys, `Del` closes), the Amend and Push-dialog
  checkboxes and the banner links can be reached and used with the keyboard; trees, the commit list and menus
  carry ARIA roles and states. Shortcut hints are written the macOS way on macOS (`⌘D`).
- Blame: the gutter uses **theme colours** (`ideaGit.blame.color1` … `color5`, `ideaGit.blame.foreground`,
  `ideaGit.blame.lastCommitForeground`) in IDEA's shades, newest commit first, with readable text and the lines of
  the newest commit in bold. The settings are named `ideaGit.blame.*`; values set under `ideaGit.annotate.*`
  still count.
- `Alt+0` / `Alt+9` (`Cmd+0` / `Cmd+9`) are part of the **IDEA keymap** (`ideaGit.ideaKeymap`) now: by default
  they are VS Code's own keys again.
- **Feedback while git works and when it fails**:
  - **Fetch, Pull and Push** (also of a tag, and deleting a remote branch or tag) run as a notification that
    shows what git reports and has **Cancel**, which stops git; the Git Console is written while the command
    runs. In the Push dialog, *Cancel* (and `Escape`) stops a running push or fetch and keeps the dialog.
  - A command that fails while conflicts of a stopped merge, rebase, cherry-pick or revert are unresolved is
    reported with **its own error** (and a *Resolve…* button), not as *… stopped due to conflicts*.
  - **Pull with local changes**: as IDEA's update does, the changes are stashed and come back afterwards — for a
    rebase always, for a merge only when they are in the way. When the pull stops on conflicts they stay
    stashed until *Continue* or *Abort*.
  - Commit view: what a refused Commit complains about (*Specify commit message*, …) has a **line of its own**
    above the buttons that wraps instead of being cut, and stays until it is put right.
  - Git Log: a **disabled menu entry tells why** when the pointer is on it (*The commit is not in the current
    branch*, *Cannot drop during merge*, …). Whether a commit is in the current branch and can be rewritten
    comes from the repository, so *Edit Commit Message…*, *Fixup…*, *Drop* and *Interactively Rebase from
    Here…* also work with a text, user, date or path filter. `F2` on a commit that cannot be reworded says why.
  - Git Log: while commits are loaded anew a stripe runs above the rows, which are dimmed when the filter
    changed; when more commits cannot be loaded, the list ends with *Error loading commits … Retry* instead
    of looking complete.
- **Without a repository** the Commit view and the Git Log show the ways to get one instead of an inactive
  toolbar and commit form, as IDEA's Commit tool window does: **Create Git Repository…** (`git init` in a
  folder you select), **Clone Repository…** (URL, parent directory, directory name), *Open Folder…* without a
  folder, *Repositories…* to register an existing repository. Both are commands too, and the message of a
  command that finds no repository offers them. A repository created or cloned inside the workspace is
  registered; elsewhere opening its folder is offered.
- **Git is not installed** (or `git.path` points nowhere) is told apart from "no repository": a notification
  at startup, the views and the status bar say so, with *Download Git*, *Open Setting* and *Retry*. A changed
  `git.path` is picked up without a reload.
- Command Palette: while there is no repository only the commands that need none are listed. *Pull…* is now
  **Pull from…** (next to the one-step *Pull*), the Stash view's *Refresh* and *Clear* are **Refresh Stashes**
  and **Clear Stashes…**.
- **Local changes around an operation** are handled as IDEA does, and a stash of yours is never popped:
  - Smart Checkout, Drop, Squash, Reword, Fixup and the interactive rebase pop only the stash they made (found by
    its hash). When the operation stops on conflicts, the changes stay stashed, the notification and the banner
    of the Commit view say so, and they come back after *Continue* or *Abort* (also after a window reload).
  - Cherry-Pick and Revert no longer stash unasked: the failure offers **Stash Changes and Retry**. The changes
    come back when the operation succeeds; after one that stopped, **Restore** is offered.
  - Changes that cannot be brought back are reported (*Local changes were not restored …*, with *View Stash*)
    instead of a success message.
  - A checkout that untracked files block says which files, without offering Smart Checkout.
- **Undo** of a Drop, Squash, Reword, Fixup or rebase notification is refused once the branch has moved on.
- **Squash Commits…** asks for confirmation after the message tab is closed; closing the tab alone changes
  nothing. Squash and Edit Commit Message… are refused when the branch moved while the message was edited.
- Commit view:
  - New changes are **not checked by a refresh** any more (IDEA's rule): *Commit…* (`Alt+0`, `Ctrl+K`) checks the
    new changes of the active changelist, or the whole list when nothing is checked.
  - Ticking a file no longer resets the partial selection of the *selected* file.
  - **During a merge, cherry-pick or revert the checkboxes are honoured**: unchecked files and excluded changes
    stay out of the commit and remain staged. Leaving changes out of a merge commit is asked about (*Changes
    Excluded from Merge Commit*).
  - The toolbar **Shelve…** shelves the selected files, else the checked ones (it took the whole active
    changelist), and asks once, naming the number of files.
- Branch menus (Git Log and Branches popup): a remote branch has **Set as Upstream for '*current*'** below the
  two *Pull into …* entries, a local branch has **Unset Upstream** below *Push…*. *Checkout and Rebase onto …*
  and *Checkout and Pull* are removed.
- Repositories are **registered**, as VCS roots are in IntelliJ IDEA. The registered repositories are stored in
  the workspace settings (`ideaGit.registeredRepositories`, paths relative to the first workspace folder where
  possible). The workspace is scanned like IDEA does: when it is opened and when a `.git` folder appears or
  goes; the whole tree below the workspace folders (`ideaGit.repositoryScanMaxDepth` now defaults to `-1`, no
  limit), also inside repositories; the repository around a workspace folder unless it ignores that folder;
  and submodules. Repositories found are registered automatically, except those ignored by the repository
  around them. A registered folder without a repository is reported once.
- New dialog **Repositories…** (Command Palette, the repository item of the status bar, the **…** menu of the
  Git Log, and at the end of *Select Repository…*): the registered and
  the unregistered repositories, **Add…** to register a repository with the folder picker, **Register**,
  **Unregister**, **Rescan**, and **Enable automatic registration** (`ideaGit.autoRegisterRepositories`, stored
  in the workspace settings). With automatic registration off the workspace is scanned only when the dialog
  opens and the result is listed as unregistered; only then can repositories be unregistered.
- The repository item of the status bar is always shown. With one repository or none a click opens
  *Repositories…*; with several it selects a repository as before, and the list ends with *Repositories…*.
- The **…** menu in the title of the Git Log has *Repositories…* and *Show Git Console*.
- Changed: opening a file no longer registers the repository it is in. Use *Repositories… › Add…* for a
  repository outside the workspace.
- The Branches pane of the Git Log hides the *Remote* group while the repository has no remote.
- The Branches popup (status bar branch widget) has a **Fetch** and a **Manage Remotes…** entry below
  *Push…*. *Pull*, *Push…* and *Fetch* tell when they cannot be used (no remote, detached HEAD, unfinished
  operation) and then do nothing.
- The Push, Rebase and Conflicts dialogs behave more like dialogs. A file selected in the Push or the Rebase
  dialog opens its diff beside the dialog instead of on top of it, and the diff closes with the dialog. While a
  push, a fetch or a commit runs, the dialog (the Commit view) shows it and its buttons are disabled, so a
  second click cannot start a second push or commit. The three-pane merge closes when its file is no longer in
  conflict (e.g. after `git merge --abort`), and the Push and Rebase dialogs list the commits again when the
  branch moves while they are open; the rebase dialog keeps the planned actions when commits were only added.
- The **Changes** view opens beside the log in the Git panel instead of in an activity-bar container of its
  own: it no longer replaces the sidebar, and closing it leaves the sidebar where it was instead of switching
  to the Explorer. The comparison is shown next to the title as it is written ("b5f91652 ↔ Local"), no longer
  with a capitalised hash.
- *Pull…*, *Merge…*, *Rebase…*, *Stash Changes…* and *Reset HEAD…* number their prompts ("2/3") and have a
  Back button that returns to the prompt before, with what was chosen there. Incompatible options are asked
  for again instead of ending the command.
- The button of the "Pull method" notification is *Always Merge* / *Always Rebase* instead of *Don't Show
  Again*: it stores the method as the `ideaGit.updateMethod` setting.
- Wording: the Push dialog says "pull first" and the pull summary "Pull successful" (no "project"); *Shelve…*
  asks for the "Name of the shelved changes"; fetching, pulling and pushing without a remote all say "Cannot
  …: no remotes are defined" and offer *Define Remote*; "Are you sure you want to remove changelist".
- Fixed: the warning icon of the Push dialog's "diverged" banner was on a line of its own above the text.

- On startup a notification offers to disable VS Code's built-in Git extension while it is enabled: *Disable*
  sets `git.enabled` to `false` in the user settings, *Don't Ask Again* leaves it on and stops the question.
- A double click on a commit in the Git Log lists its files in the Changes view; in the history of a file it
  opens the diff of that file instead.
- The *Date* filter of the Git Log picks the period in its dropdown: *From* and *To* are date fields with a
  calendar, filled with the period the log shows, instead of two prompts for a typed `YYYY-MM-DD`. An empty
  field leaves that end open. New presets next to *Last 24 hours* and *Last 7 days*: *Today*, *Yesterday*,
  *Last 30 days*, *This month*, *Last month* and *This year*; the one in use has a check mark. The filter shows
  a chosen range as "Jan 2 – 31, 2024" in the format of the locale.
- With several repositories the status bar names the repository left of the branch. A click selects a
  repository that then stays, or *Auto*, which follows the file of the active editor (the default; a manually
  selected repository is marked with a pin and remembered per workspace). The branch item and the Branches
  popup are about that repository: *Branches…* no longer asks for the repository first.
- *Commit File…* in the *Git* submenu of the editor, the editor tab and the Explorer checks only that file in
  the Commit view (a folder: the changed files inside; a selection in the Explorer: all of it) instead of just
  showing the view.
- With several repositories, the entries of the *Git* submenu of the editor, the editor tab and the Explorer act
  on the repository of the file or folder the menu was opened on, whatever the status bar names: *Branches…*
  opens the popup of that repository, and *Resolve Conflicts…* prefers it when several repositories have
  conflicts. This also holds for the left side of a diff, which shows the file at a revision.
- Destructive actions ask first: *Reset Current Branch to Here…* no longer proposes *Hard* after it was used and
  confirms a hard reset that discards uncommitted changes; *Restore from Commit* confirms before it overwrites
  or removes local files and moves the removed ones to the trash; *New Branch…* with the name of an existing
  branch confirms before it overwrites that branch.
- The Commit view and the Git Log no longer have a "…" menu. All their entries remain in the Command Palette.
  *Branches…*, *Stash Changes…* and *Unstash Changes…* are also in the *Git* submenu of the editor and the
  Explorer, pull and push in the menu of a branch in the Log's Branches panel, *Fetch* in the menu of its
  repository and *Remote* nodes.
- *Select in Tree…* of the *Paths* filter opens in an editor tab, like the interactive rebase, instead of a
  dialog inside the Git Log, so the tree has the height of the editor area.
- Fixed: the Command Palette and the "…" menu of the Commit view showed the shortcuts of the IDEA keymap
  (`Ctrl+T` for *Pull*, `Ctrl+Shift+K` for *Push…*, ``Ctrl+Shift+` `` for *Branches…*, those of *Shelve* /
  *Unshelve Silently*) while `ideaGit.ideaKeymap` was off and the keys did something else. They are shown only
  while the keymap is on.
- The commands are listed under **IDEA Git** in the Command Palette (the merge editor's under **IDEA Git
  Merge**) instead of *Git*, so that they can be told apart from those of VS Code's built-in Git extension,
  several of which have the same title (*Pull*, *Fetch*). Command IDs and keyboard shortcuts are unchanged.
- `F2` in the Git Log edits the message of the selected commit, as the hint of *Edit Commit Message…* says.
- The shelve button of the Commit view is now *Shelve…* and asks for the name of the shelf instead of shelving
  silently. *Unshelve Silently* is no longer a toolbar button of the Shelf view; it remains in the Command
  Palette and on its shortcut.
- The Stash and Shelf views no longer have a "…" menu. *Stash Changes…* and *Unstash Changes…* are in the
  *Git* submenu; *Shelve Silently* and, with a single repository, *Clear* remain in the Command Palette.
- Clicking a file of a shelf opens a diff of the version it was shelved from against the shelved version,
  instead of an untitled editor with the patch. The patch is still shown when the base of the shelf is no
  longer in the repository.
- A stash of untracked files (*Include untracked*) lists them in the Stash view and in *View*; a stash of
  untracked files only no longer looks empty. *Stash Changes…* says so when nothing was stashed because the
  only changes are untracked files that were not included, and the link of the empty Stash view is disabled
  without local changes, like the menu entry.
- *Clear* is no longer a toolbar button of the Stash view. With several repositories it is on each repository
  node (inline button and context menu), disabled while that repository has no stash.
- The *Git* submenu of the editor, the editor tab and the Explorer no longer holds *Push…*, *Pull…*, *Fetch*,
  *Merge…*, *Rebase…* and *Manage Remotes…*. Push, pull, merge and rebase are in the menu of a branch in the
  Log's Branches panel, *Fetch* and *Manage Remotes…* in the menu of its repository and *Remote* nodes.
  *Manage Remotes…* and the dialogs with the option
  lists (*Pull…*, *Merge…*, *Rebase…*) remain in the Command Palette.
- The Branches panel of the Log always shows the *Remote* group, also while the repository has no remote
  branches, so that *Manage Remotes…* can add the first remote from there.
- Files below *Merge Conflicts* in the Commit view have no checkbox: a file in conflict cannot be committed.
- The changed files of the Log's details pane have a *Show in Changes View* toolbar button: it lists the files
  of the selected commits in the **Changes** view of the activity bar. Each file opens the diff of its own
  commit, as in the Log. The button is disabled while no files are listed or commits of several repositories
  are selected.
- *Fixup…* in the Log no longer prefills a `fixup!` message. It turns the Commit view into a fixup of the
  selected commit: *Fixup Commit* folds the checked changes into that commit right away (the commit keeps its
  message, the other local changes stay), *Cancel Fixup* returns to committing. When the fixup stops on conflicts and the rebase is aborted, the changes are local
  changes again. *Squash Into…* is removed.
- Menu entries, dialogs and messages use Git's terms instead of the IntelliJ Platform's generic VCS ones:
  *Rollback…* is *Discard Changes…*, *Add to VCS* is *Add*, *Unversioned Files* are *Untracked Files*,
  *Update Project…* is *Pull*, *Update* and *Checkout and Update* of a branch are *Pull*
  and *Checkout and Pull*, *Annotate with Git Blame* is *Blame* (*Close Blame*, *Blame Commit*, *Blame Previous
  Commit*), *Copy Revision Number* is *Copy Commit Hash*, *Checkout Tag or Revision…* and *Checkout Revision*
  are *Checkout Tag or Commit…* and *Checkout Commit*, *Compare with Revision…* is *Compare with Commit…*,
  *Get from Revision* is *Restore from Commit*, *Open Repository Version* is *Open File at Commit*, *Split
  Chunk and …* is *Split Hunk and …*, *Refresh VCS Changes* is *Refresh Changes* and *Undo Commit…* is *Soft
  Reset to Parent Commit*. Command IDs, settings and keyboard shortcuts are unchanged.
- *Pull*, *Show History for Selection* and *Unshelve* of a shelf no longer end in "…":
  they normally run without asking for anything.
- *Include/Exclude Changes in Commit* and the two *Split Hunk and …* entries are no longer in the context
  menu of the editor and of the line numbers. The toolbar button of the diff, the checkboxes in the gutter,
  the links in the hover and the commands remain.
- *Navigate Log to Selected Branch Head*, *Show in Git Log* and the other jumps to a commit that is not loaded
  yet find out how far down the commit is and load the log up to it in one request, instead of one page after
  the other. In a large repository that takes seconds where it took most of a minute, and commits further
  down than 15 pages are reached as well.
- *Discard Changes…* asks for confirmation once, also when the files are in several repositories. From the Explorer
  it reverts all selected files and folders, including the changes of repositories nested in a folder.
- The annotation entries (*Show Diff*, *Copy Commit Hash*, *Blame Commit*, *Blame Previous
  Commit*, *Show in Git Log*, *Close Blame*) are also in the context menu of an annotated editor, so
  they open on the annotations themselves and not only on the line numbers.
- A branch comparison in the Git Log (*Compare with…*, *Compare Branches*) has a *Swap Branches* button in
  its toolbar: it shows the commits of the other branch, those the first one lacks.
- The badge of the Commit view in the activity bar counts untracked files as well as changed ones
  (ignored files are not counted); its tooltip gives both numbers.
- Context menu entries that cannot be used in the current state are disabled. In the Git Log: rewriting
  commits behind a merge commit, *Fixup…* without local changes, merge, rebase, pull and *Soft Reset to Parent Commit* while
  an operation is in progress, *Edit Source* of a file that is not in the working tree. In the *Git* submenu
  of the editor and the Explorer: *Commit File…*, *Discard Changes…* and *Add* follow the changes of the file or
  folder, *Resolve Conflicts…* needs conflicts, *Unstash Changes…* a stash, *Pull…* and *Fetch* a remote.
  *Blame* from the Explorer annotates the file the menu was opened on.
- Fixed: in a remote window (dev container, SSH, WSL) the buttons of the merge editor's result were missing.
- *Compare with Local*, *Compare Versions*, *Show Diff with Working Tree*, *Show Files Diff* and *View* of a
  stash list the files that differ in a new **Changes** view of the activity bar instead of opening the diffs
  of all files at once; clicking a file opens its diff, *Restore from Commit* takes the files of the revision.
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
