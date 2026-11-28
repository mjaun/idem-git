import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Emitter, parseNameStatus, Repository } from '../git/repository';
import { Change, StashEntry } from '../git/types';
import { Ctx, run, status } from '../ctx';
import { openChangeDiff, revUri } from '../content';
import { plural } from '../util';
import { BACK, StepPos, inputStep, pickManyStep, runSteps } from '../steps';

// ------------------------------------------------------------------ stash

export async function stashDialog(ctx: Ctx, repo: Repository): Promise<void> {
  if (!repo.changes.length) { void vscode.window.showInformationMessage('There are no local changes to stash'); return; }
  let message = '';
  const options = [{ label: 'Keep index', id: 'keep' }, { label: 'Include untracked', id: 'untracked' }];
  let opts = options.filter(o => o.id === 'untracked' && repo.changes.every(c => c.status === 'untracked'));
  const askMessage = async (pos: StepPos) => {
    const v = await inputStep(pos, { title: 'Stash', prompt: `Stash message (on ${repo.head.branch ?? 'detached HEAD'})`, placeholder: 'Enter stash message here', value: message });
    if (v === undefined || v === BACK) return v;
    message = v;
    return true;
  };
  const pickOpts = async (pos: StepPos) => {
    const sel = await pickManyStep(pos, { title: 'Stash', placeholder: 'Options (press Enter to stash)', items: options, selected: opts });
    if (!sel || sel === BACK) return sel;
    opts = sel;
    return true;
  };
  if (!(await runSteps(() => [askMessage, pickOpts]))) return;
  const r = await run(ctx, repo, 'Stashing changes…', () => repo.stash(message || undefined, {
    keepIndex: opts.some(o => o.id === 'keep'), includeUntracked: opts.some(o => o.id === 'untracked'),
  }), { failTitle: 'Stash failed' });
  if (!r.ok) return;
  // git succeeds without a stash when all there is are untracked files that were not included
  if (/^No local changes to save/m.test(r.value.stdout + r.value.stderr)) {
    void vscode.window.showInformationMessage('Nothing was stashed: the untracked files were not included');
  } else status('Changes stashed');
}

/**
 * Stash of the Commit view: stashes these changes only (the checked files), each repository into its own
 * stash under the same message. Untracked files among them are stashed too; the rest stays as it is.
 */
export async function stashFiles(ctx: Ctx, byRepo: Map<Repository, Change[]>): Promise<void> {
  const count = [...byRepo.values()].reduce((n, changes) => n + changes.length, 0);
  if (!count) return;
  const message = await vscode.window.showInputBox({ title: 'Stash Changes', prompt: `Stash message (${plural(count, 'file')})`, placeHolder: 'Enter stash message here' });
  if (message === undefined) return;
  let stashed = 0;
  for (const [repo, changes] of byRepo) {
    if (!changes.length) continue;
    // A renamed file is two paths: without the old one its deletion would stay behind. Git only stashes
    // paths that are in the index, where a staged rename has removed the old one: it is put back first, so
    // the stash holds the rename as a deleted and an added file.
    const oldPaths = changes.flatMap(c => (c.oldPath ? [c.oldPath] : []));
    const r = await run(ctx, repo, 'Stashing changes…', async () => {
      if (oldPaths.length) await repo.run(['reset', '-q', '--', ...oldPaths]);
      return repo.stash(message.trim() || undefined, {
        includeUntracked: changes.some(c => c.status === 'untracked'), paths: [...changes.map(c => c.path), ...oldPaths],
      });
    }, { failTitle: 'Stash failed' });
    if (!r.ok) return;
    if (!/^No local changes to save/m.test(r.value.stdout + r.value.stderr)) stashed += changes.length;
  }
  if (stashed) status(`${plural(stashed, 'file')} stashed`);
  else void vscode.window.showInformationMessage('Nothing was stashed: the files have no changes');
}

/** The revisions a file of a stash is compared between: an untracked file is in the stash's third parent. */
function stashRevs(entry: StashEntry, change: Change): { from: string | undefined; to: string } {
  return change.status === 'untracked' ? { from: undefined, to: `${entry.hash}^3` } : { from: `${entry.hash}^1`, to: entry.hash };
}

/** Lists the files of a stash, the untracked ones included, in the Changes view. */
async function viewStash(ctx: Ctx, repo: Repository, entry: StashEntry): Promise<void> {
  const changes = await repo.stashChanges(entry.hash);
  if (!changes.length) { void vscode.window.showInformationMessage('There are no differences'); return; }
  await ctx.showCommitChanges(repo, `Paths Affected by ${entry.ref}`, changes.map(change => ({ change, ...stashRevs(entry, change) })));
}

