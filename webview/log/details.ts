// The details pane: the changed files of the selected commits, and what the commits say about themselves.
import type { Change, CommitDetails } from '../../src/common/types';
import type { LogActionId, LogCommit } from '../../src/common/protocol';
import { clear, cmdKey, h, iconButton, kb, linkButton, splitter } from '../shared/dom';
import { fileIcon, folderIcon, statusBadge } from '../shared/fileIcon';
import { fullDate, plural, shortHash } from '../shared/format';
import { MenuItem, showDropdown, showMenu } from '../shared/menu';
import { buildPathTree, Tree, TreeNode } from '../shared/tree';
import { detailsPane } from './layout';
import { fileMenuState } from './menuState';
import { refChip } from './refs';
import {
  active, containedAsked, containedFailed, detailsCache, idOf, key, multiRepo, panes, post,
  refMap, repoColor, repoInfo, saveUi, selectedCommits, ui,
} from './state';

const filesToolbar = h('div.toolbar');
export const filesTree = new Tree<FileNode>({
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
export const info = h('div.info');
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

/**
 * A changed file of the selected commits. `commit` is the newest of them that changed it; when several did,
 * `commits` are all of these (newest first) and `change` is what they did together: the diff goes from
 * before the oldest (`from`) to the newest.
 */
type FileNode = { kind: 'dir'; name: string } | { kind: 'file'; change: Change; commit: LogCommit; from?: string; commits?: LogCommit[] };
type FileData = Extract<FileNode, { kind: 'file' }>;

const SEVERAL = 'Several of the selected commits changed the file: select one commit';
let detailsTimer: number | undefined;

export function scheduleDetails(): void {
  clearTimeout(detailsTimer);
  detailsTimer = window.setTimeout(renderDetails, 60);
}

export function fileDatas(nodes: TreeNode<FileNode>[]): Extract<FileNode, { kind: 'file' }>[] {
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

  // a list names the directory beside the file, and the repository when the commits are of several
  const dir = [shownChanges.repo ? '' : repoInfo(d.commit.repo)?.name, c.path.slice(0, Math.max(0, c.path.lastIndexOf('/')))];
  if (ui.flatFiles && dir.some(Boolean)) {
    el.append(h('span.desc', dir.filter(Boolean).join('/')));
  }

  if (d.commits) {
    el.title += `\nChanged by ${d.commits.length} of the selected commits: the diff shows what they did together`;
    el.append(h('span.count', `${d.commits.length} commits`));
  }

  el.append(statusBadge(c.status));
}

export function openDiff(d: Extract<FileNode, { kind: 'file' }>, preview: boolean): void {
  if (!active) {
    return;
  }
  post({ type: 'diff', repo: d.commit.repo, change: d.change, from: d.commits ? d.from : d.commit.parents[0], to: d.commit.hash, preview });
}

function fileAction(id: LogActionId, datas: Extract<FileNode, { kind: 'file' }>[]): void {
  if (!active || !datas.length) {
    return;
  }
  const acted = actedOn(datas);
  post({
    type: 'action',
    id,
    repo: datas[0].commit.repo,
    commits: [datas[0].commit],
    changes: acted.map(d => d.change),
    // where the change of a file starts when several commits made it
    files: id === 'getFromBefore' ? acted.map(d => ({ change: d.change, commit: d.commit, from: d.from })) : undefined,
  });
}

/** The files of the selection an action acts on: those of one commit. */
const actedOn = (f: Extract<FileNode, { kind: 'file' }>[]) => f.filter(d => d.commit === f[0].commit);

let localRequest: { req: number; show(existing: string[]): void } | undefined;

/** The extension tells which of the files exist in the working tree: the file menu that waited for it opens. */
export function localFilesKnown(req: number, existing: string[]): void {
  if (localRequest && localRequest.req === req) {
    const pending = localRequest;
    localRequest = undefined;
    pending.show(existing);
  }
}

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
  const a = (id: LogActionId) => () => fileAction(id, f);
  const can = fileMenuState(f[0].commit, actedOn(f).map(d => d.change), local);
  // what one commit did to a file can be reverted or cherry-picked, not what several did together
  const oneCommit = actedOn(f).some(d => d.commits) ? { enabled: false, reason: SEVERAL } : {};

  return [
    // what shows the file: nothing changes
    { label: 'Show Diff', hint: 'Ctrl+D', icon: 'diff', run: () => openDiff(f[0], false) },
    { label: 'Jump to Source', hint: 'F4', enabled: can.editSource, run: a('openFile') },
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
    { label: 'Restore from Commit Before…', run: a('getFromBefore') },
  ];
}

const fileButtons = {
  diff: iconButton('diff', `Show Diff (${kb('Ctrl+D')})`, () => {
    const f = fileDatas(filesTree.selectedNodes())[0];
    if (f) {
      openDiff(f, false);
    }
  }),
  source: iconButton('go-to-file', 'Jump to Source (F4)', () => fileAction('openFile', fileDatas(filesTree.selectedNodes()))),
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
  fileButtons.source.disabled = !f.length;
  fileButtons.history.disabled = !f.length || !fileMenuState(f[0].commit, actedOn(f).map(d => d.change), new Set()).fileHistory;

  // the Changes view lists the files of one repository
  fileButtons.changes.disabled = !shownChanges.repo || !shownChanges.files.length;
}

export function renderDetails(): void {
  const t = active;
  clear(info);
  if (!t) {
    return;
  }

  const commits = selectedCommits(t);

  if (!filesToolbar.firstChild) {
    filesToolbar.append(
      fileButtons.diff, fileButtons.source, fileButtons.history,
      h('span.spacer'),
      fileButtons.changes,
      iconButton('eye', 'View Options', e => showDropdown(e.currentTarget as HTMLElement, [
        { label: 'Group By', enabled: false },
        { label: 'Directory', checked: !ui.flatFiles, run: () => {
          ui.flatFiles = !ui.flatFiles;
          saveUi();
          renderDetails();
        } },
      ])),
      iconButton('expand-all', 'Expand All', () => filesTree.expandAll()),
      iconButton('collapse-all', 'Collapse All', () => filesTree.collapseAll()),
      iconButton('chevron-right', 'Hide Details', () => {
        ui.showDetails = false;
        saveUi();
        panes.activate(active);
      }),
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
  const leafId = (it: (typeof items)[number]) => `f:${idOf(it.data.commit)}:${it.path}`;
  const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const nodes: TreeNode<FileNode>[] = ui.flatFiles
    ? items
      .sort((a, b) => fileName(a.path).localeCompare(fileName(b.path)) || a.path.localeCompare(b.path))
      .map(it => ({ id: leafId(it), data: it.data }))
    : buildPathTree<(typeof items)[number], FileNode>(items, 'd:', name => ({ kind: 'dir', name }), it => it.data, leafId);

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
