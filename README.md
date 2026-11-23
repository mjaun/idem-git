# IDEA Git for VS Code

Git integration that works the way it does in JetBrains IDEs (IntelliJ IDEA, WebStorm, PyCharm …), rendered
with native VS Code styling: every colour comes from the active VS Code theme, action icons are codicons, files
show the icons of the active file icon theme (the same as in the Explorer), prompts are Quick Picks and
notifications.

The behaviour, menu structure and wording follow the IntelliJ Platform sources; the commit graph is a port of
the platform's layout algorithm, so the log looks the way you are used to.

VS Code's built-in Git extension shows the same repositories a second time (Source Control view, gutter, status
bar). On startup IDEA Git offers to disable it: **Disable** sets `git.enabled` to `false` in the user settings
(set it back to `true` to undo), **Don't Ask Again** leaves it on and stops the question.

Without a Git repository in the workspace the Commit view and the Git Log offer **Create Git Repository…** and
**Clone Repository…** (both also in the Command Palette). When Git itself is missing they say so and link to the
download and to the `git.path` setting.

## Features

### Commit tool window (activity bar → Commit)

Its views are **Local Changes** (the changes, the commit message and the Commit buttons), **Shelf** and **Stash**.

- Local changes as a tree with **changelists** ("Changes" by default, the active list is bold), *Untracked Files*
  and *Merge Conflicts* nodes, directory grouping and file-status colours.
- **Checkbox inclusion instead of a staging area**: exactly the checked files are committed
  (`git commit --only`), regardless of what is staged. Untracked files are added when checked.
- **Partial commits**: in the diff of a modified file against HEAD (*Show Diff*) every changed block has a
  checkbox in the gutter of the right-hand side. Include or exclude a block with the toolbar button, the *Include/Exclude Changes in Commit*
  command or the link in the hover. The file then shows "1 of 2 changes" and
  only the included blocks are committed; the rest stays in the working tree.
  *Split Hunk and Include Current Line into Commit* and *Split Hunk and Exclude Current Line from Commit*
  (commands; *Include Line* / *Exclude Line* in the hover) do
  the same for the line at the caret or the selected lines of a block; the split block then has a checkbox on
  every line.
- Commit message editor with history, **Amend** (loads the message of the commit it rewrites and names that
  commit; unticking brings the draft back), author, sign-off and "Run Git hooks" options,
  **Commit** (`Ctrl+Enter`) and **Commit and Push…** (`Ctrl+Alt+K`).
- Context menu: Commit File…, Discard Changes…, Move to Another Changelist…, Show Diff, Jump to Source, Delete,
  Add, Add to .gitignore, New/Edit/Delete/Set Active Changelist, Create Patch…, Shelve Changes….
- Selecting a file only selects it. **Double click, Enter or `Ctrl+D`** show its diff (the merge, for a file in
  conflict), `F4` opens the file, `Del` deletes the selected files (or the selected changelist) after asking.
  With *View Options → Preview Diff* a click or an arrow key shows the diff in a preview tab.
- Banner with Resolve / Continue / Abort while a merge, rebase, cherry-pick or revert is in progress.
- View Options: group by **Directory** and, with several repositories, by **Repository** (off: one tree with
  paths starting at the common folder).
- **Shelf** and **Stash** views below the commit panel, with *Shelve Changes…* / *Unshelve Changes…* and *Stash Changes…* /
  *Unstash Changes…* in their title bars.
- Toolbar: *Discard* acts on the selected files (the dialog lists them), *Shelve* on the checked ones. When a
  Commit finds nothing checked, *Check All* in its message checks the changes of the active changelist.

### Git Log (panel → Git)

- IDEA's commit graph: same lane layout, colours derived from branch names, long edges collapsed into
  clickable arrows, the HEAD commit drawn as a ring.
- Reference labels grouped like IDEA (`origin & main`), with a compact mode and optional tag names.
- Filters: text or hash (regex / match case), Branch, User (incl. *me*), Date, Paths; Go To Hash/Branch/Tag.
  The Branch, User and Repository menus stay open to tick several entries.
  *Paths → Select in Tree…* opens an editor tab with the tracked files as a tree; tick the files and folders
  to filter by, in any number of repositories.
