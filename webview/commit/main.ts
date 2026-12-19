// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the commit problems, the commit message while amending, checking changes for a commit.
//   platform/vcs-impl/src/com/intellij/vcs/commit/CommitProgressPanel.kt
//   platform/vcs-impl/src/com/intellij/vcs/commit/AmendCommitHandlerImpl.kt
//   platform/vcs-impl/src/com/intellij/vcs/commit/ChangesViewCommitWorkflowHandler.kt
// Rewritten in TypeScript and modified for Idem Git.

import { fileIcon, folderIcon, statusBadge } from '../shared/fileIcon';
import { checkBox, clear, cmdKey, h, icon, iconButton, kb, linkButton, setupEmptyState, splitter, vscode } from '../shared/dom';
import { MenuItem, showDropdown, showMenu } from '../shared/menu';
import { buildPathTree, Tree, TreeNode } from '../shared/tree';
import { plural } from '../shared/format';
import type { CommitActionId, CommitToHost, CommitToWebview, CommitViewState, FileRef, RepoState } from '../../src/common/protocol';
import { isAddable, type Change } from '../../src/common/types';
import { noteIncluded, syncInclusion } from './inclusion';

type NodeData =
  | { kind: 'changes'; count: number }
  | { kind: 'unversioned'; count: number }
  | { kind: 'conflicts'; count: number }
  | { kind: 'repo'; repo: RepoState; count: number }
  | { kind: 'dir'; name: string; count: number }
  | { kind: 'file'; repo: RepoState; change: Change; display?: string };

interface Persisted {
  message: string;
  amend: boolean;
  /** What was typed before Amend replaced it with the commit's message. */
  draft?: string;
  signOff: boolean;
  runHooks: boolean;
  author: string;
  /** The checked files (and those that were checked once): a reload of the window does not check everything again. */
  inclusion?: { checked: string[]; known: string[] };
}

const api = vscode();
let state: CommitViewState = {
  repos: [],
  setup: { gitMissing: false, hasFolder: true },
  groupBy: 'directory',
  groupByRepository: true,
  partial: [],
};
/** Partially included files by tree node id. */
let partial = new Map<string, { included: number; total: number }>();
let history: string[] = [];
const saved: Persisted = { message: '', amend: false, signOff: false, runHooks: true, author: '', ...(api.getState() ?? {}) };
/** Changes that have been checked at some time (see inclusion.ts). */
const known = new Set<string>(saved.inclusion?.known ?? []);
/** What was checked before the page was loaded anew; taken over with the first list of changes. */
let restored: string[] | undefined = saved.inclusion?.checked;
let inclusionSaved = '';
let firstState = true;
/** The Commit… action was invoked: the state that comes with it checks the new changes. */
let includeNew = false;

const fileId = (repo: string, c: Change) => `${c.status === 'untracked' ? 'u' : 'f'}:${repo}\n${c.path}`;

// ------------------------------------------------------------------ DOM skeleton

const root = document.getElementById('root')!;
const banners = h('div');
// a line of its own above the buttons, so that what it says is never cut: it wraps in a narrow sidebar
const status = h('div.commit-status.muted', { role: 'status' });
const message = h('textarea', { placeholder: 'Commit Message', spellcheck: 'false' }) as HTMLTextAreaElement;
message.value = saved.message;
const amend = checkBox('Amend', saved.amend, on => toggleAmend(on), { title: 'Amend the last commit' });
// names the commit that Amend rewrites
const amendTarget = h('div.amend-target.muted.ellipsis.hidden');
const authorRow = h('div.row.commit-author.hidden');
const commitBtn = h('button.button.primary', { title: `Commit (${kb('Ctrl+Enter')})` }, 'Commit') as HTMLButtonElement;
const commitPushBtn = h('button.button', { title: `Commit and Push… (${kb('Ctrl+Alt+K')})` }, 'Commit and Push…') as HTMLButtonElement;

// after Fixup… in the Log the panel folds the checked changes into that commit instead of committing them
const fixupTarget = h('div.fixup-target.hidden');
const fixupBtn = h(
  'button.button.primary.hidden',
  { title: `Fold the checked changes into the commit (${kb('Ctrl+Enter')})` },
  'Fixup Commit',
) as HTMLButtonElement;
const cancelFixupBtn = h('button.button.hidden', { title: 'Back to committing' }, 'Cancel Fixup') as HTMLButtonElement;

