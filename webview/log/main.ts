import { fileIcon, folderIcon } from '../shared/fileIcon';
import { clear, h, icon, iconButton, isDark, splitter, vscode } from '../shared/dom';
import { MenuItem, showDropdown, showMenu } from '../shared/menu';
import { VirtualList } from '../shared/list';
import { buildPathTree, Tree, TreeNode } from '../shared/tree';
import { fullDate, isoDate, plural, prettyDate, shortHash } from '../shared/format';
import { Graph, graphColor, GraphRef } from './graph';
import { groupRefs, refChip, renderLabels } from './refs';
import type { LogRepoInfo, LogTab } from '../../src/protocol';
import type { Change, Commit, CommitDetails, LogFilter, Ref } from '../../src/git/types';

const api = vscode();
const post = (m: unknown) => api.postMessage(m);
const ROW = 24;
const COL = 16; // graph column pitch
const R = 4; // node radius

interface UserFilter {
  branches: string[];
  users: string[];
  after?: number;
  before?: number;
  dateLabel?: string;
  paths: string[];
  text: string;
  regex: boolean;
  matchCase: boolean;
}

interface TabState {
  tab: LogTab;
  repo: string;
  filter: UserFilter;
  commits: Commit[];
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
  error?: string;
  pendingReveal?: { hash: string; tries: number };
  refsSig: string;
}

interface Persisted { branchesW?: number; detailsW?: number; showBranches: boolean; showDetails: boolean; cols: { author: boolean; date: boolean; hash: boolean }; compactRefs: boolean; tagNames: boolean; }
const ui: Persisted = { showBranches: true, showDetails: true, cols: { author: true, date: true, hash: false }, compactRefs: true, tagNames: false, ...(api.getState() ?? {}) };
const saveUi = () => api.setState(ui);

let repos: LogRepoInfo[] = [];
let tabs: TabState[] = [];
let active: TabState | undefined;
let pageSize = 2000;
const detailsCache = new Map<string, CommitDetails>();
const rangeCache = new Map<string, Change[]>();

const repoInfo = (root: string) => repos.find(r => r.root === root);
const emptyFilter = (): UserFilter => ({ branches: [], users: [], paths: [], text: '', regex: false, matchCase: false });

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
const emptyMsg = h('div.empty.hidden');
mainPane.append(toolbar, head, emptyMsg, table.el);
root.append(h('div.log-root', tabsBar, h('div.log-body', branchesPane, splitL, mainPane, splitR, detailsPane)));
if (ui.branchesW) branchesPane.style.flexBasis = ui.branchesW + 'px';
if (ui.detailsW) detailsPane.style.flexBasis = ui.detailsW + 'px';
splitter(splitL, branchesPane, { min: 120, onDone: s => { ui.branchesW = s; saveUi(); } });
splitter(splitR, detailsPane, { invert: true, min: 180, onDone: s => { ui.detailsW = s; saveUi(); } });

// details pane
const filesToolbar = h('div.toolbar');
const filesTree = new Tree<FileNode>({
  render: renderFileNode,
  onSelectionChange: nodes => {
    if (nodes.length === 1 && nodes[0].data.kind === 'file') openDiff(nodes[0].data, true);
  },
  onActivate: n => { if (n.data.kind === 'file') openDiff(n.data, false); },
  onContextMenu: (nodes, x, y) => showMenu(fileMenu(nodes), x, y),
  onKey: (e, nodes) => {
    if (e.key === 'F4') { const f = fileDatas(nodes); if (f.length) fileAction('openFile', f); return true; }
    return false;
  },
});
const filesEmpty = h('div.empty');
const info = h('div.info');
const splitV = h('div.split-v');
const filesBox = h('div.files', filesToolbar, filesEmpty, filesTree.el);
detailsPane.append(filesBox, splitV, info);
splitter(splitV, filesBox, { vertical: true, min: 60 });

// =================================================================== loading

function gitFilter(t: TabState): LogFilter {
  const f = t.filter;
  const fixed = t.tab.filter;
  const branchSel = f.branches.filter(b => !b.includes('..'));
  const range = f.branches.find(b => b.includes('..'));
  return {
    ...fixed,
    branches: fixed.range || range ? undefined : branchSel.length ? branchSel : undefined,
    range: fixed.range ?? range,
    users: f.users.length ? f.users.map(u => (u === 'me' ? repoInfo(t.repo)?.userName ?? 'me' : u)) : undefined,
    after: f.after, before: f.before,
    text: f.text || undefined, regex: f.regex, matchCase: f.matchCase,
    paths: fixed.paths ?? (f.paths.length ? f.paths : undefined),
  };
}

function isLinear(t: TabState): boolean {
  const f = t.filter;
  return t.tab.kind === 'history' || !!f.text || f.users.length > 0 || !!f.after || !!f.before || f.paths.length > 0;
}

function load(t: TabState, reset: boolean): void {
  if (!repoInfo(t.repo)) return;
  t.req++;
  t.loading = true;
  const keep = reset ? Math.max(pageSize, Math.min(t.commits.length, 20000)) : pageSize;
  post({ type: 'load', tab: t.tab.id, repo: t.repo, req: t.req, filter: gitFilter(t), skip: reset ? 0 : t.commits.length, count: keep });
  if (t === active) renderEmpty();
}

function refsByHash(info: LogRepoInfo): Map<string, Ref[]> {
  const m = new Map<string, Ref[]>();
  for (const r of info.refs) {
    const l = m.get(r.hash);
    if (l) l.push(r); else m.set(r.hash, [r]);
  }
  return m;
}

let refMap = new Map<string, Ref[]>();

function rebuild(t: TabState): void {
  const info = repoInfo(t.repo);
  t.rowOf = new Map(t.commits.map((c, i) => [c.hash, i]));
  t.linear = isLinear(t);
  const graphRefs = new Map<string, GraphRef[]>();
  if (info) {
    for (const r of info.refs) {
      const l = graphRefs.get(r.hash) ?? [];
      l.push({ name: r.name, type: r.type });
      graphRefs.set(r.hash, l);
    }
    if (info.head.hash) {
      const l = graphRefs.get(info.head.hash) ?? [];
      l.push({ name: 'HEAD', type: 'head' });
      graphRefs.set(info.head.hash, l);
    }
  }
  const input = t.linear
    ? t.commits.map((c, i) => ({ hash: c.hash, parents: i + 1 < t.commits.length ? [t.commits[i + 1].hash] : [] }))
    : t.commits;
  t.graph = new Graph(input, t.linear ? new Map() : graphRefs);
  // commits reachable from HEAD (for bold current-branch rows and action enablement)
  t.inHead = new Set();
  const headHash = info?.head.hash;
  if (headHash && t.rowOf.has(headHash) && !t.linear) {
    const stack = [headHash];
    while (stack.length) {
      const hsh = stack.pop()!;
      if (t.inHead.has(hsh)) continue;
      t.inHead.add(hsh);
      const row = t.rowOf.get(hsh);
      if (row === undefined) continue;
      for (const p of t.commits[row].parents) if (t.rowOf.has(p) && !t.inHead.has(p)) stack.push(p);
    }
  }
}

