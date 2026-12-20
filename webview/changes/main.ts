// The Changes view: the files of a comparison (two revisions, a revision and the working tree, or what commits
// changed). The selector above the files chooses among the comparisons that are open.
import { fileIcon, folderIcon, statusBadge } from '../shared/fileIcon';
import { channel, cmdKey, h, icon, iconButton, kb } from '../shared/dom';
import { MenuItem, showDropdown, showMenu } from '../shared/menu';
import { buildPathTree, Tree, TreeNode } from '../shared/tree';
import { plural } from '../shared/format';
import type { ChangesToHost, ChangesToWebview, ComparisonState } from '../../src/common/protocol';
import type { Change } from '../../src/common/types';

type NodeData =
  | { kind: 'dir'; name: string; count: number }
  | { kind: 'file'; change: Change };

const { post, onMessage } = channel<ChangesToHost, ChangesToWebview>();

let list: ComparisonState[] = [];
let active: ComparisonState | undefined;
/** The files of the comparison that is shown. */
let changes: Change[] = [];
let grouped = true;
/** The missing paths of the comparison that is shown. */
let missing = new Set<string>();

const nameOf = (c: ComparisonState) => `${c.title}${c.repo ? ` in ${c.repo}` : ''}`;

// ------------------------------------------------------------------ the selector

// It looks like a select box and opens a menu, which a select of the browser cannot be styled into.
const selectIcon = h('span.select-icon');
const selectTitle = h('span.ellipsis.select-title');
const selectCount = h('span.count');
const select = h(
  'button.select-box',
  { 'aria-haspopup': 'menu', onclick: () => showDropdown(select, selectorMenu()) },
  selectIcon, selectTitle, selectCount, icon('chevron-down'),
) as HTMLButtonElement;

select.addEventListener('keydown', e => {
  // as a select box: the arrows open the list
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    showDropdown(select, selectorMenu());
  }
});

function selectorMenu(): MenuItem[] {
  return [
    ...list.map(c => ({
      label: nameOf(c),
      hint: c.count === undefined ? undefined : plural(c.count, 'file'),
      checked: c === active,
      run: () => post({ type: 'select', id: c.id }),
    })),
    { separator: true },
    { label: 'Close Comparison', enabled: !!active, run: () => active && post({ type: 'close', id: active.id }) },
    { label: 'Close All', enabled: list.length > 1, run: () => post({ type: 'close' }) },
  ];
}

const closeBtn = iconButton('close', 'Close Comparison', () => active && post({ type: 'close', id: active.id }));
const selector = h('div.changes-selector', select, closeBtn);

// ------------------------------------------------------------------ the files

const paths = (nodes: TreeNode<NodeData>[]): string[] => {
  const out = new Set<string>();
  for (const n of nodes) {
    for (const l of tree.leaves(n)) {
      if (l.data.kind === 'file') {
        out.add(l.data.change.path);
      }
    }
  }

  return [...out];
};

const diff = (path: string, preview: boolean) => {
  if (active) {
    post({ type: 'diff', id: active.id, path, preview });
  }
};

const act = (action: 'open' | 'restore' | 'restoreBefore', files: string[]) => {
  if (active && files.length) {
    post({ type: 'action', id: active.id, action, paths: files });
  }
};

/** Jump to Source needs the file in the working tree. */
const sources = (files: string[]) => files.filter(p => !missing.has(p));

let diffTimer: number | undefined;
const tree: Tree<NodeData> = new Tree<NodeData>({
  label: 'Changed Files',
  render: renderNode,
  onSelectionChange: () => updateToolbar(),
  onPreview: node => {
    const d = node.data;
    if (d.kind === 'file') {
      clearTimeout(diffTimer);
      diffTimer = window.setTimeout(() => diff(d.change.path, true), 180);
    }
  },
  onActivate: node => {
    clearTimeout(diffTimer);
    if (node.data.kind === 'file') {
      diff(node.data.change.path, false);
    }
  },
  onContextMenu: (nodes, x, y) => showMenu(contextMenu(paths(nodes)), x, y),
  onKey: (e, nodes) => {
    const files = paths(nodes);
    if (e.key === 'F4' && files.length) {
      act('open', sources(files));
      return true;
    }

    if (e.key === 'd' && cmdKey(e) && files.length) {
      diff(files[0], false);
      return true;
    }

    return false;
  },
});

const selected = () => paths(tree.selectedNodes());
const refreshBtn = iconButton('refresh', 'Refresh', () => active && post({ type: 'refresh', id: active.id }));
const diffBtn = iconButton('diff', `Show Diff (${kb('Ctrl+D')})`, () => {
  const [first] = selected();
  if (first) {
    diff(first, false);
  }
});
const sourceBtn = iconButton('go-to-file', 'Jump to Source (F4)', () => act('open', sources(selected())));
const restoreBtn = iconButton('cloud-download', 'Restore the Selected Files from Commit…', () => act('restore', selected()));
const viewBtn = iconButton('eye', 'View Options', e => showDropdown(e.currentTarget as HTMLElement, [
  { label: 'Group By', enabled: false },
  { label: 'Directory', checked: grouped, run: () => post({ type: 'setGrouped', value: !grouped }) },
]));

