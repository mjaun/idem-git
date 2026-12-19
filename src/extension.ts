import * as vscode from 'vscode';
import { configureGit } from './git/exec';
import * as setup from './actions/setup';
import { RepoManager, gitPathSetting } from './repos/repoManager';
import { Ctx } from './ctx';
import { RevisionContentProvider, SCHEME } from './content';
import { CommitViewProvider } from './views/commitView';
import { LogViewProvider } from './views/logView';
import { ChangesViewProvider } from './views/changesView';
import { showConflictsDialog } from './views/dialogs/conflicts';
import { showPushDialog } from './views/dialogs/push';
import { showRebaseDialog } from './views/dialogs/rebase';
import { mergeConflict } from './merge/resolve';
import { Annotator } from './features/blame';
import { initIconTheme } from './views/iconTheme';
import { PartialCommit } from './features/partial';
import { QuickDiff } from './features/quickDiff';
import { ExplorerDecorations } from './features/explorerDecorations';
import { MergeEditor } from './merge/mergeEditor';
import { setupAskpass } from './features/askpass';
import { trackMenuContext } from './features/menuContext';
import { offerToDisableBuiltinGit } from './features/builtinGit';
import * as br from './actions/branches';
import { watchSavedChanges } from './features/autoStash';
import { registerStashViews } from './actions/stash';
import { registerCommands } from './commands';
import { initTrash } from './trash';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('Git (Idem Git Console)');
  context.subscriptions.push(output);
  initTrash(line => output.appendLine(line));

  await setUpGit(context, output);
  context.subscriptions.push(...await initIconTheme(context.extensionUri, context.globalStorageUri));

  const repos = new RepoManager(context.workspaceState);
  // what the changelists of earlier versions stored
  void context.workspaceState.update('idemGit.changelists', undefined);

  // The views take `ctx`, and `ctx` has the ways into the views: these only look the views up when they are
  // called, which is after all of them exist.
  const ctx: Ctx = {
    context,
    repos,
    output,
    openLogTab: (repo, title, filter, kind) => logView.openTab(repo, title, filter, kind),
    compareInLog: (repo, ref, base) => logView.openComparison(repo, ref, base),
    revealInLog: (repo, hash) => logView.reveal(repo, hash),
    showChanges: (repo, title, from, to) => changesView.show(repo, title, from, to),
    showMergeBaseChanges: (repo, title, ref) => changesView.showMergeBase(repo, title, ref),
    showCommitChanges: (repo, title, files) => changesView.showCommitChanges(repo, title, files),
    showConflicts: (repo, cause) => void showConflictsDialog(ctx, repo, cause),
    mergeConflict: (repo, path) => mergeConflict(ctx, repo, path),
    openMerge: req => mergeEditor.open(req),
    showPushDialog: (repo, req) => showPushDialog(ctx, repo, req),
    showRebaseDialog: (repo, base, onto) => void showRebaseDialog(ctx, repo, base, onto),
    setCommitMessage: (m, amend) => commitView.setMessage(m, amend),
    focusCommit: () => commitView.focus(),
    startFixup: (repo, commit) => commitView.startFixup(repo, commit),
  };

  const partial = new PartialCommit(repos, context.workspaceState);
  context.subscriptions.push(partial);
  const commitView = new CommitViewProvider(ctx, partial);
  const logView = new LogViewProvider(ctx);
  const changesView = new ChangesViewProvider(ctx);
  context.subscriptions.push(changesView);

  registerProviders(ctx, commitView, logView, changesView);
  const mergeEditor = createMergeEditor(ctx);

  registerCommands(ctx, commitView, partial);

  await start(ctx, mergeEditor);
}

export function deactivate(): void { /* nothing */ }

/** Tells the Git runner where Git is, where its commands are logged and how it asks for credentials. */
async function setUpGit(context: vscode.ExtensionContext, output: vscode.OutputChannel): Promise<void> {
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
}

/**
 * Registers what VS Code asks for content, decorations and views: blame, the content of revisions, the change
 * markers, the Explorer decorations, the webview views, the stash views and the status bar.
 */
function registerProviders(
  ctx: Ctx, commitView: CommitViewProvider, logView: LogViewProvider, changesView: ChangesViewProvider,
): void {
  const { context, repos } = ctx;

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
    vscode.window.registerWebviewViewProvider(ChangesViewProvider.viewId, changesView, { webviewOptions: { retainContextWhenHidden: true } }),
    ...registerStashViews(ctx, view => commitView.setBadgeFallback(view)),
    br.createBranchStatusBar(ctx),
    br.createRepositoryStatusBar(ctx),
    trackMenuContext(ctx),
  );
}

/** Creates the three-pane merge editor. */
function createMergeEditor(ctx: Ctx): MergeEditor {
  const { context, repos } = ctx;

  const mergeEditor = new MergeEditor(context.workspaceState);
  context.subscriptions.push(mergeEditor);

  // a merge of a file ends when its conflict is gone behind its back (e.g. `git merge --abort`)
  context.subscriptions.push(repos.onDidChange(() => {
    for (const uri of mergeEditor.results()) {
      if (!isInConflict(repos, uri)) {
        void mergeEditor.abandon(uri);
      }
    }
  }));

  return mergeEditor;
}

/** Whether the file is one of the conflicts of its repository. */
function isInConflict(repos: RepoManager, uri: vscode.Uri): boolean {
  const repo = repos.forUri(uri);
  return !!repo?.changes.some(c => c.status === 'conflict' && repo.abs(c.path) === uri.fsPath);
}

/** Loads the repositories and starts what runs in the background. */
async function start(ctx: Ctx, mergeEditor: MergeEditor): Promise<void> {
  const { context, repos, output } = ctx;

  // the registered repositories are there at once; scanning a large workspace takes a while
  await repos.load();

  // a merge in the three-pane editor that a reload of the window interrupted leaves its file half merged
  void Promise.all(repos.repositories.map(r => r.refresh({ status: true }).catch(() => undefined)))
    .then(() => mergeEditor.recover(uri => isInConflict(repos, uri)))
    .catch(e => output.appendLine(`Could not check for interrupted merges: ${e}`));

  if (repos.repositories.length) {
    void repos.scan().catch(e => output.appendLine(`Scanning for repositories failed: ${e}`));
  } else {
    await repos.scan();
    await repos.loaded();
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
