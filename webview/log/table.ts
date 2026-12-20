// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the drawing of the graph cells (graphSvg).
//   platform/vcs-log/impl/src/com/intellij/vcs/log/paint/SimpleGraphCellPainter.kt
//   platform/vcs-log/impl/src/com/intellij/vcs/log/paint/HeadNodePainter.kt
//   platform/vcs-log/impl/src/com/intellij/vcs/log/paint/PaintParameters.java
// Rewritten in TypeScript and modified for Idem Git.

// The commit table: loading its commits, its rows with the graph, the selection and the keyboard.
import type { LogCommit, LogLoadPart, LogRepoInfo } from '../../src/common/protocol';
import { clear, cmdKey, h, icon, isDark, linkButton, setupEmptyState } from '../shared/dom';
import { prettyDate, shortHash } from '../shared/format';
import { VirtualList } from '../shared/list';
import { showMenu } from '../shared/menu';
import { isSelectAll } from '../shared/selectAll';
import { gitFilter, rebuild, relatedRows } from './commits';
import { fileDatas, filesTree, openDiff, scheduleDetails } from './details';
import { graphColor } from './graph';
import { emptyMsg, loadingBar, mainPane } from './layout';
import { commitAction, commitMenu } from './menu';
import { groupRefs, renderLabels } from './refs';
import { commitNear, listIndexOf, rowAt, sectionOf, sectionText } from './sections';
import {
  active, COL, emptyFilter, hidingFilters, idOf, initialized, isFiltered, key, multiRepo,
  pageSize, panes, post, R, refMap, repoColor, repoInfo, repos,
  ROW, rowCount, saveFilters, selectedCommits, setup, shownRepos, TabState, ui,
} from './state';

export const table = new VirtualList(ROW, renderRow, 'log-table');
table.el.setAttribute('role', 'listbox');
table.el.setAttribute('aria-multiselectable', 'true');
table.el.setAttribute('aria-label', 'Commits');
mainPane.append(table.el);

/** Loads a page of a tab; with `to`, all the commits up to that one in a single request. */
export function load(t: TabState, reset: boolean, to?: { repo: string; hash: string }, filterChanged = false): void {
  const shown = shownRepos(t);
  if (!shown.length) {
    return;
  }

  t.req++;
  t.loading = true;
  t.moreError = undefined;
  t.reloading = reset;
  if (reset && filterChanged) {
    t.searched = undefined;
  }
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
      parts.push({
        repo: info.root, filter, skip: reset ? 0 : n, count: reset ? Math.max(pageSize, Math.min(n, 20000)) : pageSize,
        ...(t.tab.sides ? { sides: true } : {}),
      });
    }
  }

  post({ type: 'load', tab: t.tab.id, req: t.req, append: !reset, parts, reveal: to });

  if (t === active) {
    renderEmpty();
    renderLoading();
  }
}

let loadingTimer: ReturnType<typeof setTimeout> | undefined;

/** The shown rows are being replaced, or the log loads on to a commit it goes to, whose row is far below them. */
const busy = (t: TabState | undefined) => !!t && t.loading && (!!t.reloading || !!t.pendingReveal) && t.commits.length > 0;

/**
 * While the shown tab loads its commits anew, the rows of before stay: a stripe tells that they are being
 * replaced, and they are dimmed when they belong to another filter. Not for a load that is over at once.
 * The stripe also runs while the log loads on to a commit it goes to.
 */
export function renderLoading(): void {
  const t = active;
  if (!t || !busy(t)) {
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
    if (!now || !busy(now)) {
      return;
    }

    loadingBar.classList.add('on');
    table.el.classList.toggle('stale', !!now.stale);
  }, 200);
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

export function renderEmpty(): void {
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
    emptyMsg.append(icon('loading', 'spin'), t.searched ? ` ${searchProgress(t)}` : ' Loading…');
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
        : t.tab.sides ? `${t.tab.sides[0]} and ${t.tab.sides[1]} have the same commits`
        : 'No commits');
    }
  }
}

/** What the list says while a search through the changed lines goes on. */
function searchProgress(t: TabState): string {
  const { done, total } = t.searched!;
  return `Searching the changes… ${done.toLocaleString()} of ${total.toLocaleString()} commits`;
}

