import { fileIcon, folderIcon, statusBadge } from '../shared/fileIcon';
import { clear, cmdKey, h, icon, iconButton, isDark, kb, linkButton, setupEmptyState, splitter, vscode } from '../shared/dom';
import { MenuItem, showDropdown, showMenu } from '../shared/menu';
import { VirtualList } from '../shared/list';
import { buildPathTree, Tree, TreeNode } from '../shared/tree';
import { fullDate, plural, prettyDate, shortHash } from '../shared/format';
import { showDatePopup } from './datePopup';
import { DATE_PRESETS } from './dateFilter';
import { Graph, graphColor, GraphRef } from './graph';
import { groupRefs, refChip, renderLabels } from './refs';
import { PathSel, ROOT } from '../shared/pathTree';
import { commitMenuState, commitMenuWhy, fileMenuState, refMenuWhy } from './menuState';
import type { LogCommit, LogLoadPart, LogRepoInfo, LogTab } from '../../src/protocol';
import type { Change, Commit, CommitDetails, LogFilter, Ref } from '../../src/git/types';

const api = vscode();
const post = (m: unknown) => api.postMessage(m);
const ROW = 24;
const COL = 16; // graph column pitch
const R = 4; // node radius

interface UserFilter {
  /** Roots of the repositories to show; empty = all. */
  repos: string[];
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
}

interface TabState {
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
  /** Loading more commits failed: the list goes on, and the row at its end says so. */
  moreError?: string;
  /** The commits are loaded anew (not: more of them). */
  reloading?: boolean;
  /** The rows belong to another filter than the one that is being loaded. */
  stale?: boolean;
  /** The commit the log is on its way to; `label` is what the user asked for, `missing` that the log lacks it. */
  pendingReveal?: { repo: string; hash: string; tries: number; label?: string; missing?: boolean };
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
  /** The filters of the tabs, by tab id: they outlive a reload of the window, like the tabs themselves. */
  filters?: Record<string, UserFilter>;
  /** Id of the tab that was shown last. */
  activeTab?: string;
}

const ui: Persisted = {
  showBranches: true,
  showDetails: true,
  cols: { author: true, date: true, hash: false },
  compactRefs: true,
  tagNames: false,
  colW: {},
  ...(api.getState() ?? {}),
};
const saveUi = () => api.setState(ui);

let repos: LogRepoInfo[] = [];
let setup: { gitMissing: boolean; hasFolder: boolean; searching?: boolean } = { gitMissing: false, hasFolder: true };
/** The first message with the repositories has arrived. */
let initialized = false;
let tabs: TabState[] = [];
let active: TabState | undefined;
let pageSize = 2000;
const detailsCache = new Map<string, CommitDetails>();
/** Commits whose branches are being asked for, and those for which that failed. */
const containedAsked = new Set<string>();
const containedFailed = new Set<string>();
const rangeCache = new Map<string, Change[]>();

const repoInfo = (root: string) => repos.find(r => r.root === root);

/** Keeps the filters of the tabs that exist. */
function saveFilters(): void {
  ui.filters = Object.fromEntries(tabs.filter(t => isFiltered(t.filter)).map(t => [t.tab.id, t.filter]));
  ui.activeTab = active?.tab.id;
  saveUi();
}

const emptyFilter = (): UserFilter => ({ repos: [], branches: [], users: [], paths: [], text: '', regex: false, matchCase: false });
const isFiltered = (f: UserFilter) =>
  !!(f.repos.length || f.text || f.users.length || f.branches.length || f.after || f.before || f.paths.length);
/** Identifies a commit of a repository. */
const key = (repo: string, hash: string) => `${repo}\n${hash}`;
const idOf = (c: LogCommit) => key(c.repo, c.hash);

