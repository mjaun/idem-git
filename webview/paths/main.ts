// "Select in Tree…" of the Git Log's Paths filter: an editor tab with the repositories' files as an
// expandable tree. The files and folders to filter by are ticked, in any number of repositories.
import { fileIcon, folderIcon } from '../shared/fileIcon';
import { h, vscode } from '../shared/dom';
import { plural } from '../shared/format';
import { Tree, TreeNode } from '../shared/tree';
import { ancestors, buildFileTree, idOf, PathNode, PathRepo, PathSel, ROOT } from '../shared/pathTree';

/** `selected` is the current filter: its paths are ticked when the tab opens. */
interface State { repos: PathRepo[]; selected: PathSel[]; }

const api = vscode();
const post = (m: unknown) => api.postMessage(m);

/** Folders that start expanded. */
const open = new Set<string>();
let roots: TreeNode<PathNode>[] = [];

const tree = new Tree<PathNode>({
  checkboxes: true,
  render: (node, el, expanded) => {
    const d = node.data;
    el.title = d.path === ROOT ? d.repo : d.path;
    el.append((d.dir ? folderIcon(d.name, expanded) : fileIcon(d.path)) ?? '', h('span.name', d.name));
  },
  defaultExpanded: node => open.has(node.id),
  onCheckChange: () => update(),
  // a double click ticks a file (folders open); Enter confirms
  onActivate: node => tree.setChecked(node, tree.checkState(node) !== true),
  onKey: e => {
    if (e.key === 'Enter') {
      accept();
      return true;
    }
  },
});

/** The ticked paths per repository, a folder standing for its files. */
function ticked(): PathSel[] {
  const out: PathSel[] = [];

  const walk = (n: TreeNode<PathNode>, paths: string[]): void => {
    const state = tree.checkState(n);
    if (state === true) {
      paths.push(n.data.path);
    } else if (state === 'mixed') {
      for (const c of n.children ?? []) {
        walk(c, paths);
      }
    }
  };

  for (const r of roots) {
    const paths: string[] = [];
    walk(r, paths);
    if (paths.length) {
      out.push({ repo: r.data.repo, paths });
    }
  }

  return out;
}

const hint = h('span.muted.ellipsis');

function update(): void {
  const sel = ticked();
  const n = sel.reduce((sum, s) => sum + s.paths.length, 0);
  hint.textContent = !n ? 'Tick the files and folders to filter by'
    : `${plural(n, 'path')} selected${sel.length > 1 ? ` in ${sel.length} repositories` : ''}`;
}

/** Nothing ticked clears the filter. */
function accept(): void {
  post({ type: 'select', paths: ticked() });
}

document.getElementById('root')!.append(h('div.dialog.paths-dialog',
  h('h2', 'Select Paths to Filter by'),
  h('div.panes', h('div.pane', { style: 'flex:1 1 auto' }, tree.el)),
  h('div.footer', hint, h('span.spacer'),
    h('button.button.primary', { onclick: accept }, 'Select'),
    h('button.button', { onclick: () => post({ type: 'cancel' }) }, 'Cancel'))));

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    post({ type: 'cancel' });
  }
});

window.addEventListener('message', e => {
  if (e.data.type !== 'state') {
    return;
  }

  const s = e.data as State;

  // a single repository starts opened, several start as a list of repositories;
  // the folders above the current filter's paths are expanded, so the ticks are visible
  open.clear();
  if (s.repos.length === 1) {
    open.add(idOf(s.repos[0].root, ROOT));
  }
  for (const sel of s.selected) {
    for (const p of ancestors(sel.paths)) {
      open.add(idOf(sel.repo, p));
    }
  }

  roots = s.repos.map(buildFileTree);
  tree.setRoots(roots);
  tree.checked.clear();

  const shown = s.selected.flatMap(sel => sel.paths.map(p => tree.node(idOf(sel.repo, p)))).filter((n): n is TreeNode<PathNode> => !!n);
  for (const n of shown) {
    for (const leaf of tree.leaves(n)) {
      tree.checked.add(leaf.id);
    }
  }

  tree.select([(shown[0] ?? roots[0])?.id].filter((id): id is string => !!id));
  update();
  tree.el.focus();
});

post({ type: 'ready' });
