// "Select in Tree…" of the Git Log's Paths filter: a window of its own with the repositories' files
// as an expandable tree. The paths to filter by are ticked.
import { fileIcon, folderIcon } from '../shared/fileIcon';
import { h, vscode } from '../shared/dom';
import { Tree, TreeNode } from '../shared/tree';
import { plural } from '../shared/format';

/** `path` is relative to the repository `repo`; the repository's own node has the path ".". */
export interface PathNode { name: string; repo: string; path: string; dir: boolean; }
export interface PathRepo { root: string; name: string; files: string[]; }

export const ROOT = '.';
const idOf = (repo: string, path: string) => `${repo}\n${path}`;

/** One repository as a tree: folders first, then files, each sorted by name. The files take the ticks. */
export function buildFileTree(repo: PathRepo): TreeNode<PathNode> {
  const node = (path: string, name: string, dir: boolean): TreeNode<PathNode> =>
    ({ id: idOf(repo.root, path), data: { name, repo: repo.root, path, dir }, children: dir ? [] : undefined, checkable: !dir });
  const root = node(ROOT, repo.name, true);
  const dirs = new Map<string, TreeNode<PathNode>>([['', root]]);
  const dirOf = (path: string): TreeNode<PathNode> => {
    let d = dirs.get(path);
    if (!d) {
      const cut = path.lastIndexOf('/');
      d = node(path, path.slice(cut + 1), true);
      dirs.set(path, d);
      dirOf(cut < 0 ? '' : path.slice(0, cut)).children!.push(d);
    }
    return d;
  };
  for (const f of repo.files) {
    const cut = f.lastIndexOf('/');
    dirOf(cut < 0 ? '' : f.slice(0, cut)).children!.push(node(f, f.slice(cut + 1), false));
  }
  for (const d of dirs.values()) {
    d.children!.sort((a, b) => Number(b.data.dir) - Number(a.data.dir) || a.data.name.localeCompare(b.data.name));
  }
  return root;
}

/** The root and all folders above the given paths. */
export function ancestors(paths: string[]): string[] {
  const out = new Set<string>([ROOT]);
  for (const p of paths) {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) out.add(p.slice(0, i));
  }
  return [...out];
}

interface State { repos: PathRepo[]; selected: { repo?: string; paths: string[] }; }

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
  // a double click ticks a file (folders open); Enter confirms the dialog
  onActivate: node => tree.setChecked(node, tree.checkState(node) !== true),
  onKey: e => { if (e.key === 'Enter') { accept(); return true; } },
});

/** The ticked paths per repository: a folder whose files are all ticked stands for them. */
function ticked(): { repo: string; paths: string[] }[] {
  const out: { repo: string; paths: string[] }[] = [];
  const walk = (n: TreeNode<PathNode>, paths: string[]): void => {
    const state = tree.checkState(n);
    if (state === true) paths.push(n.data.path);
    else if (state === 'mixed') for (const c of n.children ?? []) walk(c, paths);
  };
  for (const r of roots) {
    const paths: string[] = [];
    walk(r, paths);
    if (paths.length) out.push({ repo: r.data.repo, paths });
  }
  return out;
}

const ok = h('button.button.primary', { onclick: () => accept() }, 'Select') as HTMLButtonElement;
const hint = h('span.muted.ellipsis');

function update(): void {
  const sel = ticked();
  // a path filter belongs to one repository
  ok.disabled = sel.length !== 1;
  hint.textContent = sel.length > 1 ? 'Select paths of one repository only'
    : sel.length ? `${plural(sel[0].paths.length, 'path')} selected`
    : 'Tick the files and folders to filter by';
}

function accept(): void {
  const sel = ticked();
  if (sel.length === 1) post({ type: 'select', ...sel[0] });
}

document.getElementById('root')!.append(h('div.dialog.paths-dialog',
  h('h2', 'Select Paths to Filter by'),
  h('div.panes', h('div.pane', { style: 'flex:1 1 auto' }, tree.el)),
  h('div.footer', hint, h('span.spacer'), ok, h('button.button', { onclick: () => post({ type: 'cancel' }) }, 'Cancel'))));

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') post({ type: 'cancel' });
});

window.addEventListener('message', e => {
  const m = e.data;
  if (m.type !== 'state') return;
  const s = m as State;
  const current = s.selected.repo ?? s.repos[0]?.root ?? '';
  // a single repository starts opened, several start as a list of repositories;
  // the folders above the current filter's paths are expanded, so the ticks are visible
  open.clear();
  if (s.selected.paths.length || s.repos.length === 1) for (const p of ancestors(s.selected.paths)) open.add(idOf(current, p));
  roots = s.repos.map(buildFileTree);
  tree.setRoots(roots);
  tree.checked.clear();
  const shown = s.selected.paths.map(p => tree.node(idOf(current, p))).filter((n): n is TreeNode<PathNode> => !!n);
  for (const n of shown) for (const leaf of tree.leaves(n)) tree.checked.add(leaf.id);
  tree.select([(shown[0] ?? roots[0])?.id].filter((id): id is string => !!id));
  update();
  tree.el.focus();
});

post({ type: 'ready' });
