# Idem Git for VS Code

Git integration that works the way it does in JetBrains IDEs (IntelliJ IDEA, WebStorm, PyCharm …) and looks
like VS Code: colours come from the active theme, action icons are codicons, files have the icons of the
active file icon theme, and prompts are Quick Picks and notifications.

The behaviour, menu structure and wording follow the IntelliJ Platform sources; the commit graph is a port of
the platform's layout algorithm, so the log looks the way you are used to.

VS Code's built-in Git extension shows the same repositories a second time (Source Control view, gutter, status
bar). On startup Idem Git offers to disable it: **Disable** sets `git.enabled` to `false` in the user settings
(set it back to `true` to undo), **Don't Ask Again** leaves it on and stops the question.

While the built-in Git extension is off, Idem Git draws the **change markers in the gutter** of the editor in
its place: added, modified and deleted lines against HEAD (there is no staging area), with VS Code's own view
of a change (click a marker, *Show Next Change*), its *Revert Change* and `scm.diffDecorations` settings.
VS Code only draws the markers for a source control, so each repository is registered as one; the Source
Control view stays empty for it.

In the same way it marks the **changed files in the Explorer** (and on editor tabs, in *Open Editors* and the
breadcrumbs) while the built-in Git extension is off: the badges of VS Code (`M` modified, `A` added, `U`
unversioned, `R` renamed, `D` deleted, `!` conflict) in the colours of the Commit view, the folders a changed
file is in take its colour, and ignored files and folders are greyed.

Without a Git repository in the workspace the Commit view and the Git Log offer **Create Git Repository…** and
**Clone Repository…** (both also in the Command Palette). When Git itself is missing they say so and link to the
download and to the `git.path` setting.

## Features

### Commit view (activity bar → Commit)

Its views are **Local Changes** (the changes, the commit message and the Commit buttons) and **Stash**.

- Local changes as a tree with *Changes*, *Untracked Files* and *Merge Conflicts* nodes, directory grouping
  and file-status colours.
- **Checkbox inclusion instead of a staging area**: exactly the checked files are committed
  (`git commit --only`), regardless of what is staged. Untracked files are added when checked.
- **Partial commits**: in the diff of a modified file against HEAD (*Show Diff*) every changed block has a
  checkbox in the gutter of the right-hand side. Include or exclude a block with the toolbar button, the
  *Include/Exclude Changes in Commit* command (also in the context menu of the line numbers, for the line
  clicked) or the link in the hover. The file then shows "1 of 2 changes",
  and only the included blocks are committed. *Include Line* / *Exclude Line* in the hover (commands *Split
  Hunk and Include Current Line into Commit* / *… Exclude Current Line from Commit*) do the same for the line
  at the caret or the selected lines; the split block then has a checkbox on every line. The editor of a
  partially included file shows the checkboxes as the diff does.
- Commit message editor with history, **Amend** (loads the message of the commit it rewrites and names that
  commit; unticking brings the draft back), author, sign-off and "Run Git hooks" options,
  **Commit** (`Ctrl+Enter`) and **Commit and Push…** (`Ctrl+Alt+K`). When Commit finds nothing checked,
  *Check All* in its message checks all changes.
- Context menu: Commit File…, Discard Changes…, Stash Changes…, Show Diff, Jump to Source, Delete…, Add, Add to .gitignore,
  Create Patch from Local Changes….
- A **click** on a file shows its diff in a preview tab, **double click, Enter or `Ctrl+D`** in a tab that
  stays (the merge, for a file in conflict). With VS Code's setting *Workbench › List: Open Mode*
  (`workbench.list.openMode`) set to `doubleClick`, a click only selects, as in the Explorer; the files of a
  commit in the Log, of the Push dialog and of the Changes view follow the same setting.
  `F4` opens the file, `Del` deletes the selected files after asking.
- Toolbar: *Discard* and *Stash* act on the selected files, as the context menu does (the checkboxes only say
  what the commit takes). The dialog of *Discard* lists the files; *Stash the Selected Files…* asks for a
  message and stashes these files only, untracked ones included.
- View Options: group by **Directory** and, with several repositories, by **Repository** (off: one tree with
  paths starting at the common folder).
- Banner with Resolve / Continue / Abort while a merge, rebase, cherry-pick or revert is in progress.
- **Stash** view with *Stash Changes…* / *Unstash Changes…* in its title bar. Stashing is offered here and in the Command Palette only, not in
  the Git submenu.

### Git Log (panel → Git)

- IDEA's commit graph: same lane layout, colours derived from branch names, long edges collapsed into
  clickable arrows, the HEAD commit drawn as a ring.