- The Author and Date columns are as wide as their content and the subject gets the rest; drag the left edge
  of a column header to resize it, double-click the edge to return to the width of the content.
- The files of the selected commits are in the details pane; `Ctrl+D` shows the diff of the selected (or first)
  file. Double click or Enter on a commit do nothing in the Log, as in IDEA; in the history of a file they open
  the diff of that file.
- **Go To Hash/Branch/Tag** (`Ctrl+F`) keeps the filters: when they hide the commit, the message offers *View and
  Reset Filters* and *View in New Tab*.
- **Branches pane**: HEAD, Local, Remote and Tags trees with favourites and incoming/outgoing counters;
  double-click filters the log.
- **Details pane**: changed files tree (Show Diff, Compare with Local, Revert Selected Changes,
  Cherry-Pick Selected Changes, Restore from Commit, History Up to Here, Blame) and commit details with
  the "In N branches" line. *Show in Changes View* in its toolbar lists the files of the selected commits in
  the **Changes** view of the activity bar, where there is more room for them.
- Commit context menu: Copy Commit Hash, Create Patch…, Cherry-Pick, Checkout Commit, Compare with Local,
  Compare Versions, Reset Current Branch to Here… (Soft / Mixed / Hard / Keep), Revert Commit, Soft Reset to Parent Commit,
  Edit Commit Message…, Fixup…, Drop Commit, Squash Commits…, Interactively Rebase from Here…,
  Push All up to Here…, per-branch submenus, New Branch…, New Tag…, Go to Child/Parent Commit.
- With several commits selected the details pane lists the changes of all of them; a file that several of
  them changed is listed once, with what they did to it together.
- A context menu that is higher than the panel scrolls and has a scrollbar, as the menus of VS Code do.
- The filters, the extra tabs and the layout of the panes come back after a reload of the window; a date preset
  such as *Today* is the period of now, not of when it was chosen.
- Extra tabs for **file history** (Show History, Show History for Selection) and **branch comparison**;
  *Swap Branches* in the toolbar of a comparison shows the commits of the other branch.

### Changes (activity bar, while a comparison is open)

*Compare with Local* and *Compare Versions* of the log, *Show in Changes View* of its details pane, *Show Diff
with Working Tree* of a branch, *Show Files Diff* of two branches and *View* of a stash list the files that differ in the **Changes** view, as IDEA does,
instead of opening the diffs of all files at once. Click a file for its diff; *Jump to Source* opens the local
file. *Restore from Commit* (files or directories, several at once) makes the local files what they are in the
compared revision: after a confirmation it overwrites them, restores missing ones and moves those the revision does not
have to the trash. The files are
grouped by directory or shown as a list, a comparison with the working tree follows the local changes, and
*Close* removes the view from the activity bar again.

### Branches popup (status bar branch widget)

Fetch (the first entry, so `Enter` fetches right after the popup opens), Pull…, Push…, Commit…, Manage Remotes…, New Branch…, Checkout Tag or Commit…,
then Recent / Local / Remote / Tags. Pull…, Push… and Fetch tell when they cannot be used.
Each branch offers IDEA's actions: Checkout, New Branch from…, Compare with…,
Show Diff with Working Tree, Rebase … onto …, Merge … into …, Pull, Push…, Unset Upstream,
Pull into … Using Rebase/Merge, Set as Upstream for …,
Rename…, Delete (with *Restore* and *Delete Upstream Branch* in the notification). Checkout offers
**Smart Checkout** / **Force Checkout** when local changes are in the way.

### Dialogs

- **Push**: commits to be pushed with their changes, editable target (`origin : branch`, *New* marker),
  Push tags, Run Git hooks, Force Push (with lease), and Merge / Rebase / Force Push when a push is rejected.
