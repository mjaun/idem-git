import type * as vscode from 'vscode';
import type { RepoManager } from './repos/repoManager';
import type { Repository } from './git/repository';
import type { Commit, LogFilter } from './common/types';
import type { MergeRequest } from './merge/mergeEditor';
import type { CommitChange } from './views/changesView';

export interface PushRequest {
  /** Local branch to push (defaults to the current one). */
  branch?: string;
  /** Push only up to this commit. */
  upTo?: string;
}

/**
 * What the commands and the views share: the repositories, the console, and the ways into the views and the
 * dialogs, which the actions cannot import themselves (the views import the actions). `activate` builds it.
 */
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
  /**
   * Lists the files that differ between the merge base of `ref` and HEAD, and the working tree, in the Changes
   * view. False: the two have no commit in common.
   */
  showMergeBaseChanges(repo: Repository, title: string, ref: string): Promise<boolean>;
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

/** Where the conflicts of the Conflicts window come from: the text above its table and the name of the other side. */
export interface ConflictCause { description: string; theirs: string }