- Reference labels grouped like IDEA (`origin & main`), with a compact mode and optional tag names.
- Filters: text or hash (regex / match case), Branch, User (incl. *me*), Date, Paths. The Branch, User and
  Repository menus stay open to tick several entries. *Paths → Select in Tree…* opens the tracked files as a
  tree in an editor tab; tick the files and folders to filter by, in any number of repositories.
- **Go to Hash/Branch/Tag** (`Ctrl+F`) keeps the filters: when they hide the commit, the message offers *View
  and Reset Filters* and *View in New Tab*.
- The Author and Date columns are as wide as their content and the subject gets the rest. Drag the left edge
  of a column header to resize it; double-click the edge to fit the content again.
- **Branches pane**: HEAD, Local, Remote and Tags trees with favourites, the upstream branch
  after the name of a local branch (gray) and incoming/outgoing counters;
  double-click filters the log.
- **Details pane**: the changed files (Show Diff, Compare with Local, Revert Selected Changes,
  Cherry-Pick Selected Changes, Restore from Commit…, History Up to Here, Blame) and the commit details with
  the "In N branches" line. `Ctrl+D` shows the diff of the selected (or first) file. *Show in Changes View*
  lists the files in the **Changes** view of the activity bar, where there is more room for them.
- With several commits selected the details pane lists the changes of all of them; a file that several of
  them changed is listed once, with what they did to it together.
- Double click or Enter on a commit do nothing in the Log, as in IDEA; in the history of a file they open
  the diff of that file.
- Commit context menu: Copy Commit Hash, Create Patch…, Cherry-Pick, Checkout Commit, Compare with Local,
  Compare Versions, Reset Current Branch to Here… (Soft / Mixed / Hard / Keep), Revert Commit,
  Edit Commit Message…, Fixup…, Drop Commit, Squash Commits…, Interactively Rebase from Here…,
  Push All up to Here…, per-branch submenus, New Branch…, New Tag…, Go to Child/Parent Commit.
- Extra tabs for **file history** (Show History, Show History for Selection) and **branch comparison**;
  *Swap Branches* in the toolbar of a comparison shows the commits of the other branch.
- The filters, the extra tabs and the layout of the panes come back after a reload of the window; a date
  preset such as *Today* follows the clock.

### Changes view (activity bar, while a comparison is open)

Instead of opening the diffs of all files at once, a comparison lists the files that differ in the **Changes**
view, as IDEA does: *Compare with Local* of a commit, a branch or a tag, *Compare Versions* of the log,
*Show in Changes View* of its details pane, *Show Files Diff* of two branches and *View* of a
stash.

- Click a file for its diff; *Jump to Source* opens the local file.
- *Restore from Commit…* (files or directories, several at once) makes the local files what they are in the
  compared revision: after a confirmation it overwrites them, restores missing ones and moves those the
  revision does not have to the trash.
- The files are grouped by directory or shown as a list, a comparison with the working tree follows the local
  changes, and *Close* removes the view from the activity bar.

### Branches popup (status bar branch widget)

Fetch (first, so `Enter` fetches right after the popup opens), Pull…, Push…, Commit…, Manage Remotes…,
New Branch…, Checkout Tag or Commit…, then Recent / Local / Remote / Tags. Pull…, Push… and Fetch say why when
they cannot be used.

Each branch offers IDEA's actions: Compare with…, Compare with Local, Checkout, New Branch…,
Merge into …, Rebase … onto, Interactively Rebase … onto…, Pull, Push…, Unset Upstream, Pull into … Using Rebase/Merge, Set as Upstream
for …, Rename…, Delete (with *Restore* and *Delete Upstream Branch* in the notification). Checkout offers
**Smart Checkout** / **Force Checkout** when local changes are in the way.

### Dialogs

- **Push**: commits to be pushed with their changes, editable target (`origin : branch`, *New* marker),
  Push tags, Run Git hooks, Force Push (with lease), and Merge / Rebase / Force Push when a push is rejected.
- **Interactive rebase**: reorder, Pick, Reword (inline), Squash, Fixup, Drop, Stop to Edit, then *Start
  Rebasing*.
- **Conflicts**: table with *Yours* / *Theirs* state, Accept Yours, Accept Theirs and Merge… (opens VS Code's
  three-way merge editor, or the three-pane merge editor below); offers to continue the operation when
  everything is resolved. In VS Code's merge editor, **Apply** in the title bar saves the result and
  marks the file as resolved (its *Complete Merge* button belongs to the built-in Git extension).