function resetFilters(): void {
  if (!active) {
    return;
  }

  active.filter = emptyFilter();
  saveFilters();
  panes.renderToolbar();
  load(active, true, undefined, true);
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

function renderRow(index: number): HTMLElement {
  const t = active!;
  const at = rowAt(t.sections, t.commits.length, index);
  return at.kind === 'commit' ? renderCommit(t, at.commit) : at.kind === 'section' ? renderSection(t, at.section) : renderMore(t);
}

/** The header of a section of a comparison: its branch and how many commits it has that the other one lacks. */
function renderSection(t: TabState, index: number): HTMLElement {
  const s = t.sections![index];
  const row = h(
    'div.section-row',
    { role: 'presentation', title: s.collapsed ? 'Expand' : 'Collapse' },
    icon(s.collapsed ? 'chevron-right' : 'chevron-down'),
    h('span.section-name', s.name),
    h('span.muted.ellipsis', sectionText(s, t.hasMore, isFiltered(t.filter))),
  );
  row.addEventListener('click', () => toggleSection(t, index));
  return row;
}

/** Collapses or expands a section. What is selected in a section that collapses is not selected any more. */
function toggleSection(t: TabState, index: number): void {
  t.collapsed[index] = !t.collapsed[index];
  rebuild(t);

  const hidden = (id: string | undefined) => id !== undefined && listIndexOf(t.sections, t.rowOf.get(id) ?? -1) < 0;
  for (const id of [...t.selected].filter(hidden)) {
    t.selected.delete(id);
  }
  t.focus = hidden(t.focus) ? undefined : t.focus;
  t.anchor = hidden(t.anchor) ? undefined : t.anchor;

  table.setCount(rowCount(t));
  syncSelection(t);
  scheduleDetails();
}

/** The row at the end of a list that goes on: more commits are loading, or could not be loaded. */
function renderMore(t: TabState): HTMLElement {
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

  return h('div.loading-row', icon('loading', 'spin'), t.searched ? searchProgress(t) : 'Loading more commits…');
}

function renderCommit(t: TabState, i: number): HTMLElement {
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
    showMenu(commitMenu(t, goToRelated), e.clientX, e.clientY);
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

export function selectRow(t: TabState, i: number, e?: MouseEvent | KeyboardEvent, center = false): void {
  i = Math.max(0, Math.min(t.commits.length - 1, i));
  const c = t.commits[i];
  if (!c) {
    return;
  }

  const id = idOf(c);

  // a commit of a collapsed section: the section opens
  const section = t.sections ? sectionOf(t.sections, i) : -1;
  if (t.collapsed[section]) {
    t.collapsed[section] = false;
    rebuild(t);
    table.setCount(rowCount(t));
  }

  // the commits of the two branches of a comparison are not selected together: what they changed does not add up
  const there = (other: string | undefined) => other !== undefined && t.rowOf.has(other)
    && (!t.sections || sectionOf(t.sections, t.rowOf.get(other)!) === section);
  if (t.sections && ![...t.selected].every(there)) {
    t.selected.clear();
  }

  if (e?.shiftKey && there(t.anchor)) {
    const a = t.rowOf.get(t.anchor!)!;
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
  table.scrollToIndex(listIndexOf(t.sections, i), center);
  syncSelection(t);
  scheduleDetails();
}

/** Selects the first commit that is shown, if there is one. */
export function selectFirst(t: TabState): void {
  const first = commitNear(t.sections, t.commits.length, 0, 1);
  if (first !== undefined) {
    selectRow(t, first);
  }
}

function syncSelection(t: TabState): void {
  table.eachRow((index, el) => {
    const at = rowAt(t.sections, t.commits.length, index);
    if (at.kind !== 'commit') {
      return;
    }

    const on = t.selected.has(idOf(t.commits[at.commit]));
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

table.onRangeChange = (_first, last) => {
  const t = active;
  if (t && t.hasMore && !t.loading && !t.moreError && last >= rowCount(t) - 50) {
    load(t, false);
  }
};

/**
 * Selects all commits of the tab that are loaded, as Ctrl+A does. In a comparison: the commits of the list the
 * keyboard is in, the first one before a commit was gone to, and none of a list that is collapsed.
 */
export function selectAllCommits(t: TabState): void {
  const cur = t.focus !== undefined ? t.rowOf.get(t.focus) ?? 0 : 0;
  const s = t.sections?.[sectionOf(t.sections, cur)];
  if (s?.collapsed) {
    return;
  }

  for (const c of s ? t.commits.slice(s.start, s.start + s.count) : t.commits) {
    t.selected.add(idOf(c));
  }

  syncSelection(t);
  scheduleDetails();
}

table.el.addEventListener('keydown', e => {
  const t = active;
  if (!t || !t.commits.length) {
    return;
  }

  if (isSelectAll(e)) {
    selectAllCommits(t);
    e.preventDefault();
    return;
  }

  const cur = t.focus !== undefined ? t.rowOf.get(t.focus) ?? -1 : -1;
  // by rows of the list: the keys go past the headers of the sections of a comparison
  const at = cur < 0 ? -1 : listIndexOf(t.sections, cur);
  const go = (index: number, dir: 1 | -1) => {
    const i = commitNear(t.sections, t.commits.length, index, dir);
    if (i !== undefined) {
      selectRow(t, i, e);
    }

    e.preventDefault();
  };

  switch (e.key) {
    case 'ArrowDown':
      go(at + 1, 1);
      break;
    case 'ArrowUp':
      go(at < 0 ? 0 : at - 1, -1);
      break;
    case 'PageDown':
      go(at + table.pageSize(), 1);
      break;
    case 'PageUp':
      go(at - table.pageSize(), -1);
      break;
    case 'Home':
      go(0, 1);
      break;
    case 'End':
      go(rowCount(t), -1);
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
        showMenu(commitMenu(t, goToRelated), r.left + 80, r.top + 40);
        e.preventDefault();
      }
      break;
  }
});

/**
 * Goes to a commit of the active tab, loading the log up to it when needed. Filters stay as they are: when
 * they hide the commit, or the log lacks it, the extension says so and offers a way to it. A Repository filter
 * that shows the repository of the commit hides nothing: with that one alone, the commit is not found.
 */
export function reveal(repo: string, hash: string, label?: string): void {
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
  // several repositories a further page may be needed, as their list ends where one of them runs out. A search
  // through the changed lines gets there page by page, however many it takes: the extension has told by
  // then that the log has the commit.
  const tries = pending?.tries ?? 0;
  const searching = !!(t.filter.text && t.filter.inChanges) && tries > 0;
  if (t.hasMore && !pending?.missing && (tries < 15 || searching)) {
    t.pendingReveal = { repo, hash, tries: tries + 1, label };
    load(t, false, { repo, hash });
    return;
  }

  t.pendingReveal = undefined;
  post({ type: 'revealFailed', tab: t.tab.id, repo, hash, label, filtered: hidingFilters(t, repo) });
}
