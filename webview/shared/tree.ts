import { h, icon } from './dom';
import { VirtualList } from './list';
import { isSelectAll } from './selectAll';

export interface TreeNode<T> {
  id: string;
  data: T;
  children?: TreeNode<T>[];
  /** Leaves that take part in checkbox inclusion. */
  checkable?: boolean;
}

export interface TreeOptions<T> {
  rowHeight?: number;
  checkboxes?: boolean;
  multiSelect?: boolean;
  render(node: TreeNode<T>, content: HTMLElement, expanded: boolean): void;
  /** `by` is the click or key press that changed the selection; it is missing when the code did. */
  onSelectionChange?(nodes: TreeNode<T>[], by?: MouseEvent | KeyboardEvent): void;
  /**
   * A plain click on a leaf, where VS Code's lists open what is clicked (*Workbench › List: Open Mode* is
   * `singleClick`, the default). Not called when only a double click opens.
   */
  onPreview?(node: TreeNode<T>): void;
  /** Double click or Enter. */
  onActivate?(node: TreeNode<T>): void;
  onContextMenu?(nodes: TreeNode<T>[], x: number, y: number): void;
  /** The nodes whose checkbox the user has just set to `value` (their leaves follow). */
  onCheckChange?(nodes: TreeNode<T>[], value: boolean): void;
  /** A checked leaf that is only partly included is drawn as mixed. */
  isPartial?(node: TreeNode<T>): boolean;
  onKey?(e: KeyboardEvent, nodes: TreeNode<T>[]): boolean | void;
  /** Initially collapsed node ids are expanded unless this returns false. */
  defaultExpanded?(node: TreeNode<T>): boolean;
  /** While it answers true every node is shown expanded, whatever was collapsed (a tree that is searched shows what was found). */
  forceExpanded?(): boolean;
  /** What a screen reader calls the tree. */
  label?: string;
}

interface FlatRow<T> { node: TreeNode<T>; depth: number; pos: number; size: number; }

/** VS Code's `workbench.list.openMode`, which the page is given (see webviewHtml in src/util.ts). */
const singleClickOpens = (window as any).__openMode !== 'doubleClick';

let treeCount = 0;

export class Tree<T> {
  readonly list: VirtualList;
  readonly el: HTMLElement;
  private roots: TreeNode<T>[] = [];
  private flat: FlatRow<T>[] = [];
  private readonly collapsed = new Set<string>();
  private readonly expandedExplicit = new Set<string>();
  readonly selected = new Set<string>();
  /** Checked leaf ids. */
  readonly checked = new Set<string>();
  private anchor: string | undefined;
  private focusId: string | undefined;
  private byId = new Map<string, TreeNode<T>>();
  private readonly domId = `tree${++treeCount}`;

  constructor(private readonly opts: TreeOptions<T>) {
    this.list = new VirtualList(opts.rowHeight ?? 22, i => this.renderRow(i), 'tree');
    this.el = this.list.el;

    this.el.setAttribute('role', 'tree');
    if (opts.multiSelect !== false) {
      this.el.setAttribute('aria-multiselectable', 'true');
    }
    if (opts.label) {
      this.el.setAttribute('aria-label', opts.label);
    }

    this.el.addEventListener('keydown', e => this.onKeyDown(e));

    this.el.addEventListener('contextmenu', e => {
      if ((e.target as HTMLElement).closest('.tree-row')) {
        return;
      }

      e.preventDefault();
      this.opts.onContextMenu?.([], e.clientX, e.clientY);
    });
  }

  setRoots(roots: TreeNode<T>[]): void {
    this.roots = roots;
    this.byId.clear();

    const walk = (n: TreeNode<T>) => {
      this.byId.set(n.id, n);
      n.children?.forEach(walk);
    };
    roots.forEach(walk);

    for (const id of [...this.selected]) {
      if (!this.byId.has(id)) {
        this.selected.delete(id);
      }
    }

    for (const id of [...this.checked]) {
      if (!this.byId.has(id)) {
        this.checked.delete(id);
      }
    }

    this.reflow();
  }

