# Changelog

## Unreleased

- A **branch comparison in the Git Log shows both directions at once**, where it showed one of them and *Swap
  Branches* turned it round. The tab, which is titled "feature ↔ main" again, lists the commits of `feature`
  that `main` lacks and below them those of `main` that `feature` lacks, each under a header with the name of
  the branch and the number of its commits ("feature  3 commits that main lacks"). A branch that has nothing
  the other one lacks keeps its header, which says so. A click on a header collapses its commits. The filters
  of the tab apply to both lists, and the headers count the commits that match.
  - Commits are selected within one of the two lists: Shift and `Ctrl+A` stay in the list they start in, and
    the arrow keys go from one list to the other.
  - *Swap Branches* is gone. A comparison tab that was open in the direction it was swapped to comes back
    with both.
- **Compare Merge Base with Local** in the menu of a branch or tag, below *Compare with Local* (Branches popup,
  Branches pane of the Git Log), and as *Idem Git: Compare Merge Base with Local…* in the Command Palette, which
  asks for the branch or tag. The Changes view lists the files that differ between the working tree and the
  commit where the branch and the current one parted: what was changed here, committed or not, that the branch
  lacks. What the branch got in the meantime is left out, where *Compare with Local* lists it as a change in
  the opposite direction. The comparison is named "Merge base of *x* ↔ Local" and follows the merge base when
  a merge or a rebase moves it. The current branch has no such entry.
- **Rename… for a remote branch**, in the Branches popup and the Branches pane of the Git Log (`F2`): the branch
  gets its new name on the remote in one push. Local branches that track it follow, and the notification offers
  to rename the local branch of the same name as well. The rename is refused when the name exists on the remote
  or the branch has commits there that were not fetched yet: nothing is lost with the old name.
- **Rename… of a local branch offers to rename its upstream branch** as well when that has the same name.

- **`Ctrl+A` selects the rows only.** In the Git Log it selected all commits and, on top of that, the text of
  their messages in the details pane, since VS Code runs its own *Select All* in a view that has the focus;
  the same happened in the lists of the other views. Now it selects the commits, the changed files or the
  branches, whichever list has the focus. With the focus in none of them, as after a click on a toolbar, it
  goes by the pane that was used last and selects the commits otherwise. After a click into the text of the
  selected commits it selects that text, and in a text field the text of the field.

## 0.6.0

- The tab of a **branch comparison in the Git Log** tells which direction it shows: its title is "feature → main"
  for the commits of `feature` that `main` lacks, where it was "feature ↔ main" for either direction. *Swap
  Branches* turns the arrow round with the commits.
- ***New Branch…* asks whether to check out the new branch in a second step**, where a toggle button in the
  corner of the name box decided it, which was easy to miss. After the name, *Create and Checkout* and *Create
  Only* are offered, and they say which branch is switched to and which one is stayed on. Enter takes
  *Create and Checkout*, and the Back button returns to the name. The name of the current branch, which can
  only be overwritten by checking it out, skips the question. The setting *New Branch: Checkout*
  (`idemGit.newBranch.checkout`), which set the toggle, is removed.
- The **Changes view keeps every comparison** until it is closed, where the next one replaced the one that was
  shown. A **selector above the files**, which looks like a select box, names what is compared and how many
  files differ, and lists the comparisons to choose from, newest first, with *Close Comparison* and *Close All*;
  the **×** beside it closes the one that is shown. What is compared a second time is the same entry. The view
  goes away with the last comparison.
  - Ten comparisons are kept: one more closes the one that was shown longest ago. Only the comparison that is
    listed follows the local changes; another one is read anew when it is chosen, and the selector leaves its
    number of files out until then.
  - The view has its actions in a toolbar of its own, where they were in its title: *Refresh* (of a comparison),
    *Show Diff* (Ctrl+D), *Jump to Source* (F4), *Restore the Selected Files from Commit…*, *View as List* or
    *Group by Directory*, *Expand All* and *Collapse All*. The menu of a file has them too.
  - A click on a file shows its diff in a preview tab and a double click opens it for good, as in the Commit view.
- The settings *Show Recent* and *Show Tags* of the **Branches popup** (`idemGit.branches.showRecent`,
  `idemGit.branches.showTags`) are gone: the popup always has its *Recent* and *Tags* sections. The group of the
  remaining setting is named *Git Log*.
- **Blame** writes the **full name** of an author by default, where it wrote the last name only. The setting
  *Blame: Names* (`idemGit.blame.names`) still offers the last name, the first name and the initials.
- ***Manage Remotes…* is within reach with a single repository**, where it was only in the menu of the
  *Remote* group of the Git Log's Branches pane, in the Branches popup and in the Command Palette:
  - The **…** menu in the title of the Git Log has it, between *Repositories…* and *Show Git Console*.
  - A **right-click on the empty area of the Branches pane** offers *Fetch* and *Manage Remotes…* when the pane
    shows one repository (with several, each has them on its node).
- The **User filter of the Git Log** lists, below *me*, the five users who committed to the current branch most
  recently, so that one of them is chosen without *Select…*.
- **Git Log**: the range of days of the *Date* filter is picked in a calendar that has the colours of the
  theme, in place of the date picker of the browser. A click on a day sets *From*, the next one *To*, and the
  days in between are highlighted; the arrow keys move through the days, Page Up and Page Down through the
  months. The two fields take a typed day as `YYYY-MM-DD`, and a day that does not exist is marked rather than
  ignored.
- **Git Log**: the *Cherry-Pick* button is gone from the toolbar. *Cherry-Pick* stays in the menu of a commit and
  as **Cherry-Pick Commit…** in the Command Palette.
- **Git Log**: the details pane is hidden with a button of its own toolbar (*Hide Details*, at the right end) and
  shown again with *Show Details* at the right end of the Log's toolbar, the way the branches pane is. *Show
  Details* is no longer in the *View Options* menu.
- **Git Log, Branches pane**: *Pull* of the current branch is named *Pull…* in the context menu and on the toolbar
  button while it asks whether to merge or to rebase, as in the Branches popup, whose menu of the current branch
  now does the same. Once the method is stored, and for any other branch, it stays *Pull*.