const tree: Tree<NodeData> = new Tree<NodeData>({
  checkboxes: true,
  label: 'Changes',
  render: renderNode,
  onSelectionChange: () => updateToolbar(),
  // A click shows the diff in a preview tab where VS Code's lists open on a click (workbench.list.openMode);
  // a file in conflict has a merge to open instead, which takes a double click or Enter.
  onPreview: node => {
    const d = node.data;
    if (d.kind === 'file' && d.change.status !== 'conflict') {
      scheduleDiff(ref(d));
    }
  },
  onActivate: node => {
    clearTimeout(diffTimer);
    if (node.data.kind === 'file') {
      post({ type: 'diff', file: ref(node.data), preview: false });
    }
  },
  onContextMenu: (nodes, x, y) => showMenu(contextMenu(nodes), x, y),
  onCheckChange: (nodes, value) => {
    // (un)checking a file by hand makes it whole again: that file, not the ones that happen to be selected
    const touched = nodes.flatMap(n => tree.leaves(n)).filter(l => partial.has(l.id));
    if (touched.length) {
      for (const l of touched) {
        partial.delete(l.id);
      }
      post({ type: 'clearPartial', files: touched.map(l => ref(l.data as any)) });
      tree.refresh();
    }

    updateButtons();
  },
  isPartial: node => tree.checked.has(node.id) && partial.has(node.id),
  onKey: (e, nodes) => {
    const fileNodes = nodes.flatMap(n => tree.leaves(n)).filter(n => n.data.kind === 'file');
    const refs = fileNodes.map(n => ref(n.data as any));

    if (e.key === 'F4' && refs.length) {
      // Jump to Source: a deleted file has none (the entry of the menu is disabled for it)
      fileNodes.filter(n => (n.data as any).change?.status !== 'deleted').forEach(n => post({ type: 'open', file: ref(n.data as any) }));
      return true;
    }

    if (e.key === 'd' && cmdKey(e) && refs.length) {
      post({ type: 'diff', file: refs[0], preview: false });
      return true;
    }

    if (e.key === 'Delete') {
      if (canDelete(fileNodes.map(n => n.data as Extract<NodeData, { kind: 'file' }>))) {
        action('delete', refs);
      }
      return true;
    }

    // the code of the key: with Alt, macOS gives the key another character
    if (e.code === 'KeyZ' && cmdKey(e) && e.altKey && refs.length) {
      action('rollback', refs);
      return true;
    }

    return false;
  },
  defaultExpanded: n => n.data.kind !== 'unversioned' || n.data.count <= 50,
});

// Discard and Stash act on the selection (the rows that are highlighted), as the context menu does: the checkboxes
// only say what the commit takes
const rollbackBtn = iconButton('discard', 'Discard Changes of the Selected Files…', () => action('rollback', selectedFiles()));
const diffBtn = iconButton('diff', `Show Diff (${kb('Ctrl+D')})`, () => {
  const f = selectedFiles()[0];
  if (f) {
    post({ type: 'diff', file: f, preview: false });
  }
});
const sourceBtn = iconButton('go-to-file', 'Jump to Source (F4)', () => {
  for (const f of selectedFiles()) {
    post({ type: 'open', file: f });
  }
});
const stashBtn = iconButton(
  'archive',
  'Stash the Selected Files…',
  () => action('stash', stashable(fileNodesOf(tree.selectedNodes())).map(ref)),
);

const toolbar = h('div.toolbar',
  diffBtn,
  sourceBtn,
  rollbackBtn,
  stashBtn,
  h('span.spacer'),
  iconButton('refresh', 'Refresh', () => post({ type: 'refresh' })),
  iconButton('eye', 'View Options', e => showDropdown(e.currentTarget as HTMLElement, [
    { label: 'Group By', enabled: false },
    {
      label: 'Directory',
      checked: state.groupBy === 'directory',
      run: () => post({ type: 'setGroupBy', value: state.groupBy === 'directory' ? 'none' : 'directory' }),
    },
    {
      label: 'Repository',
      checked: state.groupByRepository,
      run: () => post({ type: 'setGroupByRepository', value: !state.groupByRepository }),
    },
  ])),
  iconButton('expand-all', 'Expand All', () => tree.expandAll()),
  iconButton('collapse-all', 'Collapse All', () => tree.collapseAll()),
);

const options = h('div.commit-options',
  amend.el,
  iconButton('history', 'Commit Message History', e => showDropdown(e.currentTarget as HTMLElement,
    history.length
      ? history.map(m => ({ label: m.split('\n')[0].slice(0, 80), run: () => setMessage(m) }))
      : [{ label: 'No commit message history', enabled: false }])),
  h('span', { style: 'flex:1' }),
  iconButton('gear', 'Show Commit Options', e => showDropdown(e.currentTarget as HTMLElement, [
    { label: 'Git', enabled: false },
    { label: 'Author…', checked: !!saved.author, run: editAuthor },
    {
      label: 'Sign-off commit',
      checked: saved.signOff,
      run: () => {
        saved.signOff = !saved.signOff;
        persist();
      },
    },
    { separator: true },
    { label: 'Commit Checks', enabled: false },
    {
      label: 'Run Git hooks',
      checked: saved.runHooks,
      run: () => {
        saved.runHooks = !saved.runHooks;
        persist();
      },
    },
  ])),
);