/** The repositories a tab shows: all of them in the Log tab unless filtered, the tab's own one otherwise. */
function shownRepos(t: TabState): LogRepoInfo[] {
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
function pathRoots(t: TabState): string[] {
  return shownRepos({ ...t, filter: { ...t.filter, paths: [] } }).map(r => r.root);
}

const shownRoots = (t: TabState) => shownRepos(t).map(r => r.root);
const multiRepo = (t: TabState) => shownRepos(t).length > 1;
const repoColor = (root: string) => repoInfo(root)?.color ?? 'transparent';

// =================================================================== DOM skeleton

const root = document.getElementById('root')!;
const tabsBar = h('div.tabs');
const branchesPane = h('div.log-branches');
const splitL = h('div.split-h');
const mainPane = h('div.log-main');
const splitR = h('div.split-h');
const detailsPane = h('div.log-details');
const toolbar = h('div.toolbar.log-toolbar');
const head = h('div.log-table-head');
const table = new VirtualList(ROW, renderRow, 'log-table');
table.el.setAttribute('role', 'listbox');
table.el.setAttribute('aria-multiselectable', 'true');
table.el.setAttribute('aria-label', 'Commits');
tabsBar.setAttribute('role', 'tablist');
const emptyMsg = h('div.empty.hidden');
/** Runs along the top of the table while its commits are loaded anew. */
const loadingBar = h('div.log-progress', { role: 'progressbar', 'aria-label': 'Loading commits' });
mainPane.append(toolbar, head, loadingBar, emptyMsg, table.el);
root.append(h('div.log-root', tabsBar, h('div.log-body', branchesPane, splitL, mainPane, splitR, detailsPane)));

if (ui.branchesW) {
  branchesPane.style.flexBasis = ui.branchesW + 'px';
}
if (ui.detailsW) {
  detailsPane.style.flexBasis = ui.detailsW + 'px';
}

splitter(splitL, branchesPane, { min: 120, onDone: s => {
  ui.branchesW = s;
  saveUi();
} });

splitter(splitR, detailsPane, { invert: true, min: 180, onDone: s => {
  ui.detailsW = s;
  saveUi();
} });

// details pane
const filesToolbar = h('div.toolbar');
const filesTree = new Tree<FileNode>({
  render: renderFileNode,
  label: 'Changed files',
  onSelectionChange: () => updateFilesToolbar(),
  // a click shows the diff in a preview tab where VS Code's lists open on a click (workbench.list.openMode)
  onPreview: n => {
    if (n.data.kind === 'file') {
      openDiff(n.data, true);
    }
  },
  onActivate: n => {
    if (n.data.kind === 'file') {
      openDiff(n.data, false);
    }
  },
  onContextMenu: (nodes, x, y) => showFileMenu(nodes, x, y),
  onKey: (e, nodes) => {
    const f = fileDatas(nodes);
    if (e.key === 'F4') {
      if (f.length) {
        fileAction('openFile', f);
      }
      return true;
    }

    if (e.key === 'd' && cmdKey(e)) {
      if (f.length) {
        openDiff(f[0], false);
      }
      return true;
    }

    return false;
  },
});

const filesEmpty = h('div.empty');
const info = h('div.info');
const splitV = h('div.split-v');
const filesBox = h('div.files', filesToolbar, filesEmpty, filesTree.el);
detailsPane.append(filesBox, splitV, info);

if (ui.filesH) {
  filesBox.style.flexBasis = Math.max(60, Math.min(ui.filesH, window.innerHeight - 110)) + 'px';
}

splitter(splitV, filesBox, { vertical: true, min: 60, onDone: s => {
  ui.filesH = s;
  saveUi();
} });

// =================================================================== loading

/** The filter for one repository, or undefined when the branch filter names no branch of it. */
function gitFilter(t: TabState, info: LogRepoInfo): LogFilter | undefined {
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
    text: f.text || undefined, regex: f.regex, matchCase: f.matchCase,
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

/** Loads a page of a tab; with `to`, all the commits up to that one in a single request. */
function load(t: TabState, reset: boolean, to?: { repo: string; hash: string }, filterChanged = false): void {
  const shown = shownRepos(t);
  if (!shown.length) {
    return;
  }

  t.req++;
  t.loading = true;
  t.moreError = undefined;
  t.reloading = reset;
  t.stale = reset && (filterChanged || !!t.stale);

  const have = new Map<string, number>();
  for (const c of t.commits) {
    have.set(c.repo, (have.get(c.repo) ?? 0) + 1);
  }

  const parts: LogLoadPart[] = [];
  for (const info of shown) {
    const filter = gitFilter(t, info);
    const n = have.get(info.root) ?? 0;
    if (filter) {
      parts.push({ repo: info.root, filter, skip: reset ? 0 : n, count: reset ? Math.max(pageSize, Math.min(n, 20000)) : pageSize });
    }
  }

  post({ type: 'load', tab: t.tab.id, req: t.req, append: !reset, parts, reveal: to });

  if (t === active) {
    renderEmpty();
    renderLoading();
  }
}

let loadingTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * While the shown tab loads its commits anew, the rows of before stay: a stripe tells that they are being
 * replaced, and they are dimmed when they belong to another filter. Not for a load that is over at once.
 */
function renderLoading(): void {
  const t = active;
  const on = !!t && t.loading && !!t.reloading && t.commits.length > 0;
  if (!on) {
    clearTimeout(loadingTimer);
    loadingTimer = undefined;
    loadingBar.classList.remove('on');
    table.el.classList.remove('stale');
    return;
  }

  if (loadingBar.classList.contains('on')) {
    table.el.classList.toggle('stale', !!t.stale);
    return;
  }

  loadingTimer ??= setTimeout(() => {
    loadingTimer = undefined;
    const now = active;
    if (!now || !now.loading || !now.reloading || !now.commits.length) {
      return;
    }

    loadingBar.classList.add('on');
    table.el.classList.toggle('stale', !!now.stale);
  }, 200);
}

/** Refs of all repositories by commit id. */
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

let refMap = new Map<string, Ref[]>();

function rebuild(t: TabState): void {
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

  // the graph works on commit ids, so the histories of several repositories lie side by side in it
  const input = t.linear
    ? ids.map((id, i) => ({ hash: id, parents: i + 1 < ids.length ? [ids[i + 1]] : [] }))
    : t.commits.map((c, i) => ({ hash: ids[i], parents: c.parents.map(p => key(c.repo, p)) }));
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

const parentRowOf = (t: TabState, c: LogCommit) => c.parents.map(p => t.rowOf.get(key(c.repo, p))).find(x => x !== undefined);

function childRowOf(t: TabState, row: number, limit = Infinity): number | undefined {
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
function relatedRows(t: TabState, row: number, parents: boolean): number[] {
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

/** Go to Parent / Child Commit: with several of them (a merge, a commit branches start from) it is asked which. */
function goToRelated(t: TabState, row: number, parents: boolean): void {
  const rows = relatedRows(t, row, parents);
  if (rows.length <= 1) {
    if (rows.length) {
      selectRow(t, rows[0]);
    }
    return;
  }

  const at = document.getElementById(`commit-row-${row}`)?.getBoundingClientRect() ?? table.el.getBoundingClientRect();
  const short = (text: string) => (text.length > 40 ? text.slice(0, 40) + '…' : text);
  showMenu(rows.map(r => {
    const c = t.commits[r];
    return { label: `${c.hash.slice(0, 8)} "${short(c.subject)}" by ${c.author}`, run: () => selectRow(t, r) };
  }), at.left + 40, at.bottom);
}

// =================================================================== tabs

function makeTab(tab: LogTab): TabState {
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
  };
}

/** What a comparison of two branches shows, from its range "base..branch". */
function comparisonText(filter: LogFilter): string {
  const [base, branch] = (filter.range ?? '').split('..');
  return `Commits of ${branch} that are not in ${base}`;
}

function renderTabs(): void {
  clear(tabsBar);
  tabsBar.classList.toggle('hidden', tabs.length <= 1);

  for (const t of tabs) {
    // one tab stop for the bar: the arrow keys go from tab to tab
    const el = h(
      'div.tab',
      {
        role: 'tab',
        'aria-selected': String(t === active),
        tabindex: t === active ? 0 : -1,
        className: t === active ? 'active' : '',
        title: t.tab.swap ? comparisonText(t.tab.filter) : t.tab.tooltip ?? t.tab.title,
        onclick: () => activate(t),
      },
      icon(t.tab.kind === 'history' ? 'history' : t.tab.kind === 'compare' ? 'git-compare' : 'git-commit'),
      h('span', t.tab.title),
    );

    if (t.tab.closable) {
      const close = iconButton('close', 'Close Tab', e => {
        e.stopPropagation();
        closeTab(t);
      });
      close.tabIndex = -1; // Delete closes the tab
      el.append(close);

      el.addEventListener('auxclick', e => {
        if (e.button === 1) {
          closeTab(t);
        }
      });
    }

    el.addEventListener('keydown', e => {
      const i = tabs.indexOf(t);
      const to = e.key === 'ArrowRight' ? tabs[i + 1]
        : e.key === 'ArrowLeft' ? tabs[i - 1]
        : e.key === 'Home' ? tabs[0]
        : e.key === 'End' ? tabs[tabs.length - 1]
        : undefined;
      if (to) {
        activate(to);
      } else if (e.key === 'Enter' || e.key === ' ') {
        activate(t);
      } else if (e.key === 'Delete' && t.tab.closable) {
        closeTab(t);
      } else {
        return;
      }

      e.preventDefault();
      (tabsBar.querySelector('.tab.active') as HTMLElement | null)?.focus();
    });

    tabsBar.append(el);
  }
}

function closeTab(t: TabState): void {
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  post({ type: 'closeTab', id: t.tab.id });
  saveFilters();

  if (active === t) {
    activate(tabs[Math.max(0, i - 1)]);
  } else {
    renderTabs();
  }
}

function activate(t: TabState | undefined): void {
  if (active) {
    active.scrollTop = table.el.scrollTop;
  }

  active = t;
  if (initialized && ui.activeTab !== t?.tab.id) {
    ui.activeTab = t?.tab.id;
    saveUi();
  }

  renderTabs();
  if (!t) {
    return;
  }

  const isMain = t.tab.kind === 'log';
  branchesPane.classList.toggle('hidden', !isMain || !ui.showBranches);
  splitL.classList.toggle('hidden', !isMain || !ui.showBranches);
  detailsPane.classList.toggle('hidden', !ui.showDetails);
  splitR.classList.toggle('hidden', !ui.showDetails);

  renderToolbar();
  renderHead();
  renderBranches();
  renderLoading();
  table.setCount(rowCount(t));
  table.el.scrollTop = t.scrollTop;
  renderEmpty();
  renderDetails();
}

// =================================================================== toolbar & filters

function setFilter(patch: Partial<UserFilter>): void {
  if (!active) {
    return;
  }

  Object.assign(active.filter, patch);
  saveFilters();
  active.selected.clear();
  renderToolbar();

  if ('repos' in patch || 'paths' in patch) {
    renderBranches(); // the panel lists the shown repositories
  }

  load(active, true, undefined, true);
}

/** `menu` gives the entries of the dropdown, or shows a dropdown of its own below `anchor`. */
function filterButton(
  label: string,
  value: string | undefined,
  menu: (anchor: HTMLElement) => MenuItem[] | void,
  onClear: () => void,
): HTMLElement {
  // two buttons, so that the keyboard reaches both the dropdown and the ✕
  const open = h(
    'button',
    { type: 'button', title: `Filter by ${label}`, 'aria-haspopup': 'menu' },
    h('span', value ? `${label}:` : label),
  );
  const el = h('span.filter', open);
  if (value) {
    open.append(h('span.value', value));
    el.append(h(
      'button.clear',
      { type: 'button', title: `Clear ${label} filter`, 'aria-label': `Clear ${label} filter`, onclick: () => onClear() },
      icon('close'),
    ));
  } else {
    open.append(icon('chevron-down'));
  }

  const show = () => {
    const items = menu(el);
    if (items) {
      showDropdown(el, items);
    }
  };

  open.addEventListener('click', show);
  open.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      show();
    }
  });

  return el;
}

/** The list with the value added, or removed when it is in the list. */
const toggled = <T>(list: T[], v: T): T[] => (list.includes(v) ? list.filter(x => x !== v) : [...list, v]);

const joinValues = (v: string[]) => {
  const s = v.join('|');
  return s.length > 20 ? s.slice(0, 19) + '…' : s;
};

function pick(t: TabState, pickKey: string, extra: Record<string, unknown> = {}): void {
  const roots = shownRoots(t);
  post({ type: 'pick', key: pickKey, tab: t.tab.id, repo: roots[0], repos: roots, ...extra });
}

function branchFilterMenu(t: TabState): MenuItem[] {
  const shown = shownRepos(t);
  if (!shown.length) {
    return [];
  }

  const item = (name: string): MenuItem => ({
    label: name,
    checked: () => t.filter.branches.includes(name),
    toggle: () => setFilter({ branches: toggled(t.filter.branches, name) }),
  });

  // branches of the shown repositories, one entry per name
  const names = (test: (r: Ref, info: LogRepoInfo) => boolean) => [
    ...new Set(shown.flatMap(info => info.refs.filter(r => test(r, info)).map(r => r.name))),
  ];
  const remotes = [...new Set(shown.flatMap(info => info.remotes))].map(remote => ({
    label: `${remote}/…`, submenu: names(r => r.type === 'remote' && r.remote === remote).map(item),
  }));
  const locals = names(r => r.type === 'local');
  const listed = new Set(['HEAD', ...locals, ...remotes.flatMap(r => r.submenu.map(i => i.label))]);

  return [
    { label: 'Select…', run: () => pick(t, 'branches', { current: t.filter.branches }) },
    item('HEAD'),
    ...names((r, info) => r.type !== 'tag' && info.favorites.includes(r.name)).map(item),
    // what the filter has besides the branches below: tags, hashes, ranges
    ...t.filter.branches.filter(b => !listed.has(b)).map(item),
    { separator: true },
    { label: 'Local', submenu: locals.map(item) },
    ...remotes,
  ];
}

function renderToolbar(): void {
  // The toolbar is built anew whenever the repositories change (a file is saved, a fetch ends, …): what is
  // being typed into the text filter, with the caret and the focus, stays.
  const before = document.getElementById('text-filter') as HTMLInputElement | null;
  const hadFocus = !!before && document.activeElement === before;
  const caret = before ? { start: before.selectionStart, end: before.selectionEnd } : undefined;

  clear(toolbar);
  const t = active;
  if (!t) {
    return;
  }

  const f = t.filter;
  const isMain = t.tab.kind === 'log';

  if (isMain && !ui.showBranches) {
    toolbar.append(iconButton('git-branch', 'Show Git Branches', () => {
      ui.showBranches = true;
      saveUi();
      activate(t);
    }));
  }

  // text filter
  const input = h('input', {
    type: 'text',
    placeholder: 'Text or hash',
    value: f.text,
    title: `Filter by Commit Message or Hash (${kb('Ctrl+L')})`,
    'aria-label': 'Filter by commit message or hash',
  }) as HTMLInputElement;
  input.id = 'text-filter';
  input.dataset.applied = f.text;
  input.dataset.tab = t.tab.id;

  const sameTab = before?.dataset.tab === t.tab.id;
  if (before && sameTab && before.value !== before.dataset.applied && f.text === before.dataset.applied) {
    input.value = before.value;
  }

  if (hadFocus && sameTab) {
    queueMicrotask(() => {
      if (!input.isConnected) {
        return;
      }

      input.focus();
      try {
        input.setSelectionRange(caret!.start, caret!.end);
      } catch { /* not a text selection */ }
    });
  }

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      setFilter({ text: input.value.trim() });
    }

    if (e.key === 'Escape') {
      if (input.value) {
        input.value = '';
        setFilter({ text: '' });
      }
      table.el.focus();
    }

    e.stopPropagation();
  });

  const opt = (name: string, title: string, on: boolean, toggle: () => void) => iconButton(name, title, toggle, on ? 'toggled' : '');
  toolbar.append(h('span.search-box', icon('search'), input, h('span.opts',
    opt('regex', 'Regex', f.regex, () => setFilter({ regex: !f.regex, text: input.value.trim() })),
    opt('case-sensitive', 'Match Case', f.matchCase, () => setFilter({ matchCase: !f.matchCase, text: input.value.trim() })))));

  if (repos.length > 1 && isMain) {
    // no value = all repositories
    const picked = repos.filter(r => f.repos.includes(r.root));
    toolbar.append(filterButton('Repository', picked.length ? joinValues(picked.map(r => r.name)) : undefined, () => repos.map(r => ({
      label: r.name, checked: () => f.repos.includes(r.root),
      // ticking every repository keeps them ticked: the filter is cleared with its ✕ only
      toggle: () => setFilter({ repos: repos.filter(x => (x.root === r.root) !== f.repos.includes(x.root)).map(x => x.root) }),
    })), () => setFilter({ repos: [] })));
  }

  if (!t.tab.filter.range) {
    toolbar.append(filterButton(
      'Branch',
      f.branches.length ? joinValues(f.branches) : undefined,
      () => branchFilterMenu(t),
      () => setFilter({ branches: [] }),
    ));
  }

  const swap = t.tab.swap;
  if (swap) {
    toolbar.append(iconButton(
      'arrow-swap',
      `Swap Branches (show the ${comparisonText(swap.filter).replace('C', 'c')})`,
      () => post({ type: 'swapTab', id: t.tab.id }),
    ));
  }

  if (t.tab.kind !== 'history') {
    toolbar.append(
      filterButton('User', f.users.length ? joinValues(f.users) : undefined, () => [
        { label: 'Select…', run: () => pick(t, 'users', { current: f.users }) },
        ...['me', ...f.users.filter(u => u !== 'me')].map(u => ({
          label: u,
          checked: () => f.users.includes(u),
          toggle: () => setFilter({ users: toggled(f.users, u) }),
        })),
      ], () => setFilter({ users: [] })),
      filterButton(
        'Date',
        f.dateLabel,
        anchor => showDatePopup(anchor, f, setFilter),
        () => setFilter({ after: undefined, before: undefined, dateLabel: undefined, datePreset: undefined }),
      ),
      filterButton(
        'Paths',
        f.paths.length
          ? joinValues(f.paths.flatMap(s => s.paths.map(p => (p === ROOT ? repoInfo(s.repo)?.name : p.split('/').pop()) || p)))
          : undefined,
        () => [
          // every repository the log could show: a path filter narrows the log to the repositories of its paths
          { label: 'Select in Tree…', run: () => {
            const roots = pathRoots(t);
            post({ type: 'pick', key: 'paths', tab: t.tab.id, repo: roots[0], repos: roots, current: f.paths });
          } },
        ],
        () => setFilter({ paths: [] }),
      ),
    );
  }

  toolbar.append(h('span.spacer'),
    iconButton('refresh', 'Refresh', () => {
      for (const repo of shownRoots(t)) {
        post({ type: 'action', id: 'refresh', repo });
      }
      load(t, true);
    }),
    cherryPickButton,
    iconButton('eye', 'View Options', e => showDropdown(e.currentTarget as HTMLElement, [
      { label: 'Show', enabled: false },
      { label: 'Compact References View', checked: ui.compactRefs, run: () => {
        ui.compactRefs = !ui.compactRefs;
        saveUi();
        table.invalidate();
      } },
      { label: 'Tag Names', checked: ui.tagNames, run: () => {
        ui.tagNames = !ui.tagNames;
        saveUi();
        table.invalidate();
      } },
      { label: 'Show Details', checked: ui.showDetails, run: () => {
        ui.showDetails = !ui.showDetails;
        saveUi();
        activate(t);
      } },
      { separator: true },
      { label: 'Columns', enabled: false },
      ...(['author', 'date', 'hash'] as const).map(c => ({
        label: c[0].toUpperCase() + c.slice(1), checked: ui.cols[c], run: () => {
          ui.cols[c] = !ui.cols[c];
          saveUi();
          renderHead();
          table.invalidate();
        },
      })),
    ])),
    iconButton('search', `Go to Hash/Branch/Tag (${kb('Ctrl+F')})`, () => pick(t, 'goto')),
  );

  updateCherryPickButton();
}

