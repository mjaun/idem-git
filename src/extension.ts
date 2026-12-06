import * as vscode from 'vscode';
import * as path from 'node:path';
import { configureGit } from './git/exec';
import * as setup from './actions/setup';
import { Repository } from './git/repository';
import type { OperationState } from './git/types';
import { RepoManager, gitPathSetting } from './repoManager';
import { Ctx, conflictCount, run, showError, status } from './ctx';
import { RevisionContentProvider, SCHEME } from './content';
import { CommitViewProvider } from './views/commitView';
import { LogViewProvider } from './views/logView';
import { ChangesViewProvider } from './views/changesView';
import {
  applyBuiltinMerge,
  mergeConflict,
  showConflictsDialog,
  showPushDialog,
  showRebaseDialog,
  showRemotesDialog,
  showRepositoriesDialog,
} from './views/dialogs';
import { Annotator } from './blame';
import { initIconTheme } from './iconTheme';
import { LineChange, PartialCommit } from './partial';
import { QuickDiff } from './quickDiff';
import { ExplorerDecorations } from './explorerDecorations';
import { MergeEditor } from './merge/mergeEditor';
import { setupAskpass } from './askpass';
import { trackMenuContext } from './menuContext';
import { offerToDisableBuiltinGit } from './builtinGit';
import * as br from './actions/branches';
import * as hist from './actions/history';
import * as remote from './actions/remote';
import * as files from './actions/files';
import { watchSavedChanges } from './autoStash';
import { registerStashViews, stashDialog, unstashDialog } from './actions/stash';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('Git (Idem Git Console)');
  context.subscriptions.push(output);

  let env: NodeJS.ProcessEnv = {};
  try {
    env = await setupAskpass(context);
  } catch (e) {
    output.appendLine(`askpass unavailable: ${e}`);
  }

  configureGit({
    path: gitPathSetting(),
    logger: line => output.appendLine(line),
    env,
  });

  context.subscriptions.push(...await initIconTheme(context.extensionUri, context.globalStorageUri));

  const repos = new RepoManager(context.workspaceState);
  // what the changelists of earlier versions stored
  void context.workspaceState.update('idemGit.changelists', undefined);
  const ctx = { context, repos, output } as Ctx;

  const partial = new PartialCommit(repos, context.workspaceState);
  context.subscriptions.push(partial);
  const commitView = new CommitViewProvider(ctx, partial);

  const logView = new LogViewProvider(ctx);
  ctx.openLogTab = (repo, title, filter, kind) => logView.openTab(repo, title, filter, kind);
  ctx.compareInLog = (repo, ref, base) => logView.openComparison(repo, ref, base);
  ctx.revealInLog = (repo, hash) => logView.reveal(repo, hash);

  const changesView = new ChangesViewProvider(ctx);
  context.subscriptions.push(changesView);
  ctx.showChanges = (repo, title, from, to) => changesView.show(repo, title, from, to);
  ctx.showCommitChanges = (repo, title, files) => changesView.showCommitChanges(repo, title, files);

  ctx.showConflicts = (repo, cause) => void showConflictsDialog(ctx, repo, cause);
  ctx.mergeConflict = (repo, path) => mergeConflict(ctx, repo, path);
  ctx.showPushDialog = (repo, req) => showPushDialog(ctx, repo, req);
  ctx.showRebaseDialog = (repo, base, onto) => void showRebaseDialog(ctx, repo, base, onto);
  ctx.setCommitMessage = (m, amend) => commitView.setMessage(m, amend);
  ctx.focusCommit = () => commitView.focus();
  ctx.startFixup = (repo, commit) => commitView.startFixup(repo, commit);

  const annotator = new Annotator(ctx);
  context.subscriptions.push(watchSavedChanges(ctx));

  const content = new RevisionContentProvider(repos);
  context.subscriptions.push(
    repos,
    annotator,
    ...annotator.register(),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, content),
    new QuickDiff(repos, content),
    new ExplorerDecorations(repos),
    vscode.window.registerWebviewViewProvider(CommitViewProvider.viewId, commitView, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider(LogViewProvider.viewId, logView, { webviewOptions: { retainContextWhenHidden: true } }),
    ...registerStashViews(ctx, view => commitView.setBadgeFallback(view)),
    br.createBranchStatusBar(ctx),
    br.createRepositoryStatusBar(ctx),
    trackMenuContext(ctx),
  );

  const mergeEditor = new MergeEditor(context.workspaceState);
  context.subscriptions.push(mergeEditor);
  ctx.openMerge = req => mergeEditor.open(req);

  // a merge of a file ends when its conflict is gone behind its back (e.g. `git merge --abort`)
  context.subscriptions.push(repos.onDidChange(() => {
    for (const uri of mergeEditor.results()) {
      const repo = repos.forUri(uri);
      if (!repo?.changes.some(c => c.status === 'conflict' && repo.abs(c.path) === uri.fsPath)) {
        void mergeEditor.abandon(uri);
      }
    }
  }));

  // -------------------------------------------------------------- commands

  /** The repository a command was invoked on: its root path, or a file or folder inside it (context menus). */
  const givenRepo = (arg?: unknown): Repository | undefined =>
    typeof arg === 'string' ? repos.byRoot(arg) : arg instanceof vscode.Uri ? repos.forResource(arg) : undefined;

  /** Resolves the repository from a command argument or asks the user. */
  const repoOf = async (arg?: unknown): Promise<Repository | undefined> => {
    const r = givenRepo(arg) ?? await repos.pick();
    // no message when the user dismissed the repository picker
    if (!r && !repos.repositories.length) {
      setup.noRepository(ctx);
    }
    return r;
  };

  const withRepo = (fn: (repo: Repository) => unknown) => async (arg?: unknown) => {
    const repo = await repoOf(arg);
    if (repo) {
      await fn(repo);
    }
  };

  const withFile = (fn: (t: files.FileTarget) => unknown) => async (arg?: unknown) => {
    const t = files.targetOf(ctx, arg instanceof vscode.Uri ? arg : undefined);
    if (!t) {
      void vscode.window.showWarningMessage('The file is not under Git version control');
      return;
    }

    await fn(t);
  };

  const reg = (id: string, fn: (...args: any[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      try {
        return await fn(...args);
      } catch (e) {
        void showError(ctx, 'Git operation failed', e);
      }
    }));
  };

  reg('idemGit.commit', () => commitView.focus(undefined, true));
  reg('idemGit.showLog', () => vscode.commands.executeCommand('idemGit.log.focus'));
  reg('idemGit.showConsole', () => output.show());
  // the NOTICE file of the package: the attributions and licences of what the extension includes
  reg('idemGit.showNotices', () => vscode.window.showTextDocument(vscode.Uri.joinPath(context.extensionUri, 'NOTICE')));
  reg('idemGit.builtinMerge.apply', () => applyBuiltinMerge());
  reg('idemGit.refresh', () => repos.scan().then(() => repos.refreshAll()));
  reg('idemGit.branches', (arg?: unknown) => br.showBranchesPopup(ctx, givenRepo(arg)));
  reg('idemGit.selectRepository', () => br.selectRepository(ctx));
  reg('idemGit.repositories', () => showRepositoriesDialog(ctx));
  // what the status bar runs while Git cannot be found
  reg('idemGit.gitMissing', () => (repos.gitMissing ? setup.reportGitMissing() : showRepositoriesDialog(ctx)));
  reg('idemGit.init', (arg?: unknown) => setup.createRepository(ctx, arg instanceof vscode.Uri ? arg : undefined));
  reg('idemGit.clone', () => setup.cloneRepository(ctx));
  reg('idemGit.newBranch', withRepo(r => br.newBranch(ctx, r)));
  reg('idemGit.newTag', withRepo(r => br.newTag(ctx, r)));
  reg('idemGit.checkoutRevision', withRepo(r => br.checkoutTagOrRevision(ctx, r)));
  reg('idemGit.push', withRepo(r => showPushDialog(ctx, r)));
  reg('idemGit.updateProject', withRepo(r => remote.updateProject(ctx, r)));
  reg('idemGit.pull', withRepo(r => remote.pullDialog(ctx, r)));
  reg('idemGit.fetch', withRepo(r => remote.fetch(ctx, r)));
  reg('idemGit.merge', withRepo(r => remote.mergeDialog(ctx, r)));
  reg('idemGit.rebase', withRepo(r => remote.rebaseDialog(ctx, r)));
  reg('idemGit.resetHead', withRepo(r => hist.resetHead(ctx, r)));
  // what the Log has in the menu of a commit, for a commit that is named
  reg('idemGit.cherryPickCommit', withRepo(r => hist.cherryPickCommit(ctx, r)));
  reg('idemGit.revertCommit', withRepo(r => hist.revertCommit(ctx, r)));
  reg('idemGit.interactiveRebaseFrom', withRepo(r => hist.interactiveRebaseFrom(ctx, r)));
  reg('idemGit.stash', withRepo(r => stashDialog(ctx, r)));
  reg('idemGit.unstash', withRepo(r => unstashDialog(ctx, r)));
  reg('idemGit.manageRemotes', withRepo(r => showRemotesDialog(ctx, r)));
  reg('idemGit.continueOperation', withRepo(r => remote.continueOperation(ctx, r)));
  reg('idemGit.abortOperation', withRepo(r => remote.abortOperation(ctx, r)));
  reg('idemGit.skipCommit', withRepo(r => remote.skipCommit(ctx, r)));

  // The palette names the operation that is in progress: a command of its own for each. It is about the
  // repository that is in that operation, and does nothing to one that is in another.
  const forOperation = (op: OperationState, fn: (repo: Repository) => unknown) => async (arg?: unknown) => {
    const inOp = repos.repositories.filter(r => r.head.operation === op);
    const repo = givenRepo(arg) ?? (inOp.length === 1 ? inOp[0] : await repoOf());
    if (!repo) {
      return;
    }
    if (repo.head.operation !== op) {
      void vscode.window.showInformationMessage(`No ${op} is in progress in ${repo.name}`);
      return;
    }

    await fn(repo);
  };

  for (const [id, op] of [
    ['continueRebase', 'rebase'],
    ['commitMerge', 'merge'],
    ['continueCherryPick', 'cherry-pick'],
    ['continueRevert', 'revert'],
  ] as const) {
    reg(`idemGit.${id}`, forOperation(op, r => remote.continueOperation(ctx, r)));
  }

  for (const [id, op] of [
    ['abortRebase', 'rebase'],
    ['abortMerge', 'merge'],
    ['abortCherryPick', 'cherry-pick'],
    ['abortRevert', 'revert'],
  ] as const) {
    reg(`idemGit.${id}`, forOperation(op, r => remote.abortOperation(ctx, r)));
  }

  reg('idemGit.resolveConflicts', async (arg?: unknown) => {
    // the repository the command was invoked on when it has conflicts, else the one that has
    const given = givenRepo(arg);
    const r = (typeof arg === 'string' || (given && conflictCount(given)) ? given : undefined)
      ?? repos.repositories.find(x => conflictCount(x)) ?? await repoOf(arg);
    if (r) {
      await showConflictsDialog(ctx, r);
    }
  });

  reg('idemGit.rollback', async (arg?: unknown, selected?: unknown) => {
    // the Explorer passes the clicked resource and all selected ones; without either it is the file of the editor
    const uris: vscode.Uri[] = Array.isArray(selected) && selected.some(u => u instanceof vscode.Uri)
      ? selected.filter(u => u instanceof vscode.Uri) : arg instanceof vscode.Uri ? [arg] : [];

    const editor = vscode.window.activeTextEditor?.document.uri;
    if (!uris.length && editor && files.targetOf(ctx, editor)) {
      uris.push(editor);
    }

    if (uris.length) {
      await files.rollback(ctx, files.changesUnder(ctx, uris));
    } else {
      const r = await repoOf(arg);
      if (r) {
        await files.rollback(ctx, [[r, r.changes]]);
      }
    }
  });

  // Discard Changes… without a file is about all changes of the repository; the palette has that under its own name,
  // whatever the editor shows
  reg('idemGit.discardAllChanges', withRepo(r => files.rollback(ctx, [[r, r.changes]])));
  reg('idemGit.createPatch', withRepo(r => files.createPatchFromChanges(ctx, r, r.changes)));

  reg('idemGit.applyPatch', withRepo(async r => {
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
  }));

  // current file
  reg('idemGit.showHistory', withFile(t => files.showHistory(ctx, t)));

  reg('idemGit.showHistoryForSelection', withFile(t => {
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
  }));

  reg('idemGit.compareWithSame', withFile(t => files.compareWithSame(ctx, t)));
  reg('idemGit.compareWithRevision', withFile(t => files.compareWithRevision(ctx, t)));
  reg('idemGit.compareWithBranch', withFile(t => files.compareWithBranch(ctx, t)));
  reg('idemGit.add', withFile(t => files.addToVcs(ctx, t.repo, [t.path || '.'])));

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
    reg(`idemGit.${twin}`, () => vscode.commands.executeCommand(`idemGit.${id}`));
  }

  reg('idemGit.addToGitignore', withFile(t => files.ignoreTarget(ctx, t)));
  reg('idemGit.addToExclude', withFile(t => files.ignoreTarget(ctx, t, true)));
  reg('idemGit.toggleHunk', (a?: unknown, b?: unknown, c?: unknown, d?: unknown) => partial.toggle('toggle', a, b, undefined, d));
  // the entry of the line-number menu, which hands over {uri, lineNumber} of the line it was opened on
  reg('idemGit.toggleHunk.atLine', (a?: unknown) => partial.toggle('toggle', a));
  reg('idemGit.includeLines', (a?: unknown, b?: unknown, c?: unknown, d?: unknown) => partial.toggle('include', a, b, c, d));
  reg('idemGit.excludeLines', (a?: unknown, b?: unknown, c?: unknown, d?: unknown) => partial.toggle('exclude', a, b, c, d));

  // the button of the view that opens from a change marker in the gutter: (file, its changes, the one shown)
  reg('idemGit.change.revert', async (uri?: unknown, changes?: unknown, index?: unknown) => {
    const change = Array.isArray(changes) && typeof index === 'number' ? changes[index] as LineChange | undefined : undefined;
    if (uri instanceof vscode.Uri && change) {
      await files.revertGutterChange(ctx, uri, change);
    }
  });

  reg('idemGit.commitFile', async (arg?: unknown, selected?: unknown) => {
    // the Explorer passes the clicked resource and all selected ones; without either it is the file of the editor
    const uris: vscode.Uri[] = Array.isArray(selected) && selected.some(u => u instanceof vscode.Uri)
      ? selected.filter(u => u instanceof vscode.Uri) : arg instanceof vscode.Uri ? [arg] : [];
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
  });

  // Pull… has a twin named Pull, listed in its place while the method is stored (`idemGit.updateMethod`) and
  // nothing is asked: the title of a command cannot change.
  reg('idemGit.updateProjectNow', (...args: unknown[]) => vscode.commands.executeCommand('idemGit.updateProject', ...args));

  // the registered repositories are there at once; scanning a large workspace takes a while
  await repos.load();

  // a merge in the three-pane editor that a reload of the window interrupted leaves its file half merged
  void Promise.all(repos.repositories.map(r => r.refresh({ status: true }).catch(() => undefined))).then(() => mergeEditor.recover(uri => {
    const repo = repos.forUri(uri);
    return !!repo?.changes.some(c => c.status === 'conflict' && repo.abs(c.path) === uri.fsPath);
  })).catch(e => output.appendLine(`Could not check for interrupted merges: ${e}`));

  if (repos.repositories.length) {
    void repos.scan().catch(e => output.appendLine(`Scanning for repositories failed: ${e}`));
  } else {
    await repos.scan();
  }

  if (vscode.workspace.getConfiguration('idemGit').get('fetchOnStartup', false)) {
    for (const r of repos.repositories) {
      if (r.remotes.length) {
        void r.fetch().then(() => r.refresh(), () => undefined);
      }
    }
  }

  context.subscriptions.push(autoFetch(repos));

  if (repos.gitMissing) {
    setup.reportGitMissing();
  }

  void offerToDisableBuiltinGit(context).catch(e => output.appendLine(`Could not disable the built-in Git extension: ${e}`));
}