const panel = h('div.commit-panel',
  options,
  message,
  amendTarget,
  authorRow,
  fixupTarget,
  status,
  h('div.commit-buttons', commitBtn, commitPushBtn, fixupBtn, cancelFixupBtn),
);

const split = h('div.split-v');
root.append(h('div.commit-root', toolbar, banners, tree.el, split, panel));
splitter(split, panel, { vertical: true, invert: true, min: 110 });
split.addEventListener('mousedown', () => document.body.classList.add('v'));
document.addEventListener('mouseup', () => document.body.classList.remove('v'));

// ------------------------------------------------------------------ helpers

function post(m: CommitToHost): void { api.postMessage(m); }

function persist(): void {
  saved.message = message.value;
  api.setState(saved);
}

function ref(d: { repo: RepoState; change: Change }): FileRef { return { repo: d.repo.root, path: d.change.path }; }

function action(id: CommitActionId, files: FileRef[], extra: { repo?: string } = {}): void {
  post({ type: 'action', id, files, ...extra });
}

let diffTimer: number | undefined;
function scheduleDiff(file: FileRef): void {
  clearTimeout(diffTimer);
  diffTimer = window.setTimeout(() => post({ type: 'diff', file, preview: true }), 180);
}

function fileNodesOf(nodes: TreeNode<NodeData>[]): Extract<NodeData, { kind: 'file' }>[] {
  const seen = new Set<string>();
  const out: Extract<NodeData, { kind: 'file' }>[] = [];

  for (const n of nodes) {
    for (const l of tree.leaves(n)) {
      if (l.data.kind === 'file' && !seen.has(l.id)) {
        seen.add(l.id);
        out.push(l.data);
      }
    }
  }

  return out;
}

function selectedFiles(): FileRef[] { return fileNodesOf(tree.selectedNodes()).map(ref); }

function checkedFiles(): Extract<NodeData, { kind: 'file' }>[] {
  return tree.allLeaves().filter(l => l.data.kind === 'file' && l.checkable && tree.checked.has(l.id)).map(l => l.data as any);
}

/** What Stash takes of the selected files: a file in conflict cannot be stashed. */
function stashable<T extends { change: { status: string } }>(files: T[]): T[] {
  return files.filter(f => f.change.status !== 'conflict');
}

/** Ids of the changes of tracked files that can be committed: what Commit… and Check All check. */
function changeIds(): string[] {
  return state.repos.flatMap(r => r.changes.filter(c => c.status !== 'untracked' && c.status !== 'conflict').map(c => fileId(r.root, c)));
}

function setMessage(m: string): void {
  message.value = m;
  persist();
  updateButtons();
}

function setAmend(on: boolean): void {
  saved.amend = on;
  amend.set(on);
  persist();
  updateButtons();
}

/** The commit Amend is about, as the host told it, and the message that was loaded from it. */
let amendInfo: { repo: string; hash: string; subject: string; message: string } | undefined;
let amendRequested = '';
/** Amend was just ticked: the message of the commit replaces what is in the box. */
let amendReplaces = false;

/**
 * The repository whose last commit Amend rewrites: that of the checked files; without any, the one the
 * status bar names. Undefined when files of several repositories are checked, which one amend cannot take.
 */
function amendRepo(): string | undefined {
  const roots = [...new Set(checkedFiles().map(f => f.repo.root))];
  if (roots.length > 1) {
    return undefined;
  }

  return roots[0] ?? (state.repos.some(r => r.root === state.activeRepo) ? state.activeRepo : state.repos[0]?.root);
}

/** The Amend checkbox was (un)ticked by hand: the commit's message is loaded, and the draft comes back with unticking. */
function toggleAmend(on: boolean): void {
  if (on) {
    amendReplaces = true;
    amendRequested = '';
    amendInfo = undefined;
    saved.draft = message.value.trim() ? message.value : undefined;
  } else {
    // back to what was being written, unless the loaded message was edited into something to keep
    if (saved.draft !== undefined && amendInfo && message.value === amendInfo.message) {
      message.value = saved.draft;
    }
    saved.draft = undefined;
  }

  setAmend(on);
}

/** Asks for the commit to amend when it is not the one that is shown, and names it below the message. */
function syncAmend(): void {
  const root = saved.amend && !state.fixup ? amendRepo() : undefined;
  const repo = state.repos.find(r => r.root === root);
  const shown = repo && amendInfo?.repo === repo.root && amendInfo.hash === repo.head.hash ? amendInfo : undefined;

  if (repo?.head.hash) {
    const want = `${repo.root}\n${repo.head.hash}`;
    if (!shown && amendRequested !== want) {
      amendRequested = want;
      post({ type: 'amendMessage', repo: repo.root });
    }
  }

  clear(amendTarget);
  amendTarget.classList.toggle('hidden', !shown);
  if (shown) {
    const text = `Amends ${shown.hash.slice(0, 8)} ${shown.subject}${state.repos.length > 1 ? ` in ${repo!.name}` : ''}`;
    amendTarget.title = text;
    amendTarget.append(text);
  }
}