const cherryPickButton = iconButton('debug-step-into', 'Cherry-Pick', () => commitAction('cherryPick'));

/** Commits of one repository can be cherry-picked, unless an operation that has to be finished first is going on. */
function updateCherryPickButton(): void {
  const commits = active ? selectedCommits(active) : [];
  const info = commits.length ? repoInfo(commits[0].repo) : undefined;
  cherryPickButton.disabled = !info || commits.some(c => c.repo !== info.root)
    || !commitMenuState(info, { commits, allInHead: false, rewritable: false }).cherryPick;
}

type SizedCol = 'author' | 'date';
/** Widest a column gets from its content alone. */
const MAX_AUTO_COL = 300;
const MIN_COL = 40;
/** Rows whose content the widths are taken from. */
const WIDTH_SAMPLE = 1000;

let measureCtx: CanvasRenderingContext2D | null | undefined;

function textWidth(text: string, bold: boolean): number {
  if (measureCtx === undefined) {
    measureCtx = document.createElement('canvas').getContext('2d');
  }
  if (!measureCtx) {
    return text.length * 7;
  }

  const cs = getComputedStyle(document.body);
  measureCtx.font = `${bold ? 600 : cs.fontWeight || 400} ${cs.fontSize} ${cs.fontFamily}`;
  return measureCtx.measureText(text).width;
}

/**
 * Author and Date are as wide as their content, unless the user has dragged them to a width; the subject
 * gets all the rest.
 */
function applyColumnWidths(): void {
  const t = active;
  const rows = t ? t.commits.slice(0, WIDTH_SAMPLE) : [];

  const widest = (header: string, texts: Map<string, boolean>) => {
    let w = textWidth(header, false);
    for (const [text, bold] of texts) {
      w = Math.max(w, textWidth(text, bold));
    }
    return Math.min(MAX_AUTO_COL, Math.ceil(w) + 18); // the padding of the cell
  };

  const authors = new Map<string, boolean>();
  const dates = new Map<string, boolean>();
  for (const c of rows) {
    const text = c.author + (c.committer !== c.author ? '*' : '');
    const mine = !!repoInfo(c.repo)?.userEmail && c.email === repoInfo(c.repo)!.userEmail;
    authors.set(text, mine || !!authors.get(text));
    dates.set(prettyDate(c.authorDate), false);
  }

  mainPane.style.setProperty('--author-w', `${ui.colW.author ?? widest('Author', authors)}px`);
  mainPane.style.setProperty('--date-w', `${ui.colW.date ?? widest('Date', dates)}px`);
}

/**
 * The handle on the left edge of a column. Dragging moves that edge: the column to its right changes its
 * width, and so does the one to its left, unless that is the subject, which takes what is left anyway.
 * A double click returns to the width of the content.
 */
