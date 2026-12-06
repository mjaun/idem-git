import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ConflictCause, Ctx, PushRequest, RunResult, cfg, conflictCount, isGitError, run, sameOperation, showError, status,
} from '../ctx';
import { Repository } from '../git/repository';
import { Change, Commit, RebaseTodoEntry, Ref } from '../git/types';
import { Channel, channel, plural, shortHash, validateRefName } from '../util';
import {
  ConflictSide, ConflictsToHost, ConflictsToWebview, PathSel, PathsToHost, PathsToWebview, PushChoice, PushToHost, PushToWebview,
  RebaseToHost, RebaseToWebview, RemotesToHost, RemotesToWebview, RepositoriesToHost, RepositoriesToWebview,
} from '../protocol';
import { setupWebview } from '../iconTheme';
import { runSetupAction as runSetupLink } from '../actions/setup';
import { openChangeDiff, revUri } from '../content';
import { pull } from '../actions/branches';
import { continueOperation, noRemotes } from '../actions/remote';
import { undoable, rewrittenWithoutUndo } from '../actions/history';
import { withSavedChanges } from '../autoStash';

function createPanel(ctx: Ctx, id: string, title: string, script: string): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(id, title, { viewColumn: vscode.ViewColumn.Active }, {
    enableScripts: true, retainContextWhenHidden: true,
  });
  panel.iconPath = new vscode.ThemeIcon('git-commit') as any;

  const setup = setupWebview(panel.webview, ctx.context.extensionUri, script, title);
  panel.onDidDispose(() => setup.dispose());

  return panel;
}

/**
 * Diffs of the files listed in a dialog. They open beside the dialog and leave it the focus, so that the
 * dialog is not buried under them, and they go away with the dialog (unless the user kept the tab).
 */
function dialogDiffs(
  panel: vscode.WebviewPanel,
): (repo: Repository, change: Change, from: string | undefined, to: string) => Promise<void> {
  const opened = new Set<string>();
  const key = (left: vscode.Uri, right: vscode.Uri) => `${left.toString()}\n${right.toString()}`;

  panel.onDidDispose(() => {
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs)
      .filter(t => t.isPreview && t.input instanceof vscode.TabInputTextDiff && opened.has(key(t.input.original, t.input.modified)));
    if (tabs.length) {
      void vscode.window.tabGroups.close(tabs, true).then(undefined, () => undefined);
    }
  });

  return async (repo, change, from, to) => {
    const { left, right } = await openChangeDiff(repo, change, from, to, {
      preview: true,
      preserveFocus: true,
      viewColumn: vscode.ViewColumn.Beside,
    });
    opened.add(key(left, right));
  };
}

// ================================================================== Paths filter of the Git Log

let pathsPanel: vscode.WebviewPanel | undefined;

/**
 * "Select in Tree…": the tracked files of the repositories as a tree with checkboxes, in an editor tab
 * (the Git Log is often too low for a tree). `selected` is ticked at first; `onSelect` gets the ticked paths.
 */
export function showPathsDialog(
  ctx: Ctx, repos: Repository[], selected: PathSel[], onSelect: (paths: PathSel[]) => void,
): void {
  pathsPanel?.dispose();

  const trees = Promise.all(repos.map(async r => ({ root: r.root, name: r.name, files: await r.trackedFiles() })));
  trees.catch(() => undefined); // reported when the page asks for them

  const panel = pathsPanel = createPanel(ctx, 'idemGit.paths', 'Select Paths to Filter by', 'paths');
  panel.onDidDispose(() => {
    if (pathsPanel === panel) {
      pathsPanel = undefined;
    }
  });

  const page = channel<PathsToWebview, PathsToHost>(panel.webview);
  page.onMessage(async m => {
    try {
      if (m.type === 'ready') {
        void page.post({ type: 'state', repos: await trees, selected });
      } else if (m.type === 'select') {
        panel.dispose();
        onSelect(m.paths);
      } else if (m.type === 'cancel') {
        panel.dispose();
      }
    } catch (e) {
      panel.dispose();
      void showError(ctx, 'Could not list the files', e);
    }
  });
}

// ================================================================== Repositories

let repositoriesPanel: vscode.WebviewPanel | undefined;

/**
 * "Repositories": the registered repositories, in their order and with their colours, and the unregistered
 * ones a scan of the workspace finds.
 * Changes are stored at once (in the workspace state, see `RepoManager`).
 */
export function showRepositoriesDialog(ctx: Ctx): void {
  if (repositoriesPanel) {
    repositoriesPanel.reveal();
    return;
  }

  const repos = ctx.repos;
  const panel = repositoriesPanel = createPanel(ctx, 'idemGit.repositories', 'Repositories', 'repositories');
  const page = channel<RepositoriesToWebview, RepositoriesToHost>(panel.webview);
  let disposed = false;
  let scanning = false;
  const home = os.homedir();

  /** The path as the user reads it: relative to the workspace folder it is in, with `~` for the home directory. */
  const display = (root: string) => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const folder = folders.find(f => root === f.uri.fsPath || root.startsWith(f.uri.fsPath + path.sep));
    if (folder) {
      const rel = path.relative(folder.uri.fsPath, root);
      return folders.length > 1 ? path.join(folder.name, rel) : rel || '.';
    }

    return root === home || root.startsWith(home + path.sep) ? '~' + root.slice(home.length) : root;
  };

  const send = () => {
    if (disposed) {
      return;
    }

    void page.post({
      type: 'state', auto: repos.auto, scanning, gitMissing: repos.gitMissing,
      entries: repos.entries().map(e => ({ ...e, name: path.basename(e.root), path: display(e.root) })),
    });
  };

  const scan = async () => {
    scanning = true;
    send();
    try {
      await repos.scan(true);
    } finally {
      scanning = false;
      send();
    }
  };

  const sub = repos.onDidChangeRegistration(send);

  // Git being found or lost changes what the list can tell
  let gitMissing = repos.gitMissing;
  const sub2 = repos.onDidChange(() => {
    if (repos.gitMissing !== gitMissing) {
      gitMissing = repos.gitMissing;
      send();
    }
  });

  panel.onDidDispose(() => {
    disposed = true;
    sub.dispose();
    sub2.dispose();
    if (repositoriesPanel === panel) {
      repositoriesPanel = undefined;
    }
  });

  page.onMessage(async m => {
    try {
      switch (m.type) {
        case 'ready': case 'rescan':
          await scan();
          break;
        case 'register':
          await repos.register(m.roots);
          break;
        case 'unregister':
          await repos.unregister(m.roots);
          break;
        case 'reorder':
          await repos.reorder(m.roots);
          break;
        case 'setColor':
          await repos.setColor(m.roots, m.color ?? undefined);
          break;
        case 'setAuto':
          scanning = true;
          try {
            await repos.setAuto(!!m.value);
          } finally {
            scanning = false;
            send();
          }
          break;
        case 'add': {
          // the folder picker of File > Open Folder…
          const [uri] = (await vscode.window.showOpenDialog({
            title: 'Add Repository', openLabel: 'Add Repository', canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
            defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
          })) ?? [];
          if (!uri) {
            break;
          }

          const root = await repos.add(uri.fsPath);
          if (!root) {
            void vscode.window.showWarningMessage(`No Git repository was found in ${uri.fsPath}`);
          } else if (!disposed) {
            void page.post({ type: 'select', root });
          }
          break;
        }
        case 'setup':
          await runSetupLink(ctx, m.id);
          if (m.id === 'retry') {
            send();
          }
          break;
        case 'close':
          panel.dispose();
          break;
      }
    } catch (e) {
      send();
      void showError(ctx, 'Could not change the repositories', e);
    }
  });
}

