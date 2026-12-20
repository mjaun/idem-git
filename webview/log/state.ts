// What the Git Log knows and shows: its repositories, its tabs and what the user set, shared by its panes.
import type { CommitDetails, Ref } from '../../src/common/types';
import type { LogCommit, LogRepoInfo, LogTab, LogToHost, PathSel, SetupState } from '../../src/common/protocol';
import { vscode } from '../shared/dom';
import { Graph } from './graph';
import { listLength, Section } from './sections';

const api = vscode();
export const post = (m: LogToHost) => api.postMessage(m);
export const ROW = 24;
export const COL = 16; // graph column pitch
export const R = 4; // node radius

export interface UserFilter {
  /** Roots of the repositories to show; empty = all. */
  repos: string[];
  /** *Current* is on: `repos` is the current repository, and follows it. */
  followCurrent?: boolean;
  branches: string[];
  users: string[];
  after?: number;
  before?: number;
  dateLabel?: string;
  /** The label of the preset period the dates were taken from: the period is worked out anew with every load. */
  datePreset?: string;
  /** The paths to show commits of, per repository: the log shows these repositories only. */
  paths: PathSel[];
  text: string;
  regex: boolean;
  matchCase: boolean;
  /** The text is also looked for in the lines the commits changed. */
  inChanges?: boolean;
}

export interface TabState {
  tab: LogTab;
  filter: UserFilter;
  commits: LogCommit[];
  /** Row by commit id (see `key`): hashes alone are not unique across repositories. */
  rowOf: Map<string, number>;
  hasMore: boolean;
  loading: boolean;
  req: number;
  graph: Graph | undefined;
  linear: boolean;
  selected: Set<string>;
  anchor: string | undefined;
  focus: string | undefined;
  scrollTop: number;
  inHead: Set<string>;
  /** Commits the upstream of the current branch has already. */
  pushed: Set<string>;
  /** Commits on a HEAD's line of history before its first merge commit: a rebase can rewrite them. */
  rewritable: Set<string>;
  error?: string;
  /** A search through the changed lines is under way: how many commits it has looked into, of how many. */
  searched?: { done: number; total: number };
  /** Loading more commits failed: the list goes on, and the row at its end says so. */
  moreError?: string;
  /** The commits are loaded anew (not: more of them). */
  reloading?: boolean;
  /** The rows belong to another filter than the one that is being loaded. */
  stale?: boolean;
  /** The commit the log is on its way to; `label` is what the user asked for, `missing` that the log lacks it. */
  pendingReveal?: { repo: string; hash: string; tries: number; label?: string; missing?: boolean };
  /** A comparison of two branches: the sections of its commits, which are sorted by them. */
  sections?: Section[];
  /** Which of the sections the user has collapsed. */
  collapsed: boolean[];
  refsSig: string;
}

interface Persisted {
  branchesW?: number;
  detailsW?: number;
  showBranches: boolean;
  showDetails: boolean;
  cols: { author: boolean; date: boolean; hash: boolean };
  compactRefs: boolean;
  tagNames: boolean;
  /** Column widths the user has set by dragging; the others follow their content. */
  colW: { author?: number; date?: number };
  /** Height of the changed files above the commit details. */
  filesH?: number;
  /** The changed files as one list, not grouped by directory. */
  flatFiles?: boolean;
  /** The filters of the tabs, by tab id: they outlive a reload of the window, like the tabs themselves. */
  filters?: Record<string, UserFilter>;
  /** Id of the tab that was shown last. */
  activeTab?: string;
}

export const ui: Persisted = {
  showBranches: true,
  showDetails: true,
  cols: { author: true, date: true, hash: false },
  compactRefs: true,
  tagNames: false,
  colW: {},
  ...(api.getState() ?? {}),
};
export const saveUi = () => api.setState(ui);

export let repos: LogRepoInfo[] = [];
export let setup: SetupState = { gitMissing: false, hasFolder: true };
/** Root of the repository the status bar names. */
export let activeRepo: string | undefined;
/** The first message with the repositories has arrived. */
export let initialized = false;
export let tabs: TabState[] = [];
export let active: TabState | undefined;
export let pageSize = 2000;
/** Pull asks whether to merge or to rebase: no method is stored. */
export let pullAsks = true;
export const detailsCache = new Map<string, CommitDetails>();
/** Commits whose branches are being asked for, and those for which that failed. */
export const containedAsked = new Set<string>();
export const containedFailed = new Set<string>();

export const repoInfo = (root: string) => repos.find(r => r.root === root);

/** Keeps the filters of the tabs that exist. */
export function saveFilters(): void {
  ui.filters = Object.fromEntries(tabs.filter(t => isFiltered(t.filter)).map(t => [t.tab.id, t.filter]));
  ui.activeTab = active?.tab.id;
  saveUi();
}