export async function applyStash(ctx: Ctx, repo: Repository, entry: StashEntry, pop: boolean, reinstateIndex = false): Promise<void> {
  const r = await run(ctx, repo, pop ? 'Popping stash…' : 'Applying stash…', () => repo.unstash(entry.ref, { pop, reinstateIndex }),
    { failTitle: 'Unstash failed', operation: 'Unstash' });
  if (r.ok) status(pop ? 'Stash popped' : 'Stash applied');
}

export async function dropStash(ctx: Ctx, repo: Repository, entry: StashEntry): Promise<void> {
  const ok = await vscode.window.showWarningMessage(`Drop Stash ${entry.ref}?`, { modal: true, detail: `"${entry.message}"\n\nThe stashed changes are deleted. This cannot be undone.` }, 'Drop');
  if (!ok) return;
  const r = await run(ctx, repo, 'Dropping stash…', () => repo.stashDrop(entry.ref), { failTitle: 'Drop stash failed' });
  if (r.ok) status(`Dropped ${entry.ref}`);
}

export async function clearStashes(ctx: Ctx, repo: Repository): Promise<void> {
  const n = (await repo.stashList()).length;
  if (!n) { void vscode.window.showInformationMessage('There are no stashes'); return; }
  const ok = await vscode.window.showWarningMessage('Clear Stashes?', { modal: true, detail: `${n === 1 ? 'The stash' : `All ${n} stashes`} of ${repo.name} will be dropped. This cannot be undone.` }, 'Clear');
  if (!ok) return;
  const r = await run(ctx, repo, 'Clearing stashes…', () => repo.stashClear(), { failTitle: 'Clear stashes failed' });
  if (r.ok) status(n === 1 ? 'Dropped the stash' : `Dropped ${n} stashes`);
}

export async function unstashDialog(ctx: Ctx, repo: Repository): Promise<void> {
  const list = await repo.stashList();
  if (!list.length) { void vscode.window.showInformationMessage('There are no stashes'); return; }
  type Item = vscode.QuickPickItem & { entry: StashEntry };
  const view: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('eye'), tooltip: 'View' };
  const drop: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Drop…' };
  const clear: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('clear-all'), tooltip: 'Clear Stashes…' };
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = ctx.repos.repositories.length > 1 ? `Unstash Changes in ${repo.name}` : 'Unstash Changes';
  qp.placeholder = `Select a stash to apply on ${repo.head.branch ?? 'detached HEAD'}`;
  qp.items = list.map(e => ({
    label: `${e.ref}: ${e.message}`, description: e.branch ? `on ${e.branch}` : undefined,
    detail: new Date(e.date * 1000).toLocaleString(), entry: e, buttons: [view, drop],
  }));
  qp.buttons = [clear];
  qp.onDidTriggerButton(() => { qp.hide(); void clearStashes(ctx, repo); });
  qp.onDidTriggerItemButton(async e => {
    if (e.button === view) {
      qp.hide();
      await viewStash(ctx, repo, e.item.entry);
    } else {
      qp.hide();
      await dropStash(ctx, repo, e.item.entry);
    }
  });
  qp.onDidAccept(async () => {
    const it = qp.selectedItems[0];
    qp.hide();
    if (!it) return;
    const mode = await vscode.window.showQuickPick([
      { label: 'Apply Stash', id: 'apply' },
      { label: 'Pop Stash', id: 'pop', description: 'drop the stash after applying' },
      { label: 'Apply Stash and Reinstate Index', id: 'index' },
      { label: 'As New Branch…', id: 'branch' },
    ], { title: `Unstash ${it.entry.ref}` });
    if (!mode) return;
    if (mode.id === 'branch') {
      const name = await vscode.window.showInputBox({ title: 'Unstash', prompt: 'Name of the new branch' });
      if (!name) return;
      await run(ctx, repo, 'Unstashing…', () => repo.unstash(it.entry.ref, { branch: name }), { failTitle: 'Unstash failed', operation: 'Unstash' });
    } else {
      await applyStash(ctx, repo, it.entry, mode.id === 'pop', mode.id === 'index');
    }
  });
  qp.onDidHide(() => qp.dispose());
  qp.show();
}

// ------------------------------------------------------------------ shelf

export interface ShelfEntry {
  id: string;
  repo: string;
  name: string;
  date: number;
  changes: Change[];
}