// ================================================================== Remotes

let remotesPanel: { panel: vscode.WebviewPanel; show(repo: Repository): void } | undefined;

/** Why a remote cannot be named so, if it cannot. */
function remoteNameError(name: string, others: string[]): string | undefined {
  if (!name) {
    return 'Enter the name of the remote';
  }
  if (!/^[\w.-]+$/.test(name) || name.startsWith('.') || name.startsWith('-') || name.endsWith('.')
    || name.includes('..') || name.endsWith('.lock')) {
    return 'Invalid remote name';
  }

  return others.includes(name) ? `Remote '${name}' already exists` : undefined;
}

/**
 * "Git Remotes": the remotes of a repository with their URLs, to add, edit and remove them. There is one
 * such window: opened for another repository it shows that one.
 */
export function showRemotesDialog(ctx: Ctx, repo: Repository): void {
  if (remotesPanel) {
    remotesPanel.show(repo);
    return;
  }

  const several = () => ctx.repos.repositories.length > 1;
  const titleOf = () => (several() ? `Git Remotes of ${repo.name}` : 'Git Remotes');
  const panel = createPanel(ctx, 'idemGit.remotes', titleOf(), 'remotes');
  const page = channel<RemotesToWebview, RemotesToHost>(panel.webview);
  let disposed = false;
  let ready = false;
  let sent = 0;

  /** `reset`: the page starts anew, for the repository it is opened for. */
  const send = async (reset = false) => {
    const n = ++sent;
    const remotes = await repo.remoteUrls().catch(() => []);

    // a later request has the newer list
    if (disposed || n !== sent) {
      return;
    }

    panel.title = titleOf();
    await page.post({ type: 'state', reset, repo: several() ? repo.name : undefined, remotes });
  };

  const self = remotesPanel = {
    panel,
    show(other: Repository) {
      const changed = other !== repo;
      repo = other;
      panel.reveal();
      if (changed && ready) {
        void open().catch(() => undefined);
      }
    },
  };

  const sub = ctx.repos.onDidChange(e => {
    // the repository of the window is no longer one of the extension's
    if (!ctx.repos.repositories.includes(repo)) {
      panel.dispose();
    } else if (ready && (!e.repo || e.repo === repo)) {
      void send();
    }
  });

  panel.onDidDispose(() => {
    disposed = true;
    sub.dispose();
    if (remotesPanel === self) {
      remotesPanel = undefined;
    }
  });

  /** Asks for name and URL, one after the other; `cur` is the remote that is edited. */
  const ask = async (cur?: { name: string; fetchUrl: string }) => {
    const remotes = await repo.remoteUrls();
    const others = remotes.map(r => r.name).filter(n => n !== cur?.name);
    const title = cur ? `Edit Remote '${cur.name}'` : 'Define Remote';

    // the first remote of a repository is "origin" by convention
    const name = (await vscode.window.showInputBox({
      title,
      prompt: 'Name',
      value: cur?.name ?? (remotes.length ? '' : 'origin'),
      validateInput: v => remoteNameError(v.trim(), others),
    }))?.trim();
    if (!name) {
      return;
    }

    const url = (await vscode.window.showInputBox({
      title,
      prompt: 'URL',
      value: cur?.fetchUrl,
      placeHolder: 'https://example.com/repository.git',
      validateInput: v => (v.trim() ? undefined : 'Enter the URL of the remote'),
    }))?.trim();
    if (!url) {
      return;
    }

    if (!cur) {
      const r = await run(ctx, repo, 'Adding remote…', () => repo.run(['remote', 'add', name, url]), {
        failTitle: 'Could not add remote',
      });
      if (r.ok) {
        status(`Added remote ${name}`);
      }
    } else if (name !== cur.name || url !== cur.fetchUrl) {
      await run(ctx, repo, 'Changing remote…', async () => {
        if (name !== cur.name) {
          await repo.run(['remote', 'rename', cur.name, name]);
        }

        if (url !== cur.fetchUrl) {
          await repo.run(['remote', 'set-url', name, url]);
        }
      }, { failTitle: 'Could not change remote' });
    }

    await send();
    if (!disposed) {
      await page.post({ type: 'select', name });
    }
  };

  /** Shows the remotes of the repository. Nothing to list: what is left to do is to define the first remote. */
  const open = async () => {
    await send(true);
    if (!disposed && !(await repo.remoteUrls()).length) {
      await ask();
    }
  };

  page.onMessage(async m => {
    try {
      switch (m.type) {
        case 'ready':
          ready = true;
          await open();
          break;
        case 'add':
          await ask();
          break;
        case 'edit': {
          const cur = (await repo.remoteUrls()).find(r => r.name === m.name);
          if (cur) {
            await ask(cur);
          } else {
            await send();
          }
          break;
        }
        case 'remove': {
          const name = m.name;
          const ok = await vscode.window.showWarningMessage(
            'Remove Remote',
            { modal: true, detail: `Remove remote ${name}?\n\nIts remote branches go with it.` },
            'Remove',
          );
          if (!ok) {
            break;
          }

          const r = await run(ctx, repo, 'Removing remote…', () => repo.run(['remote', 'remove', name]), {
            failTitle: 'Could not remove remote',
          });
          if (r.ok) {
            status(`Removed remote ${name}`);
          }

          await send();
          break;
        }
        case 'close':
          panel.dispose();
          break;
      }
    } catch (e) {
      void send();
      void showError(ctx, 'Could not change the remotes', e);
    }
  });
}