function columnHandle(cell: HTMLElement, col: SizedCol, left: { cell: HTMLElement; col: SizedCol } | undefined): HTMLElement {
  const handle = h('span.col-resize');

  handle.addEventListener('mousedown', e => {
    if (e.button !== 0) {
      return;
    }

    e.preventDefault();
    const startX = e.clientX;
    const w0 = cell.getBoundingClientRect().width;
    const l0 = left ? left.cell.getBoundingClientRect().width : 0;
    // the subject keeps its minimum width
    const room = left ? l0 - MIN_COL : Math.max(0, (head.querySelector('.c-subject') as HTMLElement).getBoundingClientRect().width - 120);
    document.body.classList.add('dragging');

    const move = (ev: MouseEvent) => {
      const d = Math.max(-room, Math.min(w0 - MIN_COL, ev.clientX - startX));
      ui.colW[col] = Math.round(w0 - d);
      if (left) {
        ui.colW[left.col] = Math.round(l0 + d);
      }
      applyColumnWidths();
    };

    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('dragging');
      saveUi();
    };

    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  handle.addEventListener('dblclick', () => {
    delete ui.colW[col];
    if (left) {
      delete ui.colW[left.col];
    }
    saveUi();
    applyColumnWidths();
  });

  return handle;
}

function renderHead(): void {
  clear(head);
  head.append(h('span.c-subject', 'Subject'));

  let left: { cell: HTMLElement; col: SizedCol } | undefined;
  for (const col of ['author', 'date'] as const) {
    if (!ui.cols[col]) {
      continue;
    }

    const cell = h(`span.c-${col}`, col === 'author' ? 'Author' : 'Date');
    cell.prepend(columnHandle(cell, col, left));
    head.append(cell);
    left = { cell, col };
  }

  if (ui.cols.hash) {
    head.append(h('span.c-hash', 'Hash'));
  }

  applyColumnWidths();
}

function renderEmpty(): void {
  const t = active;

  if (!repos.length && initialized) {
    emptyMsg.classList.remove('hidden');
    table.el.classList.add('hidden');
    clear(emptyMsg);
    emptyMsg.append(setupEmptyState(setup, 'To see the history', id => post({ type: 'setup', id })));
    return;
  }

  if (!t) {
    emptyMsg.classList.remove('hidden');
    emptyMsg.textContent = repos.length ? '' : 'No Git repository found in the workspace.';
    table.el.classList.add('hidden');
    return;
  }

  const empty = t.commits.length === 0;
  emptyMsg.classList.toggle('hidden', !empty);
  table.el.classList.toggle('hidden', empty);
  if (!empty) {
    return;
  }

  clear(emptyMsg);
  if (t.loading) {
    emptyMsg.append(icon('loading', 'spin'), ' Loading…');
  } else if (t.error) {
    // e.g. a branch of the filter that does not exist (any more): the way out is next to what git says
    emptyMsg.append(t.error);
    if (isFiltered(t.filter)) {
      emptyMsg.append(' ', linkButton('Reset filters', resetFilters));
    }
  } else {
    if (isFiltered(t.filter)) {
      emptyMsg.append('No commits matching filters. ', linkButton('Reset filters', resetFilters));
    } else {
      emptyMsg.append(t.tab.kind === 'log' ? 'No changes committed'
        : t.tab.swap ? `No ${comparisonText(t.tab.filter).replace('C', 'c')}`
        : 'No commits');
    }
  }
}

function resetFilters(): void {
  if (!active) {
    return;
  }

  active.filter = emptyFilter();
  saveFilters();
  renderToolbar();
  load(active, true, undefined, true);
}

// =================================================================== table

function rowCount(t: TabState): number {
  return t.commits.length + (t.hasMore ? 1 : 0);
}

function graphSvg(t: TabState, row: number, isHeadCommit: boolean): { html: string; width: number } {
  const g = t.graph!;
  const pr = g.row(row);
  const dark = isDark();
  const width = Math.ceil(g.columns(row) * COL) + 2;
  const cy = ROW / 2;

  const x = (p: number) => p * COL + COL / 2;
  const col = (id: number) => graphColor(id, dark) ?? 'currentColor';

  let s = `<svg class="graph" width="${width}" height="${ROW}" viewBox="0 0 ${width} ${ROW}">`;
  for (const e of pr.edges) {
    const c = col(e.colorId);
    const x1 = x(e.from);
    const dash = t.linear ? ' stroke-dasharray="3 3"' : '';

    if (e.terminal) {
      const gap = R / 2 + 1;
      const y2 = e.dir === 'down' ? ROW - gap : gap;
      const len = 0.3 * ROW;

      // wings: unit vector from the tip back to the start, rotated by ±33.2°
      const uy = e.dir === 'down' ? -1 : 1;
      const cos = Math.sqrt(0.7), sin = Math.sqrt(0.3);
      const wx = sin * len, wy = uy * cos * len;

      s += `<g class="graph-arrow" data-target="${e.targetRow}" stroke="${c}" stroke-width="1.5" stroke-linecap="round" fill="none">` +
        `<rect x="${x1 - 6}" y="0" width="12" height="${ROW}" fill="transparent" stroke="none"/>` +
        `<path d="M${x1} ${cy}L${x1} ${y2}M${x1} ${y2}l${wx.toFixed(1)} ${wy.toFixed(1)}M${x1} ${y2}l${(-wx).toFixed(1)} ${wy.toFixed(1)}"/></g>`;
    } else if (e.from === e.to) {
      s += `<path d="M${x1} ${cy}V${e.dir === 'down' ? ROW : 0}" stroke="${c}" stroke-width="1.5" stroke-linecap="round"${dash}/>`;
    } else {
      s += `<path d="M${x1} ${cy}L${x(e.to)} ${e.dir === 'down' ? cy + ROW : cy - ROW}" stroke="${c}" stroke-width="1.5" stroke-linecap="round"${dash}/>`;
    }
  }

  const nx = x(pr.nodePos);
  const nc = col(pr.nodeColorId);
  if (isHeadCommit) {
    s += `<circle cx="${nx}" cy="${cy}" r="${R + 2}" fill="${nc}"/><circle cx="${nx}" cy="${cy}" r="${R}" fill="var(--label-bg, var(--vscode-panel-background, var(--vscode-editor-background)))"/><circle cx="${nx}" cy="${cy}" r="${R - 2}" fill="${nc}"/>`;
  } else {
    s += `<circle cx="${nx}" cy="${cy}" r="${R}" fill="${nc}"/>`;
  }

  return { html: s + '</svg>', width };
}

function renderRow(i: number): HTMLElement {
  const t = active!;
  if (i >= t.commits.length) {
    if (t.moreError) {
      // the history does not end here: it could not be read on
      const retry = h('a.link', { onclick: () => {
        if (!t.loading) {
          load(t, false);
        }
      } }, 'Retry');

      return h(
        'div.loading-row.error',
        { title: t.moreError },
        icon('error'),
        h('span.ellipsis', `Error loading commits: ${t.moreError.split('\n')[0]}`),
        retry,
      );
    }

    return h('div.loading-row', icon('loading', 'spin'), 'Loading more commits…');
  }

  const c = t.commits[i];
  const id = idOf(c);
  const info = repoInfo(c.repo);
  const isHead = info?.head.hash === c.hash;
  const refs = refMap.get(id) ?? [];

  const row = h('div.commit-row', {
    id: `commit-row-${i}`,
    role: 'option',
    'aria-selected': String(t.selected.has(id)),
    className: [
      t.selected.has(id) ? 'selected' : '',
      c.parents.length > 1 ? 'merge' : '',
      t.inHead.has(id) && highlightCurrent(t, info) ? 'current-branch' : '',
    ].join(' '),
  });

  const subject = h('span.c-subject');
  // several repositories in one list: a stripe in the colour of the repository
  if (info && multiRepo(t)) {
    subject.append(h('span.repo-mark', { title: info.name, style: `background:${repoColor(c.repo)}` }));
  }

  if (t.graph) {
    const g = graphSvg(t, i, isHead && !t.linear);
    const holder = h('span', { style: `flex:none;width:${g.width}px;height:${ROW}px;display:inline-flex` });
    holder.innerHTML = g.html;
    subject.append(holder);
  }

  subject.append(h('span.subject', { title: c.subject }, c.subject));
  const labels = renderLabels(groupRefs(refs, isHead, info?.head.branch, ui.compactRefs, ui.tagNames));
  if (labels) {
    subject.append(labels);
  }
  row.append(subject);

  const mine = !!info?.userEmail && c.email === info.userEmail;
  if (ui.cols.author) {
    row.append(h(
      'span.c-author',
      { title: `${c.author} <${c.email}>`, style: mine ? 'font-weight:600' : '' },
      c.author + (c.committer !== c.author ? '*' : ''),
    ));
  }
  if (ui.cols.date) {
    row.append(h('span.c-date', { title: new Date(c.authorDate * 1000).toLocaleString() }, prettyDate(c.authorDate)));
  }
  if (ui.cols.hash) {
    row.append(h('span.c-hash', shortHash(c.hash)));
  }

  row.addEventListener('mousedown', e => {
    const arrow = (e.target as Element).closest?.('.graph-arrow') as HTMLElement | null;
    if (arrow && e.button === 0) {
      const target = Number(arrow.dataset.target);
      if (target >= 0) {
        selectRow(t, target, undefined, true);
      } else if (t.hasMore && !t.loading && !t.moreError) {
        load(t, false);
      }

      e.preventDefault();
      return;
    }

    if (e.button === 2 && t.selected.has(id)) {
      return;
    }

    selectRow(t, i, e);
  });

  row.addEventListener('dblclick', e => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || (e.target as Element).closest?.('.graph-arrow')) {
      return;
    }
    openCommit(t, c);
  });

  row.addEventListener('contextmenu', e => {
    e.preventDefault();
    showMenu(commitMenu(t), e.clientX, e.clientY);
  });

  return row;
}

/**
 * Double click or Enter on a commit. In a file history they show what the commit did to the file; elsewhere
 * they do nothing: the files of the commit are in the details pane (Ctrl+D shows their diff).
 */
function openCommit(t: TabState, c: LogCommit): void {
  if (t.tab.kind === 'history') {
    post({ type: 'action', id: 'openCommit', repo: c.repo, commits: [c], tab: t.tab.id });
  }
}

function highlightCurrent(t: TabState, info: LogRepoInfo | undefined): boolean {
  const cur = info?.head.branch;
  const b = t.filter.branches;
  return b.length > 0 && !b.includes('HEAD') && !(cur && b.includes(cur));
}

function selectRow(t: TabState, i: number, e?: MouseEvent | KeyboardEvent, center = false): void {
  i = Math.max(0, Math.min(t.commits.length - 1, i));
  const c = t.commits[i];
  if (!c) {
    return;
  }

  const id = idOf(c);

  if (e?.shiftKey && t.anchor !== undefined && t.rowOf.has(t.anchor)) {
    const a = t.rowOf.get(t.anchor)!;
    if (!(e.ctrlKey || e.metaKey)) {
      t.selected.clear();
    }

    for (let k = Math.min(a, i); k <= Math.max(a, i); k++) {
      t.selected.add(idOf(t.commits[k]));
    }
  } else if (e && (e.ctrlKey || e.metaKey) && e instanceof MouseEvent) {
    if (t.selected.has(id)) {
      t.selected.delete(id);
    } else {
      t.selected.add(id);
    }

    t.anchor = id;
  } else {
    t.selected.clear();
    t.selected.add(id);
    t.anchor = id;
  }

  t.focus = id;
  table.scrollToIndex(i, center);
  syncSelection(t);
  scheduleDetails();
}

function syncSelection(t: TabState): void {
  table.eachRow((i, el) => {
    const on = i < t.commits.length && t.selected.has(idOf(t.commits[i]));
    el.classList.toggle('selected', on);
    el.setAttribute('aria-selected', String(on));
  });

  // the rows are never focused themselves: this tells assistive technology which one is current
  const row = t.focus === undefined ? undefined : t.rowOf.get(t.focus);
  if (row !== undefined) {
    table.el.setAttribute('aria-activedescendant', `commit-row-${row}`);
  } else {
    table.el.removeAttribute('aria-activedescendant');
  }
}

function selectedCommits(t: TabState): LogCommit[] {
  return t.commits.filter(c => t.selected.has(idOf(c)));
}

table.onRangeChange = (_first, last) => {
  const t = active;
  if (t && t.hasMore && !t.loading && !t.moreError && last >= t.commits.length - 50) {
    load(t, false);
  }
};