/** IDEA's shelf: named patches kept outside of Git history (stored under .git/idea-git/shelf). */
export class Shelf {
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly ctx: Ctx) {}

  private dir(repo: Repository): string { return path.join(repo.commonDir, 'idea-git', 'shelf'); }

  async list(repo: Repository): Promise<ShelfEntry[]> {
    const out: ShelfEntry[] = [];
    try {
      for (const f of await fs.promises.readdir(this.dir(repo))) {
        if (!f.endsWith('.json')) continue;
        try { out.push(JSON.parse(await fs.promises.readFile(path.join(this.dir(repo), f), 'utf8'))); } catch { /* skip broken */ }
      }
    } catch { /* no shelf yet */ }
    return out.sort((a, b) => b.date - a.date);
  }

  patchFile(repo: Repository, entry: ShelfEntry): string { return path.join(this.dir(repo), entry.id + '.patch'); }

  async shelve(repo: Repository, changes: Change[], name: string): Promise<boolean> {
    if (!changes.length) return false;
    const r = await run(this.ctx, repo, 'Shelving changes…', async () => {
      const untracked = changes.filter(c => c.status === 'untracked').map(c => c.path);
      if (untracked.length) await repo.run(['add', '-N', '--', ...untracked]);
      const paths = changes.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
      const patch = await repo.diffPatch(paths);
      if (!patch.trim()) throw new Error('There are no changes to shelve');
      const id = Date.now().toString(36);
      await fs.promises.mkdir(this.dir(repo), { recursive: true });
      const entry: ShelfEntry = { id, repo: repo.root, name, date: Date.now(), changes: changes.map(c => ({ ...c, status: c.status === 'untracked' ? 'added' : c.status })) };
      await fs.promises.writeFile(path.join(this.dir(repo), id + '.patch'), patch);
      await fs.promises.writeFile(path.join(this.dir(repo), id + '.json'), JSON.stringify(entry));
      // remove the shelved changes from the working tree
      await repo.rollback(changes.map(c => (c.status === 'untracked' ? { ...c, status: 'added' as const } : c)), true);
    }, { failTitle: 'Shelve failed' });
    if (r.ok) { status('Changes shelved'); this.emitter.fire(); }
    return r.ok;
  }

  async unshelve(repo: Repository, entry: ShelfEntry, remove: boolean): Promise<void> {
    const r = await run(this.ctx, repo, 'Unshelving changes…', async () => {
      const patch = await fs.promises.readFile(this.patchFile(repo, entry), 'utf8');
      await repo.applyPatch(patch, { threeWay: true });
      const paths = entry.changes.map(c => c.path);
      // keep new files tracked as "added" but otherwise leave changes unstaged, like local changes
      await repo.run(['reset', '-q', '--', ...paths], { okCodes: [1] });
      const added = entry.changes.filter(c => c.status === 'added').map(c => c.path);
      if (added.length) await repo.run(['add', '-N', '--', ...added]).catch(() => undefined);
    }, { failTitle: 'Unshelve failed', operation: 'Unshelve' });
    if (r.ok) {
      if (remove) await this.remove(repo, entry, false);
      status('Changes unshelved');
    }
  }

  async remove(repo: Repository, entry: ShelfEntry, confirm = true): Promise<void> {
    if (confirm) {
      const ok = await vscode.window.showWarningMessage('Delete Shelved Changes', { modal: true, detail: `Delete shelved changes '${entry.name}'?` }, 'Delete');
      if (!ok) return;
    }
    await fs.promises.rm(path.join(this.dir(repo), entry.id + '.patch'), { force: true });
    await fs.promises.rm(path.join(this.dir(repo), entry.id + '.json'), { force: true });
    this.emitter.fire();
  }

  async rename(repo: Repository, entry: ShelfEntry): Promise<void> {
    const name = await vscode.window.showInputBox({ title: 'Rename Shelved Changes', value: entry.name });
    if (!name) return;
    entry.name = name;
    await fs.promises.writeFile(path.join(this.dir(repo), entry.id + '.json'), JSON.stringify(entry));
    this.emitter.fire();
  }
}

// ------------------------------------------------------------------ tree views (Stash, Shelf)

type StashNode =
  | { kind: 'repo'; repo: Repository }
  | { kind: 'stash'; repo: Repository; entry: StashEntry }
  | { kind: 'shelf'; repo: Repository; entry: ShelfEntry }
  | { kind: 'file'; repo: Repository; change: Change; stash?: StashEntry; shelf?: ShelfEntry };