- **Git Log, Branches pane**: *Pull* of a branch that is not checked out and has commits of its own is disabled
  and says why (it has diverged from its upstream branch, or is ahead of it), instead of failing when it is
  chosen: such a branch has to be checked out to pull. The Branches popup leaves the entry out.
- **Git Log, text filter**: the log follows what is typed, shortly after the last key, where it waited for
  Enter. A **✕** in the field clears it (as Escape does). With the new option **Search in Changed Lines Too**
  next to *Regex* and *Match Case*, the text is also looked for in the lines the commits added or removed,
  not in their messages only. That search has Git compare every commit with its parent, which takes minutes
  in a history of hundreds of thousands of commits: the log goes through it from the newest commit on,
  lists the commits as it finds them, and tells how far it is (*Searching the changes… 14,000 of 658,219
  commits*) at the end of the list, where it searches on once that end is scrolled into view. A search
  that is no longer wanted (the next letter was typed, the field was cleared) is stopped rather than left
  running. *Go to Hash/Branch/Tag* searches on down to a commit that the search has not reached yet, with
  the stripe along the top of the list running until it is there.

## 0.5.0

- **Interactive rebase dialog**: after a commit was moved (*Move Up* / *Move Down*) past the commit that a
  Shift selection starts from, Shift+click and Shift+arrow selected the wrong range, and the action buttons
  could stop working. The start of the range now stays with its commit.
- **Idem Git: Show Third-Party Notices** in the Command Palette opens the attributions and licences of what
  the extension includes (its `NOTICE` file).
- The **Command Palette names the operation in progress**: during a merge it lists *Abort Merge* and *Commit
  Merge (Continue)*, during a rebase *Continue Rebase* and *Abort Rebase*, and likewise *Continue* / *Abort
  Cherry-Pick* and *Continue* / *Abort Revert*, in place of *Continue Rebase / Commit Merge / Continue
  Cherry-Pick* and *Abort Rebase / Merge / Cherry-Pick / Revert*. The two old commands
  (`idemGit.continueOperation`, `idemGit.abortOperation`) are no longer listed, but a key that is bound to one
  still works.
- The commands for the file of the editor say so in the Command Palette: **Add File**, **Blame File**, **Show
  File Diff**, **Show File History**, **Compare File with Commit…** and **Compare File with Branch or Tag…**,
  where it had *Add*, *Blame*, *Show Diff*, *Show History*, *Compare with Commit…* and *Compare with Branch or
  Tag…*. The *Git* submenu keeps the short names. A key that is bound to one of the commands still works.
  *Blame File* is not listed while the blame of the file is open: *Close Blame* is.
- **Add File to .gitignore** and **Add File to .git/info/exclude** are in the Command Palette, for the file of
  the editor. They were in the *Git* submenu only.
- *Discard Changes…* is two commands in the Command Palette: **Discard Changes of File…** for the file of the
  editor, and **Discard All Changes…** for all changes of the repository. The one command was about the file
  when an editor was open and about everything when none was, and was not listed at all while the file of the
  editor had no changes.
- **Cherry-Pick Commit…**, **Revert Commit…** and **Interactively Rebase from Commit…** in the Command Palette
  ask for the commit (a branch, a tag, a hash or an expression like `HEAD~1`, as *Reset HEAD…* does) and do
  what the entries in the menu of a commit in the Log do.

## 0.4.0

- The **context menu of the Commit view** is grouped by what the entries do, as the menus of the Log are. On
  top what only shows the file: *Show Diff*, *Jump to Source*, *Show History*, *Reveal in Explorer*. Then what
  takes something out of it: *Copy Path*, *Create Patch from Local Changes…*. Then what happens to the changes:
  *Add*, *Discard Changes…*, *Stash Changes…*. Then what takes the file away: *Add to .gitignore*, *Delete…*.
  *Refresh* is last. **Commit File…** is gone from this menu: the checkbox of the file says the same. (It
  stays in the *Git* submenu of the editor, the editor tab and the Explorer.)
- The **context menu of a changed file** in the details pane of the Log is grouped the same way. On top what
  only shows the file: *Show Diff*, *Edit Source*, *Open File at Commit*, *History Up to Here*, *Blame*. Then
  the comparisons: *Compare with Local*, *Compare Before with Local*. Then what changes the working tree, in
  the order of the menu of a commit: *Cherry-Pick Selected Changes*, *Revert Selected Changes*, *Restore from
  Commit…*.
- A **tag** has **Compare with '*current*'** in its menu, in the Branches pane of the Log and in the
  Branches popup, as a branch does: a Log tab lists the commits that only the tag has, and those that only
  the checked-out branch has.
- **No keyboard shortcuts in VS Code**: the extension binds no keys any more, and the setting
  `idemGit.ideaKeymap` with its commands under *Idem Git Keymap* is gone. `Ctrl+Alt+Z` (Discard Changes…) outside
  the Commit view and the keys of the merge editor (`F7` / `Shift+F7`, `Ctrl+Alt+R` / `A` / `X`) are no longer
  bound either. All commands are in the Command Palette and can be bound in *Keyboard Shortcuts*; a key that was
  bound there to an `idemGit.keymap.*` command has to be bound to the command without `keymap.`. The keys inside
  the views of the extension (`Ctrl+Enter`, `Ctrl+D`, `F4`, …) work as before.
- The **three-pane merge editor is the default**: *Merge…* of a file in conflict opens Yours | Result | Theirs.
  `"idemGit.merge.editor": "builtin"` brings back VS Code's merge editor.
- **Stash in the Commit view takes the selected files**, like *Discard* next to it and everything in the
  context menu, instead of the checked ones: the checkboxes only say what the commit takes. The toolbar button
  is *Stash the Selected Files…*, and the context menu has *Stash Changes…* below *Discard Changes…*.

## 0.3.0

- **Delete Branch '*x*'** and **Delete Tag '*x*'** in the menu of a commit in the Log, for a local branch
  (other than the current one) and a tag on the commit; with several of them, a submenu lists them. They
  delete as *Delete* in the Branches pane does. A remote branch is deleted there, or from the notification
  after its local branch is deleted.
