import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { Ctx, run, status } from '../ctx';
import { Repository } from '../git/repository';
import { Change, FileStatus } from '../git/types';
import { openChangeDiff } from '../content';
import { plural } from '../util';
import { confirmRestore, trashFile } from '../actions/files';

/** Scheme of the tree items' resource URIs: gives them a file icon and the colour of their status. */
/**
 * Scheme of the resources of files listed as changes of a comparison, a commit or a stash: their status is
 * in the query, and the badge and colour come from that, not from what the file is in the working tree.
 */
export const ITEM_SCHEME = 'idem-git-change';
export const changeItemUri = (change: { path: string; status: string }) =>
  vscode.Uri.from({ scheme: ITEM_SCHEME, path: '/' + change.path, query: change.status });
const GROUPING_KEY = 'idemGit.changes.groupByDirectory';

export interface FileNode { kind: 'file'; change: Change; }
export interface DirNode {
  kind: 'dir';
  /** Path from the repository root. */
  path: string;
  /** Path from the parent node. */
  label: string;
  children: ChangesNode[];
  files: number;
}
export type ChangesNode = FileNode | DirNode;

interface Comparison {
  repo: Repository;
  title: string;
  from: string;
  /** undefined: the working tree. */
  to: string | undefined;
  changes: Change[];
  /**
   * The list holds the changes of commits instead of a comparison of `from` and `to`: the revisions each
   * file is compared between, by path. Such a list never changes.
   */
  revs?: Map<string, Revs>;
}

/** The two sides of a file's diff. `from` undefined: the file has no earlier side, `to` undefined: the working tree. */
interface Revs { from: string | undefined; to: string | undefined; }

/** A file a commit changed, as the Log lists it: `from` is the commit's first parent (none for a root commit). */
export interface CommitChange { change: Change; from: string | undefined; to: string; }

const revsOf = (c: Comparison, change: Change): Revs => c.revs?.get(change.path) ?? c;

const DECORATIONS: Partial<Record<FileStatus, { badge: string; color: string; tooltip: string }>> = {
  modified: { badge: 'M', color: 'idemGit.modifiedFileForeground', tooltip: 'Modified' },
  added: { badge: 'A', color: 'idemGit.addedFileForeground', tooltip: 'Added' },
  deleted: { badge: 'D', color: 'gitDecoration.deletedResourceForeground', tooltip: 'Deleted' },
  renamed: { badge: 'R', color: 'idemGit.renamedFileForeground', tooltip: 'Renamed' },
  copied: { badge: 'C', color: 'idemGit.addedFileForeground', tooltip: 'Copied' },
};

/** Directory tree of the changes; chains of directories with a single child are shown as one node. */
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

function filesOf(n: ChangesNode): FileNode[] {
  return n.kind === 'file' ? [n] : n.children.flatMap(filesOf);
}

function nameOf(n: ChangesNode): string {
  return n.kind === 'dir' ? n.label : path.posix.basename(n.change.path);
}

/**
 * The "Changes" view: the files that differ between two revisions, or between a revision and the working
 * tree. Clicking a file opens its diff.
 */
