// The Branches pane of the Log tab.
import type { Ref } from '../../src/common/types';
import type { LogActionId, LogRepoInfo } from '../../src/common/protocol';
import { h, icon, iconButton } from '../shared/dom';
import { shortHash } from '../shared/format';
import { MenuItem, showMenu } from '../shared/menu';
import { buildPathTree, Tree, TreeNode } from '../shared/tree';
import { branchesPane } from './layout';
import { refMenu } from './menu';
import { refMenuWhy, refPullLabel } from './menuState';
import { active, panes, post, pullAsks, repoColor, repoInfo, saveUi, shownRepos, shownRoots, ui } from './state';
import { reveal } from './table';
import { setFilter } from './toolbar';

/** Every node knows its repository (root): the panel lists the branches of all shown repositories. */
type BranchNode = { repo: string } & (
  | { kind: 'repo'; label: string }
  | { kind: 'head' }
  | { kind: 'group'; label: string; type: 'local' | 'remote' | 'tags' | 'remoteName' }
  | { kind: 'folder'; label: string }
  | { kind: 'ref'; ref: Ref; label: string });

interface RepoRef { info: LogRepoInfo; ref: Ref; }

let branchSearch = '';
export const branchTree = new Tree<BranchNode>({
  render: renderBranchNode,
  onActivate: n => {
    const head = repoInfo(n.data.repo)?.head.hash;
    if (n.data.kind === 'ref') {
      reveal(n.data.repo, n.data.ref.hash);
    } else if (n.data.kind === 'head' && head) {
      reveal(n.data.repo, head);
    }
  },
  onSelectionChange: () => updateBranchToolbar(),
  // no nodes: the right-click was on the empty area below the branches
  onContextMenu: (nodes, x, y) => showMenu(nodes.length ? branchMenu(nodes) : paneMenu(), x, y),
  onKey: (e, nodes) => {
    const refs = nodes.map(n => n.data).filter((d): d is Extract<BranchNode, { kind: 'ref' }> => d.kind === 'ref');
    if (e.key === 'Delete' && refs.length === 1) {
      post({ type: 'action', id: 'delete', repo: refs[0].repo, ref: refs[0].ref.fullName });
      return true;
    }

    if (e.key === 'F2' && refs.length === 1 && refs[0].ref.type !== 'tag') {
      post({ type: 'action', id: 'rename', repo: refs[0].repo, ref: refs[0].ref.fullName });
      return true;
    }

    return false;
  },
  defaultExpanded: n => n.data.kind !== 'group' || n.data.type !== 'tags',
  // what the search found is in sight, also in Tags and in the groups that were collapsed
  forceExpanded: () => !!branchSearch,
});

function selectedRefs(): RepoRef[] {
  const out: RepoRef[] = [];
  for (const n of branchTree.selectedNodes()) {
    const info = repoInfo(n.data.repo);
    if (!info) {
      continue;
    }

    if (n.data.kind === 'ref') {
      out.push({ info, ref: n.data.ref });
    } else if (n.data.kind === 'head' && info.head.branch) {
      const r = info.refs.find(x => x.type === 'local' && x.name === info.head.branch);
      if (r) {
        out.push({ info, ref: r });
      }
    }
  }

  return out;
}

/** The repositories a toolbar button of the panel acts on: those of the selected nodes, else all shown ones. */
function panelRepos(): string[] {
  const sel = [...new Set(branchTree.selectedNodes().map(n => n.data.repo))];
  return sel.length ? sel : active ? shownRoots(active) : [];
}

const manageRemotes = (repo: string): void => post({ type: 'action', id: 'manageRemotes', repo });

/** What a repository as a whole offers: the menu of its node, of its *Remote* group and of the empty area of the pane. */
const repoMenu = (repo: string): MenuItem[] => [
  { label: 'Fetch', enabled: !!repoInfo(repo)?.remotes.length, run: () => post({ type: 'action', id: 'fetch', repo }) },
  { label: 'Manage Remotes…', run: () => manageRemotes(repo) },
];