- The **menu of a commit in the Log** has one group that depends on where the commit is. A commit of the
  current branch has what rewrites and pushes it, as before: *Edit Commit Message…*, *Fixup…*, *Drop Commit*,
  *Squash Commits…*, *Interactively Rebase from Here…*, *Push All up to Here…*. Any other commit has
  **Merge into '*current*'**, **Rebase '*current*' onto** and **Interactively Rebase '*current*' onto…** in
  their place, which merge it into the current branch or rebase the current branch onto it. The entries of the other kind are no longer in the
  menu, where they were disabled. The commit is merged or rebased onto by the name of the first branch on it
  (in alphabetical order, a local branch before a remote one), else of its first tag, else by its hash, and
  Git's merge message and the notifications say the same: "Merge branch 'feature/x' into main", *Rebased
  main onto v1.0*. They replace *Merge Selected Commit into…* and *… onto Selected Commit*, which only a
  commit without a branch had. The submenus *Branch '*x*'*, *Branches*, *Tag '*x*'* and *Tags* are gone
  from this menu: the Branches pane has the menu of a branch or tag.
- The **groups of the commit menu** in the Log are by what the entries do. On top what changes nothing:
  *Copy Commit Hash* and *Create Patch…*, then the *Compare* entries. Below, what changes the current
  branch: *Cherry-Pick* (it was with *Create Patch…*), *Revert Commit* and *Reset Current Branch to Here…*,
  then the group above. *Checkout* (it was with the *Compare* entries) is with *New Branch…* and *New Tag…*.
- The **menu of a branch or tag**, in the Branches pane of the Log and in the Branches popup, says
  **Merge into '*current*'**, **Rebase '*current*' onto** and **Interactively Rebase '*current*' onto…**
  instead of *Merge '*x*' into '*current*'* and so on, and **New Branch…** instead of *New Branch from
  '*x*'…*: the entries name the current branch, as *Compare with '*current*'* does, and not the branch the
  menu is of. It starts with the two *Compare*
  entries, which change nothing; *Checkout* and *New Branch…* follow. A detached HEAD is named *HEAD*
  instead of "current branch" (*Compare with HEAD*, *Merge into HEAD*).
- **Checkout ▸ *origin/branch*** in the menu of a commit in the Log, for a remote branch on the commit that
  has no local branch of its name yet: it creates the local branch that tracks it and checks it out.
- **Compare with '*branch*'** in the menu of a commit in the Log, above *Compare with Local*: a Log tab lists
  the commits that only the commit has, and those that only the checked-out branch has. With a detached HEAD
  the entry is *Compare with HEAD*.

- **The registered repositories are no longer workspace settings**: the list, the order, the colours and the
  *Enable automatic registration* switch are kept by VS Code for you and this workspace, so opening a folder
  no longer writes `idemGit.registeredRepositories` to `.vscode/settings.json` (or the `.code-workspace`
  file), which may be tracked. The settings `idemGit.registeredRepositories` and
  `idemGit.autoRegisterRepositories` are gone and no longer read: delete them from the settings file. The
  workspace is scanned again, and a repository that was registered by hand has to be added once more. *Idem Git: Repositories…* is where the repositories are edited.

- ***Show Diff with Working Tree* is called *Compare with Local***, like the entry of a commit in the Log that
  does the same: in the menu of a branch or a tag (Log, Branches pane, Branches popup). The Changes view
  names the comparison "*x* ↔ Local".
- **Delete… in the Commit view is fast with many files**: a folder with nothing but files to delete in it
  is deleted (moved to the trash) as a whole, in one step instead of one per file, and is gone itself; the
  files of a folder that holds anything else are deleted several at a time. The status bar shows
  *Deleting files…* meanwhile.
- **Order and colours of the repositories**: in *Repositories…*, **Move Up** and **Move Down** (Alt+Up,
  Alt+Down) put the registered repositories in the order they are listed in everywhere: the Log and its
  Branches pane, the Commit view, the stashes, the lists to pick a repository from. The **Color** column
  shows the colour that marks the commits of a repository in the Log; a click on it picks another one, from
  a palette or any colour (*Custom…*), and *Default* gives back the colour of the position in the list. Order
  and colours are stored with the registered repositories.
- **Soft Reset to Parent Commit is gone** from the menu of a commit in the Log: *Reset Current Branch to Here…*
  with *Soft* on the parent of the last commit does the same (it does not put the message of the commit into
  the Commit view).
- ***Push All up to Here…*** in the menu of a commit in the Log is disabled when there is nothing to push: on
  a commit the upstream of the current branch has already. The entry tells so, instead of answering the click
  with a message.
- **Include/Exclude Changes in Commit in the menu of the line numbers**, where the checkboxes are: in the diff
  of a modified file against HEAD (*Show Diff*) and in the editor of a file of which something is excluded.
  It acts on the change of the line the menu was opened on, not on the one at the caret, and is disabled on a
  line without a change.
- The **checkboxes of the changes in the diff** follow the editor, not the saved file: a change that is
  reverted with the arrow of the diff editor (or typed away) loses its checkbox and its hover at once, and the
  checkboxes of the other changes move with the lines that are typed, before the file is saved. The
  "n of m changes" of the Commit view follows as well.

## 0.2.0

- The **hover of a change in the diff** tells the new state after a click on *Include*, *Exclude*, *Include Line*
  or *Exclude Line*: it is shown again where it was (the caret goes there), instead of staying open with the
  state from before the click.
- The view of a change that opens from its marker in the gutter of the editor no longer has the
  *Include/Exclude Changes in Commit* button: *Revert Change* is the only button Idem Git adds there. Changes
  are included and excluded in the diff of the file (*Show Diff*), with the toolbar button, the hover or the
  commands.
- **Shorter context menus**, without the entries that were there twice:
  - The **Git submenu** of the editor, the tab and the Explorer no longer has *Branches…*, *New Branch…*,
    *New Tag…* and *Reset HEAD…*, which are not about the file (they are in the Command Palette, and the
    branch in the status bar opens *Branches…*). *Resolve Conflicts…* is only there while a repository has conflicts, and *Close Blame*
    is not repeated next to the *Blame* submenu of the editor.
  - In the **menu of a commit in the Log**, the submenu of a tag on the commit is down to *Push to remote*
    and *Delete*, and the submenu of a branch has no *New Branch from…* and *Show Diff with Working Tree*:
    the commit menu has *Checkout Commit*, *Compare with Local*, *Merge Selected Commit* and *New Branch…*
    for the same commit. The menus of the Branches pane are as they were.
