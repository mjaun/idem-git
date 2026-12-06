// Which entries of the Log's context menus can be used in the current state of the repository.
// Kept free of the DOM, so the rules can be tested on their own.
import type { LogRepoInfo } from '../../src/common/protocol';
import type { Change, Commit, Ref } from '../../src/common/types';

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
  /** The upstream of the current branch has all of them already: there is nothing to push up to them. */
  pushed?: boolean;
}

/** Why an entry cannot be used; undefined when it can. */
type Why = string | undefined;

const NOT_IN_HEAD = 'The commit is not in the current branch';
const IN_HEAD = 'The commit is already in the current branch';
const SINGLE = 'Select a single commit';
const DETACHED = 'Rebase is not possible in the detached HEAD state';
const NO_REMOTES = 'No remotes are defined';
const DETACHED_PUSH = 'Check out a branch to push: the HEAD is detached';
const CURRENT = 'It is the current branch';

function usable<T extends Record<string, Why>>(why: T): { [K in keyof T]: boolean } {
  return Object.fromEntries(Object.entries(why).map(([k, v]) => [k, !v])) as { [K in keyof T]: boolean };
}

/** For every entry of the commit menu that is disabled: the reason, shown with the entry. */
export function commitMenuWhy(info: LogRepoInfo, sel: CommitSelection) {
  const { commits, allInHead, rewritable } = sel;
  const op = info.head.operation;
  const idle = op === 'none';
  const during = (what: string): Why => (idle ? undefined : `Cannot ${what} during ${op}`);

  // commits can be applied while a rebase is stopped; a merge, cherry-pick or revert has to be finished first
  const canApply = idle || op === 'rebase';

  const single = commits.length === 1;
  const one: Why = single ? undefined : SINGLE;
  const c = commits[0];
  const isHead = single && c.hash === info.head.hash;
  const merge = commits.find(x => x.parents.length > 1);
  const parents = (x: Commit): string => `The selected commit has ${x.parents.length} parents`;
  const notRewritable: Why = rewritable ? undefined
    : !allInHead ? NOT_IN_HEAD
    : merge ? parents(merge)
    : 'There are merge commits between the selected commit and HEAD, which cannot be rewritten';
  const rewrite = (what: string): Why => during(what) ?? notRewritable;

  return {
    // git needs to be told which parent a merge commit is taken against, which there is no saying here
    cherryPick: !canApply ? `Cannot cherry-pick during ${op}` : merge ? 'A merge commit cannot be cherry-picked here' : undefined,
    /** Checking out the commit a detached HEAD is already at does nothing. */
    checkoutRevision: one ?? (isHead && !info.head.branch ? 'HEAD is already at this commit' : undefined),
    compareWithLocal: one,
    /** Lists the commits that only the commit or only HEAD has: none when it is the HEAD commit. */
    compareWithHead: one ?? (isHead ? 'It is the commit that is checked out' : undefined),
    reset: one,
    revert: !canApply ? `Cannot revert during ${op}` : merge ? 'A merge commit cannot be reverted here' : undefined,
    // the last commit is amended, so it may be a merge commit
    reword: one ?? during('reword') ?? (isHead ? undefined : notRewritable),
    /** Fixup… folds local changes into the commit. */
    fixup: one ?? rewrite('fixup') ?? (info.hasChanges ? undefined : 'There are no local changes to fold into the commit'),
    drop: rewrite('drop'),
    squash: rewrite('squash'),
    interactiveRebase: one ?? rewrite('rebase'),
    pushUpTo: one
      ?? (allInHead ? undefined : NOT_IN_HEAD)
      ?? (info.head.branch ? undefined : DETACHED_PUSH)
      ?? (info.remotes.length ? undefined : NO_REMOTES)
      ?? (sel.pushed ? `Nothing to push: ${info.head.upstream ?? 'the upstream branch'} has the commit already` : undefined),
    // onto or into the current branch; a commit it has already is neither merged nor rebased onto
    rebaseOnto: one ?? (allInHead ? IN_HEAD : undefined) ?? (info.head.branch ? during('rebase') : DETACHED),
    mergeCommit: one ?? (allInHead ? IN_HEAD : undefined) ?? during('merge'),
    newBranch: one,
    newTag: one,
  } satisfies Record<string, Why>;
}

export function commitMenuState(info: LogRepoInfo, sel: CommitSelection) {
  return usable(commitMenuWhy(info, sel));
}

/** For every entry of a branch's or tag's menu that is disabled: the reason. */
export function refMenuWhy(info: LogRepoInfo, ref: Ref) {
  const cur = info.head.branch;
  const op = info.head.operation;
  const idle = op === 'none';
  const during = (what: string): Why => (idle ? undefined : `Cannot ${what} during ${op}`);
  const isCurrent = ref.type === 'local' && ref.name === cur;
  const current: Why = isCurrent ? CURRENT : undefined;
  const tracked = ref.type === 'local' && !!ref.upstream && !ref.upstreamGone;
  const noRemotes: Why = info.remotes.length ? undefined : NO_REMOTES;

  return {
    /** A tag the detached HEAD is already at has nothing to check out. */
    checkout: current ?? (ref.type === 'tag' && !cur && ref.hash === info.head.hash ? 'HEAD is already at this tag' : undefined),
    rebaseOnto: current ?? (cur ? undefined : DETACHED) ?? during('rebase'),
    merge: current ?? during('merge'),
    /** Another branch is updated by a fetch; the current one is pulled into. */
    update: noRemotes
      ?? (tracked
        ? undefined
        : ref.type === 'local' && ref.upstream
          ? `The upstream branch ${ref.upstream} no longer exists`
          : 'The branch has no upstream branch')
      ?? (isCurrent ? during('pull') : undefined),
    pull: (cur ? undefined : 'Pull is not possible in the detached HEAD state') ?? during('pull'),
    /** A remote branch that the current branch does not track yet. */
    setAsUpstream: ref.type !== 'remote' ? 'Only a remote branch can be an upstream'
      : !cur ? 'There is no current branch (detached HEAD)'
      : info.head.upstream === ref.name ? `It is the upstream of ${cur} already` : undefined,
    /** Also when the upstream is gone: the configuration is still there. */
    unsetUpstream: ref.type === 'local' && ref.upstream ? undefined : 'The branch has no upstream branch',
    fetch: noRemotes,
  } satisfies Record<string, Why>;
}

export function refMenuState(info: LogRepoInfo, ref: Ref) {
  return usable(refMenuWhy(info, ref));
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