// ================================================================== Push

/** What an open Push dialog works with: what it was opened for, and what changes while it is open. */
interface PushDialog {
  readonly ctx: Ctx;
  readonly repo: Repository;
  readonly req: PushRequest;
  readonly panel: vscode.WebviewPanel;
  readonly page: Channel<PushToWebview, PushToHost>;
  readonly openDiff: ReturnType<typeof dialogDiffs>;

  /** The local branch that is pushed, and its ref as it was when the dialog opened. */
  readonly branch: string;
  readonly local: Ref | undefined;

  /** What is pushed (the branch, or the commit of "Push All up to Here…"), and how the dialog names it. */
  readonly source: string;
  readonly sourceLabel: string;

  /** Where it is pushed to: the user can change both. */
  remote: string;
  target: string;

  /** The commits that are listed. */
  commits: Commit[];
  disposed: boolean;

  /** What the listed commits were computed from: the dialog is stale when these move. */
  shown: string;

  /**
   * Pushing and fetching take a while: until one is done the page shows it and disables its buttons, and
   * another one (a second click, Ctrl+Enter) is not started.
   */
  busy: boolean;

  /** Stops the push or fetch that is running: what Cancel does meanwhile. */
  abort: AbortController;
}

export function showPushDialog(ctx: Ctx, repo: Repository, req: PushRequest = {}): void {
  const branch = req.branch ?? repo.head.branch;
  // a commit is pushed as (part of) a branch: without one there is no target that is meant, also for "Push All up to Here…"
  if (!branch) {
    void vscode.window.showWarningMessage('Cannot push: detached HEAD. Check out a branch first.');
    return;
  }
  if (!repo.remotes.length) {
    noRemotes(repo, 'push');
    return;
  }

  const local = branch ? repo.findRef(branch) : undefined;
  const source = req.upTo ?? branch!;
  const sourceLabel = branch ?? shortHash(source);

  const remote = local?.upstream && !local.upstreamGone ? local.upstream.slice(0, local.upstream.indexOf('/'))
    : repo.remotes.includes('origin') ? 'origin'
    : repo.remotes[0];
  const target = local?.upstream && !local.upstreamGone
    ? local.upstream.slice(remote.length + 1)
    : branch ?? 'main';

  const panel = createPanel(
    ctx,
    'idemGit.push',
    ctx.repos.repositories.length > 1 ? `Push Commits to ${repo.name}` : 'Push Commits',
    'push',
  );
  const d: PushDialog = {
    ctx, repo, req, panel, page: channel(panel.webview), openDiff: dialogDiffs(panel),
    branch, local, source, sourceLabel,
    remote, target,
    commits: [], disposed: false, shown: '', busy: false, abort: new AbortController(),
  };

  // the branch or its target moved while the dialog is open (a commit, a fetch, …): list the commits again
  const sub = repo.onDidChange(() => {
    if (d.shown && pushTips(d) !== d.shown) {
      void sendPushState(d, false).catch(() => undefined);
    }
  });

  panel.onDidDispose(() => {
    d.disposed = true;
    sub.dispose();
  });

  d.page.onMessage(async m => {
    try {
      await handlePushMessage(d, m);
    } catch (e) {
      void showError(ctx, 'Push failed', e);
    }
  });
}

/** Where the pushed branch and its target are: see `PushDialog.shown`. */
function pushTips(d: PushDialog): string {
  const { repo, branch, source, remote, target } = d;
  return `${branch ? repo.findRef(branch)?.hash : source} ${repo.findRef(`${remote}/${target}`)?.hash}`;
}

/** The names of the branches of the remote the dialog pushes to, without the name of the remote. */
function pushTargetBranches(d: PushDialog): string[] {
  const { repo, remote } = d;
  return repo.remoteBranches.filter(b => b.remote === remote).map(b => b.name.slice(remote.length + 1));
}

/** Lists the commits that a push to the target would send, and shows them with the target in the page. */
async function sendPushState(d: PushDialog, refresh = true): Promise<void> {
  const { repo, req, local, branch, source } = d;

  d.shown = ''; // no second listing for the changes this one sees
  if (refresh) {
    await repo.refresh({ refs: true });
  }

  const { remote, target } = d;
  const targetRef = repo.findRef(`${remote}/${target}`);
  const at = pushTips(d);
  const list = await repo.outgoing(source, targetRef?.name);

  let behind = 0;
  if (targetRef) {
    const r = await repo.run(['rev-list', '--count', `${source}..${targetRef.name}`], { silent: true, okCodes: [128] });
    behind = Number(r.stdout.trim()) || 0;
  }

  // "Push All up to Here…" of a commit the target has already: nothing is rejected, there is nothing to push
  const contained = !!req.upTo && !!targetRef && behind > 0 && list.length === 0 && await repo.isAncestor(source, targetRef.name);
  if (contained) {
    behind = 0;
  }

  if (d.disposed) {
    return;
  }

  d.commits = list;
  d.shown = at;

  void d.page.post({
    type: 'state', repo: repo.name, root: repo.root, source: d.sourceLabel, remote: d.remote, target: d.target, remotes: repo.remotes,
    remoteBranches: pushTargetBranches(d),
    isNew: !targetRef, setUpstream: !!branch && !(local?.upstream && !local.upstreamGone), commits: d.commits, behind,
  });
}

/** Runs a push or fetch as the one thing the dialog is busy with: see `PushDialog.busy`. */
async function exclusiveInPushDialog(d: PushDialog, label: string, fn: () => Promise<void>): Promise<void> {
  if (d.busy) {
    return;
  }

  d.busy = true;
  d.abort = new AbortController();
  void d.page.post({ type: 'busy', label });

  try {
    await fn();
  } finally {
    d.busy = false;
    if (!d.disposed) {
      void d.page.post({ type: 'busy' });
    }
  }
}

