# Idem Git

A complete Git workflow for VS Code: commit from a view of your changes, browse history in a log with a
commit graph, and manage branches from the status bar. It looks like VS Code (theme colours, codicons, your
file icon theme, Quick Picks) and will feel familiar if you come from a JetBrains IDE.

![The Commit view and the Git Log with its commit graph and Branches pane](images/overview-light.png)

![The same in a dark theme](images/overview-dark.png)

## Features

**Commit view**

- Tick the files to commit. Untracked files are added when ticked.
- Partial commits: include or exclude single changes, or single lines, in the diff of a file.
- Amend, commit as another author, sign-off, *Commit and Push…*, and a history of commit messages.
- Stash view, including a stash of just the selected files.
- Create a patch from local changes, apply one, and add files to `.gitignore`.

**Git Log**

- Commit graph with reference labels, across all repositories of the workspace.
- Filter by text (in the commit messages and, optionally, the changed lines) or hash, branch, user, date and paths.
- Branches pane with favourites and incoming/outgoing counters. Several selected branches or tags are pulled,
  deleted or marked as favourites together.
- From the menu of a commit: cherry-pick, revert, reset, reword, fixup, squash, drop, new branch or tag, and more.
- Interactive rebase in a dialog: reorder, reword, squash, fixup and drop before anything is rewritten.
- File history and history of a selection in tabs of their own.

**Branches and remotes**

- The branch in the status bar opens a popup with Fetch, Pull, Push and every branch and tag.
- Checkout, merge, rebase, reset to, compare, rename and delete per branch, also for a branch on a remote.
  *Smart Checkout* takes local changes along.
- Push dialog: review the commits and their changes first, change the target, force push with lease.
- Add, edit and remove remotes. Passwords and passphrases that Git asks for are prompted in VS Code.

**Comparisons**

- Compare a commit, a branch or a tag with the working tree, or two commits with each other. The *Changes*
  view lists the files and keeps the comparisons until they are closed.
- Compare two branches in a tab of the log: the commits each of them has that the other one lacks.

**Merging**

- Files in conflict are listed in a dialog: accept yours or theirs per file, or merge.
- Conflicts are merged in a three-pane editor (Yours | Result | Theirs). Its panes are regular editors, so
  Vim keybindings and language features keep working. VS Code's own merge editor is a setting away.
- Local changes that are in the way of a pull, merge or rebase are stashed and brought back afterwards.
- A merge, rebase, cherry-pick or revert that stopped is continued or aborted from the Commit view.

![The conflicts of a merge, listed with Accept Yours, Accept Theirs and Merge](images/conflicts.png)

![The three-pane merge editor: Yours, Result, Theirs](images/merge-editor.png)

**Editor**

- Blame in the gutter, coloured by age, with a hover that leads to the commit.
- A *Git* submenu in the editor, tab and Explorer context menus: diff, history, compare with a branch or
  commit, discard.
- Change markers in the gutter and status badges in the Explorer.

## Getting started

Open a folder with a Git repository. The **Commit** view is in the activity bar, the **Git** log in the panel,
and the current branch in the status bar. A **Changes** icon joins the activity bar while a comparison is
open. Without a repository both views offer to create or clone one.

VS Code's built-in Git extension would show the same repositories a second time, so Idem Git offers to disable
it on startup. That sets `git.enabled` to `false` in your user settings; set it back to `true` to undo. *Don't Ask
Again* leaves it on and ends the question.

## Several repositories

Repositories in the workspace, nested ones and submodules included, are found and registered automatically.
*Idem Git: Repositories…* lists them and adds repositories from elsewhere on disk. The log shows the commits
of all of them together, and the status bar names the repository that the branch actions are about.

## Settings and shortcuts

Settings are under `idemGit.*`: pull method, background fetch, blame columns and colours, the merge editor,
grouping in the Commit view, repository scanning, and more.

Idem Git binds no keys in VS Code. Its commands are in the Command Palette under *Idem Git*, ready to be bound
in *Keyboard Shortcuts*. The keys its own views name in their tooltips, such as `Ctrl+Enter` (`Cmd+Enter` on
macOS) to commit, work while the view has the focus.

## Good to know

- Every Git command is logged to the **Git (Idem Git Console)** output channel.
- Idem Git runs Git, and with it the hooks and filters of a repository, so it is switched off in a workspace
  that is not trusted (Restricted Mode). It needs the repository on disk, so virtual workspaces are not
  supported.
- Requires Git and VS Code 1.90 or later.

## License

Apache-2.0. Idem Git is an independent project and is not affiliated with or endorsed by JetBrains.
*Idem Git: Show Third-Party Notices* in the Command Palette opens the attributions (the `NOTICE` file).

Source, issues and the changelog are on [GitHub](https://github.com/mjaun/idem-git).
