import * as vscode from 'vscode';
import { RepoManager } from './repoManager';
import { Repository } from './git/repository';
import { ExecIo, GitError, isCancelled } from './git/exec';
import { brief, explainFailure } from './git/explain';
import { Commit, LogFilter } from './git/types';
import { MergeRequest } from './merge/mergeEditor';
import type { CommitChange } from './views/changesView';
import { credentialPromptDismissedSince } from './askpass';

export interface PushRequest {
  /** Local branch to push (defaults to the current one). */
  branch?: string;
  /** Push only up to this commit. */
  upTo?: string;
}

/** Services shared by all commands. View-related members are bound during activation. */
export interface Ctx {
  context: vscode.ExtensionContext;
  repos: RepoManager;
  output: vscode.OutputChannel;
  openLogTab(repo: Repository, title: string, filter: LogFilter, kind: 'history' | 'compare'): void;
  /** Opens a Log tab with the commits of `ref` that `base` lacks; the tab can be swapped to the opposite. */
  compareInLog(repo: Repository, ref: string, base: string): void;
  revealInLog(repo: Repository, hash: string): void;
  /** Lists the files that differ between two revisions (`to` omitted: the working tree) in the Changes view. */
  showChanges(repo: Repository, title: string, from: string, to?: string): Promise<void>;
  /** Lists the files that commits changed in the Changes view, each with the diff of its own commit. */
  showCommitChanges(repo: Repository, title: string, files: CommitChange[]): Promise<void>;
  /** `cause`: what brought the conflicts, where no operation of git is in progress that tells (a stash, a patch). */
  showConflicts(repo: Repository, cause?: ConflictCause): void;
  /** Opens the merge of one conflicting file. */
  mergeConflict(repo: Repository, path: string): Promise<void>;
  /** Opens the three-pane merge editor for a conflicting file. */
  openMerge(req: MergeRequest): Promise<void>;
  showPushDialog(repo: Repository, req?: PushRequest): void;
  /** `onto`: plan the rebase of the current branch onto that upstream instead of one of its own commits. */
  showRebaseDialog(repo: Repository, baseHash: string | undefined, onto?: { name: string; options: string[] }): void;
  setCommitMessage(message: string, amend?: boolean): void;
  focusCommit(): void;
  /** Turns the Commit view into a fixup of `commit` until it is done or cancelled. */
  startFixup(repo: Repository, commit: Commit): void;
}

export function conflictCount(repo: Repository): number {
  return repo.changes.filter(c => c.status === 'conflict').length;
}

export function status(text: string): void {
  vscode.window.setStatusBarMessage(text, 6000);
}

/**
 * Reports a failure; `actions` are further buttons, and the one that was pressed is answered. A failure that
 * is known (no connection, wrong credentials, a lock file, local changes in the way …) is told in a sentence
 * with the thing to do about it as a button; the others in git's own words. `repo`: where it happened.
 */
export async function showError(ctx: Ctx, title: string, e: unknown, ...actions: string[]): Promise<string | undefined> {
  return reportError(ctx, undefined, title, e, actions);
}

export async function reportError(
  ctx: Ctx,
  repo: Repository | undefined,
  title: string,
  e: unknown,
  actions: string[] = [],
): Promise<string | undefined> {
  const known = e instanceof GitError ? explainFailure(`${e.stderr}\n${e.stdout}`) : undefined;
  const msg = known?.text ?? brief(e instanceof Error ? e.message : String(e));
  const action = known?.action && {
    ...known.action,
    label: known.action.command === 'idemGit.updateProject' ? pullLabel() : known.action.label,
  };
  const fix = action && !actions.includes(action.label) ? action : undefined;

  const choice = await vscode.window.showErrorMessage(
    `${title}${msg ? ': ' + msg : ''}`,
    ...actions,
    ...(fix ? [fix.label] : []),
    'Show Console',
  );
  if (choice === 'Show Console') {
    ctx.output.show(true);
  } else if (fix && choice === fix.label) {
    void vscode.commands.executeCommand(fix.command, repo?.root);
  }

  return choice;
}

/** Where the conflicts of the Conflicts window come from: the text above its table and the name of the other side. */
export interface ConflictCause { description: string; theirs: string }

export interface RunOptions {
  failTitle?: string;
  operation?: string;
  /** For the Conflicts window, when the operation leaves conflicts without git being in an operation. */
  conflictCause?: ConflictCause;
  quietError?: boolean;
  /**
   * The operation talks to a remote: it is shown as a notification that follows what git reports and has a
   * Cancel button, which stops the git process. Aborting the signal given here cancels it as well.
   */
  cancellable?: boolean | AbortSignal;
}

export type RunResult<T> = { ok: true; value: T } | { ok: false; error: unknown; conflicts: boolean; cancelled?: boolean };