function editAuthor(): void {
  clear(authorRow);
  authorRow.classList.remove('hidden');

  const input = h('input', { type: 'text', placeholder: 'Author: Name <email>', value: saved.author, style: 'flex:1' }) as HTMLInputElement;

  const done = () => {
    saved.author = input.value.trim();
    persist();
    renderAuthor();
  };

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      done();
    }
    if (e.key === 'Escape') {
      renderAuthor();
    }
  });

  input.addEventListener('blur', done);
  authorRow.append(input);
  input.focus();
}

function renderAuthor(): void {
  clear(authorRow);
  authorRow.classList.toggle('hidden', !saved.author || !!state.fixup);
  if (saved.author) {
    authorRow.append(h('span.ellipsis', { style: 'flex:1' }, `By ${saved.author}`), iconButton('close', 'Remove', () => {
      saved.author = '';
      persist();
      renderAuthor();
    }));
  }
}

/** Discard and Stash act on the selected files; untracked files have nothing to discard. */
function updateToolbar(): void {
  const selected = fileNodesOf(tree.selectedNodes());
  rollbackBtn.disabled = !selected.some(f => f.change.status !== 'untracked');
  diffBtn.disabled = !selected.length;
  sourceBtn.disabled = !selected.some(f => f.change.status !== 'deleted');
  stashBtn.disabled = !stashable(selected).length;
}

function updateButtons(): void {
  updateToolbar();

  const files = checkedFiles();
  noteIncluded({ checked: tree.checked, known }, changeIds());

  commitBtn.textContent = saved.amend ? 'Amend Commit' : 'Commit';
  commitPushBtn.textContent = saved.amend ? 'Amend Commit and Push…' : 'Commit and Push…';

  reportInclusion(files);
  if (!firstState) {
    const inclusion = { checked: [...tree.checked], known: [...known] };
    const sig = JSON.stringify(inclusion);
    if (sig !== inclusionSaved) {
      inclusionSaved = sig;
      saved.inclusion = inclusion;
      persist();
    }
  }

  syncAmend();

  if (busy) {
    return; // the status line shows the progress
  }

  // what a refused Commit complained about stays until it is put right (the state is sent anew all the time)
  const problem = complained === 'commit' ? commitProblem() : complained === 'fixup' && state.fixup ? fixupProblem() : '';
  if (!problem) {
    complained = undefined;
  }
  setStatus(problem || (files.length ? `${plural(files.length, 'file')} checked` : ''), !!problem);

  // nothing is checked, which a refresh never changes: one click checks the changes
  if (problem && complained === 'commit' && !checkedFiles().length && changeIds().length) {
    status.append(' ', linkButton('Check All', () => {
      for (const id of changeIds()) {
        tree.checked.add(id);
      }

      tree.refresh();
      updateButtons();
      (message.value.trim() ? commitBtn : message).focus();
    }, { title: 'Check all changes' }));
  }

  // conflicts are what is in the way: the link opens their dialog, as the one of the banner does
  const inConflict = problem ? complained === 'commit' ? commitConflicts() : fixupConflicts() : undefined;
  if (inConflict) {
    status.append(' ', linkButton('Resolve…', () => action('resolve', [], { repo: inConflict }), { title: 'Show the files in conflict' }));
  }
}

/** The button whose press was refused, while the reason is shown. */
let complained: 'commit' | 'fixup' | undefined;

function setStatus(text: string, error: boolean): void {
  status.textContent = text;
  status.title = text;
  status.classList.toggle('error', error);
  status.classList.toggle('hidden', !text);

  // read out when it appears
  status.setAttribute('role', error ? 'alert' : 'status');
}

const CONFLICTS = 'Cannot commit: resolve the conflicts first';

function hasConflicts(root: string | undefined): boolean {
  return !!state.repos.find(r => r.root === root)?.changes.some(c => c.status === 'conflict');
}

/**
 * The repository whose conflicts keep Commit from committing: one of those of the checked files; without any,
 * the one that Amend rewrites or the only one there is.
 */
function commitConflicts(): string | undefined {
  const roots = [...new Set(checkedFiles().map(f => f.repo.root))];
  if (!roots.length) {
    const root = saved.amend ? amendRepo() : state.repos.length === 1 ? state.repos[0].root : undefined;
    return hasConflicts(root) ? root : undefined;
  }

  return roots.find(hasConflicts);
}

function fixupConflicts(): string | undefined {
  return hasConflicts(state.fixup?.repo) ? state.fixup?.repo : undefined;
}

function commitProblem(): string {
  // one amend rewrites one commit
  if (saved.amend && new Set(checkedFiles().map(f => f.repo.root)).size > 1) {
    return 'Amend changes one commit: check the files of one repository only';
  }

  // nothing is committed before they are resolved, whatever is checked or written
  if (commitConflicts()) {
    return CONFLICTS;
  }

  const hasMsg = !!message.value.trim();
  const needFiles = !saved.amend && checkedFiles().length === 0;
  return needFiles && !hasMsg
    ? 'Select files to commit and specify commit message'
    : needFiles
      ? 'Select files to commit'
      : !hasMsg
        ? 'Specify commit message'
        : '';
}