table.el.addEventListener('keydown', e => {
  const t = active;
  if (!t || !t.commits.length) {
    return;
  }

  const cur = t.focus !== undefined ? t.rowOf.get(t.focus) ?? -1 : -1;
  const go = (i: number) => {
    selectRow(t, i, e);
    e.preventDefault();
  };

  switch (e.key) {
    case 'ArrowDown':
      go(cur + 1);
      break;
    case 'ArrowUp':
      go(cur < 0 ? 0 : cur - 1);
      break;
    case 'PageDown':
      go(cur + table.pageSize());
      break;
    case 'PageUp':
      go(cur - table.pageSize());
      break;
    case 'Home':
      go(0);
      break;
    case 'End':
      go(t.commits.length - 1);
      break;
    case 'ArrowRight': { // go to parent
      if (t.commits[cur] && relatedRows(t, cur, true).length) {
        goToRelated(t, cur, true);
        e.preventDefault();
      }
      break;
    }
    case 'ArrowLeft': { // go to child
      goToRelated(t, cur, false);
      e.preventDefault();
      break;
    }
    case 'Enter':
      if (t.commits[cur]) {
        openCommit(t, t.commits[cur]);
        e.preventDefault();
      }
      break;
    case 'd': // Show Diff of the selected file of the details pane, or of the first one
      if (cmdKey(e)) {
        const f = fileDatas(filesTree.selectedNodes())[0] ?? fileDatas(filesTree.allLeaves())[0];
        if (f) {
          openDiff(f, false);
        }

        e.preventDefault();
      }
      break;
    case 'a':
      if (e.ctrlKey || e.metaKey) {
        for (const c of t.commits) {
          t.selected.add(idOf(c));
        }

        syncSelection(t);
        scheduleDetails();
        e.preventDefault();
      }
      break;
    case 'c':
      if (e.ctrlKey || e.metaKey) {
        commitAction('copyRevision');
        e.preventDefault();
      }
      break;
    case 'F2': { // Edit Commit Message…, by the rule of its menu entry
      const commits = selectedCommits(t);
      // a commit whose message cannot be edited: the extension checks again and tells why
      if (commits.length === 1) {
        commitAction('reword');
      }

      e.preventDefault();
      break;
    }
    case 'F10':
      if (e.shiftKey) {
        const r = table.el.getBoundingClientRect();
        showMenu(commitMenu(t), r.left + 80, r.top + 40);
        e.preventDefault();
      }
      break;
  }
});

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
    (document.getElementById('text-filter') as HTMLInputElement | null)?.focus();
    e.preventDefault();
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && active) {
    pick(active, 'goto');
    e.preventDefault();
  }
});

// =================================================================== commit context menu

function commitAction(id: string, extra: Record<string, unknown> = {}): void {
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
function refMenu(repo: LogRepoInfo, ref: Ref): MenuItem[] {
  const cur = repo.head.branch;
  const curQ = cur ? q(cur) : 'HEAD';
  const isCurrent = ref.type === 'local' && ref.name === cur;

  const act = (id: string, extra: Record<string, unknown> = {}) => () =>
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

function commitMenu(t: TabState): MenuItem[] {
  const commits = selectedCommits(t);
  const info = commits.length ? repoInfo(commits[0].repo) : undefined;
  if (!info) {
    return [];
  }

  const a = (id: string, extra?: Record<string, unknown>) => () => commitAction(id, extra);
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
      run: () => goToRelated(t, t.rowOf.get(idOf(c)) ?? 0, false),
    },
    {
      label: 'Go to Parent Commit',
      hint: 'Right',
      enabled: single && parentRow !== undefined,
      run: () => goToRelated(t, t.rowOf.get(idOf(c)) ?? 0, true),
    },
  ].filter(Boolean) as MenuItem[];
}

// =================================================================== branches panel

/** Every node knows its repository (root): the panel lists the branches of all shown repositories. */
type BranchNode = { repo: string } & (
  | { kind: 'repo'; label: string }
  | { kind: 'head' }
  | { kind: 'group'; label: string; type: 'local' | 'remote' | 'tags' | 'remoteName' }
  | { kind: 'folder'; label: string }
  | { kind: 'ref'; ref: Ref; label: string });

interface RepoRef { info: LogRepoInfo; ref: Ref; }

let branchSearch = '';
const branchTree = new Tree<BranchNode>({
  render: renderBranchNode,
  onActivate: n => {
    if (n.data.kind === 'ref') {
      setFilter({ branches: [n.data.ref.name] });
    } else if (n.data.kind === 'head') {
      setFilter({ branches: ['HEAD'] });
    }
  },
  onSelectionChange: () => updateBranchToolbar(),
  onContextMenu: (nodes, x, y) => showMenu(branchMenu(nodes), x, y),
  onKey: (e, nodes) => {
    const refs = nodes.map(n => n.data).filter((d): d is Extract<BranchNode, { kind: 'ref' }> => d.kind === 'ref');
    if (e.key === 'Delete' && refs.length === 1) {
      post({ type: 'action', id: 'delete', repo: refs[0].repo, ref: refs[0].ref.fullName });
      return true;
    }

    if (e.key === 'F2' && refs.length === 1 && refs[0].ref.type === 'local') {
      post({ type: 'action', id: 'rename', repo: refs[0].repo, ref: refs[0].ref.fullName });
      return true;
    }

    return false;
  },
  defaultExpanded: n => n.data.kind !== 'group' || n.data.type !== 'tags',
  // what the search found is in sight, also in Tags and in the groups that were collapsed
  forceExpanded: () => !!branchSearch,
});

function selectedRefs(): RepoRef[] {
  const out: RepoRef[] = [];
  for (const n of branchTree.selectedNodes()) {
    const info = repoInfo(n.data.repo);
    if (!info) {
      continue;
    }

    if (n.data.kind === 'ref') {
      out.push({ info, ref: n.data.ref });
    } else if (n.data.kind === 'head' && info.head.branch) {
      const r = info.refs.find(x => x.type === 'local' && x.name === info.head.branch);
      if (r) {
        out.push({ info, ref: r });
      }
    }
  }

  return out;
}

/** The repositories a toolbar button of the panel acts on: those of the selected nodes, else all shown ones. */
function panelRepos(): string[] {
  const sel = [...new Set(branchTree.selectedNodes().map(n => n.data.repo))];
  return sel.length ? sel : active ? shownRoots(active) : [];
}

const filterBySelected = (refs: RepoRef[]): MenuItem =>
  ({ label: 'Update Branch Filter in Log', run: () => setFilter({ branches: [...new Set(refs.map(x => x.ref.name))] }) });

function branchMenu(nodes: TreeNode<BranchNode>[]): MenuItem[] {
  const refs = selectedRefs();

  if (refs.length === 1) {
    const { info, ref: r } = refs[0];

    return [
      ...refMenu(info, r),
      { separator: true },
      r.type !== 'tag'
        ? {
          label: info.favorites.includes(r.name) ? 'Unmark as Favorite' : 'Mark as Favorite',
          icon: 'star-empty',
          run: () => post({ type: 'favorite', repo: info.root, name: r.name }),
        }
        : undefined,
      { label: 'Update Branch Filter in Log', run: () => setFilter({ branches: [r.name] }) },
      { label: 'Navigate Log to Selected Branch Head', run: () => reveal(info.root, r.hash) },
    ].filter(Boolean) as MenuItem[];
  }

  if (refs.length === 2 && refs[0].info === refs[1].info) {
    const [{ info, ref: x }, { ref: y }] = refs;

    return [
      { label: 'Compare Branches', run: () => post({ type: 'action', id: 'compareBranches', repo: info.root, a: x.name, b: y.name }) },
      { label: 'Show Files Diff', run: () => post({ type: 'action', id: 'showFilesDiff', repo: info.root, a: x.name, b: y.name }) },
      { separator: true },
      filterBySelected(refs),
    ];
  }

  if (refs.length > 1) {
    return [filterBySelected(refs)];
  }

  const d = nodes.length === 1 ? nodes[0].data : undefined;
  if (d && (d.kind === 'repo' || (d.kind === 'group' && d.type === 'remote'))) {
    return [
      { label: 'Fetch', enabled: !!repoInfo(d.repo)?.remotes.length, run: () => post({ type: 'action', id: 'fetch', repo: d.repo }) },
      { label: 'Manage Remotes…', run: () => post({ type: 'action', id: 'manageRemotes', repo: d.repo }) },
    ];
  }

  return [];
}

function renderBranchNode(node: TreeNode<BranchNode>, el: HTMLElement): void {
  const d = node.data;
  const info = repoInfo(d.repo);

  if (d.kind === 'repo') {
    el.append(h('span.repo-mark', { style: `background:${repoColor(d.repo)}` }), icon('repo'), h('span.name', d.label));
    el.title = d.repo;
    return;
  }

  if (d.kind === 'head') {
    el.append(icon('target'), h('span.name', 'HEAD (Current Branch)'));
    return;
  }

  if (d.kind === 'group') {
    el.append(h('span.name', d.label));
    return;
  }

  if (d.kind === 'folder') {
    el.append(icon('folder'), h('span.name', d.label));
    return;
  }

  const r = d.ref;
  const isCur = r.type === 'local' && r.name === info?.head.branch;
  const fav = !!info?.favorites.includes(r.name);
  el.append(icon(r.type === 'tag' ? 'tag' : isCur ? 'target' : fav ? 'star-full' : 'git-branch'),
    h('span.name', { className: isCur ? 'branch-current' : '' }, d.label));
  el.title = r.name + (r.upstream ? ` → ${r.upstream}${r.upstreamGone ? ' (no longer exists)' : ''}` : '');

  if (r.type === 'local' && r.upstream) {
    el.append(h('span.upstream', { className: r.upstreamGone ? 'gone' : '' }, r.upstream));
  }

  if (r.type === 'local' && (r.ahead || r.behind)) {
    const track = h('span.track');
    if (r.behind) {
      track.append(h('span.in', `↙${r.behind > 99 ? '99+' : r.behind}`));
    }
    if (r.ahead) {
      track.append(h('span.out', ` ↗${r.ahead > 99 ? '99+' : r.ahead}`));
    }

    el.append(track);
  }
}

function refTree(refs: Ref[], prefix: string, strip: number, info: LogRepoInfo): TreeNode<BranchNode>[] {
  const repo = info.root;
  const items = refs.map(r => ({ path: r.name.slice(strip), ref: r }));
  const nodes = buildPathTree<{ path: string; ref: Ref }, BranchNode>(items, prefix,
    name => ({ repo, kind: 'folder', label: name }),
    it => ({ repo, kind: 'ref', ref: it.ref, label: it.path.split('/').pop()! }),
    it => `${prefix}ref:${it.ref.fullName}`);

  // current branch first, then favorites
  const rank = (n: TreeNode<BranchNode>) => (n.data.kind !== 'ref' ? 2
    : n.data.ref.name === info.head.branch && n.data.ref.type === 'local' ? 0
    : info.favorites.includes(n.data.ref.name) ? 1
    : 3);
  const sortRec = (list: TreeNode<BranchNode>[]) => {
    list.sort((a, b) => rank(a) - rank(b));
    list.forEach(n => n.children && sortRec(n.children));
  };

  sortRec(nodes);
  return nodes;
}