// =================================================================== tabs

function makeTab(tab: LogTab): TabState {
  return {
    tab, repo: tab.repo, filter: emptyFilter(), commits: [], rowOf: new Map(), hasMore: false, loading: false, req: 0,
    graph: undefined, linear: false, selected: new Set(), anchor: undefined, focus: undefined, scrollTop: 0, inHead: new Set(), refsSig: '',
  };
}

function renderTabs(): void {
  clear(tabsBar);
  tabsBar.classList.toggle('hidden', tabs.length <= 1);
  for (const t of tabs) {
    const el = h('div.tab', { className: t === active ? 'active' : '', title: t.tab.title, onclick: () => activate(t) },
      icon(t.tab.kind === 'history' ? 'history' : t.tab.kind === 'compare' ? 'git-compare' : 'git-commit'), h('span', t.tab.title));
    if (t.tab.closable) {
      el.append(iconButton('close', 'Close Tab', e => { e.stopPropagation(); closeTab(t); }));
      el.addEventListener('auxclick', e => { if (e.button === 1) closeTab(t); });
    }
    tabsBar.append(el);
  }
}

function closeTab(t: TabState): void {
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  post({ type: 'closeTab', id: t.tab.id });
  if (active === t) activate(tabs[Math.max(0, i - 1)]);
  else renderTabs();
}

function activate(t: TabState | undefined): void {
  if (active) active.scrollTop = table.el.scrollTop;
  active = t;
  renderTabs();
  if (!t) return;
  refMap = repoInfo(t.repo) ? refsByHash(repoInfo(t.repo)!) : new Map();
  const isMain = t.tab.kind === 'log';
  branchesPane.classList.toggle('hidden', !isMain || !ui.showBranches);
  splitL.classList.toggle('hidden', !isMain || !ui.showBranches);
  detailsPane.classList.toggle('hidden', !ui.showDetails);
  splitR.classList.toggle('hidden', !ui.showDetails);
  renderToolbar();
  renderHead();
  renderBranches();
  table.setCount(rowCount(t));
  table.el.scrollTop = t.scrollTop;
  renderEmpty();
  renderDetails();
}

// =================================================================== toolbar & filters

function setFilter(patch: Partial<UserFilter>): void {
  if (!active) return;
  Object.assign(active.filter, patch);
  active.selected.clear();
  renderToolbar();
  load(active, true);
}

function filterButton(label: string, value: string | undefined, menu: () => MenuItem[], onClear: () => void): HTMLElement {
  const el = h('span.filter', { title: `Filter by ${label}` }, h('span', value ? `${label}:` : label));
  if (value) {
    el.append(h('span.value', value));
    const x = icon('close', 'clear');
    x.title = 'Clear filter';
    x.addEventListener('click', e => { e.stopPropagation(); onClear(); });
    el.append(x);
  } else {
    el.append(icon('chevron-down'));
  }
  el.addEventListener('click', () => showDropdown(el, menu()));
  return el;
}

const joinValues = (v: string[]) => { const s = v.join('|'); return s.length > 20 ? s.slice(0, 19) + '…' : s; };

function branchFilterMenu(t: TabState): MenuItem[] {
  const info = repoInfo(t.repo);
  if (!info) return [];
  const pick = (name: string): MenuItem => ({ label: name, checked: t.filter.branches.includes(name) || undefined, run: () => setFilter({ branches: [name] }) });
  const favs = info.refs.filter(r => r.type !== 'tag' && info.favorites.includes(r.name));
  const remotes = info.remotes.map(remote => ({
    label: `${remote}/…`, submenu: info.refs.filter(r => r.type === 'remote' && r.remote === remote).map(r => pick(r.name)),
  }));
  return [
    { label: 'Select…', run: () => post({ type: 'pick', key: 'branches', tab: t.tab.id, repo: t.repo, current: t.filter.branches }) },
    pick('HEAD'),
    ...favs.map(r => pick(r.name)),
    { separator: true },
    { label: 'Local', submenu: info.refs.filter(r => r.type === 'local').map(r => pick(r.name)) },
    ...remotes,
  ];
}