function fixupProblem(): string {
  if (fixupConflicts()) {
    return CONFLICTS;
  }

  return fixupFiles().length ? '' : 'Select changes to fold into the commit';
}

let reported = '';
/** Tells the host which files are checked (for the checkboxes in the editor gutter). */
function reportInclusion(files: { repo: RepoState; change: Change }[]): void {
  const refs = files.map(ref);
  const sig = JSON.stringify(refs);
  if (sig === reported) {
    return;
  }

  reported = sig;
  post({ type: 'inclusion', files: refs });
}

/** Shows either the commit controls or, during a fixup, its target with the two fixup buttons. */
function renderMode(): void {
  const fixup = state.fixup;
  for (const el of [options, message, commitBtn, commitPushBtn]) {
    el.classList.toggle('hidden', !!fixup);
  }
  for (const el of [fixupTarget, fixupBtn, cancelFixupBtn]) {
    el.classList.toggle('hidden', !fixup);
  }

  renderAuthor();

  clear(fixupTarget);
  if (fixup) {
    fixupTarget.append(
      h('div.muted', 'The checked changes are folded into the commit:'),
      h('div.ellipsis', { title: fixup.subject }, h('span.muted', fixup.hash.slice(0, 8)), ' ', fixup.subject),
    );
  }
}

function fixupFiles(): FileRef[] {
  return checkedFiles().filter(f => f.repo.root === state.fixup?.repo).map(ref);
}

function fixup(): void {
  if (busy) {
    return;
  }

  if (fixupProblem()) {
    complained = 'fixup';
    updateButtons();
    return;
  }

  post({ type: 'fixup', files: fixupFiles(), noVerify: !saved.runHooks });
}

fixupBtn.addEventListener('click', fixup);
cancelFixupBtn.addEventListener('click', () => post({ type: 'cancelFixup' }));

document.addEventListener('keydown', e => {
  if (!state.fixup) {
    return;
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    fixup();
  }
});

function validate(): boolean {
  if (!commitProblem()) {
    return true;
  }

  complained = 'commit';
  updateButtons();
  if (!message.value.trim() && !commitConflicts()) {
    message.focus();
  }

  return false;
}

/** Set while the extension commits: a second commit cannot be started. */
let busy = false;
function renderBusy(): void {
  commitBtn.disabled = commitPushBtn.disabled = fixupBtn.disabled = cancelFixupBtn.disabled = busy;

  if (busy) {
    complained = undefined;
    setStatus('', false);
    status.classList.remove('hidden');
    status.append(icon('loading', 'codicon-modifier-spin'), ' Committing…');
  } else {
    updateButtons();
  }
}

function commit(push: boolean): void {
  if (busy || !validate()) {
    return;
  }

  post({
    type: 'commit',
    message: message.value.trim(),
    files: checkedFiles().map(ref),
    amend: saved.amend,
    amendRepo: saved.amend ? amendRepo() : undefined,
    push,
    signOff: saved.signOff,
    noVerify: !saved.runHooks,
    author: saved.author,
  });
}

commitBtn.addEventListener('click', () => commit(false));
commitPushBtn.addEventListener('click', () => commit(true));

message.addEventListener('input', () => {
  persist();
  updateButtons();
});

message.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    commit(false);
  }

  if (e.code === 'KeyK' && cmdKey(e) && e.altKey) {
    e.preventDefault();
    commit(true);
  }
});

// ------------------------------------------------------------------ rendering

function changeIcon(c: Change): HTMLElement {
  return c.status === 'conflict' ? icon('warning') : fileIcon(c.path);
}

function renderNode(node: TreeNode<NodeData>, el: HTMLElement, expanded: boolean): void {
  const d = node.data;
  const count = (n: number) => h('span.count', n === 0 ? 'No files' : plural(n, 'file'));

  switch (d.kind) {
    case 'changes':
      el.append(h('span.name', 'Changes'), count(d.count));
      break;
    case 'unversioned':
      el.append(h('span.name', 'Untracked Files'), count(d.count));
      break;
    case 'conflicts':
      el.append(h('span.name', 'Merge Conflicts'), count(d.count),
        linkButton('Resolve', e => {
          e.stopPropagation();
          action('resolve', []);
        }, { style: 'margin-left:6px', tabindex: -1 }));
      break;
    case 'repo':
      el.append(icon('repo'), h('span.name', d.repo.name), h('span.count', d.repo.head.branch ?? 'detached'), count(d.count));
      break;
    case 'dir':
      el.append(folderIcon(d.name, expanded) ?? '', h('span.name', d.name), count(d.count));
      break;
    case 'file': {
      const c = d.change;
      const slash = c.path.lastIndexOf('/');
      const name = c.path.slice(slash + 1);
      const dir = slash >= 0 ? c.path.slice(0, slash) : '';

      el.classList.add(`st-${c.status}`, 'st');
      el.title = c.oldPath ? `${c.path} (moved from ${c.oldPath})` : c.path;
      el.append(changeIcon(c), h('span.name', name));

      const part = tree.checked.has(node.id) ? partial.get(node.id) : undefined;
      if (part) {
        el.append(h(
          'span.count',
          { title: 'Only some changes of this file are included in the commit' },
          `${part.included} of ${part.total} changes`,
        ));
      }

      const shownDir = d.display !== undefined ? d.display.slice(0, Math.max(0, d.display.lastIndexOf('/'))) : dir;
      if (state.groupBy === 'none' && shownDir) {
        el.append(h('span.desc', shownDir));
      }

      el.append(statusBadge(c.status));
      break;
    }
  }
}