export function deactivate(): void { /* nothing */ }

/**
 * `idemGit.autoFetch`: fetches all remotes every `idemGit.autoFetchInterval` seconds while the window has the
 * focus. It runs in the background, so it never asks for credentials (a remote that needs them is left to
 * Fetch) and says nothing when it fails.
 */
function autoFetch(repos: RepoManager): vscode.Disposable {
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  const quiet = {
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
  };

  const tick = async () => {
    if (running || !vscode.window.state.focused) {
      return;
    }

    running = true;
    try {
      for (const r of repos.repositories) {
        if (!r.remotes.length || r.head.operation !== 'none') {
          continue;
        }

        await r.run(['fetch', '--prune', '--all', '--recurse-submodules=no'], { env: quiet, silent: true })
          .then(() => r.refresh({ refs: true, status: true }), () => undefined);
      }
    } finally {
      running = false;
    }
  };

  const arm = () => {
    clearInterval(timer);
    timer = undefined;

    const cfg = vscode.workspace.getConfiguration('idemGit');
    if (!cfg.get('autoFetch', false)) {
      return;
    }

    timer = setInterval(() => void tick(), Math.max(30, cfg.get('autoFetchInterval', 180)) * 1000);
  };

  arm();
  const sub = vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration('idemGit.autoFetch') || e.affectsConfiguration('idemGit.autoFetchInterval')) {
      arm();
    }
  });

  return { dispose: () => {
    clearInterval(timer);
    sub.dispose();
  } };
}