/** The menu of the empty area: that of the repository when one is shown. With several, each has it on its node. */
function paneMenu(): MenuItem[] {
  const roots = active ? shownRoots(active) : [];
  return roots.length === 1 ? repoMenu(roots[0]) : [];
}

const filterBySelected = (refs: RepoRef[]): MenuItem =>
  ({ label: 'Update Branch Filter in Log', run: () => setFilter({ branches: [...new Set(refs.map(x => x.ref.name))] }) });

function branchMenu(nodes: TreeNode<BranchNode>[]): MenuItem[] {
  const refs = selectedRefs();

  if (refs.length === 1) {
    const { info, ref: r } = refs[0];

    return [
      ...refMenu(info, r),
      { separator: true },
      r.type !== 'tag'
        ? {
          label: info.favorites.includes(r.name) ? 'Unmark as Favorite' : 'Mark as Favorite',
          icon: 'star-empty',
          run: () => post({ type: 'favorite', repo: info.root, name: r.name }),
        }
        : undefined,
      { label: 'Update Branch Filter in Log', run: () => setFilter({ branches: [r.name] }) },
      { label: 'Navigate Log to Selected Branch Head', run: () => reveal(info.root, r.hash) },
    ].filter(Boolean) as MenuItem[];
  }

  if (refs.length === 2 && refs[0].info === refs[1].info) {
    const [{ info, ref: x }, { ref: y }] = refs;

    return [
      { label: 'Compare Branches', run: () => post({ type: 'action', id: 'compareBranches', repo: info.root, a: x.name, b: y.name }) },
      { label: 'Show Files Diff', run: () => post({ type: 'action', id: 'showFilesDiff', repo: info.root, a: x.name, b: y.name }) },
      { separator: true },
      filterBySelected(refs),
    ];
  }

  if (refs.length > 1) {
    return [filterBySelected(refs)];
  }

  const d = nodes.length === 1 ? nodes[0].data : undefined;
  if (d && (d.kind === 'repo' || (d.kind === 'group' && d.type === 'remote'))) {
    return repoMenu(d.repo);
  }

  return [];
}

function renderBranchNode(node: TreeNode<BranchNode>, el: HTMLElement): void {
  const d = node.data;
  const info = repoInfo(d.repo);

  if (d.kind === 'repo') {
    el.append(h('span.repo-mark', { style: `background:${repoColor(d.repo)}` }), icon('repo'), h('span.name', d.label));
    el.title = d.repo;
    return;
  }

  if (d.kind === 'head') {
    const at = info?.head.branch ?? (info?.head.hash ? shortHash(info.head.hash) : undefined);
    el.append(icon('target'), h('span.name', at ? `HEAD (${at})` : 'HEAD'));
    return;
  }

  if (d.kind === 'group') {
    el.append(h('span.name', d.label));
    return;
  }

  if (d.kind === 'folder') {
    el.append(icon('folder'), h('span.name', d.label));
    return;
  }

  const r = d.ref;
  const isCur = r.type === 'local' && r.name === info?.head.branch;
  const fav = !!info?.favorites.includes(r.name);
  el.append(icon(r.type === 'tag' ? 'tag' : isCur ? 'target' : fav ? 'star-full' : 'git-branch'),
    h('span.name', { className: isCur ? 'branch-current' : '' }, d.label));
  el.title = r.name + (r.upstream ? ` → ${r.upstream}${r.upstreamGone ? ' (no longer exists)' : ''}` : '');

  if (r.type === 'local' && r.upstream) {
    el.append(h('span.upstream', { className: r.upstreamGone ? 'gone' : '' }, r.upstream));
  }

  if (r.type === 'local' && (r.ahead || r.behind)) {
    const track = h('span.track');
    if (r.behind) {
      track.append(h('span.in', `↙${r.behind > 99 ? '99+' : r.behind}`));
    }
    if (r.ahead) {
      track.append(h('span.out', ` ↗${r.ahead > 99 ? '99+' : r.ahead}`));
    }

    el.append(track);
  }
}