- **Interactive rebase**: reorder, Pick, Reword (inline), Squash, Fixup, Drop, Stop to Edit, then *Start Rebasing*.
- **Conflicts**: table with *Yours* / *Theirs* state, Accept Yours, Accept Theirs and Merge… (opens VS Code's
  three-way merge editor, or the three-pane merge editor below); offers to continue the operation when
  everything is resolved.
- Pull… (from the upstream branch, by merge or rebase; *Always Merge* / *Always Rebase* in the question store the
  method), Pull from… (any remote branch, with options), Merge and Rebase with IDEA's option lists, Stash / Unstash,
  Manage Remotes, Reset HEAD.

### Three-pane merge editor (experimental)

With `"ideaGit.merge.editor": "threePane"`, *Merge…* opens IDEA's layout: **Yours | Result | Theirs**. The panes
are regular text editors and the result is the file itself, so Vim keybindings, language features and other
editor extensions work while merging.

- The result starts as the common ancestor. Changes are highlighted in IDEA's colours (blue: modified,
  green: added, grey: deleted, red: conflict) in the panes and the overview ruler.
- Every change has **Accept** / **Ignore** actions (CodeLens) in the pane of its side and in the result. In a
  conflict the first accepted side replaces the lines, a second one is appended below it.
- Title bar: Previous / Next Change (`Shift+F7` / `F7`), Apply All Non-Conflicting Changes (and from one side
  only, in the side panes), Apply (save and mark as resolved), Cancel. The same commands are in the Command
  Palette under *IDEA Git Merge* (`ideaGit.mergeEditor.*`, e.g. `acceptLeft`, `acceptRight`, `ignore` for the change
  at the caret) to bind to keys.
- The panes scroll together; undo and redo in the result bring changes back to pending or resolved.
- `ideaGit.merge.newWindow` (default on) opens the panes in a window of their own. If that window does not
  get the focus, or the setting is off, they temporarily replace the editor layout of the current window.

### Editor

- **Blame** in the gutter (date and author, recency colouring in the theme colours `ideaGit.blame.*`) with hover actions:
  Show Diff, Copy Commit Hash, Blame Commit, Blame Previous Commit, show commit in the log.
- **Git** submenu in the editor, tab and explorer context menus: Commit File…, Add, Blame,
  Show Diff, Compare with Commit… / Branch or Tag…, Show History, Discard Changes…,
  Resolve Conflicts…, Branches…, New Branch…, New Tag…, Reset HEAD…, Stash / Unstash Changes…

## Keyboard shortcuts