function fileItem(n: Extract<StashNode, { kind: 'file' }>): vscode.TreeItem {
  const item = new vscode.TreeItem(vscode.Uri.file(n.repo.abs(n.change.path)), vscode.TreeItemCollapsibleState.None);
  const dir = path.posix.dirname(n.change.path);
  item.description = dir === '.' ? '' : dir;
  item.contextValue = n.stash ? 'stashFile' : 'shelfFile';
  item.command = { command: 'ideaGit.stash.showFileDiff', title: 'Show Diff', arguments: [n] };
  return item;
}

export class StashTreeProvider implements vscode.TreeDataProvider<StashNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  constructor(private readonly ctx: Ctx) {
    ctx.repos.onDidChange(() => this.emitter.fire());
  }
  refresh(): void { this.emitter.fire(); }
  getTreeItem(n: StashNode): vscode.TreeItem {
    if (n.kind === 'repo') {
      const it = new vscode.TreeItem(n.repo.name, vscode.TreeItemCollapsibleState.Expanded);
      it.iconPath = new vscode.ThemeIcon('repo');
      // Clear is an entry of the repository; it is disabled on one that has no stash
      it.contextValue = n.repo.stashTip ? 'stashRepo' : 'stashRepoEmpty';
      return it;
    }
    if (n.kind === 'stash') {
      const it = new vscode.TreeItem(n.entry.message, vscode.TreeItemCollapsibleState.Collapsed);
      it.description = `${n.entry.ref}${n.entry.branch ? ' on ' + n.entry.branch : ''}`;
      it.tooltip = `${n.entry.ref}: ${n.entry.message}\n${new Date(n.entry.date * 1000).toLocaleString()}`;
      it.iconPath = new vscode.ThemeIcon('archive');
      it.contextValue = 'stash';
      return it;
    }
    return fileItem(n as Extract<StashNode, { kind: 'file' }>);
  }
  async getChildren(n?: StashNode): Promise<StashNode[]> {
    const repos = this.ctx.repos.repositories;
    if (!n) {
      if (repos.length === 1) return this.stashes(repos[0]);
      return repos.map(repo => ({ kind: 'repo' as const, repo }));
    }
    if (n.kind === 'repo') return this.stashes(n.repo);
    if (n.kind === 'stash') {
      const changes = await n.repo.stashChanges(n.entry.ref);
      return changes.map(change => ({ kind: 'file' as const, repo: n.repo, change, stash: n.entry }));
    }
    return [];
  }
  private async stashes(repo: Repository): Promise<StashNode[]> {
    return (await repo.stashList()).map(entry => ({ kind: 'stash' as const, repo, entry }));
  }
}

export class ShelfTreeProvider implements vscode.TreeDataProvider<StashNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  constructor(private readonly ctx: Ctx, private readonly shelf: Shelf) {
    shelf.onDidChange(() => this.emitter.fire());
    ctx.repos.onDidChange(e => { if (e.listChanged) this.emitter.fire(); });
  }
  getTreeItem(n: StashNode): vscode.TreeItem {
    if (n.kind === 'shelf') {
      const it = new vscode.TreeItem(n.entry.name, vscode.TreeItemCollapsibleState.Collapsed);
      it.description = `${plural(n.entry.changes.length, 'file')}  ${new Date(n.entry.date).toLocaleString()}`;
      it.iconPath = new vscode.ThemeIcon('inbox');
      it.contextValue = 'shelf';
      return it;
    }
    return fileItem(n as Extract<StashNode, { kind: 'file' }>);
  }
  async getChildren(n?: StashNode): Promise<StashNode[]> {
    if (!n) {
      const out: StashNode[] = [];
      for (const repo of this.ctx.repos.repositories) {
        for (const entry of await this.shelf.list(repo)) out.push({ kind: 'shelf', repo, entry });
      }
      return out;
    }
    if (n.kind === 'shelf') return n.entry.changes.map(change => ({ kind: 'file' as const, repo: n.repo, change, shelf: n.entry }));
    return [];
  }
}

