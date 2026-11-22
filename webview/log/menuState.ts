// Which entries of the Log's context menus can be used in the current state of the repository.
// Kept free of the DOM, so the rules can be tested on their own.
import type { LogRepoInfo } from '../../src/protocol';
import type { Change, Commit, Ref } from '../../src/git/types';

export interface CommitSelection {
  /** The selected commits of one repository. */
  commits: Commit[];
  /** All of them are reachable from HEAD. */
  allInHead: boolean;
  /**
   * All of them lie on HEAD's line of history before its first merge commit. Only those can be rewritten
   * (reworded, dropped, squashed): a rebase would have to replay a merge commit otherwise.
   */
  rewritable: boolean;
}

export function commitMenuState(info: LogRepoInfo, sel: CommitSelection) {
  const { commits, allInHead, rewritable } = sel;
  const op = info.head.operation;
  const idle = op === 'none';
  // commits can be applied while a rebase is stopped; a merge, cherry-pick or revert has to be finished first
  const canApply = idle || op === 'rebase';
  const single = commits.length === 1;
  const c = commits[0];
  const isHead = single && c.hash === info.head.hash;
  const editable = rewritable && idle;
  return {
    cherryPick: canApply,
    /** Checking out the commit a detached HEAD is already at does nothing. */
    checkoutRevision: single && !(isHead && !info.head.branch),
    compareWithLocal: single,
    reset: single,
    revert: canApply && !commits.some(x => x.parents.length > 1),
    undoCommit: isHead && c.parents.length === 1 && idle,
    // the last commit is amended, so it may be a merge commit
    reword: single && idle && (rewritable || isHead),
    /** Fixup… folds local changes into the commit. */
    fixup: single && editable && info.hasChanges,
    drop: editable,
    squash: editable,
    interactiveRebase: single && editable,
    pushUpTo: single && allInHead && info.remotes.length > 0,
    rebaseOnto: !!info.head.branch && idle,
    newBranch: single,
    newTag: single,
  };
}

export function refMenuState(info: LogRepoInfo, ref: Ref) {
  const cur = info.head.branch;
  const idle = info.head.operation === 'none';
  const isCurrent = ref.type === 'local' && ref.name === cur;
  const tracked = ref.type === 'local' && !!ref.upstream && !ref.upstreamGone;
  const hasRemotes = info.remotes.length > 0;
  return {
    /** A tag the detached HEAD is already at has nothing to check out. */
    checkout: !isCurrent && !(ref.type === 'tag' && !cur && ref.hash === info.head.hash),
    rebaseOnto: !isCurrent && !!cur && idle,
    merge: !isCurrent && idle,
    /** Another branch is updated by a fetch; the current one is pulled into. */
    update: hasRemotes && tracked && (!isCurrent || idle),
    pull: !!cur && idle,
    /** A remote branch that the current branch does not track yet. */
    setAsUpstream: ref.type === 'remote' && !!cur && info.head.upstream !== ref.name,
    /** Also when the upstream is gone: the configuration is still there. */
    unsetUpstream: ref.type === 'local' && !!ref.upstream,
    fetch: hasRemotes,
  };
}

/**
 * The changed files of a commit that the menu's actions act on.
 * @param local paths of them that exist in the working tree
 */
export function fileMenuState(commit: Commit, changes: Change[], local: ReadonlySet<string>) {
  const single = changes.length === 1;
  return {
    compareBeforeWithLocal: commit.parents.length > 0 && changes.some(c => c.status !== 'added'),
    /** Edit Source opens the first file. */
    editSource: changes.length > 0 && local.has(changes[0].path),
    fileHistory: single,
    annotate: single && changes[0].status !== 'deleted',
  };
}