| Action | Default | With `ideaGit.ideaKeymap` |
| --- | --- | --- |
| Commit tool window | | `Alt+0` (`Cmd+0`), `Ctrl+K` |
| Git Log | | `Alt+9` (`Cmd+9`) |
| Discard Changes | `Ctrl+Alt+Z` | |
| Push | | `Ctrl+Shift+K` |
| Pull… | | `Ctrl+T` |
| Branches | | ``Ctrl+Shift+` `` |
| Shelve / Unshelve Silently | | `Ctrl+Shift+H` / `Ctrl+Alt+U` |

The IDEA shortcuts replace common VS Code bindings (`Ctrl+K` is VS Code's chord prefix), so they are opt-in.
In *Keyboard Shortcuts* their commands are listed under **IDEA Git Keymap**.

IDEA Git runs Git, and with it the hooks and filters a repository configures: in a workspace that is not
trusted (Restricted Mode) it is switched off, and VS Code says why.

## When something goes wrong

- Local changes that are in the way of a **pull, merge or rebase** are stashed and come back afterwards (when the
  operation stops on conflicts: once it is continued or aborted). Checkout asks (*Smart Checkout*), cherry-pick
  and revert offer *Stash Changes and Retry*.
- Conflicts open the **Conflicts** dialog, whatever caused them (also *Apply Patch…*, unstash and unshelve). The
  notification next to it has what the dialog lacks: *Abort*, and *View Stash* for stashed local changes.
- Failures that are known (no connection, wrong credentials, a rejected push, a lock file, local changes in the
  way, an unfinished operation) are told in a sentence, with the thing to do as a button (*Manage Remotes…*,
  *Pull…*, *Stash Changes…*). Everything else is told in git's own words, cut to three lines; **Show Console**
  has the whole output.

## Settings

All settings live under `ideaGit.*`, in sections (Commit View, Git Log and Branches, Blame, Merge,
Repositories): pull method, blame columns and colours, log page size, commit view grouping, fetch on startup
and regular fetching in the background (`ideaGit.autoFetch`, which never asks for a password). Every git command is logged to the **Git (IDEA Git Console)** output channel.

## Differences from IDEA

- Changelists work on whole files (no partial, per-hunk changelists).
- Partial commits split a block by its new lines: a line that replaces an old one takes that old line with it,
  deleted lines cannot be picked on their own. The gutter checkboxes are toggled through
  a command or the hover rather than by clicking them (VS Code does not let extensions handle gutter clicks).
- Small dialogs are VS Code Quick Picks / input boxes; the "Checkout branch" checkbox of *New Branch* is a toggle
  button in the input box.
- Multi-line commit messages (Edit Commit Message, Squash) are edited in an editor tab that is read on close (the
  message is what is above the scissors line; closing the tab untouched changes nothing); a squash is then
  confirmed in a dialog. The input box of a one-line message has a button that opens that editor.
- *Fixup…* turns the Commit view into a fixup of the selected commit: *Fixup Commit* folds the checked changes
  into that commit right away (the commit keeps its message), *Cancel Fixup* returns to committing. There is no
  *Squash Into…*.
- Several repositories are supported. As in IntelliJ IDEA the extension works with the **registered**
  repositories, which are stored in the workspace settings (`ideaGit.registeredRepositories`). The workspace is
  scanned when it is opened and whenever a `.git` folder appears or goes: the workspace folders, everything
  below them (the whole tree, or `ideaGit.repositoryScanMaxDepth` levels; not hidden folders, `vendor` and
  `node_modules`), the repository around a workspace folder, and submodules. What is found is registered
  automatically, except a repository that the one around it ignores.
  *IDEA Git: Repositories…* (also a click on the repository in the status bar, and the **…** menu of the Git
  Log) lists the registered and the unregistered repositories, registers a repository
  from anywhere on disk (**Add…**) and has the **Enable automatic registration** switch
  (`ideaGit.autoRegisterRepositories`). With the switch off the workspace is only scanned when that dialog
  opens, nothing is registered on its own, and every repository can be unregistered. With the switch on,
  **Unregister** takes the repositories that scanning does not find: one that was added from elsewhere, or
  one that the repository around it ignores.
  The status bar names the repository that the branch widget and the Branches popup are about. With several
  repositories click it (or run *IDEA Git: Select Repository…*) to select one, or *Auto* to follow the file of
  the active editor; otherwise the click opens *Repositories…*.
  The log shows the commits of all repositories together, newest first, each marked with the colour of its
  repository; the *Repository* filter in the log toolbar narrows it to some of them.
- Diffs and three-way merges use VS Code's own editors by default. The optional three-pane merge editor is built
  from regular editors, which sets its limits: no connecting ribbons between the panes, actions are CodeLens
  links rather than gutter arrows, scrolling is synchronised line by line, and the panes are not padded to
  keep long changes aligned.
- File icons come from the active file icon theme when the extension can read it. In a remote window (dev container,
  SSH, WSL) VS Code's built-in themes exist only on the local side, so generic icons are shown unless an icon
  theme is installed in the remote as well.

## Development

```
npm install
npm run build        # bundles the extension and the webviews
npm run typecheck
npm test             # Git layer and graph layout tests (node:test)
npm run package      # produces a .vsix
```

Press `F5` in VS Code ("Run Extension") to start an Extension Development Host.

Layout: `src/git` (Git process layer, no VS Code dependency), `src/actions` (user-level operations),
`src/views` (webview hosts), `webview/*` (front-ends, plain TypeScript), `media/main.css` (styles).

## License

Apache-2.0. Not affiliated with JetBrains; see `NOTICE`.