function refTree(refs: Ref[], prefix: string, strip: number, info: LogRepoInfo): TreeNode<BranchNode>[] {
  const repo = info.root;
  const items = refs.map(r => ({ path: r.name.slice(strip), ref: r }));
  const nodes = buildPathTree<{ path: string; ref: Ref }, BranchNode>(items, prefix,
    name => ({ repo, kind: 'folder', label: name }),
    it => ({ repo, kind: 'ref', ref: it.ref, label: it.path.split('/').pop()! }),
    it => `${prefix}ref:${it.ref.fullName}`);

  // current branch first, then favorites
  const rank = (n: TreeNode<BranchNode>) => (n.data.kind !== 'ref' ? 2
    : n.data.ref.name === info.head.branch && n.data.ref.type === 'local' ? 0
    : info.favorites.includes(n.data.ref.name) ? 1
    : 3);
  const sortRec = (list: TreeNode<BranchNode>[]) => {
    list.sort((a, b) => rank(a) - rank(b));
    list.forEach(n => n.children && sortRec(n.children));
  };

  sortRec(nodes);
  return nodes;
}

/** HEAD, Local, Remote and Tags of one repository. `pre` keeps the node ids of several repositories apart. */
function repoBranchNodes(info: LogRepoInfo, pre: string): TreeNode<BranchNode>[] {
  const repo = info.root;
  const match = (r: Ref) => !branchSearch || r.name.toLowerCase().includes(branchSearch);
  const locals = info.refs.filter(r => r.type === 'local' && match(r));
  const remotes = info.refs.filter(r => r.type === 'remote' && match(r));
  const tags = info.refs.filter(r => r.type === 'tag' && match(r));

  const roots: TreeNode<BranchNode>[] = [];
  if (!branchSearch) {
    roots.push({ id: `${pre}head`, data: { repo, kind: 'head' } });
  }

  if (!branchSearch || locals.length) {
    roots.push({
      id: `${pre}g:local`,
      data: { repo, kind: 'group', label: 'Local', type: 'local' },
      children: refTree(locals, `${pre}l:`, 0, info),
    });
  }

  // Hidden while the repository has no remote; shown for a remote without (matching) branches, for its menu.
  if (info.remotes.length && (!branchSearch || remotes.length)) {
    roots.push({
      id: `${pre}g:remote`, data: { repo, kind: 'group', label: 'Remote', type: 'remote' },
      children: info.remotes.filter(n => remotes.some(r => r.remote === n)).map(name => ({
        id: `${pre}g:remote:${name}`, data: { repo, kind: 'group' as const, label: name, type: 'remoteName' as const },
        children: refTree(remotes.filter(r => r.remote === name), `${pre}r:${name}:`, name.length + 1, info),
      })),
    });
  }

  if (tags.length) {
    roots.push({
      id: `${pre}g:tags`,
      data: { repo, kind: 'group', label: 'Tags', type: 'tags' },
      children: refTree(tags.slice().reverse(), `${pre}t:`, 0, info),
    });
  }

  return roots;
}

const branchNoMatch = h('div.empty.hidden', { role: 'status' }, 'No branch or tag matches');