  private isExpanded(n: TreeNode<T>): boolean {
    if (this.opts.forceExpanded?.()) {
      return true;
    }
    if (this.collapsed.has(n.id)) {
      return false;
    }
    if (this.expandedExplicit.has(n.id)) {
      return true;
    }

    return this.opts.defaultExpanded ? this.opts.defaultExpanded(n) : true;
  }

  private reflow(): void {
    this.flat = [];

    const walk = (n: TreeNode<T>, depth: number, pos: number, size: number) => {
      this.flat.push({ node: n, depth, pos, size });
      if (n.children && this.isExpanded(n)) {
        n.children.forEach((c, i) => walk(c, depth + 1, i + 1, n.children!.length));
      }
    };
    this.roots.forEach((r, i) => walk(r, 0, i + 1, this.roots.length));

    this.list.setCount(this.flat.length);
    this.syncActive();
  }

  /** Tells assistive technology which row has the focus: the rows themselves are never focused. */
  private syncActive(): void {
    const i = this.focusId === undefined ? -1 : this.flat.findIndex(r => r.node.id === this.focusId);
    if (i >= 0) {
      this.el.setAttribute('aria-activedescendant', `${this.domId}-${i}`);
    } else {
      this.el.removeAttribute('aria-activedescendant');
    }
  }

  refresh(): void {
    this.list.invalidate();
    this.syncActive();
  }

  /** Updates selection classes without re-creating rows (keeps click/dblclick targets alive). */
  private syncSelection(): void {
    this.list.eachRow((i, el) => {
      const id = this.flat[i]?.node.id;
      el.classList.toggle('selected', id !== undefined && this.selected.has(id));
      el.classList.toggle('focused', id !== undefined && this.focusId === id);
      el.setAttribute('aria-selected', String(id !== undefined && this.selected.has(id)));
    });

    this.syncActive();
  }

  node(id: string): TreeNode<T> | undefined { return this.byId.get(id); }

  selectedNodes(): TreeNode<T>[] {
    return this.flat.filter(r => this.selected.has(r.node.id)).map(r => r.node);
  }

  leaves(n: TreeNode<T>): TreeNode<T>[] {
    if (!n.children) {
      return [n];
    }
    return n.children.flatMap(c => this.leaves(c));
  }

  allLeaves(): TreeNode<T>[] { return this.roots.flatMap(r => this.leaves(r)); }

  checkState(n: TreeNode<T>): boolean | 'mixed' | undefined {
    const leaves = this.leaves(n).filter(l => l.checkable);
    if (!leaves.length) {
      return undefined;
    }

    const c = leaves.filter(l => this.checked.has(l.id)).length;
    if (c === 0) {
      return false;
    }

    return c === leaves.length && !(this.opts.isPartial && leaves.some(l => this.opts.isPartial!(l))) ? true : 'mixed';
  }

  setChecked(n: TreeNode<T>, value: boolean): void {
    for (const l of this.leaves(n)) {
      if (!l.checkable) {
        continue;
      }
      if (value) {
        this.checked.add(l.id);
      } else {
        this.checked.delete(l.id);
      }
    }

    this.refresh();
    this.opts.onCheckChange?.([n], value);
  }

  expandAll(): void {
    this.collapsed.clear();
    for (const n of this.byId.values()) {
      if (n.children) {
        this.expandedExplicit.add(n.id);
      }
    }

    this.reflow();
  }

  collapseAll(): void {
    this.expandedExplicit.clear();
    for (const n of this.byId.values()) {
      if (n.children) {
        this.collapsed.add(n.id);
      }
    }

    this.reflow();
  }

  toggle(n: TreeNode<T>, expand?: boolean): void {
    const want = expand ?? !this.isExpanded(n);
    if (want) {
      this.collapsed.delete(n.id);
      this.expandedExplicit.add(n.id);
    } else {
      this.collapsed.add(n.id);
      this.expandedExplicit.delete(n.id);
    }

    this.reflow();
  }

  select(ids: string[], reveal = true): void {
    this.selected.clear();
    for (const id of ids) {
      this.selected.add(id);
    }
    this.anchor = this.focusId = ids[ids.length - 1];

    if (reveal && this.focusId) {
      const idx = this.flat.findIndex(r => r.node.id === this.focusId);
      if (idx >= 0) {
        this.list.scrollToIndex(idx);
      }
    }

    this.refresh();
    this.opts.onSelectionChange?.(this.selectedNodes());
  }

