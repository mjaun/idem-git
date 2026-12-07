// Which entries of the menu of a branch or tag can be used in the current state of the repository, and why
// not. The Branches pane of the Git Log greys such an entry out with the reason, and the Branches popup leaves
// it out: both go by these rules.
import type { HeadInfo, Ref } from './types';

/** Why an entry cannot be used; undefined when it can. */
export type Why = string | undefined;

export const DETACHED_REBASE = 'Rebase is not possible in the detached HEAD state';
export const NO_REMOTES = 'No remotes are defined';
const CURRENT = 'It is the current branch';

/** What the rules need of a repository: the Log's `LogRepoInfo` has it, and so has a `Repository`. */
export interface RefMenuRepo {
  head: HeadInfo;
  remotes: string[];
}

/** For every entry of a branch's or tag's menu that is disabled: the reason. */
export function refMenuWhy(info: RefMenuRepo, ref: Ref) {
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
    rebaseOnto: current ?? (cur ? undefined : DETACHED_REBASE) ?? during('rebase'),
    merge: current ?? during('merge'),
    /**
     * Another branch is updated by a fetch; the current one is pulled into. The fetch can only fast-forward:
     * Git rejects it for a branch with commits of its own, which has to be checked out to merge or rebase them.
     */
    update: noRemotes
      ?? (tracked
        ? undefined
        : ref.type === 'local' && ref.upstream
          ? `The upstream branch ${ref.upstream} no longer exists`
          : 'The branch has no upstream branch')
      ?? (isCurrent ? during('pull') : undefined)
      ?? (!isCurrent && ref.ahead
        ? `The branch ${ref.behind ? 'has diverged from' : 'is ahead of'} ${ref.upstream}: check out the branch to pull`
        : undefined),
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