/** What git prints when it stops on conflicts (its messages are not localized: LC_ALL=C). */
const CONFLICT_OUTPUT = /^CONFLICT \(|Automatic merge failed|Merge conflict in |^(error: )?could not apply [0-9a-f]+|Resolve all conflicts manually|after resolving the conflicts/m;

/**
 * Whether a failed command stopped on conflicts, as opposed to failing for another reason while conflicts
 * (of an operation that is stopped already) happen to exist: only the former is reported as conflicts.
 */
function stoppedOnConflicts(e: unknown, before: { operation: string; conflicts: number }, repo: Repository): boolean {
  const now = conflictCount(repo);
  if (!now) {
    return false;
  }

  if (now > before.conflicts || (before.operation === 'none' && repo.head.operation !== 'none')) {
    return true;
  }

  return e instanceof GitError && CONFLICT_OUTPUT.test(`${e.stdout}\n${e.stderr}`);
}

/**
 * Runs a git operation with progress in the status bar (`cancellable`: in a notification), refreshes the
 * repository afterwards and reports failures. `fn` hands `io` to the git command that is to be followed
 * and stopped.
 */
export async function run<T>(
  ctx: Ctx, repo: Repository, progressTitle: string, fn: (io: ExecIo) => Promise<T>, opts: RunOptions = {},
): Promise<RunResult<T>> {
  const name = progressTitle.replace(/…$/, '');
  const before = { operation: repo.head.operation, conflicts: conflictCount(repo) };
  const abort = new AbortController();
  const started = Date.now();

  const outer = typeof opts.cancellable === 'object' ? opts.cancellable : undefined;
  const onOuter = () => abort.abort();
  outer?.addEventListener('abort', onOuter);

  try {
    const value = await vscode.window.withProgress(
      // a window that stops the operation with its own Cancel button (the Push window) shows the progress in the
      // status bar: the notification would lie over that very button
      opts.cancellable && !outer
        ? { location: vscode.ProgressLocation.Notification, title: progressTitle, cancellable: true }
        : { location: vscode.ProgressLocation.Window, title: progressTitle },
      (progress, token) => {
        if (!opts.cancellable) {
          return fn({});
        }

        if (outer?.aborted) {
          abort.abort();
        }

        token.onCancellationRequested(() => abort.abort());
        return fn({ signal: abort.signal, onProgress: line => progress.report({ message: line }) });
      },
    );

    await repo.refresh();
    return { ok: true, value };
  } catch (e) {
    await repo.refresh();

    if (abort.signal.aborted && isCancelled(e)) {
      status(`${name} cancelled`);

      // a pull that was stopped half way may have left a merge or rebase with conflicts behind
      const conflicts = stoppedOnConflicts(e, before, repo);
      if (conflicts) {
        void conflictNotification(ctx, repo, opts.operation ?? name);
      }

      return { ok: false, error: e, conflicts, cancelled: true };
    }

    const conflicts = stoppedOnConflicts(e, before, repo);
    if (!conflicts && e instanceof GitError && credentialPromptDismissedSince(started)) {
      // the login prompt was dismissed: git fails for lack of credentials, which is what was asked for
      status(`${name} cancelled`);
      return { ok: false, error: e, conflicts: false, cancelled: true };
    }

    if (conflicts) {
      void conflictNotification(ctx, repo, opts.operation ?? name, opts.conflictCause);
    } else if (!opts.quietError) {
      // the real reason, also when conflicts of an earlier stop are still there
      const unresolved = conflictCount(repo) > 0;
      void reportError(ctx, repo, opts.failTitle ?? `${name} failed`, e, unresolved ? ['Resolve…'] : []).then(c => {
        if (c === 'Resolve…') {
          ctx.showConflicts(repo);
        }
      });
    }

    return { ok: false, error: e, conflicts };
  } finally {
    outer?.removeEventListener('abort', onOuter);
  }
}

/**
 * Conflicts open the Conflicts dialog. The notification next to it does not offer that a second time: it is
 * there for what the dialog does not have (aborting the operation, the stash of the local changes).
 */
async function conflictNotification(ctx: Ctx, repo: Repository, operation: string, cause?: ConflictCause): Promise<void> {
  ctx.showConflicts(repo, cause);

  const op = repo.head.operation;
  if (op === 'none') {
    status(`${operation}: there are conflicts to resolve`);
    return;
  }

  const title = op === 'rebase' ? 'Rebase stopped due to conflicts'
    : op === 'merge' ? 'Merge stopped due to conflicts'
    : op === 'cherry-pick' ? 'Cherry-pick stopped due to conflicts'
    : 'Revert stopped due to conflicts';

  // local changes that were stashed for the operation come back when it is over
  const saved = repo.savedChanges;
  const stashed = !saved ? ''
    : saved.restore === 'auto' ? '. Local changes are stashed and will be restored afterwards.'
    : '. Local changes are stashed.';

  const still = sameOperation(repo);
  const choice = await vscode.window.showWarningMessage(title + stashed, 'Abort', ...(saved ? ['View Stash'] : []));
  if (choice === 'View Stash') {
    await vscode.commands.executeCommand('idemGit.stash.focus');
  } else if (choice === 'Abort' && still()) {
    await vscode.commands.executeCommand('idemGit.abortOperation', repo.root);
  }
}

/**
 * A notification stays until it is closed, also when the operation it is about is long over: VS Code does not
 * let an extension take it away. Call this when the notification is shown; the function it returns tells, when
 * a button is clicked, whether that operation is still the one in progress. If not it says so, and the button
 * must do nothing: it would act on whatever is in progress now.
 */
export function sameOperation(repo: Repository): () => boolean {
  const shownFor = repo.operationId();
  const name = shownFor?.split(' ')[0] ?? 'operation';

  return () => {
    if (shownFor !== undefined && repo.operationId() === shownFor) {
      return true;
    }

    status(`The ${name} this was about is over already`);
    return false;
  };
}

export function isGitError(e: unknown): e is GitError {
  return e instanceof GitError;
}

export function cfg<T>(key: string, def: T): T {
  return vscode.workspace.getConfiguration('idemGit').get<T>(key, def);
}

/** The name of the Pull command: it ends in an ellipsis only while it asks whether to merge or to rebase. */
export function pullLabel(): string {
  return cfg('updateMethod', 'ask') === 'ask' ? 'Pull…' : 'Pull';
}