export function renderBranches(): void {
  const t = active;
  if (!t || t.tab.kind !== 'log') {
    return;
  }

  if (!branchesPane.firstChild) {
    const search = h('input.search', {
      type: 'text',
      placeholder: 'Branch or tag',
      title: 'Search branches and tags (Escape clears)',
      'aria-label': 'Search branches and tags',
    }) as HTMLInputElement;
    search.addEventListener('input', () => {
      branchSearch = search.value.trim().toLowerCase();
      renderBranches();
    });

    search.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape' && search.value) {
        search.value = '';
        branchSearch = '';
        renderBranches();
        e.preventDefault();
      } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        branchTree.el.focus();
        e.preventDefault();
      }
    });

    const one = (fn: (r: RepoRef) => void) => () => {
      const r = selectedRefs()[0];
      if (r) {
        fn(r);
      }
    };
    const act = (id: LogActionId) => one(r => post({ type: 'action', id, repo: r.info.root, ref: r.ref.fullName }));

    branchesPane.append(
      h('div.toolbar.branches-toolbar',
        iconButton('chevron-left', 'Hide Git Branches', () => {
          ui.showBranches = false;
          saveUi();
          panes.activate(active);
        }),
        iconButton('add', 'New Branch', () => {
          const r = selectedRefs()[0];
          const repo = r?.info.root ?? panelRepos()[0];
          if (repo) {
            post({ type: 'action', id: 'newBranch', repo, ref: r?.ref.fullName });
          }
        }),
        branchButtons.update = iconButton('arrow-down', 'Pull', act('update')),
        branchButtons.delete = iconButton('trash', 'Delete Branch', act('delete')),
        branchButtons.compare = iconButton('git-compare', 'Compare with Current', act('compare')),
        branchButtons.fetch = iconButton('repo-fetch', 'Fetch', () => {
          for (const repo of panelRepos()) {
            post({ type: 'action', id: 'fetch', repo });
          }
        }),
        branchButtons.favorite = iconButton(
          'star-empty',
          'Mark/Unmark as Favorite',
          one(r => post({ type: 'favorite', repo: r.info.root, name: r.ref.name })),
        ),
        branchButtons.navigate = iconButton('target', 'Navigate Log to Selected Branch Head', one(r => reveal(r.info.root, r.ref.hash))),
        h('span.spacer'),
        iconButton('expand-all', 'Expand All', () => branchTree.expandAll()),
        iconButton('collapse-all', 'Collapse All', () => branchTree.collapseAll()),
      ),
      search, branchNoMatch, branchTree.el);
  }

  const shown = shownRepos(t);
  // one repository: its branches directly; several: a node per repository
  branchTree.setRoots(shown.length === 1 ? repoBranchNodes(shown[0], '') : shown.map(info => ({
    id: `repo:${info.root}`,
    data: { repo: info.root, kind: 'repo' as const, label: info.name },
    children: repoBranchNodes(info, `${info.root}|`),
  })));

  const found = shown.some(info => info.refs.some(r => r.name.toLowerCase().includes(branchSearch)));
  branchNoMatch.classList.toggle('hidden', !branchSearch || found);
  branchTree.el.classList.toggle('hidden', !!branchSearch && !found);
  updateBranchToolbar();
}

const branchButtons: Partial<Record<'update' | 'delete' | 'compare' | 'fetch' | 'favorite' | 'navigate', HTMLButtonElement>> = {};

/** The buttons act on the first selected branch or tag, by the rules of its context menu. */
function updateBranchToolbar(): void {
  const b = branchButtons;
  if (!b.update || !b.delete || !b.compare || !b.fetch || !b.favorite || !b.navigate) {
    return;
  }

  const r = selectedRefs()[0];
  const isCurrent = !!r && r.ref.type === 'local' && r.ref.name === r.info.head.branch;
  b.update.disabled = !r || r.ref.type !== 'local' || !!refMenuWhy(r.info, r.ref).update;
  b.update.title = refPullLabel(isCurrent, pullAsks);
  b.update.setAttribute('aria-label', b.update.title);
  b.delete.disabled = !r || isCurrent;
  b.compare.disabled = !r || isCurrent;
  b.fetch.disabled = !panelRepos().some(repo => repoInfo(repo)?.remotes.length);
  b.favorite.disabled = !r || r.ref.type === 'tag';
  b.navigate.disabled = !r;
}
