// The actions of commits and of branches and tags: their context menus and the Cherry-Pick button.
import type { Ref } from '../../src/common/types';
import type { LogActionId, LogActionMessage, LogRepoInfo } from '../../src/common/protocol';
import { iconButton } from '../shared/dom';
import { shortHash } from '../shared/format';
import { MenuItem } from '../shared/menu';
import { childRowOf, parentRowOf } from './commits';
import { commitMenuState, commitMenuWhy, refMenuWhy } from './menuState';
import { active, idOf, post, refMap, repoInfo, selectedCommits, TabState } from './state';

export function commitAction(id: LogActionId, extra: Partial<LogActionMessage> = {}): void {
  const t = active;
  if (!t) {
    return;
  }

  const commits = selectedCommits(t);
  if (!commits.length) {
    return;
  }

  // a Git operation runs in one repository; only the hashes can be copied across several
  if (id !== 'copyRevision' && commits.some(c => c.repo !== commits[0].repo)) {
    return;
  }

  post({ type: 'action', id, repo: commits[0].repo, commits, ...extra });
}

const q = (name: string) => `'${name.length > 40 ? name.slice(0, 39) + '…' : name}'`;

/**
 * The labels of the entries that merge into what is checked out (`cur`: the quoted branch, or HEAD), or
 * rebase it. They name it as "Compare with 'main'" does, and not what the menu was opened on.
 */
const mergeLabels = (cur: string) => ({
  merge: `Merge into ${cur}`,
  rebase: `Rebase ${cur} onto`,
  interactive: `Interactively Rebase ${cur} onto…`,
});

/** Per-ref actions: the context menu of a branch or tag in the Branches panel. */
export function refMenu(repo: LogRepoInfo, ref: Ref): MenuItem[] {
  const cur = repo.head.branch;
  const curQ = cur ? q(cur) : 'HEAD';
  const isCurrent = ref.type === 'local' && ref.name === cur;

  const act = (id: LogActionId, extra: Partial<LogActionMessage> = {}) => () =>
    post({ type: 'action', id, repo: repo.root, ref: ref.fullName, ...extra });
  const why = refMenuWhy(repo, ref);
  const on = (k: keyof typeof why) => ({ enabled: !why[k], reason: why[k] });
  const labels = mergeLabels(curQ);

  if (ref.type === 'tag') {
    return [
      { label: `Compare with ${curQ}`, run: act('compare') },
      { label: 'Compare with Local', run: act('diffWithWorkingTree') },
      { separator: true },
      { label: 'Checkout', ...on('checkout'), run: act('checkout') },
      { separator: true },
      { label: labels.merge, ...on('merge'), run: act('merge') },
      { separator: true },
      ...repo.remotes.map(remote => ({ label: `Push to ${remote}`, run: act('pushTag', { remote }) })),
      { separator: true },
      { label: 'Delete', run: act('delete') },
    ];
  }

  const local = ref.type === 'local';
  return [
    !isCurrent && { label: `Compare with ${curQ}`, run: act('compare') },
    { label: 'Compare with Local', run: act('diffWithWorkingTree') },
    { separator: true },
    !isCurrent && { label: 'Checkout', run: act('checkout') },
    { label: 'New Branch…', run: act('newBranch') },
    { separator: true },
    !isCurrent && { label: labels.merge, ...on('merge'), run: act('merge') },
    !isCurrent && { label: labels.rebase, ...on('rebaseOnto'), run: act('rebaseOnto') },
    !isCurrent && { label: labels.interactive, ...on('rebaseOnto'), run: act('rebaseInteractivelyOnto') },
    { separator: true },
    local && { label: 'Pull', ...on('update'), run: act('update') },
    local && { label: 'Push…', run: act('push') },
    local && { label: 'Unset Upstream', ...on('unsetUpstream'), run: act('unsetUpstream') },
    !local && { label: `Pull into ${curQ} Using Rebase`, ...on('pull'), run: act('pullRebase') },
    !local && { label: `Pull into ${curQ} Using Merge`, ...on('pull'), run: act('pullMerge') },
    !local && { label: `Set as Upstream for ${curQ}`, ...on('setAsUpstream'), run: act('setAsUpstream') },
    { separator: true },
    local && { label: 'Rename…', run: act('rename') },
    !isCurrent && { label: 'Delete', run: act('delete') },
  ].filter(Boolean) as MenuItem[];
}