/** Fetches the remote of the dialog; Cancel of the dialog stops it. */
async function fetchForPush(d: PushDialog): Promise<void> {
  const { ctx, repo } = d;
  await run(ctx, repo, 'Fetching…', io => repo.fetch(d.remote, {}, io), { failTitle: 'Fetch failed', cancellable: d.abort.signal });
}

/** Pushes as the dialog says. The dialog closes when that worked; a rejected push offers the ways out. */
async function doPush(d: PushDialog, o: PushChoice): Promise<void> {
  const { ctx, repo, req, branch, local, source, sourceLabel, remote, target } = d;

  if (o.force) {
    const ok = await vscode.window.showWarningMessage('Force Push', {
      modal: true, detail: `Force push to ${remote}/${target}? This may overwrite commits on the remote.`,
    }, 'Force Push');
    if (!ok) {
      return;
    }
  }

  const isNew = !repo.findRef(`${remote}/${target}`);
  if (req.upTo && !o.force && !isNew && await repo.isAncestor(source, `${remote}/${target}`)) {
    void vscode.window.showInformationMessage(`Nothing to push: ${remote}/${target} has commit ${shortHash(source)} already.`);
    return;
  }

  // a branch that has an upstream keeps it, also when it is pushed to another name this once
  const setUpstream = !!branch && !req.upTo && !(local?.upstream && !local.upstreamGone);
  const n = d.commits.length;
  const r = await run(
    ctx,
    repo,
    'Pushing…',
    io => repo.push({ remote, branch: source, target, force: o.force, setUpstream, tags: o.tags, noVerify: o.noVerify }, io),
    { quietError: true, cancellable: d.abort.signal },
  );
  if (r.ok) {
    d.panel.dispose();

    const where = `${remote}/${target}`;
    const msg = o.force ? `Force pushed ${sourceLabel} to ${where}`
      : isNew ? `Pushed ${sourceLabel} to new branch ${where}`
      : n === 0 ? 'Everything is up to date'
      : `Pushed ${plural(n, 'commit')} to ${where}`;
    void vscode.window.showInformationMessage(msg);
    return;
  }

  if (r.cancelled) {
    return;
  }

  await pushFailed(d, o, r.error);
}

/** A push that Git or the remote refused: tells why, and offers what helps (fetch, merge, rebase, force push). */
async function pushFailed(d: PushDialog, o: PushChoice, error: unknown): Promise<void> {
  const err = isGitError(error) ? error.stdout + error.stderr : String(error);

  if (o.force && /stale info/.test(err)) {
    return forcePushStale(d);
  }

  if (o.force && /\[remote rejected\]|non-fast-forward|denying/.test(err)) {
    // the server itself refuses to have commits replaced (receive.denyNonFastForwards, a protected branch):
    // merging, rebasing or forcing again does not change that
    void vscode.window.showErrorMessage('Force Push Refused', {
      modal: true,
      detail: `${d.remote} does not allow replacing the commits of ${d.target}: it refuses force pushes to this branch.\nPull to keep the remote commits and push again, or have the protection of the branch lifted.`,
    });
    return;
  }

  if (/\[rejected\]|non-fast-forward|fetch first/.test(err)) {
    return pushRejected(d, o);
  }

  void showError(d.ctx, 'Push failed', error);
}

/** A force push that did not overwrite the remote branch, which has moved since the last fetch: offers to fetch. */
async function forcePushStale(d: PushDialog): Promise<void> {
  // --force-with-lease: the remote branch is not where the last fetch saw it, so it is not overwritten blindly
  const choice = await vscode.window.showWarningMessage('Force Push Rejected', {
    modal: true,
    detail: `${d.remote}/${d.target} has changed since the last fetch, so the force push did not overwrite it.\nFetch to see the commits a force push would replace, then push again.`,
  }, 'Fetch');

  if (choice) {
    await fetchForPush(d);
    if (!d.disposed) {
      await sendPushState(d);
    }
  }
}

/** A push the remote rejected for commits the local branch lacks: pulls them in and pushes again, or force pushes. */
async function pushRejected(d: PushDialog, o: PushChoice): Promise<void> {
  const { ctx, repo, branch, remote, target } = d;

  const choice = await vscode.window.showWarningMessage('Push Rejected', {
    modal: true,
    detail: `Push of ${d.sourceLabel} was rejected: the remote branch has commits that the local branch lacks.\nMerge or rebase to keep them, then push again.`,
  }, 'Merge', 'Rebase', 'Force Push');

  if (choice === 'Force Push') {
    return doPush(d, { ...o, force: true });
  }

  if (choice === 'Merge' || choice === 'Rebase') {
    if (branch !== repo.head.branch) {
      void vscode.window.showWarningMessage(`Check out ${branch} to pull into it before pushing.`);
      return;
    }

    const ok = await pull(ctx, repo, remote, target, choice === 'Merge' ? 'merge' : 'rebase', [], d.abort.signal);
    if (ok) {
      await sendPushState(d);
      return doPush(d, { ...o, force: false });
    }

    d.panel.dispose();
  }
}

/** Why a new remote branch cannot be named so, if it cannot: what New Branch… would not take is not offered here either. */
function pushTargetNameError(name: string): string | undefined {
  return /\s/.test(name) ? `Branch name ${name} is not valid` : validateRefName(name);
}

/** The Quick Pick of the target: the branches of the remote, and the name that is typed as a new branch. */
function editPushTarget(d: PushDialog): void {
  const branches = pushTargetBranches(d);

  const qp = vscode.window.createQuickPick();
  qp.title = `Push ${d.sourceLabel} → ${d.remote}`;
  qp.placeholder = 'Remote branch name (type a new name to create a branch)';
  qp.value = d.target;

  const update = () => {
    const v = qp.value.trim();
    const bad = v && !branches.includes(v) ? pushTargetNameError(v) : undefined;
    const items: (vscode.QuickPickItem & { invalid?: boolean })[] = [
      ...(bad
        ? [{ label: `$(error) ${bad}`, alwaysShow: true, invalid: true }]
        : v && !branches.includes(v) ? [{ label: v, description: 'New' }] : []),
      ...branches.map(b => ({ label: b })),
    ];

    qp.items = items;
  };

  update();
  qp.onDidChangeValue(update);

  qp.onDidAccept(async () => {
    const item = qp.selectedItems[0] as (vscode.QuickPickItem & { invalid?: boolean }) | undefined;
    const v = item?.invalid ? '' : item?.label ?? qp.value.trim();
    if (!v || (!branches.includes(v) && pushTargetNameError(v))) {
      return; // stays open until the name is one that can be pushed to
    }

    qp.hide();
    if (!d.busy) {
      d.target = v;
      await sendPushState(d);
    }
  });

  qp.onDidHide(() => qp.dispose());
  qp.show();
}

