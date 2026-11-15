// "Select in Tree…" of the Paths filter: a dialog with the repositories' files as an expandable tree.
import { fileIcon, folderIcon } from '../shared/fileIcon';
import { h } from '../shared/dom';
import { Tree, TreeNode } from '../shared/tree';

/** `path` is relative to the repository `repo`; the repository's own node has the path ".". */
export interface PathNode { name: string; repo: string; path: string; dir: boolean; }
export interface PathRepo { root: string; name: string; files: string[]; }

export const ROOT = '.';
const idOf = (repo: string, path: string) => `${repo}\n${path}`;

/** One repository as a tree: folders first, then files, each sorted by name. */
export function buildFileTree(repo: PathRepo): TreeNode<PathNode> {
  const node = (path: string, name: string, dir: boolean): TreeNode<PathNode> =>
    ({ id: idOf(repo.root, path), data: { name, repo: repo.root, path, dir }, children: dir ? [] : undefined });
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

/** Drops paths that lie inside another selected folder; the root stands for everything. */
export function minimalPaths(paths: string[]): string[] {
  if (paths.includes(ROOT)) return [ROOT];
  return paths.filter(p => !paths.some(o => o !== p && p.startsWith(o + '/')));
}

let closeCurrent: (() => void) | undefined;

export function showPathPicker(opts: {
  repos: PathRepo[];
  /** The current filter: its paths are selected when the dialog opens. */
  selected: { repo?: string; paths: string[] };
  onSelect(repo: string, paths: string[]): void;
}): void {
  closeCurrent?.();
  const prevFocus = document.activeElement as HTMLElement | null;
  const current = opts.selected.repo ?? opts.repos[0]?.root ?? '';
  // a single repository starts opened, several start as a list of repositories
  const open = new Set<string>(opts.selected.paths.length || opts.repos.length === 1 ? ancestors(opts.selected.paths).map(p => idOf(current, p)) : []);
  const ok = h('button.button.primary', { onclick: () => accept() }, 'Select') as HTMLButtonElement;
  const hint = h('span.muted.grow.ellipsis');
  const tree = new Tree<PathNode>({
    render: (node, el, expanded) => {
      const d = node.data;
      el.title = d.path === ROOT ? d.repo : d.path;
      el.append((d.dir ? folderIcon(d.name, expanded) : fileIcon(d.path)) ?? '', h('span.name', d.name));
    },
    defaultExpanded: node => open.has(node.id),
    onSelectionChange: () => update(),
    onActivate: () => accept(),
    // Enter confirms the dialog; folders open with the arrow keys or a double click
    onKey: e => { if (e.key === 'Enter') { accept(); return true; } },
  });
  /** The selection as a filter; a path filter belongs to one repository. */
  const selection = (): { repo: string; paths: string[] } | undefined => {
    const nodes = tree.selectedNodes().map(n => n.data);
    if (!nodes.length || nodes.some(n => n.repo !== nodes[0].repo)) return undefined;
    return { repo: nodes[0].repo, paths: minimalPaths(nodes.map(n => n.path)) };
  };
  const update = () => {
    ok.disabled = !selection();
    hint.textContent = tree.selected.size && ok.disabled ? 'Select paths of one repository only' : 'Ctrl+Click or Shift+Click selects several';
  };
  const close = () => {
    backdrop.remove();
    closeCurrent = undefined;
    prevFocus?.focus?.();
  };
  const accept = () => {
    const sel = selection();
    if (!sel) return;
    close();
    opts.onSelect(sel.repo, sel.paths);
  };
  const dialog = h('div.modal.path-picker', { role: 'dialog', 'aria-label': 'Select Paths to Filter by' },
    h('div.modal-title', 'Select Paths to Filter by'),
    tree.el,
    h('div.modal-buttons', hint, ok, h('button.button', { onclick: close }, 'Cancel')));
  const backdrop = h('div.modal-backdrop', dialog);
  backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });
  backdrop.addEventListener('keydown', e => {
    if (e.key === 'Escape') { close(); e.preventDefault(); }
    e.stopPropagation(); // the log's own shortcuts stay out of the dialog
  });
  closeCurrent = close;
  document.body.append(backdrop);

  tree.setRoots(opts.repos.map(buildFileTree));
  // the folders above the current filter's paths are expanded, so the paths are visible rows
  tree.select(opts.selected.paths.map(p => idOf(current, p)).filter(id => tree.node(id)));
  update();
  tree.el.focus();
}