  private renderRow(i: number): HTMLElement {
    const { node, depth, pos, size } = this.flat[i];

    const content = h('span.tree-content');
    const hasChildren = !!node.children;
    this.opts.render(node, content, hasChildren && this.isExpanded(node));

    const twistie = h('span.tree-twistie', hasChildren ? icon(this.isExpanded(node) ? 'chevron-down' : 'chevron-right') : null);

    let checkbox: HTMLElement | null = null;
    let checkState: boolean | 'mixed' | undefined;
    if (this.opts.checkboxes) {
      const state = this.checkState(node);
      if (state !== undefined) {
        checkState = state;

        // the row carries the state for assistive technology
        checkbox = h('span.checkbox', { 'aria-hidden': 'true', className: state === true ? 'checked' : state === 'mixed' ? 'mixed' : '' },
          state === true ? icon('check') : state === 'mixed' ? icon('dash') : null);

        checkbox.addEventListener('click', e => {
          e.stopPropagation();
          this.setChecked(node, state !== true);
        });
        checkbox.addEventListener('dblclick', e => e.stopPropagation());
      }
    }

    const row = h('div.tree-row', {
      id: `${this.domId}-${i}`,
      role: 'treeitem',
      'aria-level': depth + 1, 'aria-posinset': pos, 'aria-setsize': size,
      'aria-selected': String(this.selected.has(node.id)),
      'aria-expanded': hasChildren ? String(this.isExpanded(node)) : undefined,
      'aria-checked': checkState === undefined ? undefined : String(checkState),
      className: (this.selected.has(node.id) ? 'selected ' : '') + (this.focusId === node.id ? 'focused' : ''),
      style: `padding-left:${4 + depth * 16}px`,
    }, twistie, checkbox, content);

    twistie.addEventListener('click', e => {
      if (hasChildren) {
        e.stopPropagation();
        this.toggle(node);
      }
    });

    row.addEventListener('mousedown', e => {
      if (e.button === 2 && this.selected.has(node.id)) {
        return;
      }
      if ((e.target as HTMLElement).closest('.checkbox, .tree-twistie, a')) {
        return;
      }

      this.clickSelect(i, e);
    });

    row.addEventListener('click', e => {
      // the second click of a double click activates instead; a click with Ctrl or Shift selects
      if (!singleClickOpens || hasChildren || e.detail > 1 || e.ctrlKey || e.metaKey || e.shiftKey) {
        return;
      }
      if ((e.target as HTMLElement).closest('.checkbox, .tree-twistie, a')) {
        return;
      }

      this.opts.onPreview?.(node);
    });

    row.addEventListener('dblclick', () => {
      if (hasChildren) {
        this.toggle(node);
      } else {
        this.opts.onActivate?.(node);
      }
    });

    row.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      this.opts.onContextMenu?.(this.selectedNodes(), e.clientX, e.clientY);
    });

    return row;
  }

  private clickSelect(i: number, e: MouseEvent | KeyboardEvent): void {
    const id = this.flat[i].node.id;
    const multi = this.opts.multiSelect !== false;

    if (multi && e.shiftKey && this.anchor) {
      const a = this.flat.findIndex(r => r.node.id === this.anchor);
      if (!(e.ctrlKey || e.metaKey)) {
        this.selected.clear();
      }
      if (a >= 0) {
        for (let k = Math.min(a, i); k <= Math.max(a, i); k++) {
          this.selected.add(this.flat[k].node.id);
        }
      }
    } else if (multi && (e.ctrlKey || e.metaKey) && e instanceof MouseEvent) {
      if (this.selected.has(id)) {
        this.selected.delete(id);
      } else {
        this.selected.add(id);
      }

      this.anchor = id;
    } else {
      this.selected.clear();
      this.selected.add(id);
      this.anchor = id;
    }

    this.focusId = id;
    this.syncSelection();
    this.opts.onSelectionChange?.(this.selectedNodes(), e);
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (this.opts.onKey?.(e, this.selectedNodes())) {
      e.preventDefault();
      return;
    }

    const idx = this.flat.findIndex(r => r.node.id === this.focusId);

    const go = (i: number) => {
      i = Math.max(0, Math.min(this.flat.length - 1, i));
      if (!this.flat[i]) {
        return;
      }

      this.clickSelect(i, e);
      this.list.scrollToIndex(i);
      e.preventDefault();
    };

    const cur = this.flat[idx];
    switch (e.key) {
      case 'ArrowDown':
        go(idx + 1);
        break;
      case 'ArrowUp':
        go(idx < 0 ? 0 : idx - 1);
        break;
      case 'Home':
        go(0);
        break;
      case 'End':
        go(this.flat.length - 1);
        break;
      case 'PageDown':
        go(idx + this.list.pageSize());
        break;
      case 'PageUp':
        go(idx - this.list.pageSize());
        break;
      case 'ArrowRight':
        if (cur?.node.children) {
          if (!this.isExpanded(cur.node)) {
            this.toggle(cur.node, true);
          } else {
            go(idx + 1);
          }
          e.preventDefault();
        }
        break;
      case 'ArrowLeft':
        if (cur?.node.children && this.isExpanded(cur.node)) {
          this.toggle(cur.node, false);
        } else if (cur) {
          for (let k = idx - 1; k >= 0; k--) {
            if (this.flat[k].depth < cur.depth) {
              go(k);
              break;
            }
          }
        }
        e.preventDefault();
        break;
      case 'Enter':
        if (cur) {
          if (cur.node.children) {
            this.toggle(cur.node);
          } else {
            this.opts.onActivate?.(cur.node);
          }
          e.preventDefault();
        }
        break;
      case ' ':
        if (this.opts.checkboxes) {
          const nodes = this.selectedNodes();
          if (nodes.length) {
            const allOn = nodes.every(n => this.checkState(n) === true);
            for (const n of nodes) {
              for (const l of this.leaves(n)) {
                if (!l.checkable) {
                  continue;
                }
                if (allOn) {
                  this.checked.delete(l.id);
                } else {
                  this.checked.add(l.id);
                }
              }
            }

            this.refresh();
            this.opts.onCheckChange?.(nodes, !allOn);
          }
          e.preventDefault();
        }
        break;
    }

    if (isSelectAll(e)) {
      this.selectAll(e);
      e.preventDefault();
    }
  }

  /** Selects all rows that are shown, as Ctrl+A does; nothing changes in a tree with a single selection. */
  selectAll(e?: KeyboardEvent): void {
    if (this.opts.multiSelect === false) {
      return;
    }

    this.selected.clear();
    for (const r of this.flat) {
      this.selected.add(r.node.id);
    }

    this.refresh();
    this.opts.onSelectionChange?.(this.selectedNodes(), e);
  }
}

