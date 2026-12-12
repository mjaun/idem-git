// The commits of a tab: the filter they are loaded by, their graph, and the rows of related commits.
import type { LogFilter } from '../../src/common/types';
import type { LogCommit, LogRepoInfo, LogTab } from '../../src/common/protocol';
import { DATE_PRESETS } from './dateFilter';
import { Graph, GraphRef } from './graph';
import { layoutSections, sortBySide } from './sections';
import { emptyFilter, idOf, key, repos, shownRepos, TabState, ui, UserFilter } from './state';

/** The filter for one repository, or undefined when the branch filter names no branch of it. */
export function gitFilter(t: TabState, info: LogRepoInfo): LogFilter | undefined {
  const f = t.filter;
  const fixed = t.tab.filter;
  const range = f.branches.find(b => b.includes('..'));
  let branchSel = f.branches.filter(b => !b.includes('..'));
  if (repos.length > 1 && branchSel.length) {
    // a branch name selects the repositories that have the branch; anything else (a hash, a pattern) goes to all
    const known = (b: string) => repos.some(r => r.refs.some(x => x.name === b));
    branchSel = branchSel.filter(b => b === 'HEAD' || !known(b) || info.refs.some(x => x.name === b));
    if (!branchSel.length && !range && !fixed.range) {
      return undefined;
    }
  }

  return {
    ...fixed,
    branches: fixed.range || range ? undefined : branchSel.length ? branchSel : undefined,
    range: fixed.range ?? range,
    users: f.users.length ? f.users.map(u => (u === 'me' ? info.userName ?? 'me' : u)) : undefined,
    ...datesOf(f),
    text: f.text || undefined, regex: f.regex, matchCase: f.matchCase, inChanges: f.inChanges || undefined,
    paths: fixed.paths ?? f.paths.find(p => p.repo === info.root)?.paths,
  };
}

/** The period of the Date filter: a preset ("Today", "Last 7 days") is the period of now, not of when it was chosen. */
function datesOf(f: UserFilter): { after?: number; before?: number } {
  const preset = f.datePreset ? DATE_PRESETS.find(p => p.label === f.datePreset) : undefined;
  if (!preset) {
    return { after: f.after, before: f.before };
  }

  const r = preset.range(new Date());
  f.after = r.after;
  f.before = r.before;
  return { after: r.after, before: r.before };
}

function isLinear(t: TabState): boolean {
  const f = t.filter;
  return t.tab.kind === 'history' || !!f.text || f.users.length > 0 || !!f.after || !!f.before || f.paths.length > 0;
}

export function rebuild(t: TabState): void {
  // a comparison lists the commits of its first branch, then those of the second one
  const sides = t.tab.sides;
  if (sides) {
    t.commits = sortBySide(t.commits);
  }
  t.sections = sides && layoutSections(sides, t.commits, t.collapsed);

  const ids = t.commits.map(idOf);
  t.rowOf = new Map(ids.map((id, i) => [id, i]));
  t.linear = isLinear(t);

  const shown = shownRepos(t);
  const graphRefs = new Map<string, GraphRef[]>();
  for (const info of shown) {
    for (const r of info.refs) {
      const k = key(info.root, r.hash);
      const l = graphRefs.get(k) ?? [];
      l.push({ name: r.name, type: r.type });
      graphRefs.set(k, l);
    }

    if (info.head.hash) {
      const k = key(info.root, info.head.hash);
      const l = graphRefs.get(k) ?? [];
      l.push({ name: 'HEAD', type: 'head' });
      graphRefs.set(k, l);
    }
  }

  // The graph works on commit ids, so the histories of several repositories lie side by side in it. The lines
  // of a section of a comparison end with it: they do not lead on to the commits that both branches have.
  const sameSide = (i: number) => i + 1 < ids.length && t.commits[i + 1].side === t.commits[i].side;
  const input = t.linear
    ? ids.map((id, i) => ({ hash: id, parents: sameSide(i) ? [ids[i + 1]] : [] }))
    : t.commits.map((c, i) => ({
      hash: ids[i],
      parents: c.parents.map(p => key(c.repo, p)).filter(p => !sides || t.rowOf.has(p)),
    }));
  t.graph = new Graph(input, t.linear ? new Map() : graphRefs);

  // What is in the current branch and what of it can be rewritten is told by the repository with each
  // commit: the rows of a filtered list are not connected, and HEAD need not be among the loaded ones.
  t.inHead = new Set();
  t.rewritable = new Set();
  t.pushed = new Set();
  t.commits.forEach((c, i) => {
    if (c.pushed) {
      t.pushed.add(ids[i]);
    }
    if (c.inHead) {
      t.inHead.add(ids[i]);
    }
    if (c.rewritable) {
      t.rewritable.add(ids[i]);
    }
  });
}