/** HEAD, Local, Remote and Tags of one repository. `pre` keeps the node ids of several repositories apart. */
function repoBranchNodes(info: LogRepoInfo, pre: string): TreeNode<BranchNode>[] {
  const repo = info.root;
  const match = (r: Ref) => !branchSearch || r.name.toLowerCase().includes(branchSearch);
  const locals = info.refs.filter(r => r.type === 'local' && match(r));
  const remotes = info.refs.filter(r => r.type === 'remote' && match(r));
  const tags = info.refs.filter(r => r.type === 'tag' && match(r));

  const roots: TreeNode<BranchNode>[] = [];
  if (!branchSearch) {
    roots.push({ id: `${pre}head`, data: { repo, kind: 'head' } });
  }

  if (!branchSearch || locals.length) {
    roots.push({
      id: `${pre}g:local`,
      data: { repo, kind: 'group', label: 'Local', type: 'local' },
      children: refTree(locals, `${pre}l:`, 0, info),
    });
  }

  // Hidden while the repository has no remote; shown for a remote without (matching) branches, for its menu.
  if (info.remotes.length && (!branchSearch || remotes.length)) {
    roots.push({
      id: `${pre}g:remote`, data: { repo, kind: 'group', label: 'Remote', type: 'remote' },
      children: info.remotes.filter(n => remotes.some(r => r.remote === n)).map(name => ({
        id: `${pre}g:remote:${name}`, data: { repo, kind: 'group' as const, label: name, type: 'remoteName' as const },
        children: refTree(remotes.filter(r => r.remote === name), `${pre}r:${name}:`, name.length + 1, info),
      })),
    });
  }

  if (tags.length) {
    roots.push({
      id: `${pre}g:tags`,
      data: { repo, kind: 'group', label: 'Tags', type: 'tags' },
      children: refTree(tags.slice().reverse(), `${pre}t:`, 0, info),
    });
  }

  return roots;
}

const branchNoMatch = h('div.empty.hidden', { role: 'status' }, 'No branch or tag matches');

function renderBranches(): void {
  const t = active;
  if (!t || t.tab.kind !== 'log') {
    return;
  }

  if (!branchesPane.firstChild) {
    const search = h('input.search', {
      type: 'text',
      placeholder: 'Branch or tag',
      title: 'Search branches and tags (Escape clears)',
      'aria-label': 'Search branches and tags',
    }) as HTMLInputElement;
    search.addEventListener('input', () => {
      branchSearch = search.value.trim().toLowerCase();
      renderBranches();
    });

    search.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape' && search.value) {
        search.value = '';
        branchSearch = '';
        renderBranches();
        e.preventDefault();
      } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        branchTree.el.focus();
        e.preventDefault();
      }
    });

    const one = (fn: (r: RepoRef) => void) => () => {
      const r = selectedRefs()[0];
      if (r) {
        fn(r);
      }
    };
    const act = (id: string) => one(r => post({ type: 'action', id, repo: r.info.root, ref: r.ref.fullName }));

    branchesPane.append(
      h('div.toolbar.branches-toolbar',
        iconButton('chevron-left', 'Hide Git Branches', () => {
          ui.showBranches = false;
          saveUi();
          activate(active);
        }),
        iconButton('add', 'New Branch', () => {
          const r = selectedRefs()[0];
          const repo = r?.info.root ?? panelRepos()[0];
          if (repo) {
            post({ type: 'action', id: 'newBranch', repo, ref: r?.ref.fullName });
          }
        }),
        branchButtons.update = iconButton('arrow-down', 'Pull', act('update')),
        branchButtons.delete = iconButton('trash', 'Delete Branch', act('delete')),
        branchButtons.compare = iconButton('git-compare', 'Compare with Current', act('compare')),
        branchButtons.fetch = iconButton('repo-fetch', 'Fetch', () => {
          for (const repo of panelRepos()) {
            post({ type: 'action', id: 'fetch', repo });
          }
        }),
        branchButtons.favorite = iconButton(
          'star-empty',
          'Mark/Unmark as Favorite',
          one(r => post({ type: 'favorite', repo: r.info.root, name: r.ref.name })),
        ),
        branchButtons.navigate = iconButton('target', 'Navigate Log to Selected Branch Head', one(r => reveal(r.info.root, r.ref.hash))),
        h('span.spacer'),
        iconButton('expand-all', 'Expand All', () => branchTree.expandAll()),
        iconButton('collapse-all', 'Collapse All', () => branchTree.collapseAll()),
      ),
      search, branchNoMatch, branchTree.el);
  }

  const shown = shownRepos(t);
  // one repository: its branches directly; several: a node per repository
  branchTree.setRoots(shown.length === 1 ? repoBranchNodes(shown[0], '') : shown.map(info => ({
    id: `repo:${info.root}`,
    data: { repo: info.root, kind: 'repo' as const, label: info.name },
    children: repoBranchNodes(info, `${info.root}|`),
  })));

  const found = shown.some(info => info.refs.some(r => r.name.toLowerCase().includes(branchSearch)));
  branchNoMatch.classList.toggle('hidden', !branchSearch || found);
  branchTree.el.classList.toggle('hidden', !!branchSearch && !found);
  updateBranchToolbar();
}

const branchButtons: Partial<Record<'update' | 'delete' | 'compare' | 'fetch' | 'favorite' | 'navigate', HTMLButtonElement>> = {};

/** The buttons act on the first selected branch or tag, by the rules of its context menu. */
function updateBranchToolbar(): void {
  const b = branchButtons;
  if (!b.update || !b.delete || !b.compare || !b.fetch || !b.favorite || !b.navigate) {
    return;
  }

  const r = selectedRefs()[0];
  const isCurrent = !!r && r.ref.type === 'local' && r.ref.name === r.info.head.branch;
  b.update.disabled = !r || r.ref.type !== 'local' || !!refMenuWhy(r.info, r.ref).update;
  b.delete.disabled = !r || isCurrent;
  b.compare.disabled = !r || isCurrent;
  b.fetch.disabled = !panelRepos().some(repo => repoInfo(repo)?.remotes.length);
  b.favorite.disabled = !r || r.ref.type === 'tag';
  b.navigate.disabled = !r;
}

// =================================================================== details pane

/**
 * A changed file of the selected commits. `commit` is the newest of them that changed it; when several did,
 * `commits` are all of these (newest first) and `change` is what they did together: the diff goes from
 * before the oldest (`from`) to the newest.
 */
type FileNode = { kind: 'dir'; name: string } | { kind: 'file'; change: Change; commit: LogCommit; from?: string; commits?: LogCommit[] };
type FileData = Extract<FileNode, { kind: 'file' }>;

const SEVERAL = 'Several of the selected commits changed the file: select one commit';
let detailsTimer: number | undefined;

function scheduleDetails(): void {
  clearTimeout(detailsTimer);
  detailsTimer = window.setTimeout(renderDetails, 60);
}

function fileDatas(nodes: TreeNode<FileNode>[]): Extract<FileNode, { kind: 'file' }>[] {
  const out: Extract<FileNode, { kind: 'file' }>[] = [];
  for (const n of nodes) {
    for (const l of filesTree.leaves(n)) {
      if (l.data.kind === 'file' && !out.includes(l.data)) {
        out.push(l.data);
      }
    }
  }

  return out;
}

function renderFileNode(node: TreeNode<FileNode>, el: HTMLElement, expanded: boolean): void {
  const d = node.data;
  if (d.kind === 'dir') {
    el.append(folderIcon(d.name, expanded) ?? '', h('span.name', d.name));
    return;
  }

  const c = d.change;
  el.classList.add(`st-${c.status}`, 'st');
  el.title = c.oldPath ? `${c.path} (moved from ${c.oldPath})` : c.path;
  el.append(fileIcon(c.path), h('span.name', c.path.split('/').pop()!));

  if (d.commits) {
    el.title += `\nChanged by ${d.commits.length} of the selected commits: the diff shows what they did together`;
    el.append(h('span.count', `${d.commits.length} commits`));
  }

  el.append(statusBadge(c.status));
}

function openDiff(d: Extract<FileNode, { kind: 'file' }>, preview: boolean): void {
  if (!active) {
    return;
  }
  post({ type: 'diff', repo: d.commit.repo, change: d.change, from: d.commits ? d.from : d.commit.parents[0], to: d.commit.hash, preview });
}

function fileAction(id: string, datas: Extract<FileNode, { kind: 'file' }>[]): void {
  if (!active || !datas.length) {
    return;
  }
  post({ type: 'action', id, repo: datas[0].commit.repo, commits: [datas[0].commit], changes: actedOn(datas).map(d => d.change) });
}

/** The files of the selection an action acts on: those of one commit. */
const actedOn = (f: Extract<FileNode, { kind: 'file' }>[]) => f.filter(d => d.commit === f[0].commit);

let localRequest: { req: number; show(existing: string[]): void } | undefined;

/** The menu depends on which of the files exist in the working tree, which the extension knows. */
function showFileMenu(nodes: TreeNode<FileNode>[], x: number, y: number): void {
  const f = fileDatas(nodes);
  if (!f.length) {
    return;
  }

  const req = (localRequest?.req ?? 0) + 1;
  localRequest = { req, show: existing => showMenu(fileMenu(f, new Set(existing)), x, y) };
  post({ type: 'localFiles', req, repo: f[0].commit.repo, paths: actedOn(f).map(d => d.change.path) });
}

function fileMenu(f: Extract<FileNode, { kind: 'file' }>[], local: ReadonlySet<string>): MenuItem[] {
  const a = (id: string) => () => fileAction(id, f);
  const can = fileMenuState(f[0].commit, actedOn(f).map(d => d.change), local);
  // what one commit did to a file can be reverted or cherry-picked, not what several did together
  const oneCommit = actedOn(f).some(d => d.commits) ? { enabled: false, reason: SEVERAL } : {};

  return [
    // what shows the file: nothing changes
    { label: 'Show Diff', hint: 'Ctrl+D', icon: 'diff', run: () => openDiff(f[0], false) },
    { label: 'Edit Source', hint: 'F4', enabled: can.editSource, run: a('openFile') },
    { label: 'Open File at Commit', run: a('openRepositoryVersion') },
    { label: 'History Up to Here', icon: 'history', enabled: can.fileHistory, run: a('fileHistory') },
    { label: 'Blame', enabled: can.annotate, run: a('annotate') },
    { separator: true },
    { label: 'Compare with Local', run: a('compareFileWithLocal') },
    { label: 'Compare Before with Local', enabled: can.compareBeforeWithLocal, run: a('compareBeforeWithLocal') },
    { separator: true },
    // what changes the working tree by the files
    { label: 'Cherry-Pick Selected Changes', ...oneCommit, run: a('cherryPickChanges') },
    { label: 'Revert Selected Changes', icon: 'discard', ...oneCommit, run: a('revertChanges') },
    { label: 'Restore from Commit…', run: a('getFromRevision') },
  ];
}

