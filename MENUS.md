# Menu reference

Every menu entry of the extension, and when it is hidden or disabled.

- **Hidden** means the entry is not in the menu at all.
- **Disabled** means the entry is shown greyed out.
- "Idle" means no rebase, merge, cherry-pick or revert is in progress in the repository.
- With several repositories open, the conditions of VS Code's own menus (sections 1–4) hold when they are true for *at least one* repository. The entries of the Git submenu (section 1) act on the repository of the file or folder the menu was opened on; *Resolve Conflicts…* takes a repository that has conflicts when that one has none. Elsewhere, and from the Command Palette on a file outside every repository, the command asks which repository is meant. *Branches…* never asks: without such a file it opens for the repository named in the status bar.

Sources: `package.json` (`contributes.menus`, `enablement`), `src/menuContext.ts`, `webview/log/menuState.ts`, `webview/log/main.ts`, `webview/commit/main.ts`, `webview/rebase/main.ts`, `webview/push/main.ts`, `src/actions/branches.ts`.

## Contents

1. [Git submenu (editor, editor tab, Explorer)](#1-git-submenu-editor-editor-tab-explorer)
2. [Blame entries (editor and line-number context menus)](#2-blame-entries-editor-and-line-number-context-menus)
3. [View title bars and tree views](#3-view-title-bars-and-tree-views)
4. [Editor title bar](#4-editor-title-bar)
5. [Commit view](#5-commit-view)
6. [Git Log](#6-git-log)
7. [Dialogs](#7-dialogs)
8. [Branches popup](#8-branches-popup)
9. [Command Palette](#9-command-palette)

## 1. Git submenu (editor, editor tab, Explorer)

The **Git** submenu appears in the editor context menu, the editor tab context menu and the Explorer context menu. The whole submenu is **hidden** when the workspace has no Git repository, on anything that is not a file or folder of the disk or a revision of one (an untitled editor, the settings, an output channel), and on a file or folder that is not under version control: one that Git ignores (`.gitignore`, the exclude files; the `.git` directory too) or that is in none of the repositories. A folder with a repository somewhere inside keeps the submenu. ²

"The file" is the file or folder the menu was opened on.

| Entry | Hidden when | Disabled when |
|---|---|---|
| Commit File… | – | The file has no changes (a folder: no changed files inside) ¹ |
| Add | – | The file is neither untracked nor has changes that are not staged (a folder: no such files inside) ¹ |
| Add to .gitignore ▸ .gitignore / .git/info/exclude | – | – (a file Git knows is taken out of the repository after a confirmation and stays on disk; where there is nothing to ignore, the entry says so) |
| Blame | Blame is shown in the active editor (Close Blame takes its place) | Opened on a folder in the Explorer; the file is untracked ¹ |
| Close Blame | Blame is not shown in the active editor | – |
| Show Diff | – | Opened on a folder in the Explorer |
| Compare with Commit… | – | Opened on a folder in the Explorer; the file is untracked ¹ |
| Compare with Branch or Tag… | – | Opened on a folder in the Explorer; the file is untracked ¹ |
| Show History | – | The file is untracked ¹ |
| Show History for Selection | The file is not the one of the active editor, or that editor has no selection | The file is untracked ¹ |
| Discard Changes… | – | The file has no tracked changes (a folder: none inside) ¹ |
| Resolve Conflicts… | – | No repository has conflicts |
| Branches… | – | – |
| New Branch… | – | – |
| New Tag… | – | – |
| Reset HEAD… | – | – |

¹ With more than 5000 changed paths (files plus their folders) the per-file lists are not handed to VS Code, and these entries stay enabled regardless of the file.

² VS Code's menus can only look a path up in a list, so the extension lists the files that are not under version control among those VS Code has shown (Explorer, tabs, editors): the 5000 shown last. On an older one the submenu appears, and its entries say that the file is not under version control.

## 2. Blame entries (editor and line-number context menus)

### Editor context menu: the *Blame* submenu (below the Git submenu)

The submenu is **hidden** unless blame is shown in the active editor. Its entries are never disabled here: the editor's context menu does not know the line it was opened on, so the commands resolve the caret line when they run.

| Entry | Hidden when | Disabled when |
|---|---|---|
| Close Blame | – | – |
| Show Diff | – | – |
| Copy Commit Hash | – | – |
| Blame Commit | – | – |
| Blame Previous Commit | – | – |
| Show in Git Log | – | – |

### Line-number (gutter) context menu

| Entry | Hidden when | Disabled when |
|---|---|---|
| Blame | No repository; blame is already shown; the file is ignored by Git or in no repository | The file is untracked |
| Close Blame | Blame is not shown | – |
| Show Diff | Blame is not shown | The line is not committed yet |
| Copy Commit Hash | Blame is not shown | The line is not committed yet |
| Blame Commit | Blame is not shown | The line is not committed yet |
| Blame Previous Commit | Blame is not shown | The line is not committed yet, or its commit has no earlier revision of the file |
| Show in Git Log | Blame is not shown | The line is not committed yet |

### View of a change (opened from a change marker in the gutter)

The button is in the title of the view VS Code opens on a change (*Show Next Change*, a click on a marker),
beside its own. The markers and the view are there while the built-in Git extension is off.

| Entry | Hidden when | Disabled when |
|---|---|---|
| Include/Exclude Changes in Commit | The markers are not IDEA Git's | – (an unsaved file: asks to save it) |

## 3. View title bars and tree views

### Git Log view

| Where | Entry | Hidden when | Disabled when |
|---|---|---|---|
| **…** menu of the title bar | Repositories… | – | – |
| **…** menu of the title bar | Show Git Console | – | – |

### Stash view

| Where | Entry | Hidden when | Disabled when |
|---|---|---|---|
| Toolbar | Stash Changes… | No repository | There are no changes |
| Toolbar | Unstash Changes… | No repository | No repository has a stash |
| Toolbar | Refresh Stashes | – | – |
| Repository node (several repositories): inline button and context menu | Clear Stashes… | – | The repository has no stash |
| Context menu | Pop | Not opened on a stash entry (e.g. on a file inside it) | – |
| Context menu | Apply | Not opened on a stash entry | – |
| Context menu | Drop… | Not opened on a stash entry | – |

### Shelf view

| Where | Entry | Hidden when | Disabled when |
|---|---|---|---|
| Toolbar | Shelve Changes… (the files checked in the Commit view) | No repository | There are no tracked changes |
| Toolbar | Unshelve Changes… (asks which) | No repository | Nothing is shelved |
| Context menu | Unshelve | Not opened on a shelf entry (e.g. on a file inside it) | – |
| Context menu | Unshelve and Remove | Not opened on a shelf entry | – |
| Context menu | Rename… | Not opened on a shelf entry | – |
| Context menu | Delete… | Not opened on a shelf entry | – |

### Changes view

The view itself only exists while a comparison is open; it has its own container in the activity bar.

| Where | Entry | Hidden when | Disabled when |
|---|---|---|---|
| Toolbar | Group by Directory | Files are already grouped by directory | – |
| Toolbar | View as List | Files are shown as a flat list | – |
| Toolbar | Refresh | – | – |
| Toolbar | Close | – | – |
| Inline button on a row | Jump to Source | The row is a directory | The file does not exist in the working tree |
| Context menu | Show Diff | Opened on a directory | – |
| Context menu | Jump to Source | Opened on a directory | The file does not exist in the working tree |
| Context menu | Restore from Commit… | – | – |

## 4. Editor title bar

| Entry | Hidden when | Disabled when |
|---|---|---|
| Include/Exclude Changes in Commit | Not a diff editor, or the file in the editor has no local changes to include | – |
| Previous Change | Not a pane of the three-pane merge editor | – |
| Next Change | Not a pane of the three-pane merge editor | – |
| Apply Non-Conflicting Changes from Yours (Left) | Not the left (Yours) pane | – |
| Apply All Non-Conflicting Changes | Not a pane of the three-pane merge editor | – |
| Apply Non-Conflicting Changes from Theirs (Right) | Not the right (Theirs) pane | – |
| Apply (Save and Mark as Resolved) | Not a pane of the three-pane merge editor | – |
| Cancel Merge of This File | Not a pane of the three-pane merge editor | – |

## 5. Commit view

"Files" are the selected files, including those below a selected folder, changelist or repository node. "Tracked" excludes untracked and conflicted files. The changelist entries act on the changelist of the selection: the selected changelist node, or the changelist of the first selected file.

### Context menu of the changes tree

| Entry | Hidden when | Disabled when |
|---|---|---|
| Merge… | No conflicted file is selected | – |
| Accept Theirs | No conflicted file is selected | – |
| Accept Yours | No conflicted file is selected | – |
| Commit File… / Commit Files… | – | No tracked or untracked file is selected |
| Discard Changes… | – | No tracked file is selected |
| Move to Another Changelist… | – | No tracked file is selected |
| Show Diff | – | No file is selected |
| Jump to Source | – | No file is selected, or all selected files are deleted |
| Copy Path | – | No file is selected |
| Delete… (`Del`); on a changelist: Delete N Files from Disk… | – | No file is selected, or one of them is a deleted file |
| Add | – | No selected file is untracked or has changes that are not staged |
| Add to .gitignore ▸ .gitignore / .git/info/exclude | – | Only conflicted or deleted files are selected (the submenu does not open). A file Git knows is taken out of the repository after a confirmation and stays on disk |
| New Changelist… | – | – |
| Delete Changelist | – | The selection belongs to no changelist, or it is the only changelist |
| Set Active Changelist | – | The selection belongs to no changelist, or its changelist is already active |
| Edit Changelist… | – | The selection belongs to no changelist |
| Create Patch from Local Changes… | – | No file is selected |
| Shelve Changes… | – | No tracked or untracked file is selected |
| Refresh | – | – |
| Reveal in Explorer | – | Not exactly one file is selected; the file is deleted |
| Show History | – | Not exactly one file is selected; the file is untracked or newly added |

### Changelists dropdown (toolbar)

| Entry | Hidden when | Disabled when |
|---|---|---|
| New Changelist… | – | – |
| Edit Changelist… | – | The selection belongs to no changelist |
| Delete Changelist | – | The selection belongs to no changelist, or it is the only changelist |
| Set Active Changelist | – | The selection belongs to no changelist, or its changelist is already active |
| Move to Another Changelist… | – | No file is selected |

### View Options dropdown (toolbar)

| Entry | Hidden when | Disabled when |
|---|---|---|
| Group By | – | Always (section heading) |
| Directory (check mark) | – | – |
| Repository (check mark) | – | – |

### Commit Message History dropdown

The button is hidden while a fixup is being prepared.

| Entry | Hidden when | Disabled when |
|---|---|---|
| *One entry per earlier commit message* | There is no history | – |
| No commit message history | There is history | Always (placeholder) |

### Commit Options dropdown (gear)

The button is hidden while a fixup is being prepared.

| Entry | Hidden when | Disabled when |
|---|---|---|
| Git | – | Always (section heading) |
| Author… (check mark) | – | – |
| Sign-off commit (check mark) | – | – |
| Commit Checks | – | Always (section heading) |
| Run Git hooks (check mark) | – | – |

## 6. Git Log

### Context menu of a commit

No menu opens without a selected commit. When the selection spans **several repositories**, the menu holds only *Copy Commit Hash*.

"Rewritable" means the commit lies on HEAD's line of history before its first merge commit.

Entries for a single commit stay in the menu, disabled, when several commits are selected. Only the entries that exist for several commits (*Compare Versions*, *Squash Commits…*), *Checkout*, which names the commit, and those that depend on the branches and tags of the commit are hidden.

| Entry | Hidden when | Disabled when |
|---|---|---|
| Copy Commit Hash | – | – |
| Create Patch… | – | – |
| Cherry-Pick | – | A merge, cherry-pick or revert is in progress (allowed while a rebase is stopped); a merge commit is selected |
| Checkout ▸ *branch* | Several commits selected; no local branch other than the current one points at the commit | – |
| Checkout ▸ Commit '*hash*' | Several commits selected; no other local branch points at the commit (the entry below is shown instead) | HEAD is detached at this commit |
| Checkout Commit '*hash*' | Several commits selected; another local branch points at the commit (the submenu above is shown instead) | HEAD is detached at this commit |
| Compare Versions | Not exactly two commits selected | – |
| Compare with Local | – | Several commits selected |
| Reset Current Branch to Here… | – | Several commits selected |
| Revert Commit / Revert Commits | – | A merge, cherry-pick or revert is in progress; the selection contains a merge commit |
| Soft Reset to Parent Commit | – | Several commits selected; not the HEAD commit; it is a merge or root commit; not idle |
| Edit Commit Message… | – | Several commits selected; not idle; the commit is neither rewritable nor the HEAD commit |
| Fixup… | – | Several commits selected; not rewritable; not idle; there are no local changes |
| Drop Commit / Drop Commits | – | Not rewritable; not idle |
| Squash Commits… | Fewer than two commits selected | Not rewritable; not idle |
| Interactively Rebase from Here… | – | Several commits selected; not rewritable; not idle |
| Push All up to Here… | – | Several commits selected; the commit is not reachable from HEAD; the HEAD is detached; the repository has no remote |
| Branch '*name*' ▸ *[branch menu](#branch-and-tag-menu)* | Several commits selected; no branch other than the current one points at the commit; more than two do (see next row) | – |
| Branches ▸ *name* ▸ *[branch menu](#branch-and-tag-menu)* | Several commits selected; two or fewer other branches point at the commit | – |
| Rebase '*current*' onto Selected Commit | Several commits selected; a branch other than the current one points at the commit; the commit is reachable from HEAD | HEAD is detached; not idle |
| Merge Selected Commit into '*current*' | Several commits selected; a branch other than the current one points at the commit; the commit is reachable from HEAD | Not idle |
| Tag '*name*' ▸ *[tag menu](#branch-and-tag-menu)* | Several commits selected; not exactly one tag on the commit | – |
| Tags ▸ *name* ▸ *[tag menu](#branch-and-tag-menu)* | Several commits selected; fewer than two tags on the commit | – |
| New Branch… | – | Several commits selected |
| New Tag… | – | Several commits selected |
| Go to Child Commit | – | Several commits selected; no child commit among the loaded rows |
| Go to Parent Commit | – | Several commits selected; no parent commit among the loaded rows |

### Branch and tag menu

Used as the context menu of a branch or tag in the Branches pane and as the *Branch 'x'* / *Tag 'x'* submenus of the commit menu. '*x*' is the branch or tag, '*current*' the checked-out branch (shown as "current branch" when HEAD is detached).

**Branches**

| Entry | Hidden when | Disabled when |
|---|---|---|
| Checkout | It is the current branch | – |
| New Branch from '*x*'… | – | – |
| Compare with '*current*' | It is the current branch | – |
| Show Diff with Working Tree | – | – |
| Rebase '*current*' onto '*x*' | It is the current branch | HEAD is detached; not idle |
| Merge '*x*' into '*current*' | It is the current branch | Not idle |
| Pull | It is a remote branch | The repository has no remote; it tracks no (existing) upstream branch; it is the current branch and the repository is not idle |
| Push… | It is a remote branch | – |
| Unset Upstream | It is a remote branch | No upstream branch is configured for it |
| Pull into '*current*' Using Rebase | It is a local branch | HEAD is detached; not idle |
| Pull into '*current*' Using Merge | It is a local branch | HEAD is detached; not idle |
| Set as Upstream for '*current*' | It is a local branch | HEAD is detached; it already is the upstream of the current branch |
| Rename… | It is a remote branch | – |
| Delete | It is the current branch | – |

**Tags**

| Entry | Hidden when | Disabled when |
|---|---|---|
| Checkout | – | HEAD is detached at the tag's commit |
| Show Diff with Working Tree | – | – |
| Merge '*x*' into '*current*' | – | Not idle |
| Push to *remote* (one per remote) | The repository has no remote | – |
| Delete | – | – |

### Context menu of the Branches pane

What the menu holds depends on the selection. The *HEAD (Current Branch)* node counts as the current branch. The *Remote* group is shown when the repository has a remote, also while it has no remote branches.

| Selection | Entry | Hidden when | Disabled when |
|---|---|---|---|
| One branch or tag | *All entries of the [branch and tag menu](#branch-and-tag-menu)* | See there | See there |
| One branch or tag | Mark as Favorite / Unmark as Favorite | It is a tag | – |
| One branch or tag | Update Branch Filter in Log | – | – |
| One branch or tag | Navigate Log to Selected Branch Head | – | – |
| Two branches/tags of one repository | Compare Branches | – | – |
| Two branches/tags of one repository | Show Files Diff | – | – |
| Two branches/tags of one repository | Update Branch Filter in Log | – | – |
| More than two, or two of different repositories | Update Branch Filter in Log | – | – |
| A repository node or the *Remote* group | Fetch | – | The repository has no remote |
| A repository node or the *Remote* group | Manage Remotes… | – | – |
| Anything else (folders, *Local*, *Tags*, a remote's name, HEAD while detached) | *No menu* | | |

### Context menu of the changed files (details pane)

No menu opens without a selected file. With files of several commits selected, the actions act on the files of the first one's commit.

| Entry | Hidden when | Disabled when |
|---|---|---|
| Show Diff | – | – |
| Compare with Local | – | – |
| Compare Before with Local | – | The commit has no parent; every selected file was added by the commit |
| Edit Source | – | The (first) file does not exist in the working tree |
| Open File at Commit | – | – |
| Revert Selected Changes | – | Several of the selected commits changed the file |
| Cherry-Pick Selected Changes | – | Several of the selected commits changed the file |
| Restore from Commit… | – | – |
| History Up to Here | – | Not exactly one file is selected |
| Blame | – | Not exactly one file is selected; the commit deleted the file |

### Filter dropdowns (toolbar)

| Dropdown | Entry | Hidden when | Disabled when |
|---|---|---|---|
| Repository | *One check entry per repository* | The whole dropdown: only one repository is open, or the tab is not the main log | – |
| Branch | Select… | The whole dropdown: the tab shows a comparison of two branches. The menu does not open when no repository is shown | – |
| Branch | HEAD (check mark) | – | – |
| Branch | *Favorite branches* (check marks) | No favorites | – |
| Branch | *Other values of the current filter* (tags, hashes, ranges) | The filter has none | – |
| Branch | Local ▸ *branches* (check marks) | No local branches | – |
| Branch | *remote*/… ▸ *branches* (check marks) | The remote has no branches | – |
| User | Select… | The whole dropdown: the tab is a file history | – |
| User | me (check mark) | – | – |
| User | *Other users of the current filter* (check marks) | The filter has none | – |
| Date | Today, Yesterday (check mark on the period of the filter) | The whole dropdown: the tab is a file history | – |
| Date | Last 24 hours, Last 7 days, Last 30 days (check mark) | – | – |
| Date | This month, Last month, This year (check mark) | – | – |
| Date | From / To date fields with *Apply* | – | – |
| Paths | Select in Tree… | The whole dropdown: the tab is a file history | – |

### View Options dropdown (toolbar)

| Entry | Hidden when | Disabled when |
|---|---|---|
| Show | – | Always (section heading) |
| Compact References View (check mark) | – | – |
| Tag Names (check mark) | – | – |
| Show Details (check mark) | – | – |
| Columns | – | Always (section heading) |
| Author (check mark) | – | – |
| Date (check mark) | – | – |
| Hash (check mark) | – | – |

## 7. Dialogs

### Push dialog – dropdown next to Push

| Entry | Hidden when | Disabled when |
|---|---|---|
| Force Push | – | – |
| Fetch | – | – |

### Interactive rebase dialog – context menu of a commit row

| Entry | Hidden when | Disabled when |
|---|---|---|
| Pick | – | – |
| Stop to Edit | – | – |
| Reword | – | – |
| Squash | – | No selected row has an earlier, non-dropped commit to squash into |
| Fixup | – | No selected row has an earlier, non-dropped commit to squash into |
| Drop | – | – |

## 8. Branches popup

The popup (status bar branch widget, *IDEA Git: Branches…*) is a quick pick, which cannot grey out entries. At the top level an entry that cannot be used stays in place, shows the reason as its description and does nothing when chosen (*Unavailable when*); in the actions of a branch such entries are **left out** instead.

### Top level

| Entry | Hidden when | Unavailable when |
|---|---|---|
| Fetch (first, so `Enter` runs it when the popup opens) | – | The repository has no remote |
| Pull… (Pull while the *Pull Method* setting stores the method) | – | An operation is unfinished, HEAD is detached, or the repository has no remote |
| Push… | – | HEAD is detached, or the repository has no remote |
| Commit… | – | – |
| Manage Remotes… | – | – |
| Continue Rebase | No rebase is in progress | – |
| Skip Commit | No rebase is in progress | – |
| Abort Rebase | No rebase is in progress | – |
| Abort Merge | No merge is in progress | – |
| Continue Cherry-Pick | No cherry-pick is in progress | – |
| Abort Cherry-Pick | No cherry-pick is in progress | – |
| Abort Revert | No revert is in progress | – |
| New Branch… | – | – |
| Checkout Tag or Commit… | – | – |
| *Recent* branches | There are none, or `ideaGit.branches.showRecent` is off | – |
| *Local* branches | – | – |
| *Remote* branches | The repository has no remote branches | – |
| *Tags* (the newest 200) | There are none, or `ideaGit.branches.showTags` is off | – |

### Actions of a branch

"Hidden" covers everything the Log's [branch menu](#branch-and-tag-menu) hides or disables.

| Entry | Hidden when |
|---|---|
| Checkout | It is the current branch |
| New Branch from '*x*'… | – |
| Compare with '*current*' | It is the current branch |
| Show Diff with Working Tree | – |
| Rebase '*current*' onto '*x*' | It is the current branch; HEAD is detached; not idle |
| Merge '*x*' into '*current*' | It is the current branch; not idle |
| Pull | It is a remote branch; the repository has no remote; it tracks no (existing) upstream branch; it is the current branch and the repository is not idle |
| Push… | It is a remote branch |
| Unset Upstream | It is a remote branch; no upstream branch is configured for it |
| Pull into '*current*' Using Rebase | It is a local branch; HEAD is detached; not idle |
| Pull into '*current*' Using Merge | It is a local branch; HEAD is detached; not idle |
| Set as Upstream for '*current*' | It is a local branch; HEAD is detached; it already is the upstream of the current branch |
| Rename… | It is a remote branch |
| Delete | It is the current branch |

### Actions of a tag

| Entry | Hidden when |
|---|---|
| Checkout | HEAD is detached at the tag's commit |
| Show Diff with Working Tree | – |
| Merge '*x*' into '*current*' | Not idle |
| Push to *remote* (one per remote) | The repository has no remote |
| Delete | – |

## 9. Command Palette

All commands are in the category **IDEA Git** (the merge editor's in **IDEA Git Merge**). The "disabled" conditions of the menus above come from the commands themselves, so they apply here too; a disabled command is not listed in the palette.

While **no repository** is registered, the palette lists only *Create Git Repository…*, *Clone Repository…*, *Repositories…*, *Show Git Log* and *Show Git Console*; every other command is hidden. While **Git is not installed** (or `git.path` points nowhere), *Create Git Repository…* and *Clone Repository…* are hidden too. The tables below say what else hides a command once there is a repository.

### Commands that are only in the palette

| Command | Hidden when |
|---|---|
| Commit… | – |
| Show Git Log | – |
| Refresh Changes | – |
| Checkout Tag or Commit… | – |
| Create Patch from Local Changes… | – |
| Apply Patch… | – |
| Pull… (Pull while the *Pull Method* setting stores the method) | No repository is idle, on a branch and has a remote |
| Pull from… | No repository has a remote |
| Push… | – |
| Fetch | No repository has a remote |
| Manage Remotes… | – |
| Merge… | No repository is idle |
| Rebase… | No repository is idle and on a branch (detached HEAD) |
| Continue Rebase / Commit Merge / Continue Cherry-Pick | No rebase, merge, cherry-pick or revert is in progress in any repository |
| Abort Rebase / Merge / Cherry-Pick / Revert | No rebase, merge, cherry-pick or revert is in progress in any repository |
| Skip Commit (Rebase) | No rebase is in progress in any repository |
| Shelve Changes… | There are no tracked changes |
| Unshelve Changes… | Nothing is shelved |
| Shelve Silently | The active changelist has no tracked changes |
| Unshelve Silently | Nothing is shelved |
| Repositories… | – |
| Create Git Repository… | Git is not installed |
| Clone Repository… | Git is not installed |
| Show Git Console | – |
| Split Hunk and Include Current Line into Commit | No line at the caret or in the selection can be included |
| Split Hunk and Exclude Current Line from Commit | No line at the caret or in the selection can be excluded |
| Accept Yours (Left) at Caret | The three-pane merge editor is not active |
| Accept Theirs (Right) at Caret | The three-pane merge editor is not active |
| Ignore Change at Caret | The three-pane merge editor is not active |

### Menu commands that are also in the palette

| Command | Hidden when |
|---|---|
| The commands of the [Git submenu](#1-git-submenu-editor-editor-tab-explorer) | When disabled, see section 1. *Close Blame*: blame is not shown in the active editor. *Show History for Selection*: the active editor has no selection |
| Stash view: Refresh Stashes, Clear Stashes… | *Clear Stashes…*: no repository has a stash (with several repositories it asks which one) |
| Include/Exclude Changes in Commit | – |
| Merge editor: Previous Change, Next Change, Apply All Non-Conflicting Changes, Apply Non-Conflicting Changes from Yours (Left) / Theirs (Right), Apply (Save and Mark as Resolved), Cancel Merge of This File | The three-pane merge editor is not active |

### Menu commands that are never in the palette

They need the item they were invoked on.

| Group | Commands |
|---|---|
| Blame | Show Diff, Copy Commit Hash, Blame Commit, Blame Previous Commit, Show in Git Log |
| Stash view | Apply, Pop, Drop, Show Diff (of a file) |
| Shelf view | Unshelve, Unshelve and Remove, Rename…, Delete… |
| Changes view | Show Diff, Jump to Source, Restore from Commit…, Group by Directory, View as List, Refresh, Close |
