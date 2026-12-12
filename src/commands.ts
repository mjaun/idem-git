import * as vscode from 'vscode';
import * as path from 'node:path';
import * as setup from './actions/setup';
import { Repository } from './git/repository';
import type { OperationState } from './common/types';
import { Ctx } from './ctx';
import { conflictCount, run, showError } from './run';
import type { CommitViewProvider } from './views/commitView';
import { showConflictsDialog } from './views/dialogs/conflicts';
import { showPushDialog } from './views/dialogs/push';
import { showRemotesDialog } from './views/dialogs/remotes';
import { showRepositoriesDialog } from './views/dialogs/repositories';
import { applyBuiltinMerge } from './merge/resolve';
import { LineChange, PartialCommit } from './features/partial';
import * as br from './actions/branches';
import * as hist from './actions/history';
import * as remote from './actions/remote';
import * as files from './actions/files';
import { stashDialog, unstashDialog } from './actions/stash';

/** Registers all commands of the extension, a group per topic. */
export function registerCommands(ctx: Ctx, commitView: CommitViewProvider, partial: PartialCommit): void {
  registerGeneralCommands(ctx, commitView);
  registerRepositoryCommands(ctx);
  registerBranchCommands(ctx);
  registerRemoteCommands(ctx);
  registerHistoryCommands(ctx);
  registerStashCommands(ctx);
  registerOperationCommands(ctx);
  registerChangesCommands(ctx, commitView);
  registerFileCommands(ctx);
  registerPartialCommitCommands(ctx, partial);
}

// -------------------------------------------------------------- helpers

/** Registers a command that reports what it throws as a failed Git operation. */
function reg(ctx: Ctx, id: string, fn: (...args: any[]) => unknown): void {
  ctx.context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: unknown[]) => {
    try {
      return await fn(...args);
    } catch (e) {
      void showError(ctx, 'Git operation failed', e);
    }
  }));
}

/** The repository a command was invoked on: its root path, or a file or folder inside it (context menus). */
function givenRepo(ctx: Ctx, arg?: unknown): Repository | undefined {
  return typeof arg === 'string' ? ctx.repos.byRoot(arg) : arg instanceof vscode.Uri ? ctx.repos.forResource(arg) : undefined;
}

/** Resolves the repository from a command argument or asks the user. */
async function repoOf(ctx: Ctx, arg?: unknown): Promise<Repository | undefined> {
  const r = givenRepo(ctx, arg) ?? await ctx.repos.pick();
  // no message when the user dismissed the repository picker
  if (!r && !ctx.repos.repositories.length) {
    setup.noRepository(ctx);
  }
  return r;
}

/** A command handler that is about a repository: the one of its argument, or the one the user picks. */
function withRepo(ctx: Ctx, fn: (repo: Repository) => unknown) {
  return async (arg?: unknown) => {
    const repo = await repoOf(ctx, arg);
    if (repo) {
      await fn(repo);
    }
  };
}

/** A command handler that is about a file under version control: the one of its argument, or the editor's. */
function withFile(ctx: Ctx, fn: (t: files.FileTarget) => unknown) {
  return async (arg?: unknown) => {
    const t = files.targetOf(ctx, arg instanceof vscode.Uri ? arg : undefined);
    if (!t) {
      void vscode.window.showWarningMessage('The file is not under Git version control');
      return;
    }

    await fn(t);
  };
}

/**
 * A command handler for one kind of operation in progress. It is about the repository that is in that
 * operation, and does nothing to one that is in another.
 */
function forOperation(ctx: Ctx, op: OperationState, fn: (repo: Repository) => unknown) {
  return async (arg?: unknown) => {
    const inOp = ctx.repos.repositories.filter(r => r.head.operation === op);
    const repo = givenRepo(ctx, arg) ?? (inOp.length === 1 ? inOp[0] : await repoOf(ctx));
    if (!repo) {
      return;
    }
    if (repo.head.operation !== op) {
      void vscode.window.showInformationMessage(`No ${op} is in progress in ${repo.name}`);
      return;
    }

    await fn(repo);
  };
}

/** The resources a command of the Explorer is about: it passes the clicked resource and all selected ones. */
function resourcesOf(arg?: unknown, selected?: unknown): vscode.Uri[] {
  return Array.isArray(selected) && selected.some(u => u instanceof vscode.Uri)
    ? selected.filter(u => u instanceof vscode.Uri) : arg instanceof vscode.Uri ? [arg] : [];
}

// -------------------------------------------------------------- command groups