function filesToNodes(repo: RepoState, changes: Change[], prefix: string): TreeNode<NodeData>[] {
  if (state.groupBy === 'none') {
    return changes.slice().sort((a, b) => a.path.localeCompare(b.path))
      .map(c => ({ id: fileId(repo.root, c), data: { kind: 'file' as const, repo, change: c }, checkable: true }));
  }

  const nodes = buildPathTree<Change, NodeData>(changes, `${prefix}${repo.root}:`,
    name => ({ kind: 'dir', name, count: 0 }),
    c => ({ kind: 'file', repo, change: c }),
    c => fileId(repo.root, c));

  const fill = (n: TreeNode<NodeData>): number => {
    if (!n.children) {
      return 1;
    }

    const total = n.children.reduce((s, c) => s + fill(c), 0);
    if (n.data.kind === 'dir') {
      n.data.count = total;
    }
    return total;
  };

  nodes.forEach(fill);
  return nodes;
}

/** Repository roots relative to their common parent folder, used when files of several repositories share one tree. */
function repoPrefixes(): Map<string, string> {
  const roots = state.repos.map(r => r.root.replace(/\\/g, '/').split('/'));
  let common = roots[0]?.length ?? 0;
  for (const r of roots) {
    let i = 0;
    while (i < common && i < r.length && r[i] === roots[0][i]) {
      i++;
    }
    common = i;
  }

  return new Map(state.repos.map((r, i) => [r.root, roots[i].slice(common).join('/')]));
}

/** All repositories in one tree, with paths starting at the repository folder. */
function mergedNodes(items: { repo: RepoState; change: Change }[], prefix: string): TreeNode<NodeData>[] {
  const prefixes = repoPrefixes();
  const shown = items.map(it => {
    const p = prefixes.get(it.repo.root);
    return { ...it, path: p ? `${p}/${it.change.path}` : it.change.path };
  });

  if (state.groupBy === 'none') {
    return shown.sort((a, b) => a.path.localeCompare(b.path))
      .map(it => ({
        id: fileId(it.repo.root, it.change),
        data: { kind: 'file' as const, repo: it.repo, change: it.change, display: it.path },
        checkable: true,
      }));
  }

  const nodes = buildPathTree<(typeof shown)[number], NodeData>(shown, `${prefix}all:`,
    name => ({ kind: 'dir', name, count: 0 }),
    it => ({ kind: 'file', repo: it.repo, change: it.change, display: it.path }),
    it => fileId(it.repo.root, it.change));

  const fill = (n: TreeNode<NodeData>): number => {
    if (!n.children) {
      return 1;
    }

    const total = n.children.reduce((s, c) => s + fill(c), 0);
    if (n.data.kind === 'dir') {
      n.data.count = total;
    }
    return total;
  };

  nodes.forEach(fill);
  return nodes;
}

function group(prefix: string, pick: (c: Change) => boolean): { nodes: TreeNode<NodeData>[]; count: number } {
  const multi = state.repos.length > 1;
  if (multi && !state.groupByRepository) {
    const items = state.repos.flatMap(repo => repo.changes.filter(pick).map(change => ({ repo, change })));
    return { nodes: mergedNodes(items, prefix), count: items.length };
  }

  const nodes: TreeNode<NodeData>[] = [];
  let count = 0;
  for (const repo of state.repos) {
    const changes = repo.changes.filter(pick);
    if (!changes.length) {
      continue;
    }

    count += changes.length;
    const children = filesToNodes(repo, changes, prefix);
    if (multi) {
      nodes.push({ id: `${prefix}repo:${repo.root}`, data: { kind: 'repo', repo, count: changes.length }, children });
    } else {
      nodes.push(...children);
    }
  }

  return { nodes, count };
}