function renderToolbar(): void {
  clear(toolbar);
  const t = active;
  if (!t) return;
  const f = t.filter;
  const isMain = t.tab.kind === 'log';
  if (isMain && !ui.showBranches) {
    toolbar.append(iconButton('git-branch', 'Show Git Branches', () => { ui.showBranches = true; saveUi(); activate(t); }));
  }
  // text filter
  const input = h('input', { type: 'text', placeholder: 'Text or hash', value: f.text, title: 'Filter by Commit Message or Hashes (Ctrl+L)' }) as HTMLInputElement;
  input.id = 'text-filter';
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') setFilter({ text: input.value.trim() });
    if (e.key === 'Escape') { if (input.value) { input.value = ''; setFilter({ text: '' }); } table.el.focus(); }
    e.stopPropagation();
  });
  const opt = (name: string, title: string, on: boolean, toggle: () => void) => iconButton(name, title, toggle, on ? 'toggled' : '');
  toolbar.append(h('span.search-box', icon('search'), input, h('span.opts',
    opt('regex', 'Regex', f.regex, () => setFilter({ regex: !f.regex, text: input.value.trim() })),
    opt('case-sensitive', 'Match Case', f.matchCase, () => setFilter({ matchCase: !f.matchCase, text: input.value.trim() })))));

  if (repos.length > 1 && isMain) {
    toolbar.append(filterButton('Repository', repoInfo(t.repo)?.name, () => repos.map(r => ({
      label: r.name, checked: r.root === t.repo, run: () => { t.repo = r.root; t.filter = emptyFilter(); t.commits = []; t.selected.clear(); activate(t); load(t, true); },
    })), () => undefined));
  }
  if (!t.tab.filter.range) {
    toolbar.append(filterButton('Branch', f.branches.length ? joinValues(f.branches) : undefined, () => branchFilterMenu(t), () => setFilter({ branches: [] })));
  }
  if (t.tab.kind !== 'history') {
    toolbar.append(
      filterButton('User', f.users.length ? joinValues(f.users) : undefined, () => [
        { label: 'Select…', run: () => post({ type: 'pick', key: 'users', tab: t.tab.id, repo: t.repo, current: f.users }) },
        { label: 'me', checked: f.users.includes('me') || undefined, run: () => setFilter({ users: ['me'] }) },
      ], () => setFilter({ users: [] })),
      filterButton('Date', f.dateLabel, () => [
        { label: 'Select…', run: () => post({ type: 'pick', key: 'date', tab: t.tab.id, repo: t.repo }) },
        { label: 'Last 24 hours', run: () => setFilter({ after: Math.floor(Date.now() / 1000) - 86400, before: undefined, dateLabel: 'Last 24 hours' }) },
        { label: 'Last 7 days', run: () => setFilter({ after: Math.floor(Date.now() / 1000) - 7 * 86400, before: undefined, dateLabel: 'Last 7 days' }) },
      ], () => setFilter({ after: undefined, before: undefined, dateLabel: undefined })),
      filterButton('Paths', f.paths.length ? joinValues(f.paths.map(p => p.split('/').pop() || p)) : undefined, () => [
        { label: 'Select in Tree…', run: () => post({ type: 'pick', key: 'paths', tab: t.tab.id, repo: t.repo }) },
      ], () => setFilter({ paths: [] })),
    );
  }
  toolbar.append(h('span.spacer'),
    iconButton('refresh', 'Refresh', () => { post({ type: 'action', id: 'refresh', repo: t.repo }); load(t, true); }),
    iconButton('debug-step-into', 'Cherry-Pick', () => commitAction('cherryPick')),
    iconButton('eye', 'View Options', e => showDropdown(e.currentTarget as HTMLElement, [
      { label: 'Show', enabled: false },
      { label: 'Compact References View', checked: ui.compactRefs, run: () => { ui.compactRefs = !ui.compactRefs; saveUi(); table.invalidate(); } },
      { label: 'Tag Names', checked: ui.tagNames, run: () => { ui.tagNames = !ui.tagNames; saveUi(); table.invalidate(); } },
      { label: 'Show Details', checked: ui.showDetails, run: () => { ui.showDetails = !ui.showDetails; saveUi(); activate(t); } },
      { separator: true },
      { label: 'Columns', enabled: false },
      ...(['author', 'date', 'hash'] as const).map(c => ({
        label: c[0].toUpperCase() + c.slice(1), checked: ui.cols[c], run: () => { ui.cols[c] = !ui.cols[c]; saveUi(); renderHead(); table.invalidate(); },
      })),
    ])),
    iconButton('search', 'Go To Hash/Branch/Tag (Ctrl+F)', () => post({ type: 'pick', key: 'goto', tab: t.tab.id, repo: t.repo })),
  );
}

function renderHead(): void {
  clear(head);
  head.append(h('span.c-subject', 'Subject'));
  if (ui.cols.author) head.append(h('span.c-author', 'Author'));
  if (ui.cols.date) head.append(h('span.c-date', 'Date'));
  if (ui.cols.hash) head.append(h('span.c-hash', 'Hash'));
}

function renderEmpty(): void {
  const t = active;
  if (!t) { emptyMsg.classList.remove('hidden'); emptyMsg.textContent = repos.length ? '' : 'No Git repository found in the workspace.'; table.el.classList.add('hidden'); return; }
  const empty = t.commits.length === 0;
  emptyMsg.classList.toggle('hidden', !empty);
  table.el.classList.toggle('hidden', empty);
  if (!empty) return;
  clear(emptyMsg);
  if (t.loading) emptyMsg.append(icon('loading', 'spin'), ' Loading…');
  else if (t.error) emptyMsg.append(t.error);
  else {
    const f = t.filter;
    const filtered = !!(f.text || f.users.length || f.branches.length || f.after || f.before || f.paths.length);
    if (filtered) emptyMsg.append('No commits matching filters. ', h('a.link', { onclick: () => { if (active) { active.filter = emptyFilter(); renderToolbar(); load(active, true); } } }, 'Reset filters'));
    else emptyMsg.append(t.tab.kind === 'log' ? 'No changes committed.' : 'No commits.');
  }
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
    return h('div.loading-row', icon('loading', 'spin'), 'Loading more commits…');
  }
  const c = t.commits[i];
  const info = repoInfo(t.repo);
  const isHead = info?.head.hash === c.hash;
  const refs = refMap.get(c.hash) ?? [];
  const row = h('div.commit-row', {
    className: [t.selected.has(c.hash) ? 'selected' : '', c.parents.length > 1 ? 'merge' : '', t.inHead.has(c.hash) && highlightCurrent(t) ? 'current-branch' : ''].join(' '),
  });
  const subject = h('span.c-subject');
  if (t.graph) {
    const g = graphSvg(t, i, isHead && !t.linear);
    const holder = h('span', { style: `flex:none;width:${g.width}px;height:${ROW}px;display:inline-flex` });
    holder.innerHTML = g.html;
    subject.append(holder);
  }
  subject.append(h('span.subject', { title: c.subject }, c.subject));
  const labels = renderLabels(groupRefs(refs, isHead, info?.head.branch, ui.compactRefs, ui.tagNames));
  if (labels) subject.append(labels);
  row.append(subject);
  const mine = !!info?.userEmail && c.email === info.userEmail;
  if (ui.cols.author) row.append(h('span.c-author', { title: `${c.author} <${c.email}>`, style: mine ? 'font-weight:600' : '' }, c.author + (c.committer !== c.author ? '*' : '')));
  if (ui.cols.date) row.append(h('span.c-date', { title: new Date(c.authorDate * 1000).toLocaleString() }, prettyDate(c.authorDate)));
  if (ui.cols.hash) row.append(h('span.c-hash', shortHash(c.hash)));
  row.addEventListener('mousedown', e => {
    const arrow = (e.target as Element).closest?.('.graph-arrow') as HTMLElement | null;
    if (arrow && e.button === 0) {
      const target = Number(arrow.dataset.target);
      if (target >= 0) selectRow(t, target, undefined, true);
      else if (t.hasMore && !t.loading) load(t, false);
      e.preventDefault();
      return;
    }
    if (e.button === 2 && t.selected.has(c.hash)) return;
    selectRow(t, i, e);
  });
  row.addEventListener('contextmenu', e => {
    e.preventDefault();
    showMenu(commitMenu(t), e.clientX, e.clientY);
  });
  return row;
}

function highlightCurrent(t: TabState): boolean {
  const cur = repoInfo(t.repo)?.head.branch;
  const b = t.filter.branches;
  return b.length > 0 && !b.includes('HEAD') && !(cur && b.includes(cur));
}

