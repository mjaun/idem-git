// "Select in Tree…" of the Paths filter: a dialog with the repositories' files as an expandable tree.
// The files and folders to filter by are ticked, in any number of repositories.
import { fileIcon, folderIcon } from '../shared/fileIcon';
import { h } from '../shared/dom';
import { plural } from '../shared/format';
import { Tree, TreeNode } from '../shared/tree';

/** `path` is relative to the repository `repo`; the repository's own node has the path ".". */
export interface PathNode { name: string; repo: string; path: string; dir: boolean; }
export interface PathRepo { root: string; name: string; files: string[]; }
/** Paths of one repository, relative to its root. */
export interface PathSel { repo: string; paths: string[]; }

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

let closeCurrent: (() => void) | undefined;

export function showPathPicker(opts: {
  repos: PathRepo[];
  /** The current filter: its paths are ticked when the dialog opens. */
  selected: PathSel[];
  /** The ticked paths, a folder standing for its files; nothing ticked clears the filter. */
  onSelect(paths: PathSel[]): void;
}): void {
  closeCurrent?.();
  const prevFocus = document.activeElement as HTMLElement | null;
  // a single repository starts opened, several start as a list of repositories;
  // the folders above the current filter's paths are expanded, so the ticks are visible
  const open = new Set<string>(opts.repos.length === 1 ? [idOf(opts.repos[0].root, ROOT)] : []);
  for (const s of opts.selected) for (const p of ancestors(s.paths)) open.add(idOf(s.repo, p));
  const hint = h('span.muted.grow.ellipsis');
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
  const roots = opts.repos.map(buildFileTree);
  const ticked = (): PathSel[] => {
    const out: PathSel[] = [];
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
  };
  const update = () => {
    const sel = ticked();
    const n = sel.reduce((sum, s) => sum + s.paths.length, 0);
    hint.textContent = !n ? 'Tick the files and folders to filter by'
      : `${plural(n, 'path')} selected${sel.length > 1 ? ` in ${sel.length} repositories` : ''}`;
  };
  const close = () => {
    backdrop.remove();
    closeCurrent = undefined;
    prevFocus?.focus?.();
  };
  const accept = () => {
    const sel = ticked();
    close();
    opts.onSelect(sel);
  };
  const dialog = h('div.modal.path-picker', { role: 'dialog', 'aria-label': 'Select Paths to Filter by' },
    h('div.modal-title', 'Select Paths to Filter by'),
    tree.el,
    h('div.modal-buttons', hint, h('button.button.primary', { onclick: accept }, 'Select'), h('button.button', { onclick: close }, 'Cancel')));
  const backdrop = h('div.modal-backdrop', dialog);
  backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });
  backdrop.addEventListener('keydown', e => {
    if (e.key === 'Escape') { close(); e.preventDefault(); }
    e.stopPropagation(); // the log's own shortcuts stay out of the dialog
  });
  closeCurrent = close;
  document.body.append(backdrop);

  tree.setRoots(roots);
  const shown = opts.selected.flatMap(s => s.paths.map(p => tree.node(idOf(s.repo, p)))).filter((n): n is TreeNode<PathNode> => !!n);
  for (const n of shown) for (const leaf of tree.leaves(n)) tree.checked.add(leaf.id);
  tree.select([(shown[0] ?? roots[0])?.id].filter((id): id is string => !!id));
  update();
  tree.el.focus();
}