/** `shelfView`: receives the Shelf view, which exists from the start (the Commit view borrows it for its badge). */
export function registerStashViews(ctx: Ctx, shelf: Shelf, shelfView?: (view: vscode.TreeView<unknown>) => void): vscode.Disposable[] {
  const stashProvider = new StashTreeProvider(ctx);
  const shelfProvider = new ShelfTreeProvider(ctx, shelf);
  const reg = (id: string, fn: (...a: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
  const shelfTree = vscode.window.createTreeView('ideaGit.shelf', { treeDataProvider: shelfProvider });
  shelfView?.(shelfTree);
  return [
    vscode.window.registerTreeDataProvider('ideaGit.stash', stashProvider),
    shelfTree,
    reg('ideaGit.stash.refresh', () => stashProvider.refresh()),
    reg('ideaGit.stash.apply', (n: any) => applyStash(ctx, n.repo, n.entry, false)),
    reg('ideaGit.stash.pop', (n: any) => applyStash(ctx, n.repo, n.entry, true)),
    reg('ideaGit.stash.drop', (n: any) => dropStash(ctx, n.repo, n.entry)),
    // from the menu of a repository node; from the palette there is no node
    reg('ideaGit.stash.clear', async (n?: any) => { const r: Repository | undefined = n?.repo ?? await ctx.repos.pick(); if (r) await clearStashes(ctx, r); }),
    reg('ideaGit.shelf.unshelve', (n: any) => shelf.unshelve(n.repo, n.entry, false)),
    reg('ideaGit.shelf.unshelveAndRemove', (n: any) => shelf.unshelve(n.repo, n.entry, true)),
    reg('ideaGit.shelf.delete', (n: any) => shelf.remove(n.repo, n.entry)),
    reg('ideaGit.shelf.rename', (n: any) => shelf.rename(n.repo, n.entry)),
    reg('ideaGit.shelf.unshelveSilently', async () => {
      for (const repo of ctx.repos.repositories) {
        const [first] = await shelf.list(repo);
        if (first) { await shelf.unshelve(repo, first, true); return; }
      }
      void vscode.window.showInformationMessage('There are no shelved changes');
    }),
    // Unshelve… of the Shelf view's title and the palette: asks which of the shelved changes
    reg('ideaGit.unshelve', async () => {
      const several = ctx.repos.repositories.length > 1;
      const items: (vscode.QuickPickItem & { repo: Repository; entry: ShelfEntry })[] = [];
      for (const repo of ctx.repos.repositories) {
        for (const entry of await shelf.list(repo)) {
          items.push({ label: entry.name, description: `${plural(entry.changes.length, 'file')}  ${new Date(entry.date).toLocaleString()}${several ? `  ·  ${repo.name}` : ''}`, repo, entry });
        }
      }
      if (!items.length) { void vscode.window.showInformationMessage('There are no shelved changes'); return; }
      const keep: vscode.QuickPickItem = { label: 'Unshelve and Keep on the Shelf' };
      const sel = await vscode.window.showQuickPick(items, { title: 'Unshelve Changes', placeHolder: 'Select the shelved changes to bring back into the working tree', matchOnDescription: true });
      if (!sel) return;
      const how = await vscode.window.showQuickPick([{ label: 'Unshelve and Remove from the Shelf' }, keep], { title: `Unshelve '${sel.label}'` });
      if (how) await shelf.unshelve(sel.repo, sel.entry, how !== keep);
    }),
    reg('ideaGit.stash.showFileDiff', async (n: any) => {
      if (n.stash) {
        const { from, to } = stashRevs(n.stash, n.change);
        await openChangeDiff(n.repo, n.change, from, to, { title: `${path.posix.basename(n.change.path)} (${n.stash.ref})` });
      } else if (n.shelf) {
        await showShelfFileDiff(n.repo, n.change, n.shelf, await fs.promises.readFile(shelf.patchFile(n.repo, n.shelf), 'utf8'));
      }
    }),
  ];
}

/**
 * Shows a shelved file as a diff of the version it was shelved from against the shelved version. Both are
 * taken from the patch; the patch itself is shown when its base is no longer in the repository.
 */
async function showShelfFileDiff(repo: Repository, change: Change, entry: ShelfEntry, patch: string): Promise<void> {
  let blobs: Awaited<ReturnType<Repository['patchBlobs']>>;
  try {
    // the whole patch: a renamed file may be in it as a deletion and an addition
    blobs = await repo.patchBlobs(patch);
  } catch {
    const doc = await vscode.workspace.openTextDocument({ content: extractFilePatch(patch, change.path), language: 'diff' });
    await vscode.window.showTextDocument(doc, { preview: true });
    return;
  }
  const before = blobs.before.get(change.oldPath ?? change.path);
  const after = blobs.after.get(change.path);
  await openChangeDiff(repo, change, before && `blob:${before}`, after ? `blob:${after}` : 'empty',
    { title: `${path.posix.basename(change.path)} (Shelved: ${entry.name})` });
}

function extractFilePatch(patch: string, file: string): string {
  const parts = patch.split(/^(?=diff --git )/m);
  return parts.find(p => p.startsWith(`diff --git a/${file} `) || p.includes(` b/${file}\n`)) ?? patch;
}

export { parseNameStatus, revUri };