function selectRow(t: TabState, i: number, e?: MouseEvent | KeyboardEvent, center = false): void {
  i = Math.max(0, Math.min(t.commits.length - 1, i));
  const c = t.commits[i];
  if (!c) return;
  if (e?.shiftKey && t.anchor !== undefined && t.rowOf.has(t.anchor)) {
    const a = t.rowOf.get(t.anchor)!;
    if (!(e.ctrlKey || e.metaKey)) t.selected.clear();
    for (let k = Math.min(a, i); k <= Math.max(a, i); k++) t.selected.add(t.commits[k].hash);
  } else if (e && (e.ctrlKey || e.metaKey) && e instanceof MouseEvent) {
    if (t.selected.has(c.hash)) t.selected.delete(c.hash); else t.selected.add(c.hash);
    t.anchor = c.hash;
  } else {
    t.selected.clear();
    t.selected.add(c.hash);
    t.anchor = c.hash;
  }
  t.focus = c.hash;
  table.scrollToIndex(i, center);
  syncSelection(t);
  scheduleDetails();
}

function syncSelection(t: TabState): void {
  table.eachRow((i, el) => el.classList.toggle('selected', i < t.commits.length && t.selected.has(t.commits[i].hash)));
}

function selectedCommits(t: TabState): Commit[] {
  return t.commits.filter(c => t.selected.has(c.hash));
}

table.onRangeChange = (_first, last) => {
  const t = active;
  if (t && t.hasMore && !t.loading && last >= t.commits.length - 50) load(t, false);
};

table.el.addEventListener('keydown', e => {
  const t = active;
  if (!t || !t.commits.length) return;
  const cur = t.focus !== undefined ? t.rowOf.get(t.focus) ?? -1 : -1;
  const go = (i: number) => { selectRow(t, i, e); e.preventDefault(); };
  switch (e.key) {
    case 'ArrowDown': go(cur + 1); break;
    case 'ArrowUp': go(cur < 0 ? 0 : cur - 1); break;
    case 'PageDown': go(cur + table.pageSize()); break;
    case 'PageUp': go(cur - table.pageSize()); break;
    case 'Home': go(0); break;
    case 'End': go(t.commits.length - 1); break;
    case 'ArrowRight': { // go to parent
      const p = t.commits[cur]?.parents.map(x => t.rowOf.get(x)).find(x => x !== undefined);
      if (p !== undefined) { selectRow(t, p, undefined, false); e.preventDefault(); }
      break;
    }
    case 'ArrowLeft': { // go to child
      const hsh = t.commits[cur]?.hash;
      for (let k = cur - 1; k >= 0 && hsh; k--) if (t.commits[k].parents.includes(hsh)) { selectRow(t, k); break; }
      e.preventDefault();
      break;
    }
    case 'a': if (e.ctrlKey || e.metaKey) { for (const c of t.commits) t.selected.add(c.hash); syncSelection(t); scheduleDetails(); e.preventDefault(); } break;
    case 'c': if (e.ctrlKey || e.metaKey) { commitAction('copyRevision'); e.preventDefault(); } break;
    case 'F10': if (e.shiftKey) { const r = table.el.getBoundingClientRect(); showMenu(commitMenu(t), r.left + 80, r.top + 40); e.preventDefault(); } break;
  }
});

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') { (document.getElementById('text-filter') as HTMLInputElement | null)?.focus(); e.preventDefault(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && active) { post({ type: 'pick', key: 'goto', tab: active.tab.id, repo: active.repo }); e.preventDefault(); }
});

// =================================================================== commit context menu

function commitAction(id: string, extra: Record<string, unknown> = {}): void {
  const t = active;
  if (!t) return;
  const commits = selectedCommits(t);
  if (!commits.length && !extra.ref) return;
  post({ type: 'action', id, repo: t.repo, commits, ...extra });
}

const q = (name: string) => `'${name.length > 40 ? name.slice(0, 39) + '…' : name}'`;

/** Per-ref actions (Branches panel context menu and the "Branch 'x'" submenus of the commit menu). */
function refMenu(repo: LogRepoInfo, ref: Ref): MenuItem[] {
  const cur = repo.head.branch;
  const curQ = cur ? q(cur) : 'current branch';
  const x = q(ref.name);
  const isCurrent = ref.type === 'local' && ref.name === cur;
  const act = (id: string, extra: Record<string, unknown> = {}) => () => post({ type: 'action', id, repo: repo.root, ref: ref.fullName, ...extra });
  if (ref.type === 'tag') {
    return [
      { label: 'Checkout', run: act('checkout') },
      { separator: true },
      { label: 'Show Diff with Working Tree', run: act('diffWithWorkingTree') },
      { separator: true },
      { label: `Merge ${x} into ${curQ}`, run: act('merge') },
      { separator: true },
      ...repo.remotes.map(remote => ({ label: `Push to ${remote}`, run: act('pushTag', { remote }) })),
      { separator: true },
      { label: 'Delete', run: act('delete') },
    ];
  }
  const local = ref.type === 'local';
  const tracked = local && !!ref.upstream && !ref.upstreamGone;
  return [
    !isCurrent && { label: 'Checkout', run: act('checkout') },
    { label: `New Branch from ${x}…`, run: act('newBranch') },
    !isCurrent && !!cur && { label: `Checkout and Rebase onto ${curQ}`, run: act('checkoutAndRebase') },
    local && !isCurrent && { label: 'Checkout and Update', enabled: tracked, run: act('checkoutAndUpdate') },
    { separator: true },
    !isCurrent && { label: `Compare with ${curQ}`, run: act('compare') },
    { label: 'Show Diff with Working Tree', run: act('diffWithWorkingTree') },
    { separator: true },
    !isCurrent && { label: `Rebase ${curQ} onto ${x}`, enabled: !!cur, run: act('rebaseOnto') },
    !isCurrent && { label: `Merge ${x} into ${curQ}`, run: act('merge') },
    { separator: true },
    local && repo.remotes.length > 0 && { label: 'Update', enabled: tracked, run: act('update') },
    local && { label: 'Push…', run: act('push') },
    !local && !!cur && { label: `Pull into ${curQ} Using Rebase`, run: act('pullRebase') },
    !local && !!cur && { label: `Pull into ${curQ} Using Merge`, run: act('pullMerge') },
    { separator: true },
    local && { label: 'Rename…', run: act('rename') },
    !isCurrent && { label: 'Delete', run: act('delete') },
  ].filter(Boolean) as MenuItem[];
}