/** What the page of the Push dialog asks for. */
async function handlePushMessage(d: PushDialog, m: PushToHost): Promise<void> {
  const { repo, panel, page } = d;

  switch (m.type) {
    case 'ready':
      await sendPushState(d);
      break;
    case 'setTarget': {
      if (d.busy) {
        break;
      }

      if (m.remote) {
        d.remote = m.remote;
      }
      if (m.target) {
        d.target = m.target;
      }

      await sendPushState(d);
      break;
    }
    case 'editTarget':
      if (!d.busy) {
        editPushTarget(d);
      }
      break;
    case 'editRemote': {
      if (d.busy) {
        break;
      }

      const sel = await vscode.window.showQuickPick(repo.remotes, { title: 'Select Remote' });
      if (sel && !d.busy) {
        d.remote = sel;
        await sendPushState(d);
      }
      break;
    }
    case 'details': {
      const details = await repo.commitDetails(m.hash);
      void page.post({ type: 'details', details });
      break;
    }
    case 'diff': {
      const c = d.commits.find(x => x.hash === m.hash);
      if (c) {
        await d.openDiff(repo, m.change, c.parents[0], c.hash);
      }
      break;
    }
    case 'fetch':
      await exclusiveInPushDialog(d, 'Fetching…', async () => {
        await fetchForPush(d);
        await sendPushState(d);
      });
      break;
    case 'push':
      await exclusiveInPushDialog(d, 'Pushing…', () => doPush(d, m));
      break;
    case 'cancel':
      if (d.busy) {
        d.abort.abort();
      } else {
        panel.dispose();
      }
      break;
  }
}

// ================================================================== Interactive rebase

/** The plan of a rebase dialog that was closed with its tab (which cannot ask): offered again for the same commits. */
const closedPlans = new Map<string, { base: string | undefined; tip: string; entries: RebaseTodoEntry[] }>();

/** What an open interactive rebase dialog works with: what it was opened for, and what changes while it is open. */
interface RebaseDialog {
  readonly ctx: Ctx;
  readonly repo: Repository;
  readonly base: string | undefined;
  readonly onto: { name: string; options: string[] } | undefined;
  readonly panel: vscode.WebviewPanel;
  readonly page: Channel<RebaseToWebview, RebaseToHost>;
  readonly openDiff: ReturnType<typeof dialogDiffs>;

  /** The commits that are listed, the oldest first, and the full messages of all commits that were listed. */
  commits: Commit[];
  readonly messages: Record<string, string>;
  disposed: boolean;

  /** Git is rebasing by the plan: HEAD moves, and the dialog stays as it is until that is over. */
  starting: boolean;

  /** Whether the tab was closed by the dialog itself (Cancel, a rebase that started) rather than with its X. */
  finished: boolean;

  /** The planned actions as the page last told them. */
  plan: RebaseTodoEntry[] | undefined;

  /** The reading of the commits that is under way after HEAD moved. */
  reloading: Promise<void> | undefined;
}

/**
 * `onto`: the dialog plans the rebase of the current branch onto that upstream (Rebase… with --interactive);
 * nothing is rebased before Start Rebasing.
 */
export async function showRebaseDialog(
  ctx: Ctx,
  repo: Repository,
  base: string | undefined,
  onto?: { name: string; options: string[] },
): Promise<void> {
  const commits = await repo.commitsSince(base);
  if (!commits.length) {
    void vscode.window.showInformationMessage('There are no commits to rebase');
    return;
  }
  if (commits.some(c => c.parents.length > 1)) {
    void vscode.window.showWarningMessage('Interactive rebase is not available: the selected range contains merge commits');
    return;
  }

  const messages: Record<string, string> = {};
  for (const c of commits) {
    messages[c.hash] = await repo.commitMessage(c.hash);
  }

  const panel = createPanel(ctx, 'idemGit.rebase', 'Rebasing Commits', 'rebase');
  const d: RebaseDialog = {
    ctx, repo, base, onto, panel, page: channel(panel.webview), openDiff: dialogDiffs(panel),
    commits, messages,
    disposed: false, starting: false, finished: false, plan: undefined, reloading: undefined,
  };

  // The dialog lists the commits up to HEAD as it was. When HEAD moves (a commit, a checkout, a reset, …)
  // the list is read again; the page keeps the planned actions if commits were only added on top.
  const sub = repo.onDidChange(() => {
    if (!d.starting && repo.head.hash !== rebaseTip(d)) {
      void rebaseHeadMoved(d);
    }
  });

  panel.onDidDispose(() => {
    d.disposed = true;
    sub.dispose();

    // closing the tab cannot ask whether to discard the plan: it is kept for the next time the dialog opens
    if (!d.finished && d.plan?.length) {
      closedPlans.set(repo.root, { base, tip: rebaseTip(d), entries: d.plan });
    }
  });

  d.page.onMessage(m => handleRebaseMessage(d, m));
}

/** The newest of the listed commits: HEAD as the dialog knows it. */
function rebaseTip(d: RebaseDialog): string {
  return d.commits[d.commits.length - 1].hash;
}

/** Shows the commits in the page. `changed`: they were read again; `restored`: the plan to start with. */
function sendRebaseState(d: RebaseDialog, changed = false, restored?: RebaseTodoEntry[]): void {
  void d.page.post({
    type: 'state',
    branch: d.repo.head.branch ?? 'HEAD',
    onto: d.onto?.name,
    commits: d.commits,
    messages: d.messages,
    changed,
    plan: restored,
  });
}

