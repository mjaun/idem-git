// The Git Log: the messages of the extension, and the panes put together.
import type { Change } from '../../src/common/types';
import type { LogToWebview } from '../../src/common/protocol';
import { onSelectAllElsewhere } from '../shared/selectAll';
import { branchTree, renderBranches } from './branches';
import { applyColumnWidths } from './columns';
import { keepSelection, makeTab, rebuild, refsSignature, RowsBefore } from './commits';
import { filesTree, info, localFilesKnown, scheduleDetails } from './details';
import { branchesPane, detailsPane } from './layout';
import {
  active, connectPanes, containedAsked, containedFailed, detailsCache, followCurrent, hidingFilters, key,
  post, repoInfo, resetHidingFilters, rowCount, saveFilters, setActiveRepo, setInitialized, setPageSize, setPullAsks,
  setRepos, setTabs, shownRepos, tabs, ui,
} from './state';
import { load, renderEmpty, renderLoading, reveal, selectAllCommits, selectFirst, table } from './table';
import { activate, renderTabs } from './tabs';
import { renderToolbar, setFilter } from './toolbar';

const rangeCache = new Map<string, Change[]>();

// Ctrl+A outside the lists, as after a click on a toolbar: it is meant for the pane that was used last, and for
// the commits where that is none. In the text of the selected commits it selects that text, to be copied.
onSelectAllElsewhere(last => {
  if (last && info.contains(last)) {
    getSelection()?.selectAllChildren(info);
  } else if (last && detailsPane.contains(last)) {
    filesTree.selectAll();
  } else if (last && branchesPane.contains(last)) {
    branchTree.selectAll();
  } else if (active) {
    selectAllCommits(active);
  }
});

/** A message of the extension to the Log, by its type. */
type Message<T extends LogToWebview['type']> = Extract<LogToWebview, { type: T }>;

/** A setting changed. */
function onConfig(m: Message<'config'>): void {
  // the next page that is loaded has the new size
  setPageSize(m.config.pageSize);
  setPullAsks(m.config.pullAsks);
  renderBranches();
}

/** The first message: the repositories and the tabs, which all load their commits. */
function onInit(m: Message<'init'>): void {
  setRepos(m.repos, m.setup);
  setActiveRepo(m.active);
  setInitialized();
  setPageSize(m.config.pageSize);
  setPullAsks(m.config.pullAsks);
  setTabs([
    makeTab({ id: 'main', title: 'Log', repo: '', filter: {}, kind: 'log', closable: false }),
    ...m.tabs.map(makeTab),
  ]);

  // filters of repositories that are gone
  for (const t of tabs) {
    t.filter.repos = t.filter.repos.filter(r => repoInfo(r));
    t.filter.paths = t.filter.paths.filter(p => repoInfo(p.repo));
    followCurrent(t);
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
  setRepos(m.repos, m.setup);

  for (const t of tabs) {
    // repositories that are gone leave the filter
    t.filter.repos = t.filter.repos.filter(r => repoInfo(r));
    t.filter.paths = t.filter.paths.filter(p => repoInfo(p.repo));
    // the current repository may be one that has just been found
    if (followCurrent(t)) {
      t.selected.clear();
      saveFilters();
    }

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
  t.searched = m.searched;
  if (m.revealMissing && t.pendingReveal) {
    t.pendingReveal.missing = true;
  }

  rebuild(t);
  keepSelection(t, before);

  if (t === active) {
    table.setCount(rowCount(t));
    applyColumnWidths();
    renderEmpty();

    if (t.pendingReveal) {
      reveal(t.pendingReveal.repo, t.pendingReveal.hash);
    } else if (!t.selected.size && t.tab.kind !== 'log') {
      selectFirst(t);
    }

    scheduleDetails();
  }

  if (!t.commits.length && t.hasMore && !t.error && !t.loading) {
    // a search through the changed lines that has found nothing so far: it goes on, there is no row to ask for more
    load(t, false);
  }

  if (t === active) {
    renderLoading(); // last: the stripe runs on when the next page is asked for already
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
  localFilesKnown(m.req, m.existing);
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
    t.collapsed = [];
    rebuild(t);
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

  if (m.resetFilters && hidingFilters(t, m.repo)) {
    // View and Reset Filters: the log is loaded anew, down to the commit. A Repository filter that shows
    // the repository of the commit stays: it is not what hides the commit.
    resetHidingFilters(t, m.repo);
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

/** Another repository is the current one: the log that shows the current one goes there. */
function onActiveRepo(m: Message<'activeRepo'>): void {
  setActiveRepo(m.root);

  for (const t of tabs.filter(followCurrent)) {
    saveFilters();
    t.selected.clear();
    t.pendingReveal = undefined;
    load(t, true, undefined, true);

    if (t === active) {
      renderToolbar();
      renderBranches();
    }
  }
}

window.addEventListener('message', (e: MessageEvent<LogToWebview>) => {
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
    case 'activeRepo':
      onActiveRepo(m);
      break;
    case 'filterValue':
      onFilterValue(m);
      break;
  }
});

connectPanes({ activate, renderToolbar, renderBranches });
post({ type: 'ready' });