export const emptyFilter = (): UserFilter => ({ repos: [], branches: [], users: [], paths: [], text: '', regex: false, matchCase: false });
export const isFiltered = (f: UserFilter) =>
  !!(f.repos.length || f.text || f.users.length || f.branches.length || f.after || f.before || f.paths.length);
/** Identifies a commit of a repository. */
export const key = (repo: string, hash: string) => `${repo}\n${hash}`;
export const idOf = (c: LogCommit) => key(c.repo, c.hash);

/** The repositories a tab shows: all of them in the Log tab unless filtered, the tab's own one otherwise. */
export function shownRepos(t: TabState): LogRepoInfo[] {
  if (t.tab.kind !== 'log') {
    const r = repoInfo(t.tab.repo);
    return r ? [r] : [];
  }

  // a path filter narrows the log to the repositories of its paths
  const owners = repos.filter(r => t.filter.paths.some(p => p.repo === r.root));
  if (owners.length) {
    return owners;
  }

  const sel = repos.filter(r => t.filter.repos.includes(r.root));
  return sel.length ? sel : repos;
}

/** The repositories a path filter can be chosen from: those shown when no path filter is set. */
export function pathRoots(t: TabState): string[] {
  return shownRepos({ ...t, filter: { ...t.filter, paths: [] } }).map(r => r.root);
}

/**
 * The filters of a tab that may hide a commit of a repository. A Repository filter that shows the repository is
 * none of them, and is what stays when the filters are reset to get to the commit.
 */
export function hidingFilters(t: TabState, repo: string): boolean {
  const f = t.filter;
  if (!isFiltered(f)) {
    return false;
  }

  return !pathRoots(t).includes(repo) || isFiltered({ ...f, repos: [] });
}

/** Drops the filters of a tab, except for a Repository filter that shows the repository. */
export function resetHidingFilters(t: TabState, repo: string): void {
  const { repos: roots, followCurrent: follow } = t.filter;
  const keep = pathRoots(t).includes(repo);
  t.filter = emptyFilter();

  if (keep) {
    Object.assign(t.filter, { repos: roots }, follow ? { followCurrent: true } : {});
  }
}

export const shownRoots = (t: TabState) => shownRepos(t).map(r => r.root);
export const multiRepo = (t: TabState) => shownRepos(t).length > 1;
export const repoColor = (root: string) => repoInfo(root)?.color ?? 'transparent';

function refsByCommit(): Map<string, Ref[]> {
  const m = new Map<string, Ref[]>();
  for (const info of repos) {
    for (const r of info.refs) {
      const k = key(info.root, r.hash);
      const l = m.get(k);
      if (l) {
        l.push(r);
      } else {
        m.set(k, [r]);
      }
    }
  }

  return m;
}

/** Refs of all repositories by commit id. */
export let refMap = new Map<string, Ref[]>();

/** The repositories as the extension last told them. */
export function setRepos(list: LogRepoInfo[], state: SetupState): void {
  repos = list;
  setup = state;
  refMap = refsByCommit();
}

export function setActiveRepo(root: string | undefined): void {
  activeRepo = root;
}

/** Points a Repository filter that is on *Current* at the current repository. False when it shows that one already. */
export function followCurrent(t: TabState): boolean {
  const f = t.filter;
  if (!f.followCurrent || !activeRepo || !repoInfo(activeRepo) || (f.repos.length === 1 && f.repos[0] === activeRepo)) {
    return false;
  }

  f.repos = [activeRepo];
  return true;
}

export function setInitialized(): void {
  initialized = true;
}

export function setTabs(list: TabState[]): void {
  tabs = list;
}

/** The tab that is shown: `activate` of tabs.ts shows it. */
export function setActive(t: TabState | undefined): void {
  active = t;
}

export function setPageSize(n: number): void {
  pageSize = n;
}

export function setPullAsks(asks: boolean): void {
  pullAsks = asks;
}

/** What a pane asks of the panes above it, which it cannot import (they import it): main.ts connects them. */
interface Panes {
  /** Shows a tab, or the shown one anew after a pane was shown or hidden. */
  activate(t: TabState | undefined): void;
  renderToolbar(): void;
  renderBranches(): void;
}

export let panes: Panes;

export function connectPanes(p: Panes): void {
  panes = p;
}

/** The rows of the list of a tab: its commits, the headers of its sections, the row that tells that more are loading. */
export function rowCount(t: TabState): number {
  return listLength(t.sections, t.commits.length, t.hasMore);
}

export function selectedCommits(t: TabState): LogCommit[] {
  return t.commits.filter(c => t.selected.has(idOf(c)));
}
