import * as vscode from 'vscode';
import { configureGit } from './git/exec';
import * as setup from './actions/setup';
import { Repository } from './git/repository';
import { RepoManager, gitPathSetting } from './repoManager';
import { ChangelistManager } from './changelists';
import { Ctx, conflictCount, run, showError, status } from './ctx';
import { RevisionContentProvider, SCHEME } from './content';
import { CommitViewProvider } from './views/commitView';
import { LogViewProvider } from './views/logView';
import { ChangesViewProvider } from './views/changesView';
import { mergeConflict, showConflictsDialog, showPushDialog, showRebaseDialog, showRemotesDialog, showRepositoriesDialog } from './views/dialogs';
import { Annotator } from './blame';
import { initIconTheme } from './iconTheme';
import { LineChange, PartialCommit } from './partial';
import { QuickDiff } from './quickDiff';
import { MergeEditor } from './merge/mergeEditor';
import { setupAskpass } from './askpass';
import { trackMenuContext } from './menuContext';
import { offerToDisableBuiltinGit } from './builtinGit';
import * as br from './actions/branches';
import * as hist from './actions/history';
import * as remote from './actions/remote';
import * as files from './actions/files';
import { watchSavedChanges } from './autoStash';
import { registerStashViews, Shelf, stashDialog, unstashDialog } from './actions/stash';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('Git (IDEA Git Console)');
  context.subscriptions.push(output);
  let env: NodeJS.ProcessEnv = {};
  try { env = await setupAskpass(context); } catch (e) { output.appendLine(`askpass unavailable: ${e}`); }
  configureGit({
    path: gitPathSetting(),
    logger: line => output.appendLine(line),
    env,
  });

  context.subscriptions.push(...await initIconTheme(context.extensionUri, context.globalStorageUri));

  const repos = new RepoManager(context.workspaceState);
  const changelists = new ChangelistManager(context.workspaceState);
  const ctx = { context, repos, changelists, output } as Ctx;
  const shelf = new Shelf(ctx);
  const partial = new PartialCommit(repos, context.workspaceState);
  context.subscriptions.push(partial);
  const commitView = new CommitViewProvider(ctx, shelf, partial);
  const logView = new LogViewProvider(ctx);
  ctx.openLogTab = (repo, title, filter, kind) => logView.openTab(repo, title, filter, kind);
  ctx.compareInLog = (repo, ref, base) => logView.openComparison(repo, ref, base);
  ctx.revealInLog = (repo, hash) => logView.reveal(repo, hash);
  const changesView = new ChangesViewProvider(ctx);
  context.subscriptions.push(changesView);
  ctx.showChanges = (repo, title, from, to) => changesView.show(repo, title, from, to);
  ctx.showCommitChanges = (repo, title, files) => changesView.showCommitChanges(repo, title, files);
  ctx.showConflicts = repo => void showConflictsDialog(ctx, repo);
  ctx.mergeConflict = (repo, path) => mergeConflict(ctx, repo, path);
  ctx.showPushDialog = (repo, req) => showPushDialog(ctx, repo, req);
  ctx.showRebaseDialog = (repo, base, onto) => void showRebaseDialog(ctx, repo, base, onto);
  ctx.setCommitMessage = (m, amend) => commitView.setMessage(m, amend);
  ctx.offerCommitMessage = m => commitView.offerMessage(m);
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
    vscode.window.registerWebviewViewProvider(CommitViewProvider.viewId, commitView, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider(LogViewProvider.viewId, logView, { webviewOptions: { retainContextWhenHidden: true } }),
    ...registerStashViews(ctx, shelf, view => commitView.setBadgeFallback(view)),
    br.createBranchStatusBar(ctx),
    br.createRepositoryStatusBar(ctx),
    trackMenuContext(ctx, shelf),
  );

  const mergeEditor = new MergeEditor(context.workspaceState);
  context.subscriptions.push(mergeEditor);
  ctx.openMerge = req => mergeEditor.open(req);
  // a merge of a file ends when its conflict is gone behind its back (e.g. `git merge --abort`)
  context.subscriptions.push(repos.onDidChange(() => {
    for (const uri of mergeEditor.results()) {
      const repo = repos.forUri(uri);
      if (!repo?.changes.some(c => c.status === 'conflict' && repo.abs(c.path) === uri.fsPath)) void mergeEditor.abandon(uri);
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
    if (!r && !repos.repositories.length) setup.noRepository(ctx);
    return r;
  };
  const withRepo = (fn: (repo: Repository) => unknown) => async (arg?: unknown) => {
    const repo = await repoOf(arg);
    if (repo) await fn(repo);
  };
  const withFile = (fn: (t: files.FileTarget) => unknown) => async (arg?: unknown) => {
    const t = files.targetOf(ctx, arg instanceof vscode.Uri ? arg : undefined);
    if (!t) { void vscode.window.showWarningMessage('The file is not under Git version control'); return; }
    await fn(t);
  };
  const reg = (id: string, fn: (...args: any[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      try { return await fn(...args); } catch (e) { void showError(ctx, 'Git operation failed', e); }
    }));
  };

  reg('ideaGit.commit', () => commitView.focus(undefined, true));
  reg('ideaGit.showLog', () => vscode.commands.executeCommand('ideaGit.log.focus'));
  reg('ideaGit.showConsole', () => output.show());
  reg('ideaGit.refresh', () => repos.scan().then(() => repos.refreshAll()));
  reg('ideaGit.branches', (arg?: unknown) => br.showBranchesPopup(ctx, givenRepo(arg)));
  reg('ideaGit.selectRepository', () => br.selectRepository(ctx));
  reg('ideaGit.repositories', () => showRepositoriesDialog(ctx));
  // what the status bar runs while Git cannot be found
  reg('ideaGit.gitMissing', () => (repos.gitMissing ? setup.reportGitMissing() : showRepositoriesDialog(ctx)));
  reg('ideaGit.init', (arg?: unknown) => setup.createRepository(ctx, arg instanceof vscode.Uri ? arg : undefined));
  reg('ideaGit.clone', () => setup.cloneRepository(ctx));
  reg('ideaGit.newBranch', withRepo(r => br.newBranch(ctx, r)));
  reg('ideaGit.newTag', withRepo(r => br.newTag(ctx, r)));
  reg('ideaGit.checkoutRevision', withRepo(r => br.checkoutTagOrRevision(ctx, r)));
  reg('ideaGit.push', withRepo(r => showPushDialog(ctx, r)));
  reg('ideaGit.updateProject', withRepo(r => remote.updateProject(ctx, r)));
  reg('ideaGit.pull', withRepo(r => remote.pullDialog(ctx, r)));
  reg('ideaGit.fetch', withRepo(r => remote.fetch(ctx, r)));
  reg('ideaGit.merge', withRepo(r => remote.mergeDialog(ctx, r)));
  reg('ideaGit.rebase', withRepo(r => remote.rebaseDialog(ctx, r)));
  reg('ideaGit.resetHead', withRepo(r => hist.resetHead(ctx, r)));
  reg('ideaGit.stash', withRepo(r => stashDialog(ctx, r)));
  reg('ideaGit.unstash', withRepo(r => unstashDialog(ctx, r)));
  reg('ideaGit.manageRemotes', withRepo(r => showRemotesDialog(ctx, r)));
  reg('ideaGit.continueOperation', withRepo(r => remote.continueOperation(ctx, r)));
  reg('ideaGit.abortOperation', withRepo(r => remote.abortOperation(ctx, r)));
  reg('ideaGit.skipCommit', withRepo(r => remote.skipCommit(ctx, r)));
  reg('ideaGit.resolveConflicts', async (arg?: unknown) => {
    // the repository the command was invoked on when it has conflicts, else the one that has
    const given = givenRepo(arg);
    const r = (typeof arg === 'string' || (given && conflictCount(given)) ? given : undefined)
      ?? repos.repositories.find(x => conflictCount(x)) ?? await repoOf(arg);
    if (r) await showConflictsDialog(ctx, r);
  });
  reg('ideaGit.rollback', async (arg?: unknown, selected?: unknown) => {
    // the Explorer passes the clicked resource and all selected ones; without either it is the file of the editor
    const uris: vscode.Uri[] = Array.isArray(selected) && selected.some(u => u instanceof vscode.Uri)
      ? selected.filter(u => u instanceof vscode.Uri) : arg instanceof vscode.Uri ? [arg] : [];
    const editor = vscode.window.activeTextEditor?.document.uri;
    if (!uris.length && editor && files.targetOf(ctx, editor)) uris.push(editor);
    if (uris.length) {
      await files.rollback(ctx, files.changesUnder(ctx, uris));
    } else {
      const r = await repoOf(arg);
      if (r) await files.rollback(ctx, [[r, r.changes]]);
    }
  });
  reg('ideaGit.createPatch', withRepo(r => files.createPatchFromChanges(ctx, r, r.changes)));
  reg('ideaGit.applyPatch', withRepo(async r => {
    const [uri] = (await vscode.window.showOpenDialog({ title: 'Apply Patch', filters: { Patch: ['patch', 'diff'] }, defaultUri: vscode.Uri.file(r.root) })) ?? [];
    if (!uri) return;
    const patch = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
    // as Unshelve: a patch that only applies with conflicts leaves them to be resolved in the Conflicts dialog
    const done = await run(ctx, r, 'Applying patch…', async () => {
      await r.applyPatch(patch, { threeWay: true });
      await r.run(['reset', '-q'], { okCodes: [1] });
    }, { failTitle: 'Could not apply the patch', operation: 'Apply Patch' });
    if (done.ok) void vscode.window.showInformationMessage('Patch applied');
  }));
  reg('ideaGit.shelveSilently', async () => {
    let any = false;
    for (const r of repos.repositories) {
      const changes = r.changes.filter(c => c.status !== 'untracked' && changelists.listOf(r.root, c.path) === changelists.active.id);
      if (changes.length) { any = true; await shelf.shelve(r, changes, changelists.active.name); }
    }
    if (!any) void vscode.window.showInformationMessage(`There are no changes to shelve in the changelist '${changelists.active.name}'`);
  });
  reg('ideaGit.shelveChanges', () => commitView.shelveChanges());

  // current file
  reg('ideaGit.showHistory', withFile(t => files.showHistory(ctx, t)));
  reg('ideaGit.showHistoryForSelection', withFile(t => {
    const ed = vscode.window.activeTextEditor;
    // the selection is the active editor's: it says nothing about another file the menu was opened on
    if (!ed || ed.document.uri.fsPath !== t.repo.abs(t.path)) return;
    const s = ed.selection.start.line + 1;
    const e = ed.selection.end.line + 1 - (ed.selection.end.character === 0 && ed.selection.end.line > ed.selection.start.line ? 1 : 0);
    ctx.openLogTab(t.repo, `History: ${t.path.split('/').pop()} (${s}–${e})`, { paths: [t.path], lines: { start: s, end: e } }, 'history');
  }));
  reg('ideaGit.compareWithSame', withFile(t => files.compareWithSame(ctx, t)));
  reg('ideaGit.compareWithRevision', withFile(t => files.compareWithRevision(ctx, t)));
  reg('ideaGit.compareWithBranch', withFile(t => files.compareWithBranch(ctx, t)));
  reg('ideaGit.add', withFile(t => files.addToVcs(ctx, t.repo, [t.path || '.'])));
  reg('ideaGit.addToGitignore', withFile(t => files.ignoreTarget(ctx, t)));
  reg('ideaGit.addToExclude', withFile(t => files.ignoreTarget(ctx, t, true)));
  reg('ideaGit.toggleHunk', (a?: unknown, b?: unknown) => partial.toggle('toggle', a, b));
  reg('ideaGit.includeLines', (a?: unknown, b?: unknown, c?: unknown) => partial.toggle('include', a, b, c));
  reg('ideaGit.excludeLines', (a?: unknown, b?: unknown, c?: unknown) => partial.toggle('exclude', a, b, c));
  // the button of the view that opens from a change marker in the gutter: (file, its changes, the one shown)
  reg('ideaGit.change.toggle', async (uri?: unknown, changes?: unknown, index?: unknown) => {
    const change = Array.isArray(changes) && typeof index === 'number' ? changes[index] as LineChange | undefined : undefined;
    if (!(uri instanceof vscode.Uri) || !change) return;
    const included = await partial.toggleChange(uri, change);
    if (included === undefined) return;
    status(included ? 'Changes included in the commit' : 'Changes excluded from the commit');
    // VS Code closes the view once a button of it has run; it is opened again on the same change, to go on to the next one
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.toString() !== uri.toString()) return;
    const line = Math.max(0, change.modifiedStartLineNumber - 1);
    setTimeout(() => {
      if (vscode.window.activeTextEditor !== editor) return;
      editor.selection = new vscode.Selection(line, 0, line, 0);
      void vscode.commands.executeCommand('editor.action.dirtydiff.next').then(undefined, () => undefined);
    }, 50);
  });
  reg('ideaGit.commitFile', async (arg?: unknown, selected?: unknown) => {
    // the Explorer passes the clicked resource and all selected ones; without either it is the file of the editor
    const uris: vscode.Uri[] = Array.isArray(selected) && selected.some(u => u instanceof vscode.Uri)
      ? selected.filter(u => u instanceof vscode.Uri) : arg instanceof vscode.Uri ? [arg] : [];
    if (!uris.length) {
      const t = files.targetOf(ctx);
      if (t) uris.push(vscode.Uri.file(t.repo.abs(t.path)));
    }
    if (!uris.some(u => files.targetOf(ctx, u))) { void vscode.window.showWarningMessage('The file is not under Git version control'); return; }
    // only these files (a folder: the changed files inside) are checked in the Commit view
    commitView.focus(files.changesUnder(ctx, uris).flatMap(([r, changes]) => changes.map(c => ({ repo: r.root, path: c.path }))));
  });

  // The IDEA keymap (`ideaGit.ideaKeymap`) binds its keys to twins of these commands, which menus and the palette
  // list in their place while the keymap is on: VS Code shows a command's keybinding whether or not the
  // binding's `when` holds, so the commands themselves must not carry a shortcut that is switched off.
  for (const id of ['commit', 'showLog', 'push', 'updateProject', 'branches', 'shelveSilently', 'shelf.unshelveSilently']) {
    reg(`ideaGit.keymap.${id}`, (...args: unknown[]) => vscode.commands.executeCommand(`ideaGit.${id}`, ...args));
  }
  // Pull… has twins named Pull, listed in its place while the method is stored (`ideaGit.updateMethod`) and
  // nothing is asked: the title of a command cannot change.
  for (const id of ['ideaGit.updateProjectNow', 'ideaGit.keymap.updateProjectNow']) {
    reg(id, (...args: unknown[]) => vscode.commands.executeCommand('ideaGit.updateProject', ...args));
  }

  // the registered repositories are there at once; scanning a large workspace takes a while
  await repos.load();
  // a merge in the three-pane editor that a reload of the window interrupted leaves its file half merged
  void Promise.all(repos.repositories.map(r => r.refresh({ status: true }).catch(() => undefined))).then(() => mergeEditor.recover(uri => {
    const repo = repos.forUri(uri);
    return !!repo?.changes.some(c => c.status === 'conflict' && repo.abs(c.path) === uri.fsPath);
  })).catch(e => output.appendLine(`Could not check for interrupted merges: ${e}`));
  if (repos.repositories.length) void repos.scan().catch(e => output.appendLine(`Scanning for repositories failed: ${e}`));
  else await repos.scan();
  if (vscode.workspace.getConfiguration('ideaGit').get('fetchOnStartup', false)) {
    for (const r of repos.repositories) if (r.remotes.length) void r.fetch().then(() => r.refresh(), () => undefined);
  }
  context.subscriptions.push(autoFetch(repos));
  if (repos.gitMissing) setup.reportGitMissing();
  void offerToDisableBuiltinGit(context).catch(e => output.appendLine(`Could not disable the built-in Git extension: ${e}`));
}