function commitMenu(t: TabState): MenuItem[] {
  const info = repoInfo(t.repo);
  const commits = selectedCommits(t);
  if (!info || !commits.length) return [];
  const single = commits.length === 1;
  const c = commits[0];
  const cur = info.head.branch;
  const refs = single ? refMap.get(c.hash) ?? [] : [];
  const otherLocals = refs.filter(r => r.type === 'local' && r.name !== cur);
  const branchRefs = refs.filter(r => r.type !== 'tag' && !(r.type === 'local' && r.name === cur));
  const tagRefs = refs.filter(r => r.type === 'tag');
  const allInHead = commits.every(x => t.inHead.has(x.hash));
  const anyMerge = commits.some(x => x.parents.length > 1);
  const isHeadCommit = single && c.hash === info.head.hash;
  const editable = allInHead && !anyMerge && info.head.operation === 'none';
  const hasChanges = true;
  const a = (id: string, extra?: Record<string, unknown>) => () => commitAction(id, extra);

  const checkout: MenuItem | undefined = !single ? undefined : otherLocals.length
    ? { label: 'Checkout', submenu: [...otherLocals.map(r => ({ label: r.name, run: a('checkout', { ref: r.fullName }) })), { label: `Revision '${shortHash(c.hash)}'`, run: a('checkoutRevision') }] }
    : { label: `Checkout Revision '${shortHash(c.hash)}'`, run: a('checkoutRevision') };

  const branchOps: MenuItem[] = [];
  if (single) {
    if (branchRefs.length) {
      const subs = branchRefs.map(r => ({ label: branchRefs.length <= 2 ? `Branch ${q(r.name)}` : r.name, submenu: refMenu(info, r) }));
      if (branchRefs.length <= 2) branchOps.push(...subs); else branchOps.push({ label: 'Branches', submenu: subs });
    } else if (!t.inHead.has(c.hash)) {
      branchOps.push({ label: `Rebase ${cur ? q(cur) : 'current branch'} onto Selected Commit`, enabled: !!cur, run: a('rebaseOntoCommit') });
    }
    if (tagRefs.length === 1) branchOps.push({ label: `Tag ${q(tagRefs[0].name)}`, submenu: refMenu(info, tagRefs[0]) });
    else if (tagRefs.length > 1) branchOps.push({ label: 'Tags', submenu: tagRefs.map(r => ({ label: r.name, submenu: refMenu(info, r) })) });
  }

  const row = t.rowOf.get(c.hash) ?? 0;
  const parentRow = c.parents.map(p => t.rowOf.get(p)).find(p => p !== undefined);
  let childRow: number | undefined;
  for (let k = row - 1; k >= 0 && k > row - 2000; k--) if (t.commits[k].parents.includes(c.hash)) { childRow = k; break; }

  return [
    { label: 'Copy Revision Number', hint: 'Ctrl+C', run: a('copyRevision') },
    { label: 'Create Patch…', run: a('createPatch') },
    { label: 'Cherry-Pick', icon: 'debug-step-into', run: a('cherryPick') },
    { separator: true },
    checkout,
    commits.length === 2 ? { label: 'Compare Versions', run: a('compareVersions') } : undefined,
    single ? { label: 'Compare with Local', run: a('compareWithLocal') } : undefined,
    { separator: true },
    { label: 'Reset Current Branch to Here…', icon: 'discard', enabled: single, run: a('reset') },
    { label: single ? 'Revert Commit' : 'Revert Commits', enabled: !anyMerge, run: a('revert') },
    single ? { label: 'Undo Commit…', enabled: isHeadCommit && c.parents.length === 1, run: a('undoCommit') } : undefined,
    { separator: true },
    single ? { label: 'Edit Commit Message…', hint: 'F2', enabled: (editable || (isHeadCommit && info.head.operation === 'none')), run: a('reword') } : undefined,
    single ? { label: 'Fixup…', enabled: editable && hasChanges, run: a('fixup') } : undefined,
    single ? { label: 'Squash Into…', enabled: editable && hasChanges, run: a('squashInto') } : undefined,
    { label: single ? 'Drop Commit' : 'Drop Commits', enabled: editable, run: a('drop') },
    commits.length >= 2 ? { label: 'Squash Commits…', enabled: editable, run: a('squash') } : undefined,
    single ? { label: 'Interactively Rebase from Here…', enabled: editable, run: a('interactiveRebase') } : undefined,
    single ? { label: 'Push All up to Here…', enabled: allInHead && info.remotes.length > 0, run: a('pushUpTo') } : undefined,
    { separator: true },
    ...branchOps,
    { label: 'New Branch…', enabled: single, run: a('newBranch') },
    { label: 'New Tag…', enabled: single, run: a('newTag') },
    { separator: true },
    single ? { label: 'Go to Child Commit', hint: 'Left', enabled: childRow !== undefined, run: () => selectRow(t, childRow!) } : undefined,
    single ? { label: 'Go to Parent Commit', hint: 'Right', enabled: parentRow !== undefined, run: () => selectRow(t, parentRow!) } : undefined,
  ].filter(Boolean) as MenuItem[];
}

// =================================================================== branches panel

type BranchNode =
  | { kind: 'head' }
  | { kind: 'group'; label: string; type: 'local' | 'remote' | 'tags' | 'remoteName' }
  | { kind: 'folder'; label: string }
  | { kind: 'ref'; ref: Ref; label: string };

let branchSearch = '';
const branchTree = new Tree<BranchNode>({
  render: renderBranchNode,
  onActivate: n => {
    if (n.data.kind === 'ref') setFilter({ branches: [n.data.ref.name] });
    else if (n.data.kind === 'head') setFilter({ branches: ['HEAD'] });
  },
  onContextMenu: (nodes, x, y) => showMenu(branchMenu(nodes), x, y),
  onKey: (e, nodes) => {
    const refs = nodes.filter(n => n.data.kind === 'ref').map(n => (n.data as any).ref as Ref);
    if (e.key === 'Delete' && refs.length === 1 && active) { post({ type: 'action', id: 'delete', repo: active.repo, ref: refs[0].fullName }); return true; }
    if (e.key === 'F2' && refs.length === 1 && refs[0].type === 'local' && active) { post({ type: 'action', id: 'rename', repo: active.repo, ref: refs[0].fullName }); return true; }
    return false;
  },
  defaultExpanded: n => n.data.kind !== 'group' || n.data.type !== 'tags',
});

function selectedRefs(): Ref[] {
  const info = active && repoInfo(active.repo);
  const out: Ref[] = [];
  for (const n of branchTree.selectedNodes()) {
    if (n.data.kind === 'ref') out.push(n.data.ref);
    else if (n.data.kind === 'head' && info?.head.branch) {
      const r = info.refs.find(x => x.type === 'local' && x.name === info.head.branch);
      if (r) out.push(r);
    }
  }
  return out;
}

