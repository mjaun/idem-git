// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the default push target and what follows a rejected push.
//   plugins/git4idea/backend/src/push/GitPushSupport.java
//   plugins/git4idea/backend/src/push/GitPushOperation.java
//   plugins/git4idea/backend/src/push/GitRejectedPushUpdateDialog.kt
// Rewritten in TypeScript and modified for Idem Git.

// The Push dialog.
import * as vscode from 'vscode';
import { Ctx, PushRequest } from '../../ctx';
import { isGitError, run, showError } from '../../run';
import { Repository } from '../../git/repository';
import { Commit, Ref } from '../../common/types';
import { Channel, channel, plural, shortHash, validateRefName } from '../../util';
import { PushChoice, PushToHost, PushToWebview } from '../../common/protocol';
import { pull } from '../../actions/branches';
import { noRemotes } from '../../actions/remote';
import { createPanel, dialogDiffs } from './panel';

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