/**
 * Reads the commits again after HEAD moved, until HEAD stays where it was read. The dialog closes when there
 * is nothing left that it could rebase.
 */
async function reloadRebaseCommits(d: RebaseDialog): Promise<void> {
  const { repo, base, messages } = d;

  let head: string | undefined;
  do {
    head = repo.head.hash;

    let list: Commit[] = [];
    if (head && repo.head.operation === 'none') {
      try {
        list = await repo.commitsSince(base);
        for (const c of list) {
          messages[c.hash] ??= await repo.commitMessage(c.hash);
        }
      } catch {
        list = [];
      } // e.g. the base commit is gone
    }

    if (d.disposed) {
      return;
    }

    if (!list.length || list.some(c => c.parents.length > 1)) {
      d.panel.dispose();
      void vscode.window.showWarningMessage(`The interactive rebase dialog was closed: ${repo.head.branch ?? 'HEAD'} has changed.`);
      return;
    }

    d.commits = list;
    sendRebaseState(d, true);
  } while (!d.disposed && repo.head.hash !== head); // HEAD moved on while reading
}

/** HEAD is not the newest listed commit any more: reads the commits again, once for all who ask meanwhile. */
function rebaseHeadMoved(d: RebaseDialog): Promise<void> {
  return d.reloading ??= reloadRebaseCommits(d).finally(() => { d.reloading = undefined; });
}

/** Cancel: closes the dialog, after asking when there is a plan (`dirty`) that goes with it. */
async function cancelRebaseDialog(d: RebaseDialog, dirty: boolean): Promise<void> {
  if (d.starting) {
    return;
  }

  if (dirty) {
    const choice = await vscode.window.showWarningMessage(
      'Cancel Rebase',
      { modal: true, detail: 'Discard changes and cancel rebase?' },
      'Discard',
    );
    if (!choice) {
      return;
    }
  }

  d.finished = true;
  d.panel.dispose();
}

/**
 * Start Rebasing: rebases by the plan of the page. The dialog closes unless nothing was rebased, in which
 * case the plan stays with what went wrong.
 */
async function startPlannedRebase(d: RebaseDialog, entries: RebaseTodoEntry[]): Promise<void> {
  const { ctx, repo, base, panel, page } = d;

  if (d.starting) {
    return;
  }

  // never rebase by a plan made for another HEAD
  await repo.refresh({ status: true });
  if (repo.head.hash !== rebaseTip(d) || entries.some(e => !d.commits.some(c => c.hash === e.hash))) {
    await rebaseHeadMoved(d);
    if (!d.disposed) {
      void vscode.window.showWarningMessage(`The rebase was not started: ${repo.head.branch ?? 'HEAD'} has changed. Check the commits and start again.`);
    }

    return;
  }

  if (!base && entries.every(e => e.action === 'drop')) {
    // down to the first commit of the repository: Git would leave one empty commit without a message
    void page.post({
      type: 'failed',
      message: 'every commit of the branch is dropped, which would leave nothing of it. Keep at least one commit.',
    });
    return;
  }

  d.starting = true;
  void page.post({ type: 'busy', label: 'Rebasing…' });

  const oldHead = repo.head.hash;
  const r = await runPlannedRebase(d, entries);
  d.starting = false;

  if (!r.ok && !r.conflicts && repo.head.operation === 'none') {
    plannedRebaseNotDone(d, r.error);
    return;
  }

  d.finished = true;
  panel.dispose();

  if (!r.ok && !r.conflicts) {
    void showError(ctx, 'Rebase failed', r.error);
  }

  if (r.ok) {
    await reportPlannedRebase(d, r.value, oldHead);
  }
}

/**
 * Has Git rebase by the plan, with the local changes saved meanwhile. The value is false when these could not
 * be restored afterwards.
 */
function runPlannedRebase(d: RebaseDialog, entries: RebaseTodoEntry[]): Promise<RunResult<boolean>> {
  const { ctx, repo, base } = d;
  const dirty = repo.changes.some(c => c.status !== 'untracked');
  const extra = d.onto?.options ?? [];

  return run(ctx, repo, 'Rebasing…', async () => {
    if (!dirty) {
      await repo.rebaseWithTodo(base, entries, extra);
      return true;
    }

    return (await withSavedChanges(ctx, repo, 'rebase', 'auto', () => repo.rebaseWithTodo(base, entries, extra))).restored !== false;
  }, { failTitle: 'Rebase failed', operation: 'Rebase', quietError: true });
}

/** Nothing was rebased: the plan stays, with what git said. */
function plannedRebaseNotDone(d: RebaseDialog, error: unknown): void {
  const { ctx, repo, page } = d;

  if (d.disposed) {
    void showError(ctx, 'Rebase failed', error);
    return;
  }

  const text = isGitError(error) ? (error.stderr || error.stdout || error.message) : String(error);
  void page.post({ type: 'busy' });
  void page.post({ type: 'failed', message: text.trim().split('\n').slice(0, 6).join('\n') });
  ctx.output.appendLine(`Rebase failed: ${text.trim()}`);

  if (repo.head.hash !== rebaseTip(d)) {
    void rebaseHeadMoved(d);
  }
}

/**
 * Tells how the rebase by the plan went: it stopped at a commit to edit, or it is done, with Undo unless the
 * local changes could not be restored (`restored` false).
 */
async function reportPlannedRebase(d: RebaseDialog, restored: boolean, oldHead: string | undefined): Promise<void> {
  const { ctx, repo } = d;

  if (repo.head.operation === 'rebase') {
    const still = sameOperation(repo);
    void vscode.window.showInformationMessage(
      `Rebase stopped for editing${repo.savedChanges ? '. Local changes are stashed and will be restored afterwards.' : ''}`,
      'Continue',
      'Abort',
    ).then(c => {
      if (!c || !still()) {
        return;
      }

      if (c === 'Continue') {
        void vscode.commands.executeCommand('idemGit.continueOperation', repo.root);
      }
      if (c === 'Abort') {
        void vscode.commands.executeCommand('idemGit.abortOperation', repo.root);
      }
    });
  } else if (restored) {
    if (oldHead) {
      await undoable(ctx, repo, 'Rebase successful', oldHead);
    } else {
      void vscode.window.showInformationMessage('Rebase successful');
    }
  } else if (oldHead) {
    rewrittenWithoutUndo(repo, 'the rebase', oldHead);
  }
}