- **Interactively Rebase '*current*' onto '*x*'…** in the menu of a branch (Log, Branches pane, Branches
  popup) and **Interactively Rebase '*current*' onto Selected Commit…** in the menu of a commit of another
  branch: the *Rebasing Commits* window plans the rebase onto that branch or commit, which was only to be
  had from *Rebase…* with `--interactive` in the Command Palette. The entries are in the order *Merge*,
  *Rebase*, *Interactively Rebase*.
- **The Changes view names its comparison above the files**: VS Code capitalises the words of a view title,
  so the title read "Changes: F0120200 ↔ 4fc2dbee" or "Main ↔ Feature". The title is *Changes*, and the
  hashes and branch names are in a line of their own, as they are.
- **Buttons of notifications that have outlived their operation**: VS Code keeps a notification until it is
  closed, so *Abort* of "… stopped due to conflicts", *Continue* / *Abort* of "Rebase stopped for editing",
  *Commit Merge* of "All conflicts are resolved" and *Apply* of the merge editor could be clicked when that
  operation was long over, and then acted on whatever was in progress by then. They do nothing now and say
  that the operation is over. *Restore* after deleting a branch or tag says when one of that name exists
  again, and *Delete Upstream Branch* checks that the branch is still there and nobody's upstream.
- The **Alt shortcuts of the interactive rebase window** (`Alt+E`, `Alt+R`, `Alt+S`, `Alt+F`) also opened
  the *Edit*, *Run*, *Selection* and *File* menus of VS Code, which took the focus (so `Alt+R` never got to
  edit a message). The keys stay in the window.
- (*Apply* of VS Code's merge editor is in its title bar only: the Command Palette keeps the one *Apply* of
  the three-pane editor.)
- In a **narrow Git panel** the buttons of the Branches pane that did not fit were drawn over the toolbar of
  the log (over the *Branch* filter), and the name of the current branch shrank to nothing next to its
  incoming/outgoing counters. The buttons are cut off at the pane, and the counters give way to the name.
- The **buttons of the Commit view with *Amend* ticked** (*Amend Commit*, *Amend Commit and Push…*) wrap
  onto two lines in a narrow side bar, and the second one was cut off. The panel is as high as its content
  needs.
- The **Conflicts window after an unstash or *Apply Patch…*** said *The following files have conflicts:*
  above a bare *Theirs* column. It names the stash or the patch, and what the other side is.
- The **"Pushing…" notification** lay over the *Push* / *Cancel* buttons of the Push window, so its Cancel
  could not be clicked. While that window is open the progress is in the status bar; the window's own Cancel
  stops the push.
- A click on a collapsed-edge **arrow of the commit graph** selected the row instead of jumping when it hit
  the spot where the line of another edge crosses the arrow.
- **Cancelling Fetch, Pull or Push** stopped git but left its helper (`git remote-http`) running until the
  server gave up. The helpers are stopped with it.
- **Tabs of a file at a commit** (*Open File at Commit*, *Blame* of a file of a commit, *Blame Commit*,
  *Blame Previous Commit*) were named like the tab of the working file. Their name starts with the commit:
  `4fc2dbee · app.js`.
- *Show History for Selection* was in the Command Palette without a selection. *Show History* on a folder of
  unversioned files opened an empty history; it says that the folder is not under version control. *Compare
  with Branch or Tag…* of a file the branch does not have opened a diff against nothing; it says that the
  file does not exist there.
- **User ▸ Select… in the Log**: typing a name and pressing Enter without ticking anyone removed the filter;
  the highlighted user is taken. *me* is in the list, ticked when it is part of the filter, so it is not
  dropped when other users are added.
- **Files in the Stash view** carried the badge of what the file is in the working tree now (usually none).
  They have the letter and colour of what the stash holds for them, as in *View*.
- The **"1 of 2 changes"** of a partially included file stayed as it was when the file was changed outside
  the editor, until the window was reloaded. It follows the file.
- **Settings apply when they are changed**: the grouping of the Commit view (`idemGit.commit.groupBy`,
  `idemGit.commit.groupByRepository`) changed in the Settings only showed at the next refresh, the page size
  of the Log only after a reload.
- **No Undo, but the way back**: when *Drop Commit*, *Squash Commits…* or an interactive rebase went through
  but the stashed local changes could not be brought back, there was no *Undo* and no word about the old
  commits. The message names the commit the branch was at (*Copy Hash*), to reset to once the local changes
  are sorted out.
- **New Branch… with *Checkout branch* on** failed when local changes were in the way of the checkout; it
  offers *Smart Checkout* / *Force Checkout* like every other checkout. The question says that *Force
  Checkout* discards all local changes, not only those of the files it lists.
- **Smart Checkout whose local changes conflict on the new branch** (and any other operation that cannot
  bring the stashed changes back cleanly) only showed a notification with *Resolve…*; once it was gone the
  file sat in conflict with nothing open. The *Conflicts* window opens with it.
- **Pull by rebase** counted the own commits it had rebased as incoming ("1 file changed in 3 commits"), and
  *View Commits* listed them. The summary and the list are about the commits that came in.
- **Interactive rebase window**: after a click on a button of its toolbar the keys (arrows, Delete, Escape)
  did nothing until a row was clicked; they keep working. Dropping every commit down to the first one of the
  repository left a single empty commit without a message; it is refused.
- **Go to Parent Commit / Go to Child Commit** (and the Right / Left keys) went to the first of several
  parents or children without a word. With several, a menu asks which one, as in IDEA. (The history of a
  file shows its restriction to the current branch as the *Branch* filter *HEAD*, which can be changed.)
- *New Tag…* showed the full 40-character hash in its title; it shows the short one, like *New Branch…*.
- **More failures told in a sentence** instead of Git's own words: a *Keep* reset with local changes in the
  way, *Continue Rebase* with uncommitted changes after *Stop to Edit*, and *New Tag…*, *Push…* and *Unstash
  Changes…* in a repository without commits. *Unstash failed* no longer lists files that are not in the way.
  `F4` on a deleted file of the Commit view does nothing instead of failing to open it.
