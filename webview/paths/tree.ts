// The tree of "Select in Tree…" of the Git Log's Paths filter: the files of the repositories.
import type { TreeNode } from '../shared/tree';

/** `path` is relative to the repository `repo`; the repository's own node has the path ".". */
export interface PathNode { name: string; repo: string; path: string; dir: boolean; }
export interface PathRepo { root: string; name: string; files: string[]; }
/** Paths of one repository, relative to its root. */
export interface PathSel { repo: string; paths: string[]; }

export const ROOT = '.';
export const idOf = (repo: string, path: string) => `${repo}\n${path}`;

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
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) {
      out.add(p.slice(0, i));
    }
  }

  return [...out];
}
