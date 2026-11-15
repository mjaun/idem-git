import * as vscode from 'vscode';
import * as path from 'node:path';
import { Ctx } from '../ctx';
import { Repository } from '../git/repository';
import { Change, FileStatus } from '../git/types';
import { openChangeDiff } from '../content';
import { plural } from '../util';

/** Scheme of the tree items' resource URIs: gives them a file icon and the colour of their status. */
const ITEM_SCHEME = 'idea-git-change';
const GROUPING_KEY = 'ideaGit.changes.groupByDirectory';

export interface FileNode { kind: 'file'; change: Change; }
export interface DirNode { kind: 'dir'; /** Path from the repository root. */ path: string; /** Path from the parent node. */ label: string; children: ChangesNode[]; files: number; }
export type ChangesNode = FileNode | DirNode;

interface Comparison {
  repo: Repository;
  title: string;
  from: string;
  /** undefined: the working tree. */
  to: string | undefined;
  changes: Change[];
}

const DECORATIONS: Partial<Record<FileStatus, { badge: string; color: string; tooltip: string }>> = {
  modified: { badge: 'M', color: 'gitDecoration.modifiedResourceForeground', tooltip: 'Modified' },
  added: { badge: 'A', color: 'gitDecoration.addedResourceForeground', tooltip: 'Added' },
  deleted: { badge: 'D', color: 'gitDecoration.deletedResourceForeground', tooltip: 'Deleted' },
  renamed: { badge: 'R', color: 'gitDecoration.renamedResourceForeground', tooltip: 'Renamed' },
  copied: { badge: 'C', color: 'gitDecoration.addedResourceForeground', tooltip: 'Copied' },
};

/** Directory tree of the changes; chains of directories with a single child are shown as one node, as in IDEA. */
export function buildTree(changes: Change[]): ChangesNode[] {
  const root: DirNode = { kind: 'dir', path: '', label: '', children: [], files: 0 };
  const dirs = new Map<string, DirNode>([['', root]]);
  const dirOf = (p: string): DirNode => {
    let d = dirs.get(p);
    if (!d) {
      const parent = dirOf(path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p));
      d = { kind: 'dir', path: p, label: path.posix.basename(p), children: [], files: 0 };
      dirs.set(p, d);
      parent.children.push(d);
    }
    return d;
  };
  for (const change of changes) {
    const dir = path.posix.dirname(change.path);
    dirOf(dir === '.' ? '' : dir).children.push({ kind: 'file', change });
  }
  const finish = (d: DirNode): DirNode => {
    let only = d.children[0];
    while (d !== root && d.children.length === 1 && only.kind === 'dir') {
      d = { ...only, label: `${d.label}/${only.label}` };
      only = d.children[0];
    }
    d.children = d.children.map(c => c.kind === 'dir' ? finish(c) : c).sort((a, b) =>
      a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : nameOf(a).localeCompare(nameOf(b)));
    d.files = d.children.reduce((n, c) => n + (c.kind === 'dir' ? c.files : 1), 0);
    return d;
  };
  return finish(root).children;
}

function nameOf(n: ChangesNode): string {
  return n.kind === 'dir' ? n.label : path.posix.basename(n.change.path);
}

/**
 * The "Changes" view: the files that differ between two revisions, or between a revision and the working
 * tree, as IDEA lists them for Compare with Local. Clicking a file opens its diff.
 */
export class ChangesViewProvider implements vscode.TreeDataProvider<ChangesNode>, vscode.FileDecorationProvider, vscode.Disposable {
  static readonly viewId = 'ideaGit.changes';

  private readonly treeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.treeEmitter.event;
  private readonly decorationEmitter = new vscode.EventEmitter<undefined>();
  readonly onDidChangeFileDecorations = this.decorationEmitter.event;

  private readonly view: vscode.TreeView<ChangesNode>;
  private readonly disposables: vscode.Disposable[] = [];
  private comparison: Comparison | undefined;
  private grouped: boolean;