export function deactivate(): void { /* nothing */ }

/**
 * `ideaGit.autoFetch`: fetches all remotes every `ideaGit.autoFetchInterval` seconds while the window has the
 * focus. It runs in the background, so it never asks for credentials (a remote that needs them is left to
 * Fetch) and says nothing when it fails.
 */
function autoFetch(repos: RepoManager): vscode.Disposable {
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  const quiet = { GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' };
  const tick = async () => {
    if (running || !vscode.window.state.focused) return;
    running = true;
    try {
      for (const r of repos.repositories) {
        if (!r.remotes.length || r.head.operation !== 'none') continue;
        await r.run(['fetch', '--prune', '--all', '--recurse-submodules=no'], { env: quiet, silent: true }).then(() => r.refresh({ refs: true, status: true }), () => undefined);
      }
    } finally { running = false; }
  };
  const arm = () => {
    clearInterval(timer);
    timer = undefined;
    const cfg = vscode.workspace.getConfiguration('ideaGit');
    if (!cfg.get('autoFetch', false)) return;
    timer = setInterval(() => void tick(), Math.max(30, cfg.get('autoFetchInterval', 180)) * 1000);
  };
  arm();
  const sub = vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('ideaGit.autoFetch') || e.affectsConfiguration('ideaGit.autoFetchInterval')) arm(); });
  return { dispose: () => { clearInterval(timer); sub.dispose(); } };
}