/** What the page of the interactive rebase dialog asks for. */
async function handleRebaseMessage(d: RebaseDialog, m: RebaseToHost): Promise<void> {
  const { repo, page } = d;

  switch (m.type) {
    case 'ready': {
      const closed = closedPlans.get(repo.root);
      closedPlans.delete(repo.root);
      sendRebaseState(d, false, closed && closed.base === d.base && closed.tip === rebaseTip(d) ? closed.entries : undefined);
      break;
    }
    case 'plan':
      d.plan = m.entries;
      break;
    case 'details': {
      const details = await repo.commitDetails(m.hash);
      void page.post({ type: 'details', details });
      break;
    }
    case 'diff': {
      const c = d.commits.find(x => x.hash === m.hash);
      if (c) {
        await d.openDiff(repo, m.change, c.parents[0], c.hash);
      }
      break;
    }
    case 'cancel':
      await cancelRebaseDialog(d, m.dirty);
      break;
    case 'start':
      await startPlannedRebase(d, m.entries);
      break;
  }
}

// ================================================================== Conflicts

const panels = new Map<string, vscode.WebviewPanel>();

function sideStatus(xy: string | undefined, stage: 2 | 3): ConflictSide {
  // XY: first char = ours (stage 2), second = theirs (stage 3)
  const code = xy ?? 'UU';
  const ch = code[stage === 2 ? 0 : 1];

  if (ch === 'D') {
    return 'Deleted';
  }
  if (ch === 'A') {
    return 'Added';
  }

  // "added by us / them" (AU, UA: the two names of a file both sides renamed): the other side has no such file,
  // and accepting it deletes the file
  return code === 'AU' || code === 'UA' ? 'Deleted' : 'Modified';
}

/** Why a file in conflict cannot be merged by hand, if so. */
async function notMergeable(repo: Repository, relPath: string): Promise<string | undefined> {
  const c = repo.changes.find(x => x.status === 'conflict' && x.path === relPath);
  if (!c) {
    return `${relPath} is not in conflict any more.`;
  }

  if ([2, 3].some(stage => sideStatus(c.xy, stage as 2 | 3) === 'Deleted')) {
    return `${relPath} exists on one side only: there is nothing to merge. Use Accept Yours or Accept Theirs to keep or delete the file.`;
  }

  for (const stage of [':2', ':3']) {
    try {
      if ((await repo.show(stage, relPath)).subarray(0, 8000).includes(0)) {
        return `${relPath} is a binary file: it cannot be merged by hand. Use Accept Yours or Accept Theirs to take one of the versions.`;
      }
    } catch { /* no such stage */ }
  }

  return undefined;
}

async function describeMerge(repo: Repository): Promise<{ description: string; yours: string; theirs: string }> {
  const cur = repo.head.branch;

  const read = async (f: string) => {
    try {
      return (await fs.promises.readFile(path.join(repo.gitDir, f), 'utf8')).trim();
    } catch {
      return undefined;
    }
  };

  const nameOf = async (hash?: string) => {
    if (!hash) {
      return undefined;
    }

    const ref = repo.refs.find(r => r.hash === hash && r.type !== 'tag');
    return ref?.name ?? shortHash(hash);
  };

  switch (repo.head.operation) {
    case 'merge': {
      const theirs = await nameOf((await read('MERGE_HEAD'))?.split('\n')[0]);
      return { description: `Merging branch ${theirs} into branch ${cur ?? 'HEAD'}`, yours: cur ?? '', theirs: theirs ?? '' };
    }
    case 'rebase': {
      const headName = ((await read('rebase-merge/head-name')) ?? (await read('rebase-apply/head-name')) ?? '').replace('refs/heads/', '');
      const onto = await nameOf((await read('rebase-merge/onto')) ?? (await read('rebase-apply/onto')));
      return { description: `Rebasing branch ${headName} onto branch ${onto}`, yours: headName, theirs: onto ?? '' };
    }
    case 'cherry-pick': {
      const h = await read('CHERRY_PICK_HEAD');
      let who = '';
      try {
        who = (await repo.run(['show', '-s', '--format=%an', h ?? 'HEAD'], { silent: true })).stdout.trim();
      } catch { /* ignore */ }

      return {
        description: `Conflicts during cherry-picking commit ${shortHash(h ?? '')}${who ? ` made by ${who}` : ''}`,
        yours: cur ?? '',
        theirs: shortHash(h ?? ''),
      };
    }
    case 'revert': {
      const h = await read('REVERT_HEAD');
      return { description: `Conflicts during reverting commit ${shortHash(h ?? '')}`, yours: cur ?? '', theirs: shortHash(h ?? '') };
    }
    default:
      return { description: 'The following files have conflicts:', yours: cur ?? '', theirs: '' };
  }
}