/** The views, the console and what is about all repositories. */
function registerGeneralCommands(ctx: Ctx, commitView: CommitViewProvider): void {
  const { context, repos, output } = ctx;

  reg(ctx, 'idemGit.commit', () => commitView.focus(undefined, true));
  reg(ctx, 'idemGit.showLog', () => vscode.commands.executeCommand('idemGit.log.focus'));
  reg(ctx, 'idemGit.showConsole', () => output.show());
  // the NOTICE file of the package: the attributions and licences of what the extension includes
  reg(ctx, 'idemGit.showNotices', () => vscode.window.showTextDocument(vscode.Uri.joinPath(context.extensionUri, 'NOTICE')));
  reg(ctx, 'idemGit.builtinMerge.apply', () => applyBuiltinMerge());
  reg(ctx, 'idemGit.refresh', () => repos.scan().then(() => repos.refreshAll()));
}

/** Choosing, registering, creating and cloning repositories. */
function registerRepositoryCommands(ctx: Ctx): void {
  reg(ctx, 'idemGit.selectRepository', () => br.selectRepository(ctx));
  reg(ctx, 'idemGit.repositories', () => showRepositoriesDialog(ctx));
  // what the status bar runs while Git cannot be found
  reg(ctx, 'idemGit.gitMissing', () => (ctx.repos.gitMissing ? setup.reportGitMissing() : showRepositoriesDialog(ctx)));
  reg(ctx, 'idemGit.init', (arg?: unknown) => setup.createRepository(ctx, arg instanceof vscode.Uri ? arg : undefined));
  reg(ctx, 'idemGit.clone', () => setup.cloneRepository(ctx));
}

/** The Branches popup, new branches and tags, and checking out a revision. */
function registerBranchCommands(ctx: Ctx): void {
  reg(ctx, 'idemGit.branches', (arg?: unknown) => br.showBranchesPopup(ctx, givenRepo(ctx, arg)));
  reg(ctx, 'idemGit.compareMergeBaseWithLocal', withRepo(ctx, r => br.compareMergeBaseWithLocalOf(ctx, r)));
  reg(ctx, 'idemGit.newBranch', withRepo(ctx, r => br.newBranch(ctx, r)));
  reg(ctx, 'idemGit.newTag', withRepo(ctx, r => br.newTag(ctx, r)));
  reg(ctx, 'idemGit.checkoutRevision', withRepo(ctx, r => br.checkoutTagOrRevision(ctx, r)));
}

/** Push, pull, fetch and the remotes of a repository. */
function registerRemoteCommands(ctx: Ctx): void {
  reg(ctx, 'idemGit.push', withRepo(ctx, r => showPushDialog(ctx, r)));
  reg(ctx, 'idemGit.updateProject', withRepo(ctx, r => remote.updateProject(ctx, r)));
  // Pull… has a twin named Pull, listed in its place while the method is stored (`idemGit.updateMethod`) and
  // nothing is asked: the title of a command cannot change.
  reg(ctx, 'idemGit.updateProjectNow', (...args: unknown[]) => vscode.commands.executeCommand('idemGit.updateProject', ...args));
  reg(ctx, 'idemGit.pull', withRepo(ctx, r => remote.pullDialog(ctx, r)));
  reg(ctx, 'idemGit.fetch', withRepo(ctx, r => remote.fetch(ctx, r)));
  reg(ctx, 'idemGit.manageRemotes', withRepo(ctx, r => showRemotesDialog(ctx, r)));
}

/** What changes the history of the current branch: merge, rebase, reset, cherry-pick and revert. */
function registerHistoryCommands(ctx: Ctx): void {
  reg(ctx, 'idemGit.merge', withRepo(ctx, r => remote.mergeDialog(ctx, r)));
  reg(ctx, 'idemGit.rebase', withRepo(ctx, r => remote.rebaseDialog(ctx, r)));
  reg(ctx, 'idemGit.resetHead', withRepo(ctx, r => hist.resetHead(ctx, r)));
  // what the Log has in the menu of a commit, for a commit that is named
  reg(ctx, 'idemGit.cherryPickCommit', withRepo(ctx, r => hist.cherryPickCommit(ctx, r)));
  reg(ctx, 'idemGit.revertCommit', withRepo(ctx, r => hist.revertCommit(ctx, r)));
  reg(ctx, 'idemGit.interactiveRebaseFrom', withRepo(ctx, r => hist.interactiveRebaseFrom(ctx, r)));
}

/** Stash and unstash. */
function registerStashCommands(ctx: Ctx): void {
  reg(ctx, 'idemGit.stash', withRepo(ctx, r => stashDialog(ctx, r)));
  reg(ctx, 'idemGit.unstash', withRepo(ctx, r => unstashDialog(ctx, r)));
}