const toolbar = h('div.toolbar',
  diffBtn,
  sourceBtn,
  restoreBtn,
  h('span.spacer'),
  refreshBtn,
  viewBtn,
  iconButton('expand-all', 'Expand All', () => tree.expandAll()),
  iconButton('collapse-all', 'Collapse All', () => tree.collapseAll()),
);
const empty = h('div.empty.hidden', 'There are no differences');
document.getElementById('root')!.append(h('div.commit-root', selector, toolbar, empty, tree.el));

function updateToolbar(): void {
  const files = selected();
  refreshBtn.disabled = active?.kind !== 'compare'; // the files of commits do not change
  diffBtn.disabled = !files.length;
  sourceBtn.disabled = !sources(files).length;
  restoreBtn.disabled = !files.length;
  restoreBtn.classList.toggle('hidden', !!active?.revisions);
}

function contextMenu(files: string[]): MenuItem[] {
  return [
    { label: 'Show Diff', hint: 'Ctrl+D', enabled: files.length > 0, run: () => diff(files[0], false) },
    { label: 'Jump to Source', hint: 'F4', enabled: sources(files).length > 0, run: () => act('open', sources(files)) },
    { separator: true },
    // not of two compared revisions: neither side is the one to restore from
    ...(active?.revisions
      ? []
      : [{ label: 'Restore from Commit…', enabled: files.length > 0, run: () => act('restore', files) }]),
    // the files of commits have a state before their commit
    ...(active?.kind === 'commits'
      ? [{ label: 'Restore from Commit Before…', enabled: files.length > 0, run: () => act('restoreBefore', files) }]
      : []),
    { separator: true },
    ...(active?.kind === 'compare'
      ? [{ label: 'Refresh', run: () => post({ type: 'refresh', id: active!.id }) }]
      : []),
    { label: 'Close Comparison', run: () => active && post({ type: 'close', id: active.id }) },
  ];
}

function renderNode(node: TreeNode<NodeData>, el: HTMLElement, expanded: boolean): void {
  const d = node.data;
  if (d.kind === 'dir') {
    el.append(folderIcon(d.name, expanded) ?? '', h('span.name', d.name), h('span.count', plural(d.count, 'file')));
    return;
  }

  const c = d.change;
  const slash = c.path.lastIndexOf('/');
  el.classList.add(`st-${c.status}`, 'st');
  el.title = c.oldPath ? `${c.path} (moved from ${c.oldPath})` : c.path;
  el.append(fileIcon(c.path), h('span.name', c.path.slice(slash + 1)));

  const details = [!grouped && slash >= 0 ? c.path.slice(0, slash) : '', c.oldPath ? `← ${c.oldPath}` : ''].filter(Boolean);
  if (details.length) {
    el.append(h('span.desc', details.join('  ')));
  }

  el.append(statusBadge(c.status));
}

/** The nodes of a comparison; their ids start with its own, so that each one keeps what is collapsed and selected. */
function nodesOf(c: ComparisonState): TreeNode<NodeData>[] {
  const leafId = (change: Change) => `${c.id}:file:${change.path}`;
  if (!grouped) {
    const name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
    return changes.slice()
      .sort((a, b) => name(a.path).localeCompare(name(b.path)) || a.path.localeCompare(b.path))
      .map(change => ({ id: leafId(change), data: { kind: 'file' as const, change } }));
  }

  const nodes = buildPathTree<Change, NodeData>(changes, `${c.id}:`,
    name => ({ kind: 'dir', name, count: 0 }),
    change => ({ kind: 'file', change }),
    leafId);

  const fill = (n: TreeNode<NodeData>): number => {
    if (!n.children) {
      return 1;
    }

    const total = n.children.reduce((s, child) => s + fill(child), 0);
    if (n.data.kind === 'dir') {
      n.data.count = total;
    }
    return total;
  };

  nodes.forEach(fill);
  return nodes;
}

function render(): void {
  // the selector names what is compared
  selectIcon.replaceChildren(icon(active?.kind === 'commits' ? 'files' : 'git-compare'));
  selectTitle.textContent = active ? nameOf(active) : '';
  selectCount.textContent = active ? plural(changes.length, 'file') : '';
  select.title = active ? `${nameOf(active)}${list.length > 1 ? ` (${list.indexOf(active) + 1} of ${list.length} comparisons)` : ''}` : '';
  select.setAttribute('aria-label', `Comparison: ${select.title}`);

  empty.classList.toggle('hidden', !active || changes.length > 0);
  tree.el.classList.toggle('hidden', !changes.length);
  tree.setRoots(active ? nodesOf(active) : []);
  tree.refresh();
  updateToolbar();
}

onMessage(m => {
  if (m.type === 'state') {
    list = m.comparisons;
    active = list.find(c => c.id === m.active);
    changes = m.changes;
    missing = new Set(m.missing);
    grouped = m.grouped;
    render();
  }
});

post({ type: 'ready' });