async function openMergeEditor(
  ctx: Ctx,
  repo: Repository,
  relPath: string,
  labels: { yours: string; theirs: string },
): Promise<void> {
  const why = await notMergeable(repo, relPath);
  if (why) {
    void vscode.window.showWarningMessage(why);
    return;
  }

  const output = vscode.Uri.file(repo.abs(relPath));
  const rebase = repo.head.operation === 'rebase';

  // During a rebase stage 2 is the new base and stage 3 holds your commit, so swap the panes.
  const yoursStage = rebase ? ':3' : ':2';
  const theirsStage = rebase ? ':2' : ':3';

  if (cfg<string>('merge.editor', 'threePane') === 'threePane') {
    const text = async (stage: string) => {
      try {
        return (await repo.show(stage, relPath)).toString('utf8');
      } catch {
        return '';
      }
    };

    const [base, left, right] = await Promise.all([text(':1'), text(yoursStage), text(theirsStage)]);
    await ctx.openMerge({
      result: output, base, left, right,
      leftTitle: labels.yours ? `Yours (${labels.yours})` : 'Yours',
      rightTitle: labels.theirs ? `Theirs (${labels.theirs})` : 'Theirs',
      newWindow: cfg('merge.newWindow', true),
      onApply: async () => {
        await repo.add([relPath]);
        await repo.refresh();
        await afterResolved(ctx, repo);
      },
    });

    return;
  }

  const input = (stage: string, title: string, detail: string) =>
    ({ uri: revUri(repo, stage, relPath), title, description: detail, detail: undefined });
  try {
    await vscode.commands.executeCommand('_open.mergeEditor', {
      base: revUri(repo, ':1', relPath),
      input1: input(yoursStage, 'Yours', labels.yours ? `Your version, branch ${labels.yours}` : 'Your version'),
      input2: input(theirsStage, 'Theirs', labels.theirs ? `Changes from ${labels.theirs}` : 'Changes from server'),
      output,
    });
  } catch {
    await vscode.window.showTextDocument(output, { preview: false });
  }

  // When the merge editor (or file) is closed and no conflict markers remain, mark the file as resolved.
  // The Apply button in the title bar of the merge editor (idemGit.builtinMerge.apply) saves and closes it.
  builtinMerges.add(output.toString());
  void vscode.commands.executeCommand('setContext', 'idemGit.builtinMergeOpen', true);

  const sub = vscode.window.tabGroups.onDidChangeTabs(async e => {
    const closed = e.closed.some(t => tabResult(t) === output.toString());
    if (!closed) {
      return;
    }

    sub.dispose();
    builtinMerges.delete(output.toString());
    void vscode.commands.executeCommand('setContext', 'idemGit.builtinMergeOpen', builtinMerges.size > 0);

    try {
      // not when the conflict is gone in the meantime (the operation was aborted, the file resolved elsewhere)
      if (!repo.changes.some(c => c.status === 'conflict' && c.path === relPath)) {
        return;
      }

      const text = await fs.promises.readFile(output.fsPath, 'utf8');
      if (!/^(<{7} |={7}$|>{7} )/m.test(text)) {
        await repo.add([relPath]);
        await repo.refresh();
        await afterResolved(ctx, repo);
      }
    } catch { /* file deleted */ }
  });
}

/** Results of the merges that are open in VS Code's own merge editor. */
const builtinMerges = new Set<string>();

function tabResult(t: vscode.Tab): string | undefined {
  const i: any = t.input;
  return i?.result?.toString?.() ?? i?.uri?.toString?.();
}

/**
 * Apply of VS Code's merge editor: saves the result and closes the editor, which marks the file as resolved.
 * (The editor's own "Complete Merge" button belongs to the built-in Git extension and is not there without it.)
 */
export async function applyBuiltinMerge(): Promise<void> {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const result = tab ? tabResult(tab) : undefined;
  if (!tab || !result || !builtinMerges.has(result)) {
    return;
  }

  const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === result);
  if (doc?.isDirty && !await doc.save()) {
    void vscode.window.showErrorMessage(`The merge was not applied: ${path.basename(doc.uri.fsPath)} could not be saved`);
    return;
  }

  if (/^(<{7} |={7}$|>{7} )/m.test(doc?.getText() ?? '')) {
    void vscode.window.showWarningMessage(`${path.basename(doc!.uri.fsPath)} still has conflict markers: resolve them, then apply.`);
    return;
  }

  await vscode.window.tabGroups.close(tab);
}

async function afterResolved(ctx: Ctx, repo: Repository): Promise<void> {
  if (conflictCount(repo) > 0 || repo.head.operation === 'none') {
    return;
  }

  panels.get(repo.root)?.dispose();

  const op = repo.head.operation;
  const label = op === 'merge' ? 'Commit Merge'
    : op === 'rebase' ? 'Continue Rebase'
    : op === 'cherry-pick' ? 'Continue Cherry-Pick'
    : 'Continue Revert';
  const still = sameOperation(repo);
  const c = await vscode.window.showInformationMessage(
    `All conflicts are resolved. ${op === 'merge' ? 'Commit the merge' : 'Continue the ' + op}?`,
    label,
  );
  if (c && still()) {
    await continueOperation(ctx, repo);
  }
}

/** Opens the merge editor for one conflicting file, as the Merge… button of the Conflicts dialog does. */
export async function mergeConflict(ctx: Ctx, repo: Repository, relPath: string): Promise<void> {
  try {
    await openMergeEditor(ctx, repo, relPath, await describeMerge(repo));
  } catch (e) {
    void showError(ctx, 'Could not resolve the conflicts', e);
  }
}

export async function showConflictsDialog(ctx: Ctx, repo: Repository, cause?: ConflictCause): Promise<void> {
  const existing = panels.get(repo.root);
  if (existing) {
    existing.reveal();
    return;
  }
  if (!conflictCount(repo)) {
    void vscode.window.showInformationMessage('There are no conflicts');
    return;
  }

  const panel = createPanel(ctx, 'idemGit.conflicts', 'Conflicts', 'conflicts');
  const page = channel<ConflictsToWebview, ConflictsToHost>(panel.webview);
  panels.set(repo.root, panel);

  // no operation of git is in progress after a stash or a patch left conflicts: the one that did it tells
  const labels = repo.head.operation === 'none' && cause
    ? { description: cause.description, yours: repo.head.branch ?? '', theirs: cause.theirs }
    : await describeMerge(repo);
  const rebase = repo.head.operation === 'rebase';

  const send = () => {
    const filesList = repo.changes.filter(c => c.status === 'conflict').map(c => ({
      path: c.path,
      yours: sideStatus(c.xy, rebase ? 3 : 2),
      theirs: sideStatus(c.xy, rebase ? 2 : 3),
    }));

    void page.post({ type: 'state', ...labels, files: filesList });
    if (!filesList.length) {
      panel.dispose();
    }
  };

  const sub = repo.onDidChange(() => send());
  panel.onDidDispose(() => {
    sub.dispose();
    panels.delete(repo.root);
  });

  page.onMessage(async m => {
    try {
      switch (m.type) {
        case 'ready':
          send();
          break;
        case 'accept': {
          const side = (m.side === 'yours') !== rebase ? 'ours' : 'theirs';
          await repo.acceptConflict(m.paths, side);
          await repo.refresh();
          status(`Accepted ${m.side} for ${plural(m.paths.length, 'file')}`);
          await afterResolved(ctx, repo);
          break;
        }
        case 'merge':
          await openMergeEditor(ctx, repo, m.path, labels);
          break;
        case 'close':
          panel.dispose();
          break;
      }
    } catch (e) {
      void showError(ctx, 'Could not resolve the conflicts', e);
    }
  });
}