const fileButtons = {
  diff: iconButton('diff', `Show Diff (${kb('Ctrl+D')})`, () => {
    const f = fileDatas(filesTree.selectedNodes())[0];
    if (f) {
      openDiff(f, false);
    }
  }),
  revert: iconButton('discard', 'Revert Selected Changes', () => fileAction('revertChanges', fileDatas(filesTree.selectedNodes()))),
  history: iconButton('history', 'History Up to Here', () => fileAction('fileHistory', fileDatas(filesTree.selectedNodes()))),
  changes: iconButton('diff-multiple', 'Show in Changes View', () => {
    const { repo, files, commits } = shownChanges;
    if (repo && files.length) {
      post({ type: 'action', id: 'showInChanges', repo, commits, files });
    }
  }),
};

/** What the files tree lists: the changes of the selected commits. `repo` is unset when they are of several repositories. */
let shownChanges: { repo?: string; commits: LogCommit[]; files: { change: Change; commit: LogCommit; from?: string }[] } =
  { commits: [], files: [] };

/** The buttons act on the selected files; the tree drops its selection silently when its files change. */
function updateFilesToolbar(): void {
  const f = fileDatas(filesTree.selectedNodes());
  fileButtons.diff.disabled = !f.length;
  fileButtons.revert.disabled = !f.length || actedOn(f).some(d => d.commits);
  fileButtons.revert.title = f.length && fileButtons.revert.disabled ? `Revert Selected Changes (${SEVERAL})` : 'Revert Selected Changes';
  fileButtons.history.disabled = !f.length || !fileMenuState(f[0].commit, actedOn(f).map(d => d.change), new Set()).fileHistory;

  // the Changes view lists the files of one repository
  fileButtons.changes.disabled = !shownChanges.repo || !shownChanges.files.length;
}

function renderDetails(): void {
  const t = active;
  clear(info);
  if (!t) {
    return;
  }

  const commits = selectedCommits(t);
  updateCherryPickButton();

  if (!filesToolbar.firstChild) {
    filesToolbar.append(
      fileButtons.diff, fileButtons.revert, fileButtons.history, fileButtons.changes,
      h('span.spacer'),
      iconButton('expand-all', 'Expand All', () => filesTree.expandAll()),
      iconButton('collapse-all', 'Collapse All', () => filesTree.collapseAll()),
    );
  }

  if (!commits.length) {
    shownChanges = { commits: [], files: [] };
    filesTree.setRoots([]);
    updateFilesToolbar();
    filesEmpty.textContent = 'Select commit to view changes';
    filesEmpty.classList.remove('hidden');
    info.append(h('div.muted', 'No commits selected'));
    return;
  }

  const shown = commits.slice(0, 50);
  requestMissingDetails(shown);
  renderChangedFiles(shown);

  // ---- commit info
  if (commits.length > shown.length) {
    info.append(h('div.muted', `(showing ${shown.length} of ${commits.length} selected commits)`));
  }

  const showRepo = multiRepo(t);
  for (const c of shown) {
    info.append(commitBlock(c, showRepo));
  }
}

/** Asks the extension for the details of the commits that are not in the cache; their branches come along. */
function requestMissingDetails(shown: LogCommit[]): void {
  const missing = new Map<string, string[]>();
  for (const c of shown) {
    if (!detailsCache.has(idOf(c))) {
      missing.set(c.repo, [...(missing.get(c.repo) ?? []), c.hash]);
      containedAsked.add(idOf(c));
    }
  }

  for (const [repo, hashes] of missing) {
    post({ type: 'details', repo, hashes });
  }
}

/**
 * The files tree: the changes of all selected commits. A file that several of them changed is listed once,
 * with what they did to it together.
 */
function renderChangedFiles(shown: LogCommit[]): void {
  const touched = new Map<string, { change: Change; commit: LogCommit }[]>();
  let loaded = true;
  for (const c of shown) { // newest first
    const d = detailsCache.get(idOf(c));
    if (!d) {
      loaded = false;
      continue;
    }

    for (const ch of d.changes) {
      const k = key(c.repo, ch.path);
      const list = touched.get(k);
      if (list) {
        list.push({ change: ch, commit: c });
      } else {
        touched.set(k, [{ change: ch, commit: c }]);
      }
    }
  }

  const combined = [...touched.values()].map((list): FileData => {
    const newest = list[0];
    if (list.length === 1) {
      return { kind: 'file', ...newest };
    }

    const oldest = list[list.length - 1];
    const status: Change['status'] = newest.change.status === 'deleted' ? 'deleted'
      : oldest.change.status === 'added' ? 'added'
      : 'modified';

    return {
      kind: 'file', commit: newest.commit, commits: list.map(x => x.commit), from: oldest.commit.parents[0],
      change: { ...newest.change, status, oldPath: oldest.change.oldPath ?? newest.change.oldPath },
    };
  });

  // commits of several repositories: a folder per repository
  const mixed = shown.some(c => c.repo !== shown[0].repo);
  const items = combined.map(v => ({
    path: mixed ? `${repoInfo(v.commit.repo)?.name ?? v.commit.repo}/${v.change.path}` : v.change.path,
    data: v,
  }));
  const nodes = buildPathTree<(typeof items)[number], FileNode>(items, 'd:',
    name => ({ kind: 'dir', name }),
    it => it.data,
    it => `f:${idOf(it.data.commit)}:${it.path}`);

  shownChanges = {
    repo: mixed ? undefined : shown[0].repo,
    commits: shown,
    files: combined.map(v => ({ change: v.change, commit: v.commit, from: v.commits ? v.from : v.commit.parents[0] })),
  };

  filesTree.setRoots(nodes);
  updateFilesToolbar();
  filesEmpty.classList.toggle('hidden', items.length > 0);
  filesEmpty.textContent = loaded ? 'No changes' : 'Loading…';
}

