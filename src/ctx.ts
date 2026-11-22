import * as vscode from 'vscode';
import { RepoManager } from './repoManager';
import { ChangelistManager } from './changelists';
import { Repository } from './git/repository';
import { GitError } from './git/exec';
import { Commit, LogFilter } from './git/types';
import { MergeRequest } from './merge/mergeEditor';
import type { CommitChange } from './views/changesView';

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
  changelists: ChangelistManager;
  output: vscode.OutputChannel;
  openLogTab(repo: Repository, title: string, filter: LogFilter, kind: 'history' | 'compare'): void;
  /** Opens a Log tab with the commits of `ref` that `base` lacks; the tab can be swapped to the opposite. */
  compareInLog(repo: Repository, ref: string, base: string): void;
  revealInLog(repo: Repository, hash: string): void;
  /** Lists the files that differ between two revisions (`to` omitted: the working tree) in the Changes view. */
  showChanges(repo: Repository, title: string, from: string, to?: string): Promise<void>;
  /** Lists the files that commits changed in the Changes view, each with the diff of its own commit. */
  showCommitChanges(repo: Repository, title: string, files: CommitChange[]): Promise<void>;
  showConflicts(repo: Repository): void;
  /** Opens the three-pane merge editor for a conflicting file. */
  openMerge(req: MergeRequest): Promise<void>;
  showPushDialog(repo: Repository, req?: PushRequest): void;
  showRebaseDialog(repo: Repository, baseHash: string | undefined): void;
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

export async function showError(ctx: Ctx, title: string, e: unknown): Promise<void> {
  const msg = e instanceof Error ? e.message : String(e);
  const choice = await vscode.window.showErrorMessage(`${title}${msg ? ': ' + msg.trim() : ''}`, 'Show Console');
  if (choice) ctx.output.show(true);
}

/**
 * Runs a git operation with progress in the status bar, refreshes the repository afterwards
 * and reports failures. Returns undefined when the operation failed.
 */
export async function run<T>(
  ctx: Ctx, repo: Repository, progressTitle: string, fn: () => Promise<T>,
  opts: { failTitle?: string; operation?: string; quietError?: boolean } = {},
): Promise<{ ok: true; value: T } | { ok: false; error: unknown; conflicts: boolean }> {
  try {
    const value = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: progressTitle },
      fn,
    );
    await repo.refresh();
    return { ok: true, value };
  } catch (e) {
    await repo.refresh();
    const conflicts = conflictCount(repo) > 0;
    if (conflicts) {
      void conflictNotification(ctx, repo, opts.operation ?? progressTitle.replace(/…$/, ''));
    } else if (!opts.quietError) {
      void showError(ctx, opts.failTitle ?? `${progressTitle.replace(/…$/, '')} failed`, e);
    }
    return { ok: false, error: e, conflicts };
  }
}

async function conflictNotification(ctx: Ctx, repo: Repository, operation: string): Promise<void> {
  ctx.showConflicts(repo);
  const op = repo.head.operation;
  const title = op === 'rebase' ? 'Rebase stopped due to conflicts'
    : op === 'merge' ? 'Merge stopped due to conflicts'
    : op === 'cherry-pick' ? 'Cherry-pick stopped due to conflicts'
    : op === 'revert' ? 'Revert stopped due to conflicts'
    : `${operation}: there are merge conflicts`;
  // local changes that were stashed for the operation come back when it is over
  const saved = op === 'none' ? undefined : repo.savedChanges;
  const stashed = !saved ? '' : saved.restore === 'auto' ? '. Local changes are stashed and will be restored afterwards.' : '. Local changes are stashed.';
  const actions = op === 'none' ? ['Resolve…'] : ['Resolve…', 'Abort', ...(saved ? ['View Stash'] : [])];
  const choice = await vscode.window.showWarningMessage(title + stashed, ...actions);
  if (choice === 'Resolve…') ctx.showConflicts(repo);
  else if (choice === 'View Stash') await vscode.commands.executeCommand('ideaGit.stash.focus');
  else if (choice === 'Abort') await vscode.commands.executeCommand('ideaGit.abortOperation', repo.root);
}

export function isGitError(e: unknown): e is GitError {
  return e instanceof GitError;
}

export function cfg<T>(key: string, def: T): T {
  return vscode.workspace.getConfiguration('ideaGit').get<T>(key, def);
}