  constructor(private readonly ctx: Ctx) {
    this.grouped = ctx.context.workspaceState.get(GROUPING_KEY, true);
    this.view = vscode.window.createTreeView(ChangesViewProvider.viewId, { treeDataProvider: this, showCollapseAll: true });
    const reg = (id: string, fn: (...a: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
    this.disposables.push(
      this.view, this.treeEmitter, this.decorationEmitter,
      vscode.window.registerFileDecorationProvider(this),
      // a comparison with the working tree follows the local changes
      ctx.repos.onDidChange(e => { const c = this.comparison; if (c && e.repo === c.repo && c.to === undefined) void this.refresh(); }),
      reg('ideaGit.changes.showDiff', (n?: ChangesNode) => this.showDiff(n)),
      reg('ideaGit.changes.jumpToSource', (n?: ChangesNode) => this.jumpToSource(n)),
      reg('ideaGit.changes.groupByDirectory', () => this.setGrouped(true)),
      reg('ideaGit.changes.viewAsList', () => this.setGrouped(false)),
      reg('ideaGit.changes.refresh', () => this.refresh()),
      reg('ideaGit.changes.close', () => this.close()),
    );
    void vscode.commands.executeCommand('setContext', 'ideaGit.changes.grouped', this.grouped);
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }

  /** Lists the files that differ between `from` and `to` (the working tree when omitted) and brings the view up. */
  async show(repo: Repository, title: string, from: string, to?: string): Promise<void> {
    const changes = await repo.diffNameStatus(from, to);
    if (changes.length === 0) {
      void vscode.window.showInformationMessage('There are no differences.');
      return;
    }
    this.comparison = { repo, title, from, to, changes };
    this.update();
    await vscode.commands.executeCommand('setContext', 'ideaGit.changes.active', true);
    await vscode.commands.executeCommand(`${ChangesViewProvider.viewId}.focus`);
  }

  private update(): void {
    const c = this.comparison;
    // the header then reads "Changes: 1a2b3c4d ↔ Local"
    this.view.title = c?.title ?? 'Changes';
    this.view.message = c && c.changes.length === 0 ? 'There are no differences.' : undefined;
    this.treeEmitter.fire();
    this.decorationEmitter.fire(undefined);
  }

  private async refresh(): Promise<void> {
    const c = this.comparison;
    if (!c) return;
    let changes: Change[];
    try { changes = await c.repo.diffNameStatus(c.from, c.to); } catch { return; } // e.g. the revision is gone
    if (this.comparison !== c) return;
    c.changes = changes;
    this.update();
  }

  private close(): void {
    this.comparison = undefined;
    this.update();
    void vscode.commands.executeCommand('setContext', 'ideaGit.changes.active', false);
  }

  private setGrouped(grouped: boolean): void {
    this.grouped = grouped;
    void this.ctx.context.workspaceState.update(GROUPING_KEY, grouped);
    void vscode.commands.executeCommand('setContext', 'ideaGit.changes.grouped', grouped);
    this.treeEmitter.fire();
  }

  private fileNode(n?: ChangesNode): FileNode | undefined {
    const node = n ?? this.view.selection[0];
    return node?.kind === 'file' ? node : undefined;
  }

  private async showDiff(n?: ChangesNode): Promise<void> {
    const c = this.comparison, file = this.fileNode(n);
    if (c && file) await openChangeDiff(c.repo, file.change, c.from, c.to, { preserveFocus: true });
  }

  private async jumpToSource(n?: ChangesNode): Promise<void> {
    const c = this.comparison, file = this.fileNode(n);
    if (!c || !file) return;
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(c.repo.abs(file.change.path)), { preview: false });
    } catch {
      void vscode.window.showWarningMessage(`${path.posix.basename(file.change.path)} does not exist in the working tree.`);
    }
  }

  // ---------------------------------------------------------------- tree

  getChildren(node?: ChangesNode): ChangesNode[] {
    if (node) return node.kind === 'dir' ? node.children : [];
    const changes = this.comparison?.changes ?? [];
    if (this.grouped) return buildTree(changes);
    return changes.map(change => ({ kind: 'file' as const, change })).sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.change.path.localeCompare(b.change.path));
  }

  getTreeItem(node: ChangesNode): vscode.TreeItem {
    const repo = this.comparison!.repo;
    if (node.kind === 'dir') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `dir:${node.path}`;
      item.resourceUri = vscode.Uri.file(repo.abs(node.path));
      item.iconPath = vscode.ThemeIcon.Folder;
      item.description = plural(node.files, 'file');
      item.contextValue = 'directory';
      return item;
    }
    const { change } = node;
    const item = new vscode.TreeItem(path.posix.basename(change.path));
    item.id = `file:${change.path}`;
    item.resourceUri = vscode.Uri.from({ scheme: ITEM_SCHEME, path: '/' + change.path, query: change.status });
    const dir = path.posix.dirname(change.path);
    const details = [
      this.grouped || dir === '.' ? '' : dir,
      change.oldPath ? `← ${change.oldPath}` : '',
    ].filter(Boolean);
    item.description = details.join('  ') || undefined;
    item.tooltip = `${change.path}${change.oldPath ? ` ← ${change.oldPath}` : ''}`;
    item.contextValue = 'change';
    item.command = { command: 'ideaGit.changes.showDiff', title: 'Show Diff', arguments: [node] };
    return item;
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== ITEM_SCHEME) return undefined;
    const d = DECORATIONS[uri.query as FileStatus];
    return d && { badge: d.badge, tooltip: d.tooltip, color: new vscode.ThemeColor(d.color) };
  }
}