function render(): void {
  const roots: TreeNode<NodeData>[] = [];
  const conflicts = group('c:', c => c.status === 'conflict');

  // a file in conflict cannot be committed: no checkbox
  for (const n of conflicts.nodes) {
    for (const l of tree.leaves(n)) {
      l.checkable = false;
    }
  }

  if (conflicts.count) {
    roots.push({ id: 'conflicts', data: { kind: 'conflicts', count: conflicts.count }, children: conflicts.nodes });
  }

  const changes = group('l:', c => c.status !== 'untracked' && c.status !== 'conflict');
  roots.push({ id: 'changes', data: { kind: 'changes', count: changes.count }, children: changes.nodes });

  const unv = group('u:', c => c.status === 'untracked');
  if (unv.count) {
    roots.push({ id: 'unversioned', data: { kind: 'unversioned', count: unv.count }, children: unv.nodes });
  }

  // inclusion: a refresh checks nothing; the Commit… action checks the new changes
  const all = new Map<string, Change>();
  for (const r of state.repos) {
    for (const c of r.changes) {
      all.set(fileId(r.root, c), c);
    }
  }

  tree.setRoots(roots);
  for (const [id, c] of all) {
    if (c.status === 'conflict') {
      tree.checked.delete(id);
    }
  }

  const first = firstState && state.repos.length > 0;
  if (first && restored) {
    for (const id of restored) {
      if (all.has(id) && all.get(id)!.status !== 'conflict') {
        tree.checked.add(id);
      }
    }
  }

  syncInclusion(
    { checked: tree.checked, known },
    changeIds(),
    first ? (restored ? 'refresh' : 'first') : includeNew ? 'commit' : 'refresh',
  );

  if (first) {
    restored = undefined;
  }
  includeNew = false;
  if (state.repos.length) {
    firstState = false;
  }

  tree.refresh();

  // banners for operations in progress
  clear(banners);
  for (const r of state.repos) {
    const op = r.head.operation;
    if (op === 'none') {
      continue;
    }

    const nConf = r.changes.filter(c => c.status === 'conflict').length;
    const name = { merge: 'Merging', rebase: 'Rebasing', 'cherry-pick': 'Cherry-picking', revert: 'Reverting' }[op];
    const cont = { merge: 'Commit Merge', rebase: 'Continue Rebase', 'cherry-pick': 'Continue Cherry-Pick', revert: 'Continue Revert' }[op];
    const abort = { merge: 'Abort Merge', rebase: 'Abort Rebase', 'cherry-pick': 'Abort Cherry-Pick', revert: 'Abort Revert' }[op];

    banners.append(h('div.banner',
      icon('warning'), h('span', { title: r.savedChanges ? 'The local changes that were in the way are in the stash' : '' },
        `${name}${state.repos.length > 1 ? ` in ${r.name}` : ''}${nConf ? `: ${plural(nConf, 'conflict')}` : ''}${r.savedChanges === 'auto' ? '. Local changes are stashed and will be restored afterwards' : r.savedChanges ? '. Local changes are stashed' : ''}`),
      h('span.spacer'),
      nConf
        ? linkButton('Resolve…', () => action('resolve', [], { repo: r.root }))
        : linkButton(cont, () => action('continue', [], { repo: r.root })),
      linkButton(abort, () => action('abort', [], { repo: r.root })),
    ));
  }

  // without a repository there is nothing to act on: only the ways to get one are shown
  const none = !state.repos.length;
  for (const el of [toolbar, tree.el, split, panel]) {
    el.classList.toggle('hidden', none);
  }

  if (none) {
    clear(banners);
    banners.append(setupEmptyState(state.setup, 'To commit changes', id => post({ type: 'setup', id })));
  }

  updateButtons();
}

// ------------------------------------------------------------------ menus

/** Delete removes files from disk; a file that is deleted already has nothing to remove. */
const canDelete = (files: Extract<NodeData, { kind: 'file' }>[]) => files.length > 0 && files.every(f => f.change.status !== 'deleted');