export const parentRowOf = (t: TabState, c: LogCommit) => c.parents.map(p => t.rowOf.get(key(c.repo, p))).find(x => x !== undefined);

export function childRowOf(t: TabState, row: number, limit = Infinity): number | undefined {
  const c = t.commits[row];
  if (!c) {
    return undefined;
  }

  for (let k = row - 1; k >= 0 && k > row - limit; k--) {
    if (t.commits[k].repo === c.repo && t.commits[k].parents.includes(c.hash)) {
      return k;
    }
  }

  return undefined;
}

/** The rows of the parents (or of the children that are loaded) of the commit of a row, from the top. */
export function relatedRows(t: TabState, row: number, parents: boolean): number[] {
  const c = t.commits[row];
  if (!c) {
    return [];
  }
  if (parents) {
    return c.parents.map(p => t.rowOf.get(key(c.repo, p))).filter((x): x is number => x !== undefined).sort((a, b) => a - b);
  }

  const out: number[] = [];
  for (let k = row - 1; k >= 0 && k > row - 2000; k--) {
    if (t.commits[k].repo === c.repo && t.commits[k].parents.includes(c.hash)) {
      out.push(k);
    }
  }

  return out.reverse();
}

export function makeTab(tab: LogTab): TabState {
  return {
    // a tab may start with a branch filter (the history of a file: the current branch); the user can change it
    tab,
    filter: {
      ...emptyFilter(),
      ...(tab.filter.branches?.length ? { branches: [...tab.filter.branches] } : {}),
      ...ui.filters?.[tab.id],
    },
    commits: [],
    rowOf: new Map(),
    hasMore: false,
    loading: false,
    req: 0,
    graph: undefined,
    linear: false,
    selected: new Set(),
    anchor: undefined,
    focus: undefined,
    scrollTop: 0,
    inHead: new Set(),
    pushed: new Set(),
    rewritable: new Set(),
    refsSig: '',
    collapsed: [],
  };
}

/** Changes when the commits a tab shows may have changed: its repositories, their heads or refs. */
export function refsSignature(t: TabState): string {
  return JSON.stringify(shownRepos(t).map(r => [r.root, r.head.hash, r.head.branch, r.refs.map(x => [x.fullName, x.hash])]));
}

/** The rows of a tab before new commits arrived; `sameFilter` is false when these are a further page or of another filter. */
export interface RowsBefore {
  sameFilter: boolean;
  rowOf: Map<string, number>;
  inHead: Set<string>;
}

/**
 * A commit of the current branch that is gone was rewritten (Edit Commit Message, Fixup, Squash, Drop):
 * what is at its row now takes its place, as long as that is a commit of the current branch as well.
 */
function successor(t: TabState, before: RowsBefore, id: string | undefined): string | undefined {
  if (id === undefined || t.rowOf.has(id) || !before.sameFilter || !before.inHead.has(id)) {
    return undefined;
  }

  const repoOfId = id.slice(0, id.indexOf('\n'));
  const row = before.rowOf.get(id);
  const at = row === undefined ? undefined : t.commits[Math.min(row, t.commits.length - 1)];
  return at && at.repo === repoOfId && t.inHead.has(idOf(at)) ? idOf(at) : undefined;
}

/** The selection, the focus and the anchor leave the commits that are gone, for their successors where they have one. */
export function keepSelection(t: TabState, before: RowsBefore): void {
  for (const hsh of [...t.selected]) {
    if (t.rowOf.has(hsh)) {
      continue;
    }

    t.selected.delete(hsh);
    const next = successor(t, before, hsh);
    if (next) {
      t.selected.add(next);
    }
  }

  if (t.focus !== undefined && !t.rowOf.has(t.focus)) {
    t.focus = successor(t, before, t.focus) ?? [...t.selected][0];
  }
  if (t.anchor !== undefined && !t.rowOf.has(t.anchor)) {
    t.anchor = successor(t, before, t.anchor) ?? t.focus;
  }
}