function branchMenu(nodes: TreeNode<BranchNode>[]): MenuItem[] {
  const info = active && repoInfo(active.repo);
  if (!info) return [];
  const refs = selectedRefs();
  if (refs.length === 1) {
    const r = refs[0];
    return [
      ...refMenu(info, r),
      { separator: true },
      r.type !== 'tag' ? { label: info.favorites.includes(r.name) ? 'Unmark as Favorite' : 'Mark as Favorite', icon: 'star-empty', run: () => post({ type: 'favorite', repo: info.root, name: r.name }) } : undefined,
      { label: 'Update Branch Filter in Log', run: () => setFilter({ branches: [r.name] }) },
      { label: 'Navigate Log to Selected Branch Head', run: () => reveal(r.hash) },
    ].filter(Boolean) as MenuItem[];
  }
  if (refs.length === 2) {
    const [x, y] = refs;
    return [
      { label: 'Compare Branches', run: () => post({ type: 'action', id: 'compareBranches', repo: info.root, a: x.name, b: y.name }) },
      { label: 'Show Files Diff', run: () => post({ type: 'action', id: 'showFilesDiff', repo: info.root, a: x.name, b: y.name }) },
    ];
  }
  if (nodes.length === 1 && nodes[0].data.kind === 'group' && nodes[0].data.type === 'remote') {
    return [{ label: 'Fetch', run: () => post({ type: 'action', id: 'fetch', repo: info.root }) }];
  }
  return [];
}

function renderBranchNode(node: TreeNode<BranchNode>, el: HTMLElement): void {
  const d = node.data;
  const info = active && repoInfo(active.repo);
  if (d.kind === 'head') { el.append(icon('target'), h('span.name', 'HEAD (Current Branch)')); return; }
  if (d.kind === 'group') { el.append(h('span.name', d.label)); return; }
  if (d.kind === 'folder') { el.append(icon('folder'), h('span.name', d.label)); return; }
  const r = d.ref;
  const isCur = r.type === 'local' && r.name === info?.head.branch;
  const fav = !!info?.favorites.includes(r.name);
  el.append(icon(r.type === 'tag' ? 'tag' : isCur ? 'target' : fav ? 'star-full' : 'git-branch'),
    h('span.name', { className: isCur ? 'branch-current' : '' }, d.label));
  el.title = r.name + (r.upstream ? ` → ${r.upstream}` : '');
  if (r.type === 'local' && (r.ahead || r.behind)) {
    const track = h('span.track');
    if (r.behind) track.append(h('span.in', `↙${r.behind > 99 ? '99+' : r.behind}`));
    if (r.ahead) track.append(h('span.out', ` ↗${r.ahead > 99 ? '99+' : r.ahead}`));
    el.append(track);
  }
}

function refTree(refs: Ref[], prefix: string, strip: number, info: LogRepoInfo): TreeNode<BranchNode>[] {
  const items = refs.map(r => ({ path: r.name.slice(strip), ref: r }));
  const nodes = buildPathTree<{ path: string; ref: Ref }, BranchNode>(items, prefix,
    name => ({ kind: 'folder', label: name }),
    it => ({ kind: 'ref', ref: it.ref, label: it.path.split('/').pop()! }),
    it => `ref:${it.ref.fullName}`);
  // current branch first, then favorites
  const rank = (n: TreeNode<BranchNode>) => (n.data.kind !== 'ref' ? 2 : n.data.ref.name === info.head.branch && n.data.ref.type === 'local' ? 0 : info.favorites.includes(n.data.ref.name) ? 1 : 3);
  const sortRec = (list: TreeNode<BranchNode>[]) => {
    list.sort((a, b) => rank(a) - rank(b));
    list.forEach(n => n.children && sortRec(n.children));
  };
  sortRec(nodes);
  return nodes;
}

function renderBranches(): void {
  const t = active;
  const info = t && repoInfo(t.repo);
  if (!t || !info || t.tab.kind !== 'log') return;
  if (!branchesPane.firstChild) {
    const search = h('input.search', { type: 'text', placeholder: 'Branch or tag' }) as HTMLInputElement;
    search.addEventListener('input', () => { branchSearch = search.value.trim().toLowerCase(); renderBranches(); });
    search.addEventListener('keydown', e => e.stopPropagation());
    const one = (fn: (r: Ref) => void) => () => { const r = selectedRefs()[0]; if (r) fn(r); };
    const act = (id: string) => one(r => post({ type: 'action', id, repo: active!.repo, ref: r.fullName }));
    branchesPane.append(
      h('div.toolbar',
        iconButton('chevron-left', 'Hide Git Branches', () => { ui.showBranches = false; saveUi(); activate(active); }),
        iconButton('add', 'New Branch', () => { const r = selectedRefs()[0]; post({ type: 'action', id: 'newBranch', repo: active!.repo, ref: r?.fullName }); }),
        iconButton('arrow-down', 'Update Selected', act('update')),
        iconButton('trash', 'Delete Branch', act('delete')),
        iconButton('git-compare', 'Compare with Current', act('compare')),
        iconButton('repo-fetch', 'Fetch', () => post({ type: 'action', id: 'fetch', repo: active!.repo })),
        iconButton('star-empty', 'Mark/Unmark As Favorite', one(r => post({ type: 'favorite', repo: active!.repo, name: r.name }))),
        iconButton('target', 'Navigate Log to Selected Branch Head', one(r => reveal(r.hash))),
        h('span.spacer'),
        iconButton('expand-all', 'Expand All', () => branchTree.expandAll()),
        iconButton('collapse-all', 'Collapse All', () => branchTree.collapseAll()),
      ),
      search, branchTree.el);
  }
  const match = (r: Ref) => !branchSearch || r.name.toLowerCase().includes(branchSearch);
  const locals = info.refs.filter(r => r.type === 'local' && match(r));
  const remotes = info.refs.filter(r => r.type === 'remote' && match(r));
  const tags = info.refs.filter(r => r.type === 'tag' && match(r));
  const roots: TreeNode<BranchNode>[] = [];
  if (!branchSearch) roots.push({ id: 'head', data: { kind: 'head' } });
  roots.push({ id: 'g:local', data: { kind: 'group', label: 'Local', type: 'local' }, children: refTree(locals, 'l:', 0, info) });
  if (remotes.length) {
    roots.push({
      id: 'g:remote', data: { kind: 'group', label: 'Remote', type: 'remote' },
      children: info.remotes.filter(n => remotes.some(r => r.remote === n)).map(name => ({
        id: `g:remote:${name}`, data: { kind: 'group' as const, label: name, type: 'remoteName' as const },
        children: refTree(remotes.filter(r => r.remote === name), `r:${name}:`, name.length + 1, info),
      })),
    });
  }
  if (tags.length) roots.push({ id: 'g:tags', data: { kind: 'group', label: 'Tags', type: 'tags' }, children: refTree(tags.slice().reverse(), 't:', 0, info) });
  branchTree.setRoots(roots);
}

