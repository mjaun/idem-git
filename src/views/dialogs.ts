import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConflictCause, Ctx, PushRequest, cfg, conflictCount, isGitError, run, sameOperation, showError, status } from '../ctx';
import { RebaseTodoEntry, Repository } from '../git/repository';
import { Change, Commit } from '../git/types';
import { plural, shortHash, validateRefName } from '../util';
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
  ctx: Ctx, repos: Repository[], selected: { repo: string; paths: string[] }[],
  onSelect: (paths: { repo: string; paths: string[] }[]) => void,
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

  panel.webview.onDidReceiveMessage(async (m: any) => {
    try {
      if (m.type === 'ready') {
        void panel.webview.postMessage({ type: 'state', repos: await trees, selected });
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

    void panel.webview.postMessage({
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

  panel.webview.onDidReceiveMessage(async (m: any) => {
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
            void panel.webview.postMessage({ type: 'select', root });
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
    await panel.webview.postMessage({ type: 'state', reset, repo: several() ? repo.name : undefined, remotes });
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
      await panel.webview.postMessage({ type: 'select', name });
    }
  };

  /** Shows the remotes of the repository. Nothing to list: what is left to do is to define the first remote. */
  const open = async () => {
    await send(true);
    if (!disposed && !(await repo.remoteUrls()).length) {
      await ask();
    }
  };

  panel.webview.onDidReceiveMessage(async (m: any) => {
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
          const name = String(m.name);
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

  let remote = local?.upstream && !local.upstreamGone ? local.upstream.slice(0, local.upstream.indexOf('/'))
    : repo.remotes.includes('origin') ? 'origin'
    : repo.remotes[0];
  let target = local?.upstream && !local.upstreamGone
    ? local.upstream.slice(remote.length + 1)
    : branch ?? 'main';

  const panel = createPanel(
    ctx,
    'idemGit.push',
    ctx.repos.repositories.length > 1 ? `Push Commits to ${repo.name}` : 'Push Commits',
    'push',
  );
  const openDiff = dialogDiffs(panel);
  let commits: Commit[] = [];
  let disposed = false;

  /** What the listed commits were computed from: the dialog is stale when these move. */
  let shown = '';
  const tips = () => `${branch ? repo.findRef(branch)?.hash : source} ${repo.findRef(`${remote}/${target}`)?.hash}`;

  const sendState = async (refresh = true) => {
    shown = ''; // no second listing for the changes this one sees
    if (refresh) {
      await repo.refresh({ refs: true });
    }

    const targetRef = repo.findRef(`${remote}/${target}`);
    const at = tips();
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

    if (disposed) {
      return;
    }

    commits = list;
    shown = at;

    void panel.webview.postMessage({
      type: 'state', repo: repo.name, root: repo.root, source: sourceLabel, remote, target, remotes: repo.remotes,
      remoteBranches: repo.remoteBranches.filter(b => b.remote === remote).map(b => b.name.slice(remote.length + 1)),
      isNew: !targetRef, setUpstream: !!branch && !(local?.upstream && !local.upstreamGone), commits, behind,
    });
  };

  // the branch or its target moved while the dialog is open (a commit, a fetch, …): list the commits again
  const sub = repo.onDidChange(() => {
    if (shown && tips() !== shown) {
      void sendState(false).catch(() => undefined);
    }
  });

  panel.onDidDispose(() => {
    disposed = true;
    sub.dispose();
  });

  /**
   * Pushing and fetching take a while: until one is done the page shows it and disables its buttons, and
   * another one (a second click, Ctrl+Enter) is not started.
   */
  let busy = false;

  /** Stops the push or fetch that is running: what Cancel does meanwhile. */
  let abort = new AbortController();

  const exclusive = async (label: string, fn: () => Promise<void>) => {
    if (busy) {
      return;
    }

    busy = true;
    abort = new AbortController();
    void panel.webview.postMessage({ type: 'busy', label });

    try {
      await fn();
    } finally {
      busy = false;
      if (!disposed) {
        void panel.webview.postMessage({ type: 'busy' });
      }
    }
  };

  const doPush = async (o: { force: boolean; tags?: 'all' | 'follow'; noVerify?: boolean }) => {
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
    const n = commits.length;
    const r = await run(
      ctx,
      repo,
      'Pushing…',
      io => repo.push({ remote, branch: source, target, force: o.force, setUpstream, tags: o.tags, noVerify: o.noVerify }, io),
      { quietError: true, cancellable: abort.signal },
    );
    if (r.ok) {
      panel.dispose();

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

    const err = isGitError(r.error) ? r.error.stdout + r.error.stderr : String(r.error);
    if (o.force && /stale info/.test(err)) {
      // --force-with-lease: the remote branch is not where the last fetch saw it, so it is not overwritten blindly
      const choice = await vscode.window.showWarningMessage('Force Push Rejected', {
        modal: true,
        detail: `${remote}/${target} has changed since the last fetch, so the force push did not overwrite it.\nFetch to see the commits a force push would replace, then push again.`,
      }, 'Fetch');

      if (choice) {
        await run(ctx, repo, 'Fetching…', io => repo.fetch(remote, {}, io), { failTitle: 'Fetch failed', cancellable: abort.signal });
        if (!disposed) {
          await sendState();
        }
      }

      return;
    }

    if (o.force && /\[remote rejected\]|non-fast-forward|denying/.test(err)) {
      // the server itself refuses to have commits replaced (receive.denyNonFastForwards, a protected branch):
      // merging, rebasing or forcing again does not change that
      void vscode.window.showErrorMessage('Force Push Refused', {
        modal: true,
        detail: `${remote} does not allow replacing the commits of ${target}: it refuses force pushes to this branch.\nPull to keep the remote commits and push again, or have the protection of the branch lifted.`,
      });
      return;
    }

    if (/\[rejected\]|non-fast-forward|fetch first/.test(err)) {
      const choice = await vscode.window.showWarningMessage('Push Rejected', {
        modal: true,
        detail: `Push of ${sourceLabel} was rejected: the remote branch has commits that the local branch lacks.\nMerge or rebase to keep them, then push again.`,
      }, 'Merge', 'Rebase', 'Force Push');

      if (choice === 'Force Push') {
        return doPush({ ...o, force: true });
      }

      if (choice === 'Merge' || choice === 'Rebase') {
        if (branch !== repo.head.branch) {
          void vscode.window.showWarningMessage(`Check out ${branch} to pull into it before pushing.`);
          return;
        }

        const ok = await pull(ctx, repo, remote, target, choice === 'Merge' ? 'merge' : 'rebase', [], abort.signal);
        if (ok) {
          await sendState();
          return doPush({ ...o, force: false });
        }

        panel.dispose();
      }

      return;
    }

    void showError(ctx, 'Push failed', r.error);
  };

  panel.webview.onDidReceiveMessage(async (m: any) => {
    try {
      switch (m.type) {
        case 'ready':
          await sendState();
          break;
        case 'setTarget': {
          if (busy) {
            break;
          }

          if (m.remote) {
            remote = m.remote;
          }
          if (m.target) {
            target = m.target;
          }

          await sendState();
          break;
        }
        case 'editTarget': {
          if (busy) {
            break;
          }

          const branches = repo.remoteBranches.filter(b => b.remote === remote).map(b => b.name.slice(remote.length + 1));

          const qp = vscode.window.createQuickPick();
          qp.title = `Push ${sourceLabel} → ${remote}`;
          qp.placeholder = 'Remote branch name (type a new name to create a branch)';
          qp.value = target;

          // a new name is a branch name: what New Branch… would not take is not offered here either
          const invalid = (v: string) => (/\s/.test(v) ? `Branch name ${v} is not valid` : validateRefName(v));

          const update = () => {
            const v = qp.value.trim();
            const bad = v && !branches.includes(v) ? invalid(v) : undefined;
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
            if (!v || (!branches.includes(v) && invalid(v))) {
              return; // stays open until the name is one that can be pushed to
            }

            qp.hide();
            if (!busy) {
              target = v;
              await sendState();
            }
          });

          qp.onDidHide(() => qp.dispose());
          qp.show();
          break;
        }
        case 'editRemote': {
          if (busy) {
            break;
          }

          const sel = await vscode.window.showQuickPick(repo.remotes, { title: 'Select Remote' });
          if (sel && !busy) {
            remote = sel;
            await sendState();
          }
          break;
        }
        case 'details': {
          const d = await repo.commitDetails(m.hash);
          void panel.webview.postMessage({ type: 'details', details: d });
          break;
        }
        case 'diff': {
          const c = commits.find(x => x.hash === m.hash);
          if (c) {
            await openDiff(repo, m.change as Change, c.parents[0], c.hash);
          }
          break;
        }
        case 'fetch':
          await exclusive('Fetching…', async () => {
            await run(ctx, repo, 'Fetching…', io => repo.fetch(remote, {}, io), { failTitle: 'Fetch failed', cancellable: abort.signal });
            await sendState();
          });
          break;
        case 'push':
          await exclusive('Pushing…', () => doPush(m));
          break;
        case 'cancel':
          if (busy) {
            abort.abort();
          } else {
            panel.dispose();
          }
          break;
      }
    } catch (e) {
      void showError(ctx, 'Push failed', e);
    }
  });
}

// ================================================================== Interactive rebase

/** The plan of a rebase dialog that was closed with its tab (which cannot ask): offered again for the same commits. */
const closedPlans = new Map<string, { base: string | undefined; tip: string; entries: unknown[] }>();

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
  let commits = await repo.commitsSince(base);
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
  const openDiff = dialogDiffs(panel);
  let disposed = false;

  /** Git is rebasing by the plan: HEAD moves, and the dialog stays as it is until that is over. */
  let starting = false;

  /** Whether the tab was closed by the dialog itself (Cancel, a rebase that started) rather than with its X. */
  let finished = false;

  let plan: unknown[] | undefined;

  const sendState = (changed = false, restored?: unknown[]) => void panel.webview.postMessage({
    type: 'state',
    branch: repo.head.branch ?? 'HEAD',
    onto: onto?.name,
    commits,
    messages,
    changed,
    plan: restored,
  });

  // The dialog lists the commits up to HEAD as it was. When HEAD moves (a commit, a checkout, a reset, …)
  // the list is read again; the page keeps the planned actions if commits were only added on top.
  const tip = () => commits[commits.length - 1].hash;
  let reloading: Promise<void> | undefined;

  const reload = async () => {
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

      if (disposed) {
        return;
      }

      if (!list.length || list.some(c => c.parents.length > 1)) {
        panel.dispose();
        void vscode.window.showWarningMessage(`The interactive rebase dialog was closed: ${repo.head.branch ?? 'HEAD'} has changed.`);
        return;
      }

      commits = list;
      sendState(true);
    } while (!disposed && repo.head.hash !== head); // HEAD moved on while reading
  };

  const headMoved = () => reloading ??= reload().finally(() => { reloading = undefined; });

  const sub = repo.onDidChange(() => {
    if (!starting && repo.head.hash !== tip()) {
      void headMoved();
    }
  });

  panel.onDidDispose(() => {
    disposed = true;
    sub.dispose();

    // closing the tab cannot ask whether to discard the plan: it is kept for the next time the dialog opens
    if (!finished && plan?.length) {
      closedPlans.set(repo.root, { base, tip: tip(), entries: plan });
    }
  });

  panel.webview.onDidReceiveMessage(async (m: any) => {
    switch (m.type) {
      case 'ready': {
        const closed = closedPlans.get(repo.root);
        closedPlans.delete(repo.root);
        sendState(false, closed && closed.base === base && closed.tip === tip() ? closed.entries : undefined);
        break;
      }
      case 'plan':
        plan = m.entries;
        break;
      case 'details': {
        const d = await repo.commitDetails(m.hash);
        void panel.webview.postMessage({ type: 'details', details: d });
        break;
      }
      case 'diff': {
        const c = commits.find(x => x.hash === m.hash);
        if (c) {
          await openDiff(repo, m.change as Change, c.parents[0], c.hash);
        }
        break;
      }
      case 'cancel':
        if (starting) {
          break;
        }

        if (m.dirty) {
          const choice = await vscode.window.showWarningMessage(
            'Cancel Rebase',
            { modal: true, detail: 'Discard changes and cancel rebase?' },
            'Discard',
          );
          if (!choice) {
            return;
          }
        }

        finished = true;
        panel.dispose();
        break;
      case 'start': {
        if (starting) {
          break;
        }

        const entries = m.entries as RebaseTodoEntry[];

        // never rebase by a plan made for another HEAD
        await repo.refresh({ status: true });
        if (repo.head.hash !== tip() || entries.some(e => !commits.some(c => c.hash === e.hash))) {
          await headMoved();
          if (!disposed) {
            void vscode.window.showWarningMessage(`The rebase was not started: ${repo.head.branch ?? 'HEAD'} has changed. Check the commits and start again.`);
          }

          return;
        }

        if (!base && entries.every(e => e.action === 'drop')) {
          // down to the first commit of the repository: Git would leave one empty commit without a message
          void panel.webview.postMessage({
            type: 'failed',
            message: 'every commit of the branch is dropped, which would leave nothing of it. Keep at least one commit.',
          });
          break;
        }

        starting = true;
        void panel.webview.postMessage({ type: 'busy', label: 'Rebasing…' });

        const oldHead = repo.head.hash;
        const dirty = repo.changes.some(c => c.status !== 'untracked');
        const extra = onto?.options ?? [];
        const r = await run(ctx, repo, 'Rebasing…', async () => {
          if (!dirty) {
            await repo.rebaseWithTodo(base, entries, extra);
            return true;
          }

          return (await withSavedChanges(ctx, repo, 'rebase', 'auto', () => repo.rebaseWithTodo(base, entries, extra))).restored !== false;
        }, { failTitle: 'Rebase failed', operation: 'Rebase', quietError: true });
        starting = false;

        if (!r.ok && !r.conflicts && repo.head.operation === 'none') {
          // nothing was rebased: the plan stays, with what git said
          if (disposed) {
            void showError(ctx, 'Rebase failed', r.error);
            break;
          }

          const text = isGitError(r.error) ? (r.error.stderr || r.error.stdout || r.error.message) : String(r.error);
          void panel.webview.postMessage({ type: 'busy' });
          void panel.webview.postMessage({ type: 'failed', message: text.trim().split('\n').slice(0, 6).join('\n') });
          ctx.output.appendLine(`Rebase failed: ${text.trim()}`);

          if (repo.head.hash !== tip()) {
            void headMoved();
          }
          break;
        }

        finished = true;
        panel.dispose();

        if (!r.ok && !r.conflicts) {
          void showError(ctx, 'Rebase failed', r.error);
        }

        if (r.ok && repo.head.operation === 'rebase') {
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
        } else if (r.ok && r.value) {
          if (oldHead) {
            await undoable(ctx, repo, 'Rebase successful', oldHead);
          } else {
            void vscode.window.showInformationMessage('Rebase successful');
          }
        } else if (r.ok && oldHead) {
          rewrittenWithoutUndo(repo, 'the rebase', oldHead);
        }
        break;
      }
    }
  });
}

// ================================================================== Conflicts

const panels = new Map<string, vscode.WebviewPanel>();

function sideStatus(xy: string | undefined, stage: 2 | 3): 'Modified' | 'Deleted' | 'Added' {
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

    void panel.webview.postMessage({ type: 'state', ...labels, files: filesList });
    if (!filesList.length) {
      panel.dispose();
    }
  };

  const sub = repo.onDidChange(() => send());
  panel.onDidDispose(() => {
    sub.dispose();
    panels.delete(repo.root);
  });

  panel.webview.onDidReceiveMessage(async (m: any) => {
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