function contextMenu(nodes: TreeNode<NodeData>[]): MenuItem[] {
  const files = fileNodesOf(nodes);
  const refs = files.map(ref);
  const tracked = files.filter(f => f.change.status !== 'untracked' && f.change.status !== 'conflict');
  const untracked = files.filter(f => f.change.status === 'untracked');
  const addable = files.filter(f => isAddable(f.change));
  // a file Git knows is taken out of the repository and stays on disk; a deleted one has nothing to keep
  const ignorable = files.filter(f => f.change.status !== 'conflict' && f.change.status !== 'deleted');
  const conflicts = files.filter(f => f.change.status === 'conflict');
  const single = files.length === 1;

  return [
    ...(conflicts.length ? [
      { label: 'Merge…', run: () => action('resolve', conflicts.map(ref)) },
      { label: 'Accept Theirs', run: () => action('acceptTheirs', conflicts.map(ref)) },
      { label: 'Accept Yours', run: () => action('acceptYours', conflicts.map(ref)) },
      { separator: true },
    ] as MenuItem[] : []),
    // what shows the file: nothing changes
    { label: 'Show Diff', hint: 'Ctrl+D', enabled: files.length > 0, run: () => post({ type: 'diff', file: refs[0], preview: false }) },
    {
      label: 'Jump to Source',
      hint: 'F4',
      enabled: files.some(f => f.change.status !== 'deleted'),
      run: () => refs.forEach(f => post({ type: 'open', file: f })),
    },
    // a file Git does not know yet has no history
    {
      label: 'Show History',
      enabled: single && !['untracked', 'added'].includes(files[0].change.status),
      run: () => action('history', refs),
    },
    // a deleted file is not in the Explorer
    { label: 'Reveal in Explorer', enabled: single && files[0].change.status !== 'deleted', run: () => action('reveal', refs) },
    { separator: true },
    // what takes something out of the files, which stay as they are
    { label: 'Copy Path', enabled: files.length > 0, run: () => action('copyPath', refs) },
    { label: 'Create Patch from Local Changes…', enabled: files.length > 0, run: () => action('createPatch', refs) },
    { separator: true },
    // what happens to the changes
    { label: 'Add', enabled: addable.length > 0, run: () => action('addToVcs', addable.map(ref)) },
    { label: 'Discard Changes…', hint: 'Ctrl+Alt+Z', enabled: tracked.length > 0, run: () => action('rollback', tracked.map(ref)) },
    { label: 'Stash Changes…', enabled: stashable(files).length > 0, run: () => action('stash', stashable(files).map(ref)) },
    { separator: true },
    // what takes the files away, from Git or from disk
    {
      label: 'Add to .gitignore', enabled: ignorable.length > 0, submenu: [
        { label: '.gitignore', run: () => action('ignore', ignorable.map(ref)) },
        { label: '.git/info/exclude', run: () => action('exclude', ignorable.map(ref)) },
      ],
    },
    { label: 'Delete…', hint: 'Del', enabled: canDelete(files), run: () => action('delete', refs) },
    { separator: true },
    { label: 'Refresh', run: () => post({ type: 'refresh' }) },
  ].filter(Boolean) as MenuItem[];
}

// ------------------------------------------------------------------ messages

window.addEventListener('message', (e: MessageEvent<CommitToWebview>) => {
  const m = e.data;
  switch (m.type) {
    case 'check': {
      for (const f of m.files) {
        const id = `f:${f.repo}\n${f.path}`;
        if (m.value && tree.node(id)?.checkable !== false) {
          tree.checked.add(id);
        } else {
          tree.checked.delete(id);
        }
      }

      tree.refresh();
      updateButtons();
      break;
    }
    case 'checkOnly': {
      // Commit File… of the editor and the Explorer: these files alone are committed
      const ids = m.files
        .flatMap(f => ['f', 'u'].map(kind => `${kind}:${f.repo}\n${f.path}`))
        .filter(id => tree.node(id) && tree.node(id)!.checkable !== false);
      if (!ids.length) {
        break;
      }

      tree.checked.clear();
      known.clear();
      for (const id of ids) {
        tree.checked.add(id);
      }

      tree.refresh();
      updateButtons();
      break;
    }
    case 'state':
      state = m.state;
      partial = new Map((m.state.partial ?? []).map(p => [`f:${p.repo}\n${p.path}`, { included: p.included, total: p.total }]));
      history = m.history ?? [];
      includeNew ||= !!m.includeNew;

      renderMode();
      render();
      break;
    case 'setMessage':
      // a message that is offered leaves the one that is being written alone: it is in the history then
      if (m.keepDraft && message.value.trim() && message.value !== m.message && message.value !== m.replaces) {
        history = [m.message, ...history.filter(x => x !== m.message)];
        setStatus('Your message was kept: the prepared one is in the Commit Message History', false);
        break;
      }

      setMessage(m.message);
      if (m.amend !== undefined) {
        saved.draft = undefined;
        setAmend(m.amend);
      }
      break;
    case 'withdrawMessage':
      if (message.value === m.message) {
        setMessage('');
      }
      break;
    case 'amendMessage': {
      // the message of the commit to amend; what was typed is kept as the draft that unticking brings back
      const previous = amendInfo?.message;
      amendInfo = { repo: m.repo, hash: m.hash, subject: m.subject, message: m.message };
      if (saved.amend && (amendReplaces || !message.value.trim() || message.value === previous)) {
        setMessage(m.message);
      }

      amendReplaces = false;
      updateButtons();
      break;
    }
    case 'busy':
      busy = !!m.busy;
      renderBusy();
      break;
    case 'committed':
      setMessage('');
      saved.draft = undefined;
      amendInfo = undefined;
      amendRequested = '';
      if (saved.amend) {
        setAmend(false);
      }
      break;
    case 'focusMessage':
      (state.fixup ? fixupBtn : message).focus();
      break;
  }
});

setAmend(saved.amend);
renderAuthor();
post({ type: 'ready' });