/** The context menu of the selected commits. `goTo` goes to the parent or the child of the commit of a row. */
export function commitMenu(t: TabState, goTo: (t: TabState, row: number, parents: boolean) => void): MenuItem[] {
  const commits = selectedCommits(t);
  const info = commits.length ? repoInfo(commits[0].repo) : undefined;
  if (!info) {
    return [];
  }

  const a = (id: LogActionId, extra?: Partial<LogActionMessage>) => () => commitAction(id, extra);
  if (commits.some(x => x.repo !== info.root)) {
    return [{ label: 'Copy Commit Hash', hint: 'Ctrl+C', run: a('copyRevision') }];
  }

  const single = commits.length === 1;
  const c = commits[0];
  const cur = info.head.branch;
  const refs = single ? refMap.get(idOf(c)) ?? [] : [];
  const otherLocals = refs.filter(r => r.type === 'local' && r.name !== cur);

  const why = commitMenuWhy(info, {
    commits,
    allInHead: commits.every(x => t.inHead.has(idOf(x))),
    rewritable: commits.every(x => t.rewritable.has(idOf(x))),
    pushed: commits.every(x => t.pushed.has(idOf(x))),
  });

  /** Whether the entry can be used, and if not, why: told with the entry. */
  const on = (k: keyof typeof why) => ({ enabled: !why[k], reason: why[k] });
  const revision: MenuItem = { label: `Commit '${shortHash(c.hash)}'`, ...on('checkoutRevision'), run: a('checkoutRevision') };

  // names the commit, so there is no entry for several of them
  // a remote branch on the commit that has no local branch yet: checking it out creates the one that tracks it
  const locals = new Set(info.refs.filter(r => r.type === 'local').map(r => r.name));
  const newRemotes = refs.filter(
    r => r.type === 'remote' && !r.name.endsWith('/HEAD') && !locals.has(r.name.slice(r.name.indexOf('/') + 1)),
  );
  const branches = [...otherLocals, ...newRemotes];
  const checkout: MenuItem | undefined = !single ? undefined : branches.length
    ? { label: 'Checkout', submenu: [...branches.map(r => ({ label: r.name, run: a('checkout', { ref: r.fullName }) })), revision] }
    : { ...revision, label: `Checkout ${revision.label}` };

  // Deleting names what goes: the local branches of the commit (not the current one) and its tags. A remote
  // branch is deleted in the Branches pane, or from the notification after its local branch is deleted.
  const byName = (x: Ref, y: Ref) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0);

  const deleteOf = (what: string, of: Ref[]): MenuItem | undefined => {
    const item = (r: Ref, label: string): MenuItem => ({ label, run: a('delete', { ref: r.fullName }) });
    return of.length === 1 ? item(of[0], `Delete ${what} ${q(of[0].name)}`)
      : of.length ? { label: `Delete ${what}`, submenu: [...of].sort(byName).map(r => item(r, r.name)) } : undefined;
  };

  const deleteBranch = deleteOf('Branch', otherLocals);
  const deleteTag = deleteOf('Tag', refs.filter(r => r.type === 'tag'));

  // Merge and rebase take the commit by the name Git and the notifications then tell it by: the first of its
  // local branches (other than the current one), else of its remote branches, else of its tags, else its hash.
  const first = (type: Ref['type']) => refs.filter(r => r.type === type && !(type === 'local' && r.name === cur))
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))[0];
  const named = first('local') ?? first('remote') ?? first('tag');
  const onto = { ref: named?.fullName };

  // a Log tab with the commits that only the commit, or only what is checked out, has
  const compared = { name: named?.name ?? shortHash(c.hash), base: cur ?? 'HEAD' };

  // One group, by where the commits are. Those of the current branch can be rewritten and pushed; a commit
  // of another line of history is merged into the current branch, or the branch is rebased onto it.
  const inHead = commits.every(x => t.inHead.has(idOf(x)));
  const labels = mergeLabels(cur ? q(cur) : 'HEAD');
  const group: (MenuItem | undefined)[] = inHead ? [
    { label: 'Edit Commit Message…', hint: 'F2', ...on('reword'), run: a('reword') },
    { label: 'Fixup…', ...on('fixup'), run: a('fixup') },
    { label: single ? 'Drop Commit' : 'Drop Commits', ...on('drop'), run: a('drop') },
    commits.length >= 2 ? { label: 'Squash Commits…', ...on('squash'), run: a('squash') } : undefined,
    { label: 'Interactively Rebase from Here…', ...on('interactiveRebase'), run: a('interactiveRebase') },
    { label: 'Push All up to Here…', ...on('pushUpTo'), run: a('pushUpTo') },
  ] : [
    { label: labels.merge, ...on('mergeCommit'), run: a('mergeCommit', onto) },
    { label: labels.rebase, ...on('rebaseOnto'), run: a('rebaseOntoCommit', onto) },
    { label: labels.interactive, ...on('rebaseOnto'), run: a('rebaseInteractivelyOntoCommit', onto) },
  ];

  const parentRow = parentRowOf(t, c);
  const childRow = childRowOf(t, t.rowOf.get(idOf(c)) ?? 0, 2000);

  return [
    // what only takes something out of the commits, or shows them: nothing changes
    { label: 'Copy Commit Hash', hint: 'Ctrl+C', run: a('copyRevision') },
    { label: 'Create Patch…', run: a('createPatch') },
    { separator: true },
    commits.length === 2 ? { label: 'Compare Versions', run: a('compareVersions') } : undefined,
    { label: `Compare with ${cur ? q(cur) : 'HEAD'}`, ...on('compareWithHead'), run: a('compareWithHead', compared) },
    { label: 'Compare with Local', ...on('compareWithLocal'), run: a('compareWithLocal') },
    { separator: true },
    // what changes the current branch by the commits, wherever they are
    { label: 'Cherry-Pick', icon: 'debug-step-into', ...on('cherryPick'), run: a('cherryPick') },
    { label: single ? 'Revert Commit' : 'Revert Commits', ...on('revert'), run: a('revert') },
    { label: 'Reset Current Branch to Here…', icon: 'discard', ...on('reset'), run: a('reset') },
    { separator: true },
    ...group,
    { separator: true },
    // the refs of the commit
    checkout,
    { label: 'New Branch…', ...on('newBranch'), run: a('newBranch') },
    { label: 'New Tag…', ...on('newTag'), run: a('newTag') },
    deleteBranch,
    deleteTag,
    { separator: true },
    {
      label: 'Go to Child Commit',
      hint: 'Left',
      enabled: single && childRow !== undefined,
      run: () => goTo(t, t.rowOf.get(idOf(c)) ?? 0, false),
    },
    {
      label: 'Go to Parent Commit',
      hint: 'Right',
      enabled: single && parentRow !== undefined,
      run: () => goTo(t, t.rowOf.get(idOf(c)) ?? 0, true),
    },
  ].filter(Boolean) as MenuItem[];
}

export const cherryPickButton = iconButton('debug-step-into', 'Cherry-Pick', () => commitAction('cherryPick'));

/** Commits of one repository can be cherry-picked, unless an operation that has to be finished first is going on. */
export function updateCherryPickButton(): void {
  const commits = active ? selectedCommits(active) : [];
  const info = commits.length ? repoInfo(commits[0].repo) : undefined;
  cherryPickButton.disabled = !info || commits.some(c => c.repo !== info.root)
    || !commitMenuState(info, { commits, allInHead: false, rewritable: false }).cherryPick;
}