- Pull… (from the upstream branch, by merge or rebase; *Always Merge* / *Always Rebase* in the question store
  the method, and the command is named *Pull* from then on), Pull from… (any remote branch, with options), Merge… and Rebase… with IDEA's option lists,
  Stash / Unstash Changes…, Manage Remotes… (the *Git Remotes* window: add, edit and remove remotes), Reset HEAD….

### Three-pane merge editor (experimental)

With `"idemGit.merge.editor": "threePane"`, *Merge…* opens IDEA's layout: **Yours | Result | Theirs**. The panes
are regular text editors and the result is the file itself, so Vim keybindings, language features and other
editor extensions work while merging.

- The result starts as the common ancestor. Changes are highlighted in IDEA's colours (blue: modified,
  green: added, grey: deleted, red: conflict) in the panes and the overview ruler.
- The words that differ are highlighted within the lines of a modified or conflicting change. A change that
  is done stays visible as a dotted outline.
- Every change has **Accept** / **Ignore** actions in the pane of its side and in the result: as CodeLens, and
  in the hover of its lines (which works with `editor.codeLens` off). An arrow in the gutter of the side panes
  shows which way a change goes. In a conflict the first accepted side replaces the lines, a second one is
  appended below it (the arrow points down).
- Title bar: Previous / Next Change (`Shift+F7` / `F7`), Apply All Non-Conflicting Changes (and from one side
  only, in the side panes), Apply (save and mark as resolved), Cancel. To bind them to keys, the same commands
  are in the Command Palette under *Idem Git Merge* (`idemGit.mergeEditor.*`).