/** What the details pane says about one commit: message, author, refs and the branches it is in. */
function commitBlock(c: LogCommit, showRepo: boolean): HTMLElement {
  const rinfo = repoInfo(c.repo);
  const d = detailsCache.get(idOf(c));
  const block = h('div.commit-block');
  block.append(h('div.subject', c.subject));

  const body = d ? d.body.slice(d.body.indexOf('\n') + 1).trim() : '';
  if (d && d.body.includes('\n') && body) {
    block.append(h('div.body', body));
  }

  const dt = new Date(c.authorDate * 1000);
  const dateStr = `${dt.toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' })} at ${dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  block.append(h('div.meta', h('span.hash', shortHash(c.hash)), ' ', h('b', c.author), ` <${c.email}> on ${dateStr}`));

  if (c.committer !== c.author) {
    block.append(h('div.meta', `committed by ${c.committer}${c.commitDate !== c.authorDate ? ` on ${fullDate(c.commitDate)}` : ''}`));
  } else if (Math.abs(c.commitDate - c.authorDate) > 60) {
    block.append(h('div.meta', `committed on ${fullDate(c.commitDate)}`));
  }

  if (showRepo && rinfo) {
    block.append(h('div.meta', h('span.repo-mark', { style: `background:${repoColor(c.repo)}` }), `in ${rinfo.name}`));
  }

  const refs = refMap.get(idOf(c)) ?? [];
  if (refs.length || rinfo?.head.hash === c.hash) {
    const chips = h('div.ref-chips');
    if (rinfo?.head.hash === c.hash) {
      chips.append(refChip({ name: 'HEAD', type: 'head' }));
    }
    for (const r of refs) {
      chips.append(refChip({ name: r.name, type: r.type }));
    }

    block.append(chips);
  }

  block.append(containedLine(c, d));
  return block;
}

/** The "In branches" line of a commit; the branches are asked for when the details lack them. */
function containedLine(c: LogCommit, d: CommitDetails | undefined): HTMLElement {
  const contained = h('div.contained');
  if (d && !d.containedIn && containedFailed.has(idOf(c))) {
    contained.textContent = 'In branches: could not be determined';
  } else if (!d?.containedIn) {
    contained.textContent = 'In branches: loading…';
    // the branches are asked for again after the refs changed (the details are still there)
    if (d && !containedAsked.has(idOf(c))) {
      containedAsked.add(idOf(c));
      post({ type: 'contained', repo: c.repo, hash: c.hash });
    }
  } else if (!d.containedIn.length) {
    contained.textContent = 'Not in any branch';
  } else {
    const all = d.containedIn;
    const renderList = (expanded: boolean) => {
      clear(contained);
      const list = expanded ? all : all.slice(0, 6);
      contained.append(`In ${plural(all.length, 'branch', 'branches')}: ${list.join(', ')}`);
      if (all.length > 6) {
        contained.append(expanded ? ' ' : '… ', linkButton(expanded ? 'Hide' : 'Show all', () => renderList(!expanded)));
      }
    };

    renderList(false);
  }

  return contained;
}

// =================================================================== reveal

/**
 * Goes to a commit of the active tab, loading the log up to it when needed. Filters stay as they are: when
 * they hide the commit, or the log lacks it, the extension says so and offers a way to it.
 */
function reveal(repo: string, hash: string, label?: string): void {
  const t = active;
  if (!t || !repoInfo(repo)) {
    return;
  }

  const row = t.rowOf.get(key(repo, hash));
  if (row !== undefined) {
    t.pendingReveal = undefined;
    selectRow(t, row, undefined, true);
    table.el.focus();
    return;
  }

  const pending = t.pendingReveal;
  label ??= pending?.label;

  // a page is on its way: look again when it is here
  if (t.loading) {
    t.pendingReveal = pending ?? { repo, hash, tries: 0, label };
    return;
  }

  // The extension finds out how far down the commit is and answers with all the commits up to it. Only with
  // several repositories a further page may be needed, as their list ends where one of them runs out.
  const tries = pending?.tries ?? 0;
  if (t.hasMore && !pending?.missing && tries < 15) {
    t.pendingReveal = { repo, hash, tries: tries + 1, label };
    load(t, false, { repo, hash });
    return;
  }

  t.pendingReveal = undefined;
  post({ type: 'revealFailed', tab: t.tab.id, repo, hash, label, filtered: isFiltered(t.filter) });
}

// =================================================================== messages

/** Changes when the commits a tab shows may have changed: its repositories, their heads or refs. */
function refsSignature(t: TabState): string {
  return JSON.stringify(shownRepos(t).map(r => [r.root, r.head.hash, r.head.branch, r.refs.map(x => [x.fullName, x.hash])]));
}

/** What the extension sends to the Log. */
type HostMessage =
  | { type: 'config'; config: { pageSize: number } }
  | { type: 'init'; repos: LogRepoInfo[]; setup: typeof setup; tabs: LogTab[]; config: { pageSize: number } }
  | { type: 'repos'; repos: LogRepoInfo[]; setup: typeof setup }
  | {
    type: 'commits'; tab: string; req: number; append: boolean; commits: LogCommit[]; hasMore: boolean;
    revealMissing?: boolean; error?: string;
  }
  | { type: 'details'; repo: string; details: CommitDetails }
  | { type: 'contained'; repo: string; hash: string; containedIn?: string[]; failed?: boolean }
  | { type: 'rangeChanges'; key: string; changes: Change[] }
  | { type: 'localFiles'; req: number; existing: string[] }
  | { type: 'openTab'; tab: LogTab; background?: boolean }
  | { type: 'reveal'; tab?: string; repo: string; hash: string; label?: string; resetFilters?: boolean }
  | { type: 'filterValue'; tab: string; key: 'paths'; value: PathSel[] }
  | { type: 'filterValue'; tab: string; key: 'users' | 'branches'; value: string[] };
type Message<T extends HostMessage['type']> = Extract<HostMessage, { type: T }>;

/** A setting changed. */
function onConfig(m: Message<'config'>): void {
  // the next page that is loaded has the new size
  pageSize = m.config.pageSize;
}

/** The first message: the repositories and the tabs, which all load their commits. */
function onInit(m: Message<'init'>): void {
  repos = m.repos;
  setup = m.setup;
  initialized = true;
  pageSize = m.config.pageSize;
  refMap = refsByCommit();
  tabs = [
    makeTab({ id: 'main', title: 'Log', repo: '', filter: {}, kind: 'log', closable: false }),
    ...m.tabs.map(makeTab),
  ];

  // filters of repositories that are gone
  for (const t of tabs) {
    t.filter.repos = t.filter.repos.filter(r => repoInfo(r));
    t.filter.paths = t.filter.paths.filter(p => repoInfo(p.repo));
  }

  for (const t of tabs) {
    t.refsSig = refsSignature(t);
    load(t, true);
  }

  activate(tabs.find(t => t.tab.id === ui.activeTab) ?? tabs[0]);
  saveFilters();
}

/** The repositories changed: the tabs whose heads or refs differ load their commits anew. */
function onRepos(m: Message<'repos'>): void {
  repos = m.repos;
  setup = m.setup;
  refMap = refsByCommit();

  for (const t of tabs) {
    // repositories that are gone leave the filter
    t.filter.repos = t.filter.repos.filter(r => repoInfo(r));
    t.filter.paths = t.filter.paths.filter(p => repoInfo(p.repo));

    const sig = refsSignature(t);
    if (sig === t.refsSig) {
      continue;
    }

    t.refsSig = sig;
    for (const d of detailsCache.values()) {
      d.containedIn = undefined;
    }
    containedAsked.clear();
    containedFailed.clear();

    if (shownRepos(t).length) {
      load(t, true);
    } else {
      t.commits = [];
      t.hasMore = false;
      t.selected.clear();
      rebuild(t);
    }
  }

  if (active) {
    renderBranches();
    renderToolbar();
    table.setCount(rowCount(active));
    table.invalidate();
    renderEmpty();
  } else if (tabs.length) {
    activate(tabs[0]);
  }
}

/** A page of commits of a tab, or the error that kept it from loading. */
function onCommits(m: Message<'commits'>): void {
  const t = tabs.find(x => x.tab.id === m.tab);
  if (!t || m.req !== t.req) {
    return;
  }

  t.loading = false;
  if (m.append && m.error) {
    // more commits could not be loaded: what is shown stays, with the error in place of "Loading more commits…"
    t.moreError = m.error;
    t.pendingReveal = undefined;
    if (t === active) {
      table.setCount(rowCount(t));
      table.invalidate();
      renderLoading();
    }
    return;
  }

  // the rows the selection and the keyboard were on, for the commits that a rewrite gave new hashes
  const before: RowsBefore = { sameFilter: !m.append && !t.stale, rowOf: new Map(t.rowOf), inHead: new Set(t.inHead) };

  t.stale = false;
  t.error = m.error;
  t.commits = m.append ? [...t.commits, ...m.commits] : m.commits;
  t.hasMore = m.hasMore;
  if (m.revealMissing && t.pendingReveal) {
    t.pendingReveal.missing = true;
  }

  rebuild(t);
  keepSelection(t, before);

  if (t === active) {
    table.setCount(rowCount(t));
    applyColumnWidths();
    renderEmpty();
    renderLoading();

    if (t.pendingReveal) {
      reveal(t.pendingReveal.repo, t.pendingReveal.hash);
    } else if (!t.selected.size && t.commits.length && t.tab.kind !== 'log') {
      selectRow(t, 0);
    }

    scheduleDetails();
  }
}

/** The rows of a tab before new commits arrived; `sameFilter` is false when these are a further page or of another filter. */
interface RowsBefore {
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
function keepSelection(t: TabState, before: RowsBefore): void {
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

/** The details of a commit; the branches it is in arrive on their own and are kept. */
function onDetails(m: Message<'details'>): void {
  const d = m.details;
  const prev = detailsCache.get(key(m.repo, d.hash));
  detailsCache.set(key(m.repo, d.hash), { ...d, containedIn: prev?.containedIn });
  if (active?.selected.has(key(m.repo, d.hash))) {
    scheduleDetails();
  }
}

/** The branches a commit is in, or that they could not be determined. */
function onContained(m: Message<'contained'>): void {
  const d = detailsCache.get(key(m.repo, m.hash));
  if (m.failed) {
    containedFailed.add(key(m.repo, m.hash));
  }
  if (d) {
    d.containedIn = m.failed ? undefined : m.containedIn;
    if (active?.selected.has(key(m.repo, m.hash))) {
      scheduleDetails();
    }
  }
}

/** The changes between two commits that were asked for. */
function onRangeChanges(m: Message<'rangeChanges'>): void {
  rangeCache.set(m.key, m.changes);
}

/** Which of the files exist in the working tree: the file menu that waited for it opens. */
function onLocalFiles(m: Message<'localFiles'>): void {
  if (localRequest && localRequest.req === m.req) {
    const pending = localRequest;
    localRequest = undefined;
    pending.show(m.existing);
  }
}

/** A tab is opened, shown anew with other commits, or renamed. */
function onOpenTab(m: Message<'openTab'>): void {
  const tab = m.tab;
  let t = tabs.find(x => x.tab.id === tab.id);

  // only the title of a tab changed (it is told apart from one of the same name)
  if (m.background) {
    if (t) {
      t.tab = tab;
      renderTabs();
    }
    return;
  }

  if (!t) {
    t = makeTab(tab);
    tabs.push(t);
  } else {
    t.tab = tab;
    t.commits = [];
    t.selected.clear();
  }

  load(t, true);
  activate(t);
}

/** Go to a commit, in the tab that is named or in the Log tab. */
function onReveal(m: Message<'reveal'>): void {
  const t = tabs.find(x => x.tab.id === m.tab) ?? tabs[0];
  if (!t) {
    return;
  }

  if (active !== t) {
    activate(t);
  }

  if (m.resetFilters && isFiltered(t.filter)) {
    // View and Reset Filters: the log is loaded anew, down to the commit
    t.filter = emptyFilter();
    saveFilters();
    renderToolbar();
    renderBranches();
    t.pendingReveal = { repo: m.repo, hash: m.hash, tries: 0, label: m.label };
    load(t, true, { repo: m.repo, hash: m.hash }, true);
    return;
  }

  t.pendingReveal = undefined;
  reveal(m.repo, m.hash, m.label);
}

/** What the user chose in a filter popup of the extension (users, paths, branches). */
function onFilterValue(m: Message<'filterValue'>): void {
  const t = tabs.find(x => x.tab.id === m.tab);
  // the paths come from an editor tab that stays open while the log is used: they go to the tab that asked
  if (t && t !== active && m.key === 'paths') {
    activate(t);
  }

  if (!t || t !== active) {
    return;
  }

  if (m.key === 'paths') {
    setFilter({ paths: m.value });
  } else if (m.key === 'users') {
    setFilter({ users: m.value });
  } else if (m.key === 'branches') {
    setFilter({ branches: m.value });
  }
}

window.addEventListener('message', (e: MessageEvent<HostMessage>) => {
  const m = e.data;
  switch (m.type) {
    case 'config':
      onConfig(m);
      break;
    case 'init':
      onInit(m);
      break;
    case 'repos':
      onRepos(m);
      break;
    case 'commits':
      onCommits(m);
      break;
    case 'details':
      onDetails(m);
      break;
    case 'contained':
      onContained(m);
      break;
    case 'rangeChanges':
      onRangeChanges(m);
      break;
    case 'localFiles':
      onLocalFiles(m);
      break;
    case 'openTab':
      onOpenTab(m);
      break;
    case 'reveal':
      onReveal(m);
      break;
    case 'filterValue':
      onFilterValue(m);
      break;
  }
});

post({ type: 'ready' });