// =================================================================== details pane

type FileNode = { kind: 'dir'; name: string } | { kind: 'file'; change: Change; commit: Commit };
let detailsTimer: number | undefined;

function scheduleDetails(): void {
  clearTimeout(detailsTimer);
  detailsTimer = window.setTimeout(renderDetails, 60);
}

function fileDatas(nodes: TreeNode<FileNode>[]): Extract<FileNode, { kind: 'file' }>[] {
  const out: Extract<FileNode, { kind: 'file' }>[] = [];
  for (const n of nodes) for (const l of filesTree.leaves(n)) if (l.data.kind === 'file' && !out.includes(l.data)) out.push(l.data);
  return out;
}

function renderFileNode(node: TreeNode<FileNode>, el: HTMLElement, expanded: boolean): void {
  const d = node.data;
  if (d.kind === 'dir') { el.append(folderIcon(d.name, expanded) ?? '', h('span.name', d.name)); return; }
  const c = d.change;
  el.classList.add(`st-${c.status}`, 'st');
  el.title = c.oldPath ? `${c.path} (moved from ${c.oldPath})` : c.path;
  el.append(fileIcon(c.path), h('span.name', c.path.split('/').pop()!));
}

function openDiff(d: Extract<FileNode, { kind: 'file' }>, preview: boolean): void {
  if (!active) return;
  post({ type: 'diff', repo: active.repo, change: d.change, from: d.commit.parents[0], to: d.commit.hash, preview });
}

function fileAction(id: string, datas: Extract<FileNode, { kind: 'file' }>[]): void {
  if (!active || !datas.length) return;
  post({ type: 'action', id, repo: active.repo, commits: [datas[0].commit], changes: datas.filter(d => d.commit === datas[0].commit).map(d => d.change) });
}

function fileMenu(nodes: TreeNode<FileNode>[]): MenuItem[] {
  const f = fileDatas(nodes);
  if (!f.length) return [];
  const a = (id: string) => () => fileAction(id, f);
  return [
    { label: 'Show Diff', hint: 'Enter', icon: 'diff', run: () => openDiff(f[0], false) },
    { label: 'Compare with Local', run: a('compareFileWithLocal') },
    { label: 'Compare Before with Local', enabled: f[0].commit.parents.length > 0, run: a('compareBeforeWithLocal') },
    { label: 'Edit Source', hint: 'F4', run: a('openFile') },
    { label: 'Open Repository Version', run: a('openRepositoryVersion') },
    { separator: true },
    { label: 'Revert Selected Changes', icon: 'discard', run: a('revertChanges') },
    { label: 'Cherry-Pick Selected Changes', run: a('cherryPickChanges') },
    { label: 'Get from Revision', run: a('getFromRevision') },
    { label: 'History Up to Here', icon: 'history', enabled: f.length === 1, run: a('fileHistory') },
    { label: 'Annotate', enabled: f.length === 1 && f[0].change.status !== 'deleted', run: a('annotate') },
  ];
}