/** Continuing, aborting and skipping in a merge, rebase, cherry-pick or revert in progress, and its conflicts. */
function registerOperationCommands(ctx: Ctx): void {
  reg(ctx, 'idemGit.continueOperation', withRepo(ctx, r => remote.continueOperation(ctx, r)));
  reg(ctx, 'idemGit.abortOperation', withRepo(ctx, r => remote.abortOperation(ctx, r)));
  reg(ctx, 'idemGit.skipCommit', withRepo(ctx, r => remote.skipCommit(ctx, r)));

  // The palette names the operation that is in progress: a command of its own for each. It is about the
  // repository that is in that operation, and does nothing to one that is in another.
  for (const [id, op] of [
    ['continueRebase', 'rebase'],
    ['commitMerge', 'merge'],
    ['continueCherryPick', 'cherry-pick'],
    ['continueRevert', 'revert'],
  ] as const) {
    reg(ctx, `idemGit.${id}`, forOperation(ctx, op, r => remote.continueOperation(ctx, r)));
  }

  for (const [id, op] of [
    ['abortRebase', 'rebase'],
    ['abortMerge', 'merge'],
    ['abortCherryPick', 'cherry-pick'],
    ['abortRevert', 'revert'],
  ] as const) {
    reg(ctx, `idemGit.${id}`, forOperation(ctx, op, r => remote.abortOperation(ctx, r)));
  }

  reg(ctx, 'idemGit.resolveConflicts', (arg?: unknown) => resolveConflicts(ctx, arg));
}

/** Resolve Conflicts: the Conflicts dialog of a repository. */
async function resolveConflicts(ctx: Ctx, arg?: unknown): Promise<void> {
  // the repository the command was invoked on when it has conflicts, else the one that has
  const given = givenRepo(ctx, arg);
  const r = (typeof arg === 'string' || (given && conflictCount(given)) ? given : undefined)
    ?? ctx.repos.repositories.find(x => conflictCount(x)) ?? await repoOf(ctx, arg);
  if (r) {
    await showConflictsDialog(ctx, r);
  }
}

/** The local changes: committing files, discarding changes, and patches. */
function registerChangesCommands(ctx: Ctx, commitView: CommitViewProvider): void {
  reg(ctx, 'idemGit.commitFile', (arg?: unknown, selected?: unknown) => commitFiles(ctx, commitView, arg, selected));
  reg(ctx, 'idemGit.rollback', (arg?: unknown, selected?: unknown) => rollback(ctx, arg, selected));
  // Discard Changes… without a file is about all changes of the repository; the palette has that under its own name,
  // whatever the editor shows
  reg(ctx, 'idemGit.discardAllChanges', withRepo(ctx, r => files.rollback(ctx, [[r, r.changes]])));
  reg(ctx, 'idemGit.createPatch', withRepo(ctx, r => files.createPatchFromChanges(ctx, r, r.changes)));
  reg(ctx, 'idemGit.applyPatch', withRepo(ctx, r => applyPatchFile(ctx, r)));
}

/** Commit File…: opens the Commit view with only the given files checked. */
async function commitFiles(ctx: Ctx, commitView: CommitViewProvider, arg?: unknown, selected?: unknown): Promise<void> {
  // the Explorer passes the clicked resource and all selected ones; without either it is the file of the editor
  const uris = resourcesOf(arg, selected);
  if (!uris.length) {
    const t = files.targetOf(ctx);
    if (t) {
      uris.push(vscode.Uri.file(t.repo.abs(t.path)));
    }
  }

  if (!uris.some(u => files.targetOf(ctx, u))) {
    void vscode.window.showWarningMessage('The file is not under Git version control');
    return;
  }

  // only these files (a folder: the changed files inside) are checked in the Commit view
  commitView.focus(files.changesUnder(ctx, uris).flatMap(([r, changes]) => changes.map(c => ({ repo: r.root, path: c.path }))));
}

/** Discard Changes…: of the given files, else of the file of the editor, else of a whole repository. */
async function rollback(ctx: Ctx, arg?: unknown, selected?: unknown): Promise<void> {
  // the Explorer passes the clicked resource and all selected ones; without either it is the file of the editor
  const uris = resourcesOf(arg, selected);

  const editor = vscode.window.activeTextEditor?.document.uri;
  if (!uris.length && editor && files.targetOf(ctx, editor)) {
    uris.push(editor);
  }

  if (uris.length) {
    await files.rollback(ctx, files.changesUnder(ctx, uris));
  } else {
    const r = await repoOf(ctx, arg);
    if (r) {
      await files.rollback(ctx, [[r, r.changes]]);
    }
  }
}