export interface PathItem { path: string; }

/**
 * Builds a directory tree from repo-relative paths, merging single-child directory chains
 * ("src/main/java" as one node) the way VS Code compacts folders.
 */
export function buildPathTree<T extends PathItem, D>(
  items: T[],
  idPrefix: string,
  makeDir: (name: string, fullPath: string) => D,
  makeLeaf: (item: T) => D,
  leafId: (item: T) => string,
): TreeNode<D>[] {
  interface Dir { name: string; path: string; dirs: Map<string, Dir>; files: T[]; }
  const root: Dir = { name: '', path: '', dirs: new Map(), files: [] };

  for (const it of items) {
    const parts = it.path.split('/');
    let d = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let next = d.dirs.get(parts[i]);
      if (!next) {
        next = { name: parts[i], path: parts.slice(0, i + 1).join('/'), dirs: new Map(), files: [] };
        d.dirs.set(parts[i], next);
      }
      d = next;
    }

    d.files.push(it);
  }

  const conv = (d: Dir): TreeNode<D>[] => {
    const out: TreeNode<D>[] = [];

    for (const sub of [...d.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      let cur = sub;
      let name = sub.name;
      while (cur.files.length === 0 && cur.dirs.size === 1) {
        cur = cur.dirs.values().next().value!;
        name += '/' + cur.name;
      }

      out.push({ id: `${idPrefix}dir:${cur.path}`, data: makeDir(name, cur.path), children: conv(cur) });
    }

    for (const f of d.files.sort((a, b) => a.path.localeCompare(b.path))) {
      out.push({ id: leafId(f), data: makeLeaf(f), checkable: true });
    }

    return out;
  };

  return conv(root);
}