export class ChangesViewProvider
  implements vscode.TreeDataProvider<ChangesNode>, vscode.FileDecorationProvider, vscode.Disposable {
  static readonly viewId = 'idemGit.changes';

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
    this.view = vscode.window.createTreeView(ChangesViewProvider.viewId, {
      treeDataProvider: this,
      showCollapseAll: true,
      canSelectMany: true,
    });

    const reg = (id: string, fn: (...a: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
    this.disposables.push(
      this.view, this.treeEmitter, this.decorationEmitter,
      vscode.window.registerFileDecorationProvider(this),
      // a comparison with the working tree follows the local changes
      ctx.repos.onDidChange(e => {
        const c = this.comparison;
        if (!c || e.repo !== c.repo) {
          return;
        }

        if (c.to === undefined && !c.revs) {
          void this.refresh();
        } else {
          this.treeEmitter.fire(); // which of the files exist in the working tree may have changed
        }
      }),
      reg('idemGit.changes.showDiff', (n?: ChangesNode) => this.showDiff(n)),
      reg('idemGit.changes.jumpToSource', (n?: ChangesNode) => this.jumpToSource(n)),
      reg('idemGit.changes.getFromRevision', (n?: ChangesNode, all?: ChangesNode[]) => this.getFromRevision(n, all)),
      reg('idemGit.changes.groupByDirectory', () => this.setGrouped(true)),
      reg('idemGit.changes.viewAsList', () => this.setGrouped(false)),
      reg('idemGit.changes.refresh', () => this.refresh()),
      reg('idemGit.changes.close', () => this.close()),
    );

    void vscode.commands.executeCommand('setContext', 'idemGit.changes.grouped', this.grouped);
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  /** Lists the files that differ between `from` and `to` (the working tree when omitted) and brings the view up. */
  async show(repo: Repository, title: string, from: string, to?: string): Promise<void> {
    const changes = await repo.diffNameStatus(from, to);
    if (changes.length === 0) {
      void vscode.window.showInformationMessage('There are no differences');
      return;
    }

    this.comparison = { repo, title, from, to, changes };
    this.update();
    await vscode.commands.executeCommand('setContext', 'idemGit.changes.active', true);
    await vscode.commands.executeCommand(`${ChangesViewProvider.viewId}.focus`);
  }

  /** Lists the files commits changed, each compared between its own commit and that commit's parent. */
  async showCommitChanges(repo: Repository, title: string, files: CommitChange[]): Promise<void> {
    if (files.length === 0) {
      return;
    }

    this.comparison = {
      repo, title, from: files[0].from ?? files[0].to, to: files[0].to,
      changes: files.map(f => f.change),
      revs: new Map(files.map(f => [f.change.path, { from: f.from, to: f.to }])),
    };

    this.update();
    await vscode.commands.executeCommand('setContext', 'idemGit.changes.active', true);
    await vscode.commands.executeCommand(`${ChangesViewProvider.viewId}.focus`);
  }

  private update(): void {
    const c = this.comparison;

    // What is compared is a line above the files, not the title of the view: VS Code capitalises the words of
    // a title, which turns a hash or the name of a branch into another one ("F0120200", "Main ↔ Feature").
    this.view.title = 'Changes';
    this.view.message = !c ? undefined : c.changes.length === 0 ? `${c.title}: there are no differences` : c.title;
    this.treeEmitter.fire();
    this.decorationEmitter.fire(undefined);
  }

  private async refresh(): Promise<void> {
    const c = this.comparison;
    if (!c || c.revs) {
      return;
    }

    let changes: Change[];
    try {
      changes = await c.repo.diffNameStatus(c.from, c.to);
    } catch {
      return;
    } // e.g. the revision is gone

    if (this.comparison !== c) {
      return;
    }

    c.changes = changes;
    this.update();
  }

  private close(): void {
    this.comparison = undefined;
    this.update();
    void vscode.commands.executeCommand('setContext', 'idemGit.changes.active', false);
  }

  private setGrouped(grouped: boolean): void {
    this.grouped = grouped;
    void this.ctx.context.workspaceState.update(GROUPING_KEY, grouped);
    void vscode.commands.executeCommand('setContext', 'idemGit.changes.grouped', grouped);
    this.treeEmitter.fire();
  }

  private fileNode(n?: ChangesNode): FileNode | undefined {
    const node = n ?? this.view.selection[0];
    return node?.kind === 'file' ? node : undefined;
  }

  private async showDiff(n?: ChangesNode): Promise<void> {
    const c = this.comparison, file = this.fileNode(n);
    if (!c || !file) {
      return;
    }

    const { from, to } = revsOf(c, file.change);
    await openChangeDiff(c.repo, file.change, from, to, { preserveFocus: true });
  }

  private async jumpToSource(n?: ChangesNode): Promise<void> {
    const c = this.comparison, file = this.fileNode(n);
    if (!c || !file) {
      return;
    }

    try {
      await vscode.window.showTextDocument(vscode.Uri.file(c.repo.abs(file.change.path)), { preview: false });
    } catch {
      void vscode.window.showWarningMessage(`${path.posix.basename(file.change.path)} does not exist in the working tree`);
    }
  }

  /**
   * "Restore from Commit": makes the working tree files what they are in the revision the working tree is
   * compared with, or in the newer one of two compared revisions.
   */
  private async getFromRevision(n?: ChangesNode, all?: ChangesNode[]): Promise<void> {
    const c = this.comparison;
    if (!c) {
      return;
    }

    const nodes = all?.length ? all : n ? [n] : [...this.view.selection];
    const changes = [...new Set(nodes.flatMap(filesOf))].map(f => f.change);
    if (!changes.length) {
      return;
    }

    // paths to take from a revision and paths that do not exist in it
    const take: { path: string; rev: string }[] = [], remove: string[] = [];
    for (const ch of changes) {
      const { from, to } = revsOf(c, ch);
      if (to !== undefined) {
        if (ch.status === 'deleted') {
          remove.push(ch.path);
        } else {
          take.push({ path: ch.path, rev: to });
        }
      } else if (ch.status === 'added' || ch.status === 'copied') {
        remove.push(ch.path);
      } else if (ch.status === 'renamed' && ch.oldPath) {
        take.push({ path: ch.oldPath, rev: from! });
        remove.push(ch.path);
      } else {
        take.push({ path: ch.path, rev: from! });
      }
    }

    const revs = [...new Set(changes.map(ch => {
      const r = revsOf(c, ch);
      return r.to ?? r.from!;
    }))];
    const label = (rev: string) => (/^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 8) : rev);
    if (!(await confirmRestore(
      c.repo,
      take.map(t => t.path),
      remove,
      revs.length === 1 ? label(revs[0]) : 'the compared commits',
    ))) {
      return;
    }

    const r = await run(this.ctx, c.repo, 'Restoring from commit…', async () => {
      for (const p of remove) {
        await trashFile(c.repo, p);
      }

      for (const t of take) {
        const buf = await c.repo.show(t.rev, t.path);
        await fs.promises.mkdir(path.dirname(c.repo.abs(t.path)), { recursive: true });
        await fs.promises.writeFile(c.repo.abs(t.path), buf);
      }

      // a file whose removal was staged is known to Git again (without staging its content)
      if (take.length) {
        await c.repo.run(['add', '--intent-to-add', '--', ...take.map(t => t.path)], { okCodes: [1], silent: true });
      }
    }, { failTitle: 'Restore from commit failed' });
    if (r.ok) {
      status(`Restored ${plural(changes.length, 'file')} from ${revs.length === 1 ? label(revs[0]) : plural(revs.length, 'commit')}`);
    }
  }

  // ---------------------------------------------------------------- tree

  getChildren(node?: ChangesNode): ChangesNode[] {
    if (node) {
      return node.kind === 'dir' ? node.children : [];
    }

    const changes = this.comparison?.changes ?? [];
    if (this.grouped) {
      return buildTree(changes);
    }

    return changes
      .map(change => ({ kind: 'file' as const, change }))
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.change.path.localeCompare(b.change.path));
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

    // Jump to Source needs the file in the working tree
    item.contextValue = fs.existsSync(repo.abs(change.path)) ? 'change' : 'changeMissing';
    item.command = { command: 'idemGit.changes.showDiff', title: 'Show Diff', arguments: [node] };
    return item;
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== ITEM_SCHEME) {
      return undefined;
    }

    const d = DECORATIONS[uri.query as FileStatus];
    return d && { badge: d.badge, tooltip: d.tooltip, color: new vscode.ThemeColor(d.color) };
  }
}