function renderDetails(): void {
  const t = active;
  clear(info);
  if (!t) return;
  const commits = selectedCommits(t);
  if (!filesToolbar.firstChild) {
    filesToolbar.append(
      iconButton('diff', 'Show Diff', () => { const f = fileDatas(filesTree.selectedNodes())[0]; if (f) openDiff(f, false); }),
      iconButton('discard', 'Revert Selected Changes', () => fileAction('revertChanges', fileDatas(filesTree.selectedNodes()))),
      iconButton('history', 'History Up to Here', () => fileAction('fileHistory', fileDatas(filesTree.selectedNodes()))),
      h('span.spacer'),
      iconButton('expand-all', 'Expand All', () => filesTree.expandAll()),
      iconButton('collapse-all', 'Collapse All', () => filesTree.collapseAll()),
    );
  }
  if (!commits.length) {
    filesTree.setRoots([]);
    filesEmpty.textContent = 'Select commit to view changes';
    filesEmpty.classList.remove('hidden');
    info.append(h('div.muted', 'No commits selected'));
    return;
  }
  const shown = commits.slice(0, 50);
  const missing = shown.filter(c => !detailsCache.has(key(t.repo, c.hash))).map(c => c.hash);
  if (missing.length) post({ type: 'details', repo: t.repo, hashes: missing });

  // ---- files: union of the selected commits' changes (newest commit wins per path)
  const byPath = new Map<string, { change: Change; commit: Commit }>();
  let loaded = true;
  for (const c of shown) {
    const d = detailsCache.get(key(t.repo, c.hash));
    if (!d) { loaded = false; continue; }
    for (const ch of d.changes) if (!byPath.has(ch.path)) byPath.set(ch.path, { change: ch, commit: c });
  }
  const items = [...byPath.values()].map(v => ({ path: v.change.path, ...v }));
  const nodes = buildPathTree<(typeof items)[number], FileNode>(items, 'd:',
    name => ({ kind: 'dir', name }),
    it => ({ kind: 'file', change: it.change, commit: it.commit }),
    it => `f:${it.commit.hash}:${it.path}`);
  filesTree.setRoots(nodes);
  filesEmpty.classList.toggle('hidden', items.length > 0);
  filesEmpty.textContent = loaded ? 'No changes' : 'Loading…';

  // ---- commit info
  if (commits.length > shown.length) info.append(h('div.muted', `(showing ${shown.length} of ${commits.length} selected commits)`));
  const rinfo = repoInfo(t.repo);
  for (const c of shown) {
    const d = detailsCache.get(key(t.repo, c.hash));
    const block = h('div.commit-block');
    block.append(h('div.subject', c.subject));
    const body = d ? d.body.slice(d.body.indexOf('\n') + 1).trim() : '';
    if (d && d.body.includes('\n') && body) block.append(h('div.body', body));
    const dt = new Date(c.authorDate * 1000);
    const dateStr = `${dt.toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' })} at ${dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
    block.append(h('div.meta', h('span.hash', shortHash(c.hash)), ' ', h('b', c.author), ` <${c.email}> on ${dateStr}`));
    if (c.committer !== c.author) block.append(h('div.meta', `committed by ${c.committer}${c.commitDate !== c.authorDate ? ` on ${fullDate(c.commitDate)}` : ''}`));
    else if (Math.abs(c.commitDate - c.authorDate) > 60) block.append(h('div.meta', `committed on ${fullDate(c.commitDate)}`));
    const refs = refMap.get(c.hash) ?? [];
    if (refs.length || rinfo?.head.hash === c.hash) {
      const chips = h('div.ref-chips');
      if (rinfo?.head.hash === c.hash) chips.append(refChip({ name: 'HEAD', type: 'head' }));
      for (const r of refs) chips.append(refChip({ name: r.name, type: r.type }));
      block.append(chips);
    }
    const contained = h('div.contained');
    if (!d?.containedIn) contained.textContent = 'In branches: loading…';
    else if (!d.containedIn.length) contained.textContent = 'Not in any branch';
    else {
      const all = d.containedIn;
      const renderList = (expanded: boolean) => {
        clear(contained);
        const list = expanded ? all : all.slice(0, 6);
        contained.append(`In ${plural(all.length, 'branch', 'branches')}: ${list.join(', ')}`);
        if (all.length > 6) contained.append(expanded ? ' ' : '… ', h('a.link', { onclick: () => renderList(!expanded) }, expanded ? 'Hide' : 'Show all'));
      };
      renderList(false);
    }
    block.append(contained);
    info.append(block);
  }
}

const key = (repo: string, hash: string) => `${repo}\n${hash}`;

// =================================================================== reveal

function reveal(hash: string): void {
  const t = active;
  if (!t) return;
  const row = t.rowOf.get(hash);
  if (row !== undefined) {
    selectRow(t, row, undefined, true);
    table.el.focus();
    return;
  }
  const f = t.filter;
  const filtered = !!(f.text || f.users.length || f.branches.length || f.after || f.before || f.paths.length);
  if (filtered && t.tab.kind === 'log' && !t.pendingReveal) {
    t.filter = emptyFilter();
    renderToolbar();
    t.pendingReveal = { hash, tries: 0 };
    load(t, true);
    return;
  }
  const tries = t.pendingReveal?.tries ?? 0;
  if (t.hasMore && tries < 15) {
    t.pendingReveal = { hash, tries: tries + 1 };
    if (!t.loading) load(t, false);
  } else {
    t.pendingReveal = undefined;
  }
}

// =================================================================== messages

function refsSignature(r: LogRepoInfo): string {
  return JSON.stringify([r.head.hash, r.head.branch, r.refs.map(x => [x.fullName, x.hash])]);
}

window.addEventListener('message', e => {
  const m = e.data;
  switch (m.type) {
    case 'init': {
      repos = m.repos;
      pageSize = m.config.pageSize;
      const mainRepo = m.active ?? repos[0]?.root ?? '';
      tabs = [makeTab({ id: 'main', title: 'Log', repo: mainRepo, filter: {}, kind: 'log', closable: false }), ...(m.tabs as LogTab[]).map(makeTab)];
      for (const t of tabs) { const r = repoInfo(t.repo); if (r) t.refsSig = refsSignature(r); load(t, true); }
      activate(tabs[0]);
      break;
    }
    case 'repos': {
      repos = m.repos;
      for (const t of tabs) {
        if (!repoInfo(t.repo) && t.tab.kind === 'log') t.repo = repos[0]?.root ?? '';
        const r = repoInfo(t.repo);
        const sig = r ? refsSignature(r) : '';
        if (sig !== t.refsSig) {
          t.refsSig = sig;
          for (const [k, d] of detailsCache) if (k.startsWith(t.repo + '\n')) d.containedIn = undefined;
          load(t, true);
        }
      }
      if (active) {
        refMap = repoInfo(active.repo) ? refsByHash(repoInfo(active.repo)!) : new Map();
        renderBranches();
        if (repos.length > 1) renderToolbar();
        table.invalidate();
      } else if (tabs.length) activate(tabs[0]);
      break;
    }
    case 'commits': {
      const t = tabs.find(x => x.tab.id === m.tab);
      if (!t || m.req !== t.req) break;
      t.loading = false;
      t.error = m.error;
      t.commits = m.skip === 0 ? m.commits : [...t.commits, ...m.commits];
      t.hasMore = m.hasMore;
      rebuild(t);
      for (const hsh of [...t.selected]) if (!t.rowOf.has(hsh)) t.selected.delete(hsh);
      if (t === active) {
        table.setCount(rowCount(t));
        renderEmpty();
        if (t.pendingReveal) reveal(t.pendingReveal.hash);
        else if (!t.selected.size && t.commits.length && t.tab.kind !== 'log') selectRow(t, 0);
        scheduleDetails();
      }
      break;
    }
    case 'details': {
      const d = m.details as CommitDetails;
      const prev = detailsCache.get(key(m.repo, d.hash));
      detailsCache.set(key(m.repo, d.hash), { ...d, containedIn: prev?.containedIn });
      if (active?.selected.has(d.hash)) scheduleDetails();
      break;
    }
    case 'contained': {
      const d = detailsCache.get(key(m.repo, m.hash));
      if (d) { d.containedIn = m.containedIn; if (active?.selected.has(m.hash)) scheduleDetails(); }
      break;
    }
    case 'rangeChanges':
      rangeCache.set(m.key, m.changes);
      break;
    case 'openTab': {
      const tab = m.tab as LogTab;
      let t = tabs.find(x => x.tab.id === tab.id);
      if (!t) { t = makeTab(tab); tabs.push(t); }
      else { t.tab = tab; t.commits = []; t.selected.clear(); }
      load(t, true);
      activate(t);
      break;
    }
    case 'reveal': {
      const t = tabs[0];
      if (!t) break;
      if (t.repo !== m.repo && repoInfo(m.repo)) { t.repo = m.repo; t.filter = emptyFilter(); t.commits = []; activate(t); t.pendingReveal = { hash: m.hash, tries: 0 }; load(t, true); break; }
      if (active !== t) activate(t);
      reveal(m.hash);
      break;
    }
    case 'filterValue': {
      const t = tabs.find(x => x.tab.id === m.tab);
      if (!t || t !== active) break;
      if (m.key === 'users') setFilter({ users: m.value });
      else if (m.key === 'paths') setFilter({ paths: m.value });
      else if (m.key === 'branches') setFilter({ branches: m.value });
      else if (m.key === 'date') {
        const { after, before } = m.value;
        const label = after && before ? `${isoDate(after)}-${isoDate(before)}` : after ? `Since ${isoDate(after)}` : before ? `Until ${isoDate(before)}` : undefined;
        setFilter({ after, before, dateLabel: label });
      }
      break;
    }
  }
});

post({ type: 'ready' });