- For the change at the caret: Accept Yours `Ctrl+Alt+R`, Accept Theirs `Ctrl+Alt+A` (IDEA's keys), Ignore
  `Ctrl+Alt+X`.
- The panes scroll together vertically; horizontally, the other panes show the column the caret is at. Undo
  and redo in the result bring changes back to pending or resolved. Undo stops at the start of the merge.
- `idemGit.merge.newWindow` (default on) opens the panes in a window of their own. If that window does not
  get the focus, or the setting is off, they temporarily replace the editor layout of the current window.
- Closing the window of the merge (or both side panes) closes the merge: one nothing was done in is cancelled,
  otherwise it is asked whether to apply the result, cancel the merge or continue merging in the main window.

### Editor

- **Blame** in the gutter (date and author, coloured by age in the theme colours `idemGit.blame.*`) with hover
  actions: Show Diff, Copy Commit Hash, Blame Commit, Blame Previous Commit, and a link to the commit in the log.
- **Git** submenu in the editor, tab and Explorer context menus: Commit File…, Add, Add to .gitignore, Blame,
  Show Diff, Compare with Commit… / Branch or Tag…, Show History, Discard Changes…,
  Resolve Conflicts… (while there are conflicts)

## Keyboard shortcuts

| Action | Default | With `idemGit.ideaKeymap` |
| --- | --- | --- |
| Commit view | | `Alt+0` (`Cmd+0`), `Ctrl+K` |
| Git Log | | `Alt+9` (`Cmd+9`) |
| Discard Changes… | `Ctrl+Alt+Z` | |
| Push… | | `Ctrl+Shift+K` |
| Pull… | | `Ctrl+T` |
| Branches… | | ``Ctrl+Shift+` `` |

The IDEA shortcuts replace common VS Code bindings (`Ctrl+K` is VS Code's chord prefix), so they are opt-in.
In *Keyboard Shortcuts* their commands are listed under **Idem Git Keymap**.

## When something goes wrong

- Local changes that are in the way of a **pull, merge or rebase** are stashed and come back afterwards (when the
  operation stops on conflicts: once it is continued or aborted). Checkout asks (*Smart Checkout*), cherry-pick
  and revert offer *Stash Changes and Retry*.
- Conflicts open the **Conflicts** dialog, whatever caused them (also *Apply Patch…* and unstash). The
  notification next to it has what the dialog lacks: *Abort*, and *View Stash* for stashed local changes.
- Known failures (no connection, wrong credentials, a rejected push, a lock file, local changes in the way, an
  unfinished operation) are told in a sentence, with the thing to do as a button (*Manage Remotes…*, *Pull…*,
  *Stash Changes…*). Everything else is told in Git's own words, cut to three lines; **Show Console** has the
  whole output.

## Settings

All settings live under `idemGit.*`, in sections (Commit View, Git Log and Branches, Blame, Merge,
Repositories): pull method, blame columns and colours, log page size, commit view grouping, fetch on startup
and regular fetching in the background (`idemGit.autoFetch`, which never asks for a password).

Every Git command is logged to the **Git (Idem Git Console)** output channel.

Idem Git runs Git, and with it the hooks and filters a repository configures: in a workspace that is not
trusted (Restricted Mode) it is switched off, and VS Code says why.

## Several repositories

As in IntelliJ IDEA the extension works with the **registered** repositories. They, their order and colours
and the automatic registration switch are stored by VS Code for you and this workspace, not in the settings:
nothing is written to `.vscode/settings.json` or the `.code-workspace` file, which may be tracked.
The settings `idemGit.registeredRepositories` and `idemGit.autoRegisterRepositories` of version 0.2.0 are no
longer read and can be deleted.

- **Scanning**: the workspace is scanned when it is opened and whenever a `.git` folder appears or goes: the
  workspace folders, everything below them (the whole tree, or `idemGit.repositoryScanMaxDepth` levels; not
  hidden folders, `vendor` and `node_modules`), the repository around a workspace folder, and submodules. What
  is found is registered automatically, except a repository that the one around it ignores.
- ***Idem Git: Repositories…*** (also a click on the repository in the status bar, and the **…** menu of the
  Git Log) lists the registered and the unregistered repositories, registers a repository from anywhere on
  disk (**Add…**) and has the **Enable automatic registration** switch.
  With the switch off the workspace is only scanned when that dialog opens, nothing is registered on its own,
  and every repository can be unregistered. With the switch on, **Unregister** takes the repositories that
  scanning does not find: one that was added from elsewhere, or one that the repository around it ignores.
- **Order and colours**: **Move Up** and **Move Down** in that dialog (Alt+Up, Alt+Down) put the registered
  repositories in the order they are listed in everywhere; a repository that is found later comes last. The **Color** column has the colour that marks a
  repository in the Git Log: click it to pick another one (a palette, *Custom…* for any colour, *Default* for
  the colour of the position in the list). An assigned colour stays with the repository when it moves.
- **Status bar**: it names the repository that the branch widget and the Branches popup are about. With several
  repositories click it (or run *Idem Git: Select Repository…*) to select one, or *Auto* to follow the file of
  the active editor; otherwise the click opens *Repositories…*.
- **Git Log**: the commits of all repositories together, newest first, each marked with the colour of its
  repository; the *Repository* filter in the toolbar narrows it to some of them.

## Differences from IDEA

- There are no changelists: all local changes are in one *Changes* list, and the checkboxes say what a
  commit takes.
- Partial commits split a block by its new lines: a line that replaces an old one takes that old line with it,
  deleted lines cannot be picked on their own. The gutter checkboxes are toggled through a command or the
  hover rather than by clicking them (VS Code does not let extensions handle gutter clicks).
- Small dialogs are VS Code Quick Picks / input boxes; the "Checkout branch" checkbox of *New Branch…* is a
  toggle button in the input box.
- Multi-line commit messages (*Edit Commit Message…*, *Squash Commits…*) are edited in an editor tab that is
  read on close: the message is what is above the scissors line, and closing the tab untouched changes
  nothing. A squash is then confirmed in a dialog. The input box of a one-line message has a button that opens
  that editor.
- *Fixup…* turns the Commit view into a fixup of the selected commit: *Fixup Commit* folds the checked changes
  into that commit right away (the commit keeps its message), *Cancel Fixup* returns to committing. There is no
  *Squash Into…*.
- Diffs and three-way merges use VS Code's own editors by default. The optional three-pane merge editor is built
  from regular editors, which sets its limits: no connecting ribbons between the panes, actions are CodeLens
  links rather than gutter arrows, scrolling is synchronised line by line (horizontally the panes only
  follow the caret, as VS Code does not tell how far an editor is scrolled sideways), and the panes are not
  padded to keep long changes aligned.
- File icons come from the active file icon theme when the extension can read it. In a remote window (dev
  container, SSH, WSL) VS Code's built-in themes exist only on the local side, so generic icons are shown
  unless an icon theme is installed in the remote as well.

## Development

```
npm install
npm run build        # bundles the extension and the webviews
npm run typecheck
npm test             # node:test
npm run package      # produces a .vsix
```

Press `F5` in VS Code ("Run Extension") to start an Extension Development Host.

Layout: `src/git` (Git process layer, no VS Code dependency), `src/actions` (user-level operations),
`src/views` (webview hosts), `webview/*` (front-ends, plain TypeScript), `media/main.css` (styles).

## License

Apache-2.0. Not affiliated with JetBrains; see `NOTICE`.
