# Idem Git

A complete Git workflow for VS Code: commit from a view of your changes, browse history in a log with a
commit graph, and manage branches from the status bar. It looks like VS Code (theme colours, codicons, your
file icon theme, Quick Picks) and will feel familiar if you come from a JetBrains IDE.

## Features

**Commit view**

- Tick the files to commit. Untracked files are added when ticked.
- Partial commits: include or exclude single changes, or single lines, in the diff of a file.
- Amend, author, sign-off, *Commit and Push…*, and a history of commit messages.
- Stash view, including a stash of just the selected files.
- A *Changes* view for comparisons (a commit, a branch or a tag with the working tree, two commits, the files
  of commits): it keeps them until they are closed, with a selector for the one that is listed.
- *Compare Merge Base with Local* of a branch or tag lists only what was changed here since the two parted,
  without what the branch got in the meantime.

**Git Log**

- Commit graph with reference labels, across all repositories of the workspace.
- Filter by text (in the commit messages and, optionally, the changed lines) or hash, branch, user, date and paths.
- Branches pane with favourites and incoming/outgoing counters.
- From the menu of a commit: cherry-pick, revert, reset, reword, fixup, squash, drop, interactive rebase,
  new branch or tag, and more.
- File history, history of a selection, and comparison of branches in tabs of their own. A comparison lists
  what each of the two branches has that the other one lacks.

**Branches**

- The branch in the status bar opens a popup with Fetch, Pull, Push and every branch and tag.
- Checkout, merge, rebase, compare, rename and delete per branch, also for a branch on a remote. *Smart Checkout*
  takes local changes along.

**Dialogs**

- Push: review the commits and their changes first, change the target, force push with lease.
- Interactive rebase: reorder, reword, squash, fixup and drop before anything is rewritten.
- Conflicts: accept yours or theirs per file, or merge.

**Merging**

- Conflicts are merged in a three-pane editor (Yours | Result | Theirs). Its panes are regular editors, so
  Vim keybindings and language features keep working. VS Code's own merge editor is a setting away.
- Local changes that are in the way of a pull, merge or rebase are stashed and brought back afterwards.

**Editor**

- Blame in the gutter, coloured by age, with a hover that leads to the commit.
- A *Git* submenu in the editor, tab and Explorer context menus: diff, history, compare with a branch or
  commit, discard.
- Change markers in the gutter and status badges in the Explorer.

## Getting started

Open a folder with a Git repository. The **Commit** view is in the activity bar, the **Git** log in the panel,
and the current branch in the status bar. Without a repository both views offer to create or clone one.

VS Code's built-in Git extension would show the same repositories a second time, so Idem Git offers to disable
it on startup. That sets `git.enabled` to `false` in your user settings; set it back to `true` to undo.

## Several repositories

Repositories in the workspace, nested ones and submodules included, are found and registered automatically.
*Idem Git: Repositories…* lists them and adds repositories from elsewhere on disk. The log shows the commits
of all of them together, and the status bar names the repository that the branch actions are about.

## Settings and shortcuts

Settings are under `idemGit.*`: pull method, background fetch, blame columns and colours, the merge editor,
grouping in the Commit view, and repository scanning.

Idem Git binds no keys in VS Code. Its commands are in the Command Palette under *Idem Git*, ready to be bound
in *Keyboard Shortcuts*. The keys its own views name in their tooltips, such as `Ctrl+Enter` to commit, work
while the view has the focus.

## Good to know

- Every Git command is logged to the **Git (Idem Git Console)** output channel.
- Idem Git runs Git, and with it the hooks and filters of a repository, so it is switched off in a workspace
  that is not trusted (Restricted Mode).
- Requires Git and VS Code 1.90 or later.

## License

Apache-2.0. Idem Git is an independent project and is not affiliated with or endorsed by JetBrains.
*Idem Git: Show Third-Party Notices* in the Command Palette opens the attributions (the `NOTICE` file).