- **Revert Change in the gutter**: the view of a change that opens from its marker in the gutter had no
  *Revert Change* button while the built-in Git extension is off (it is that extension's). Idem Git brings
  its own: the lines become what they are in HEAD, as an edit of the editor that undo takes back.
- **A remote whose URL contains a space** was used by Fetch, Pull and Push but missing from the *Git
  Remotes* window, so it could be neither edited nor removed there. It is listed.
- **The status bar during a rebase** showed *Rebasing <hash>* with a warning and the tooltip *Detached
  HEAD*. It names the branch that is being rebased, and Pull… / Push… in the Branches popup say *Unfinished
  rebase*.
- **The history of a file is that of the current branch**: *Show History* and *Compare with Commit…* listed
  the commits of all branches that touched the file, without saying which are not in the current branch.
  They list those of the current branch, as IDEA does; the Branch filter of the history tab shows other
  branches.
- **Edit Commit Message… on an empty commit**: rewording the last commit failed when it had no changes
  ("would make it empty"). Its message is changed like any other.
- **Revert Selected Changes / Cherry-Pick Selected Changes** failed with "does not match index" as soon as
  the file had any local change, or had merely been touched. The changes are applied when they fit the file
  as it is; when local changes are in the way, that is said in a sentence.
- **Cherry-picking a commit whose changes are in the branch already** left the repository in
  *Cherry-picking*, and *Continue Cherry-Pick* failed with the same error every time. Such a commit is
  skipped, as in IDEA (also when it is one of several, and after conflicts were resolved to nothing), and
  the message says so.
- **Apply in VS Code's merge editor**: with the built-in Git extension off, the three-way merge editor that
  *Merge…* opens by default had no button to finish (the file was only marked as resolved by saving and
  closing the tab). Its title bar has **Apply (Save and Mark as Resolved)** now.
- **Conflicts window**: a double click or Enter on a file that one side deleted opened the merge editor
  although *Merge…* is disabled (accepting the deleted side left an empty file); *Merge…* on a binary file
  failed with an error of the editor. Both say to use *Accept Yours* / *Accept Theirs* now. The two names of
  a file that both sides renamed showed *Modified | Modified*: the side that has no such file says *Deleted*
  (accepting it deletes the file), the other *Added*.
- **Create Patch from Local Changes… → Save Patch to File…** left the unversioned files of the patch added
  (they moved to *Changes* with an *A*) until the *Patch created* notification was closed, or for good when
  the window was closed before. They are unversioned again as soon as the patch is read.
- **Stash of the Commit view stashes its files only**: a file that was added (or otherwise staged)
  but not among them ended up in the stash too, and unstashing it later gave a conflict. What is staged of
  other files stays out of the stash and staged as it was.
- **A failed commit keeps unversioned files checked**: when a commit with a checked unversioned file failed
  (a hook, no user name), the file was left added and unchecked, so the next try committed without it. It is
  unversioned and checked as before.
- **A reload of the window during a three-pane merge** left the result open as an unsaved editor holding the
  common ancestor (saving it replaced the conflict markers while the file stayed in conflict), kept the
  three editor columns and said nothing. The unsaved result is discarded, the layout from before the merge
  comes back (the empty groups of a merge window are closed), and the message that the merge was interrupted
  is shown in this case too.
- **A force push that the server refuses** (`receive.denyNonFastForwards`, a protected branch) was told as
  an ordinary rejected push whose *Force Push* button came back to the same question for ever. It says that
  the remote does not allow replacing the commits of the branch.
- **Branch names are checked more strictly**: *New Branch…* and *Rename…* reject `@`, a part that starts
  with a dot or ends with `.lock`, the name of a remote branch (`origin/main`) and a name that cannot exist
  next to another branch (`feature` and `feature/x`) while typing; Enter on an empty name says to specify
  one. The target of the Push window does not take a name that is not a branch name.
- **Push All up to Here… on a commit that is pushed already** said the push would be rejected and offered
  *Merge* / *Rebase* (which looped) and *Force Push* (which moved the remote branch back to that commit). It
  says that there is nothing to push now, in the Log and in the Push window.
- **The message of a merge does not stay for the next commit**: "Merge branch 'x'" stayed in the message box
  of the Commit view after *Commit Merge* or an abort, and a later merge that was committed with the
  *Commit* button got the message of the earlier one. The prepared message is taken out when the merge is
  over (unless it was edited), and the one of the next merge replaces it.
- **Lines left out of a partial commit stay out**: after a commit that took only some lines of a block
  (*Include Line* / *Exclude Line*), the rest of the file was checked again and the next *Commit* took the
  lines that had been left out. The file is unchecked now, as after leaving out whole blocks.
- **Changelists are gone**: the Commit view lists all local changes under one *Changes* node. The
  *Changelists* button of its toolbar, *New / Edit / Delete / Set Active Changelist* and *Move to Another
  Changelist…* are removed. Files that were in other changelists are in *Changes* again; what a commit takes
  is said by the checkboxes alone, and *Commit…* and *Check All* check all changes. `Del` on the *Changes*
  node deletes its files, as on any other node (it deleted the changelist).
- **The Shelf is gone**: the *Shelf* view, *Shelve Changes…* (toolbar and context menu of the Commit view),
  *Unshelve Changes…*, *Shelve Silently* / *Unshelve Silently* and their IDEA shortcuts (`Ctrl+Shift+H`,
  `Ctrl+Alt+U`) are removed. Changes are set aside with the **Stash**. Changes that are still shelved stay on
  disk as patches in `.git/idem-git/shelf/*.patch` and can be brought back with *Apply Patch…*.
- **Changed files are marked in the Explorer without the built-in Git extension**: while it is off
  (`git.enabled`, or disabled as an extension) Idem Git gives modified, added, unversioned, renamed, deleted
  and conflicting files their badge (`M`, `A`, `U`, `R`, `D`, `!`) and the colour they have in the Commit
  view, colours the folders they are in, and greys ignored files and folders. The same shows on editor tabs,
  in *Open Editors* and in the breadcrumbs.
- **The same letters in the lists of changes**: the files of the Commit view, of the details of a commit in the
  Log and of the Push and Rebase windows have the letter of their status (`M`, `A`, `D`, `R`, `C`, `U`, `!`) at
  the right of the row, as in the Explorer and in the Changes view.
- ***Add to .gitignore* in the Git submenu** of the editor, the editor tab and the Explorer, as in the Commit
  view: *.gitignore* or *.git/info/exclude*. On a folder the files in it that Git does not know are ignored;
  a folder Git knows no file of is ignored as a whole (`/build/`), so that what is created in it later is
  ignored too.
- ***Add to .gitignore* for files that are in the repository**, there and in the Commit view: after a
  confirmation (*Stop Tracking*) the file is taken out of the repository and ignored, and stays on disk. It
  is listed as deleted, and committing that deletes it from the repository only; *Discard Changes* tracks it
  again and leaves the file as it is. A folder without files that Git does not know is taken out as a whole.
- **Stash only the checked files**: the toolbar of the Commit view has *Stash the Checked Files…*.
  It asks for a message and stashes the files that are checked, untracked ones included; everything
  else stays in the working tree. (*Stash Changes…* of the Stash view still stashes all changes.)
- *Stash Changes…* and *Unstash Changes…* are no longer in the **Git** submenu of the editor, tab and Explorer
  context menus: they are in the title bar of the Stash view of the Commit view (and in the Command Palette).

- ***Manage Remotes…* opens a window of its own, *Git Remotes***, like *Repositories…*: the remotes of the
  repository with their URLs (a separate push URL is shown too), and **Add…**, **Edit…** and **Remove**
  beside the list. *Add…* and *Edit…* ask for name and URL at the top as before, and refuse an invalid or
  used name. `Enter` or a double click edits, `Delete` removes, `Insert` adds, `Esc` closes. For a repository
  without a remote the first one (`origin`) is asked for at once. The list follows remotes that are changed
  elsewhere.

- **Change markers in the gutter without the built-in Git extension**: while it is off (`git.enabled`, or
  disabled as an extension) Idem Git names the file in HEAD as the original, and VS Code marks the added,
  modified and deleted lines of the editor and shows a change when its marker is clicked. The markers follow
  commits, checkouts and pulls. The view of a change has a new button, *Include/Exclude Changes in Commit*
  (the view stays on the change, and the editor of a partially included file shows the checkboxes of its
  blocks). Each repository is registered as a source control
  for that; it has nothing in the Source Control view.
- Files at a revision (the sides of a diff) are read with the encoding VS Code reads the file itself with
  (`files.encoding`, VS Code 1.100 or newer) and without a byte order mark, so that a file that is not UTF-8
  does not differ from its own revisions in every line.

- Fixed: the Git Log (and the other lists) could show only its first rows after another panel had been in front,
  until it was scrolled: a refresh that arrived while the view was hidden was laid out for the height VS Code
  shrinks a hidden view to.

- ***New Tag…* no longer hangs when `tag.gpgSign` is set**: Git waited for an editor that nobody could see.
  The message of the signed tag is asked for instead, creating the tag can be cancelled, and a passphrase
  prompt that cannot be shown fails with a message instead of waiting.
- ***Rebase…* takes any revision as the upstream**, as its prompt says ("branch or hash"): a typed commit
  hash, `HEAD~2` and the like are listed as a commit and can be chosen. Only branches and tags could be before.
- The commit menu of the Git Log has ***Merge Selected Commit into 'current'*** below *Rebase 'current' onto
  Selected Commit*, for a commit of another line of history that no branch points at.

- **File-status colours of their own, in IDEA's shades**: modified and renamed files are blue, added files green,
  unversioned files rust-red (deleted and conflicting files stay red). VS Code's own colours for modified and
  added files, a brown and an olive, were hard to tell apart in the light themes. The colours are theme colours
  (`idemGit.modifiedFileForeground`, `addedFileForeground`, `renamedFileForeground`, `untrackedFileForeground`) and can be
  changed under `workbench.colorCustomizations`; the high-contrast themes keep VS Code's colours.

- **Commit warns on a detached HEAD**: the commit would be on no branch and be left behind by the next
  checkout of a branch. *Commit Anyway* commits; a stopped rebase does not ask.

- Fixed: *Add* was disabled for a tracked file. It is enabled while the file has changes that are not staged
  (Git submenu and the menu of the Changes view), and stages them.
- Deleting a local branch offers *Delete Upstream Branch* only when its upstream is a branch on a remote, not
  when it tracks another local branch.
- The Branches pane of the Git Log shows the upstream branch after the name of a local branch, small and gray
  (struck through when it no longer exists).
- ***Pull…* is named *Pull* while the method is stored** (*Always Merge* / *Always Rebase*, or the *Pull Method*
  setting): it asks nothing then. This holds for the Command Palette, the Branches popup and the button of a
  rejected push.

- **No Git entries for files that are not under version control**: the *Git* submenu of the editor, the tabs and
  the Explorer, and *Blame* in the line-number menu, are no longer shown on a file or folder that Git ignores
  (`node_modules`, build output, the `.git` directory) or that is in none of the repositories.

- **A click on a file follows VS Code's *Workbench › List: Open Mode***, as the Explorer and the Changes view do:
  with `singleClick` (the default) a click on a file of the Local Changes, of a commit in the Log or of the Push
  dialog shows its diff in a preview tab; with `doubleClick` it only selects. Double click, Enter and `Ctrl+D`
  open the diff as before, arrow keys and a right click only select. *View Options → Preview Diff* is gone:
  the setting takes its place.

- **Three-pane merge editor**, closer to IDEA's merge window:
  - The words that differ are highlighted within the lines of a modified or conflicting change.
  - A change that is accepted or ignored stays visible as a dotted outline.
  - The actions of a change are also in the hover of its lines, so they work with CodeLens switched off; an
    arrow in the gutter of the side panes shows which way a change goes. Keys for the change at the caret:
    `Ctrl+Alt+R` (Accept Yours), `Ctrl+Alt+A` (Accept Theirs), `Ctrl+Alt+X` (Ignore).
  - Undo stops at the start of the merge (it went on to the file with its conflict markers, which the
    changes did not fit), and no longer keeps a copy of the file for every step.
  - The panes follow the caret horizontally: moving it along a long line scrolls the other two panes to the
    same column, and they stay there while the panes scroll vertically. (Scrolling sideways without moving
    the caret cannot be followed: VS Code does not report it.)
  - The panes that follow are at the same line as the one that is scrolled. They were up to five lines
    behind: VS Code keeps room for sticky scroll above a line it is told to show at the top.
  - Closing the window of the merge no longer leaves the result behind as a tab of the main window with a
    merge that is half open: a merge nothing was done in is cancelled, otherwise it is asked whether to apply
    the result, cancel the merge or continue merging in the main window.
- **Failures and conflicts are told once, and in plain words**:
  - Known failures (no connection, wrong credentials, SSH key not accepted, repository not found, a rejected
    push, a lock file, local changes or untracked files in the way, an unfinished operation, no user name) are a
    sentence with the thing to do as a button (*Manage Remotes…*, *Pull…*, *Stash Changes…*). Other failures
    keep git's words, cut to three lines.
  - Conflicts are announced by the Conflicts dialog that opens. The notification no longer has a *Resolve…*
    button for the same dialog: it offers *Abort* (and *View Stash*), and conflicts outside an operation
    (unstash, unshelve, a patch) are a status bar message. The same for Commit and Continue while there are
    conflicts.
  - **Merge** and **Rebase** stash local changes that are in the way and bring them back, as Pull does (a merge
    only when it would overwrite them). They used to fail with git's message.
  - *Apply Patch…* with conflicts opens the Conflicts dialog (it ended in an error), and shows progress.
  - A text filter of the Log that is no regular expression says so, and how to search for the text as it is.
- **Pull…**: the question for the method has *Always Merge* / *Always Rebase* entries instead of a "Pull method"
  notification after every pull. On a branch without upstream the title says so, the upstream is set only when
  the pull really starts (not when the next question is cancelled), and without known remote branches *Fetch* is
  offered instead of an empty list.
- *Discard and Delete Added Files* moves the added files to the trash (they were deleted for good; they
  still are where there is no trash, as in some remote windows), and the question says what happens to added files.
- Wording: *Discard* everywhere (the question said "reverted"); stashes are *dropped* (*Drop Stash …?* / *Drop*,
  *Clear Stashes?* / *Clear*, with what is lost), and dropping reports in the status bar; "Deleted branch x" /
  "Deleted tag x" like "Deleted remote branch x"; *Unshelve Changes…* like *Unstash Changes…*; *Pull…*, *Drop…*,
  *Delete…* (shelf) and *Restore from Commit…* have the ellipsis of a command that asks first.
- The view of the Commit side bar is named **Local Changes** (the header read "Commit" twice).

- **Work is not lost or changed unasked** (second round):
  - *Commit Merge* and *Continue Rebase / Cherry-Pick / Revert* commit what belongs to the operation: local
    changes of other files stay uncommitted (everything tracked was staged, `git add -u`). A resolved file that
    was edited again is taken as it is now.
  - *Edit Commit Message…* and *Squash Commits…* in the editor tab: the message is everything above the
    scissors line, so a line that starts with `#` (`#123 …`) is part of it, and closing the tab untouched
    changes nothing. Every edit has a file of its own: two that are open at once no longer get each other's
    text. The input box of a one-line message has a button that opens the editor, to add a description.
  - *Delete* of a **tag** asks first (also *Delete on Remote*), writes what the tag was to the Git console, and
    *Restore* brings an annotated or signed tag back as it was (it came back as a lightweight tag).
  - Commit view: on a changelist the menu entry that deletes its files is *Delete N Files from Disk…* (it was
    *Delete* with the `Del` hint, while `Del` deletes the changelist). The confirmation says *from Disk*, lists
    the files, is one for all repositories, and deleting for good where there is no trash is asked separately.
  - **Partial commits**: a block that is left out stays left out when it, or a line beside it, is edited.
  - **Commit** and **Fixup Commit** save the unsaved editors of the repositories first, as IDEA does.
  - The checked files survive a reload of the window (everything of the active changelist was checked again).
  - **Changelists**: a file whose changes were stashed or shelved (by hand, or for a pull, checkout or rebase)
    is back in its changelist when they return, not in the active one.
  - *Push Rejected → Merge / Rebase* pushes as soon as the pull is done (it waited until the notification of
    the pull was closed), and *Cancel* of the Push dialog stops that pull.
  - *Push All up to Here…* is not offered on a detached HEAD (its target defaulted to `origin : main`).
  - Pushing a branch that has an upstream to another branch name leaves its upstream alone.
  - *Soft Reset to Parent Commit* keeps a message that is being written (the message of the commit is then in
    the Commit Message History) and ends with a notification that has **Undo**.
  - Three-pane merge editor: closing the *Result* tab after the result was saved asks whether to *Apply* or to
    *Cancel Merge*, which puts the file back with its conflict markers. A merge that a reload of the window
    interrupts is put back the same way.
- While the workspace is looked through for the first time the views and the status bar say *Looking for Git
  repositories…* instead of offering to create one.
- The **Git** submenu on a file at a revision (left side of a diff, a blamed commit) acts on that file (it said
  that the file is not under version control).
- *Close Blame* closes the blame in every editor of the file; in the Explorer and on a tab *Blame* / *Close
  Blame* follow the file the menu is opened on, not the active editor.
- Checkboxes have a border that is visible in dark themes.
- A failed pull, fetch or push tells its failure without the progress of the transfer and the list of
  updated refs (they are in the Git console).
- A merge that waits to be committed (`--no-commit`, resolved conflicts) and a squash put the message Git
  prepared into the Commit view.
- *Go To Hash/Branch/Tag* in a history or comparison tab searches that tab (it jumped to the Log tab).
- Branches pane: the search shows what it found (Tags and collapsed groups are expanded, groups without a
  match are hidden), says when nothing matches, and `Escape` clears it.
- The Branches popup (status bar branch widget) starts with **Fetch**, so opening it and pressing `Enter`
  fetches; *Pull*, *Push…* and *Commit…* follow.
- The empty **Shelf** and **Stash** views no longer have a *Shelve Changes…* / *Stash Changes…* button below
  "No shelved changes." / "No stashes."; the actions stay in the toolbars of the views.
- *Repositories…*: with automatic registration on, a repository that scanning does not find (added with
  **Add…** from elsewhere, or ignored by the repository around it) can be **unregistered**. Only the
  repositories the scan registers again need the switch off.
- A repository inside another one that is not registered (or not committed as a submodule) is no longer
  listed as an unversioned directory of the outer repository in the Commit view, where *Show Diff* failed on it.

- **Work is not lost or rewritten unasked**:
  - Deleting a remote branch *with Local Branch* deletes the local branch the way every local branch is deleted:
    commits that nothing else contains are asked about first, *Restore* is offered and the tip goes to the Git
    console (it was force-deleted at once).
  - *Rebase…* with `--interactive` opens the dialog first (*Rebasing main onto origin/main*); nothing is rebased
    before *Start Rebasing*, and *Cancel* leaves the branch alone.
  - The interactive rebase dialog stays open, with what git said, when the rebase cannot be started; a plan of
    a dialog that was closed with its tab is there when the dialog opens again.
  - Partial commits (excluded blocks and lines) survive a reload of the window.
  - *Amend* loads the message of the commit it rewrites, also over a draft, which unticking brings back, and names
    that commit below the message (*Amends 1a2b3c4d …*, with the repository when there are several). One amend
    takes the files of one repository; without checked files it is the repository of the status bar.
  - *Skip Commit* asks first, naming the commit, and tells what became of the rebase.
  - *Reset Local Branch and Checkout* says how many commits of the local branch are dropped (or that none is)
    and writes the old tip to the Git console.
  - *Reset Current Branch to Here…* ends with a notification that has **Undo**; a hard reset also tells how many
    commits leave the branch.
  - *Merge…* and *Pull from…* with `--squash` or `--no-commit` say that the changes wait to be committed
    (*Commit…*) instead of "Merged …" with *Delete branch*, or "All files are up to date".
  - *Pull* of the current branch in a branch menu asks for the method like the Pull command, instead of merging.
  - A force push that the remote refuses because it changed since the last fetch says so and offers *Fetch*
    (it came back to *Push Rejected*). Dismissing the login prompt is a cancel, not "Push failed".
- Commit view: the toolbar's **Discard** acts on the selected files and its dialog lists them; **Shelve** takes
  the checked files. The status line says "3 files checked". When Commit finds nothing checked, **Check All**
  beside the message checks the changes of the active changelist. `Ctrl+Alt+Z` in the tree opens one dialog.
  *New Changelist…* has *Set active* as a toggle button of its input box; Escape at the comment of *Edit
  Changelist…* cancels the edit.
- Git Log:
  - A context menu that is higher than the panel **scrolls** and has a scrollbar, as the menus of VS Code do
    (it is no longer split into columns), and keeps the entry of the keyboard in sight (`Home` / `End` work).
  - Typing into *Text or hash* is no longer wiped by a refresh; *In branches* is asked for again after the refs
    changed, and says when it cannot be determined.
  - After *Edit Commit Message…*, *Fixup*, *Squash* or *Drop* the selection stays on the rewritten row.
  - Several selected commits: the files of **all** of them, a file they share once with their combined change
    ("2 commits"); *Revert* / *Cherry-Pick Selected Changes* need one commit for such a file.
  - History tabs belong to their file, not to its name (two `index.ts` have a tab each, told apart by path).
  - Filters, extra tabs, the active tab and the height of the files pane **survive a reload**; date presets
    follow the clock; an error of a filter has *Reset filters*.
  - *Cherry-Pick* is disabled for a merge commit, with the reason.
- Without Git the status bar item leads to *Download Git* / *Open Setting*, and *Repositories…* says that Git
  is missing instead of marking every repository as broken.
- **Stash** and **Shelf** views: *Stash Changes…* / *Unstash Changes…* and *Shelve Changes…* / *Unshelve…* are
  buttons of their title bars (and commands); their empty texts fit the situation.
- The **Git** submenu is offered only on files and folders; the blame actions of the editor's context menu are in
  a **Blame** submenu.
- Settings are in sections with every choice explained; new: `idemGit.autoFetch` and
  `idemGit.autoFetchInterval`. The commands of the IDEA keymap are listed as **Idem Git Keymap** in Keyboard
  Shortcuts. In Restricted Mode VS Code tells why the extension is off.
- Wording: *Pull* and *upstream branch* throughout (no "Update", "tracked branch").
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
- Blame: the gutter uses **theme colours** (`idemGit.blame.color1` … `color5`, `idemGit.blame.foreground`,
  `idemGit.blame.lastCommitForeground`) in IDEA's shades, newest commit first, with readable text and the lines of
  the newest commit in bold. The settings are named `idemGit.blame.*`; values set under `idemGit.annotate.*`
  still count.
- `Alt+0` / `Alt+9` (`Cmd+0` / `Cmd+9`) are part of the **IDEA keymap** (`idemGit.ideaKeymap`) now: by default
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
  the workspace settings (`idemGit.registeredRepositories`, paths relative to the first workspace folder where
  possible). The workspace is scanned like IDEA does: when it is opened and when a `.git` folder appears or
  goes; the whole tree below the workspace folders (`idemGit.repositoryScanMaxDepth` now defaults to `-1`, no
  limit), also inside repositories; the repository around a workspace folder unless it ignores that folder;
  and submodules. Repositories found are registered automatically, except those ignored by the repository
  around them. A registered folder without a repository is reported once.
- New dialog **Repositories…** (Command Palette, the repository item of the status bar, the **…** menu of the
  Git Log, and at the end of *Select Repository…*): the registered and
  the unregistered repositories, **Add…** to register a repository with the folder picker, **Register**,
  **Unregister**, **Rescan**, and **Enable automatic registration** (`idemGit.autoRegisterRepositories`, stored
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
- *Pull…*, *Merge…*, *Rebase…*, *Stash Changes…* and *Reset HEAD…* number their prompts ("2/3") and have a
  Back button that returns to the prompt before, with what was chosen there. Incompatible options are asked
  for again instead of ending the command.
- The button of the "Pull method" notification is *Always Merge* / *Always Rebase* instead of *Don't Show
  Again*: it stores the method as the `idemGit.updateMethod` setting.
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
  *Unshelve Silently*) while `idemGit.ideaKeymap` was off and the keys did something else. They are shown only
  while the keymap is on.
- The commands are listed under **Idem Git** in the Command Palette (the merge editor's under **Idem Git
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
- Experimental three-pane merge editor (`idemGit.merge.editor: threePane`): Yours | Result | Theirs made of
  regular editors, so Vim and other editor extensions keep working while merging.

## 0.1.0

Initial version: Commit tool window with changelists, Git Log with IDEA's commit graph, Branches popup,
Push dialog, interactive rebase, conflict resolution, annotate, stash and shelf.