/** Apply Patch…: asks for a patch file and applies it to the working tree. */
async function applyPatchFile(ctx: Ctx, r: Repository): Promise<void> {
  const [uri] = (await vscode.window.showOpenDialog({
    title: 'Apply Patch',
    filters: { Patch: ['patch', 'diff'] },
    defaultUri: vscode.Uri.file(r.root),
  })) ?? [];
  if (!uri) {
    return;
  }

  const patch = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  // a patch that only applies with conflicts leaves them to be resolved in the Conflicts dialog
  const done = await run(ctx, r, 'Applying patch…', async () => {
    await r.applyPatch(patch, { threeWay: true });
    await r.run(['reset', '-q'], { okCodes: [1] });
  }, {
    failTitle: 'Could not apply the patch',
    operation: 'Apply Patch',
    conflictCause: { description: `Conflicts while applying the patch ${path.basename(uri.fsPath)}:`, theirs: 'Patch' },
  });
  if (done.ok) {
    void vscode.window.showInformationMessage('Patch applied');
  }
}

/** What is about one file: its history, comparisons, adding and ignoring it. */
function registerFileCommands(ctx: Ctx): void {
  // current file
  reg(ctx, 'idemGit.showHistory', withFile(ctx, t => files.showHistory(ctx, t)));
  reg(ctx, 'idemGit.showHistoryForSelection', withFile(ctx, t => showHistoryForSelection(ctx, t)));
  reg(ctx, 'idemGit.compareWithSame', withFile(ctx, t => files.compareWithSame(ctx, t)));
  reg(ctx, 'idemGit.compareWithRevision', withFile(ctx, t => files.compareWithRevision(ctx, t)));
  reg(ctx, 'idemGit.compareWithBranch', withFile(ctx, t => files.compareWithBranch(ctx, t)));
  reg(ctx, 'idemGit.add', withFile(ctx, t => files.addToVcs(ctx, t.repo, [t.path || '.'])));
  reg(ctx, 'idemGit.addToGitignore', withFile(ctx, t => files.ignoreTarget(ctx, t)));
  reg(ctx, 'idemGit.addToExclude', withFile(ctx, t => files.ignoreTarget(ctx, t, true)));

  // The entries of the Git submenu are named for it (Add, Blame): the palette lists these under titles that say
  // they are about the file. They take the file of the editor.
  for (const [twin, id] of [
    ['addFile', 'add'],
    ['blameFile', 'annotate'],
    ['showFileDiff', 'compareWithSame'],
    ['showFileHistory', 'showHistory'],
    ['compareFileWithRevision', 'compareWithRevision'],
    ['compareFileWithBranch', 'compareWithBranch'],
    ['addFileToGitignore', 'addToGitignore'],
    ['addFileToExclude', 'addToExclude'],
    ['discardFileChanges', 'rollback'],
  ]) {
    reg(ctx, `idemGit.${twin}`, () => vscode.commands.executeCommand(`idemGit.${id}`));
  }
}

/** Show History for Selection: a Log tab with the history of the lines selected in the editor. */
function showHistoryForSelection(ctx: Ctx, t: files.FileTarget): void {
  const ed = vscode.window.activeTextEditor;
  // the selection is the active editor's: it says nothing about another file the menu was opened on
  if (!ed || ed.document.uri.fsPath !== t.repo.abs(t.path)) {
    return;
  }

  const s = ed.selection.start.line + 1;
  const e = ed.selection.end.line + 1 - (ed.selection.end.character === 0 && ed.selection.end.line > ed.selection.start.line ? 1 : 0);
  ctx.openLogTab(
    t.repo,
    `History: ${t.path.split('/').pop()} (${s}–${e})`,
    { paths: [t.path], lines: { start: s, end: e } },
    'history',
  );
}

/** Including and excluding hunks and lines in the commit, and reverting a change from its gutter marker. */
function registerPartialCommitCommands(ctx: Ctx, partial: PartialCommit): void {
  reg(ctx, 'idemGit.toggleHunk', (a?: unknown, b?: unknown, c?: unknown, d?: unknown) => partial.toggle('toggle', a, b, undefined, d));
  // the entry of the line-number menu, which hands over {uri, lineNumber} of the line it was opened on
  reg(ctx, 'idemGit.toggleHunk.atLine', (a?: unknown) => partial.toggle('toggle', a));
  reg(ctx, 'idemGit.includeLines', (a?: unknown, b?: unknown, c?: unknown, d?: unknown) => partial.toggle('include', a, b, c, d));
  reg(ctx, 'idemGit.excludeLines', (a?: unknown, b?: unknown, c?: unknown, d?: unknown) => partial.toggle('exclude', a, b, c, d));

  // the button of the view that opens from a change marker in the gutter: (file, its changes, the one shown)
  reg(ctx, 'idemGit.change.revert', async (uri?: unknown, changes?: unknown, index?: unknown) => {
    const change = Array.isArray(changes) && typeof index === 'number' ? changes[index] as LineChange | undefined : undefined;
    if (uri instanceof vscode.Uri && change) {
      await files.revertGutterChange(ctx, uri, change);
    }
  });
}
