// The interactive rebase dialog.
import * as vscode from 'vscode';
import { Ctx } from '../../ctx';
import { RunResult, isGitError, run, sameOperation, showError } from '../../run';
import { Repository } from '../../git/repository';
import { Commit, RebaseTodoEntry } from '../../common/types';
import { Channel, channel } from '../../util';
import { RebaseToHost, RebaseToWebview } from '../../common/protocol';
import { undoable, rewrittenWithoutUndo } from '../../actions/history';
import { withSavedChanges } from '../../features/autoStash';
import { createPanel, dialogDiffs } from './panel';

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
