import * as vscode from 'vscode';
import * as path from 'node:path';
import { Repository } from '../git/repository';
import { parseNameStatus } from '../git/parse';
import { Change, FileStatus, StashEntry } from '../common/types';
import { Ctx } from '../ctx';
import { run } from '../run';
import { openChangeDiff, revUri } from '../content';
import { plural, status } from '../util';
import { BACK, StepPos, inputStep, pickManyStep, runSteps } from '../steps';

// ------------------------------------------------------------------ stash

export async function stashDialog(ctx: Ctx, repo: Repository): Promise<void> {
  if (!repo.changes.length) {
    void vscode.window.showInformationMessage('There are no local changes to stash');
    return;
  }

  let message = '';
  const options = [{ label: 'Keep index', id: 'keep' }, { label: 'Include untracked', id: 'untracked' }];
  let opts = options.filter(o => o.id === 'untracked' && repo.changes.every(c => c.status === 'untracked'));

  const askMessage = async (pos: StepPos) => {
    const v = await inputStep(pos, {
      title: 'Stash',
      prompt: `Stash message (on ${repo.head.branch ?? 'detached HEAD'})`,
      placeholder: 'Enter stash message here',
      value: message,
    });
    if (v === undefined || v === BACK) {
      return v;
    }
    message = v;
    return true;
  };

  const pickOpts = async (pos: StepPos) => {
    const sel = await pickManyStep(pos, { title: 'Stash', placeholder: 'Options (press Enter to stash)', items: options, selected: opts });
    if (!sel || sel === BACK) {
      return sel;
    }
    opts = sel;
    return true;
  };

  if (!(await runSteps(() => [askMessage, pickOpts]))) {
    return;
  }

  const r = await run(ctx, repo, 'Stashing changes…', () => repo.stash(message || undefined, {
    keepIndex: opts.some(o => o.id === 'keep'), includeUntracked: opts.some(o => o.id === 'untracked'),
  }), { failTitle: 'Stash failed' });
  if (!r.ok) {
    return;
  }

  // git succeeds without a stash when all there is are untracked files that were not included
  if (/^No local changes to save/m.test(r.value.stdout + r.value.stderr)) {
    void vscode.window.showInformationMessage('Nothing was stashed: the untracked files were not included');
  } else {
    status('Changes stashed');
  }
}

/**
 * Stash of the Commit view: stashes these changes only (the selected files), each repository into its own
 * stash under the same message. Untracked files among them are stashed too; the rest stays as it is.
 */
export async function stashFiles(ctx: Ctx, byRepo: Map<Repository, Change[]>): Promise<void> {
  const count = [...byRepo.values()].reduce((n, changes) => n + changes.length, 0);
  if (!count) {
    return;
  }

  const message = await vscode.window.showInputBox({
    title: 'Stash Changes',
    prompt: `Stash message (${plural(count, 'file')})`,
    placeHolder: 'Enter stash message here',
  });
  if (message === undefined) {
    return;
  }

  let stashed = 0;
  for (const [repo, changes] of byRepo) {
    if (!changes.length) {
      continue;
    }

    // A renamed file is two paths: without the old one its deletion would stay behind. Git only stashes
    // paths that are in the index, where a staged rename has removed the old one: it is put back first, so
    // the stash holds the rename as a deleted and an added file.
    const oldPaths = changes.flatMap(c => (c.oldPath ? [c.oldPath] : []));
    const r = await run(ctx, repo, 'Stashing changes…', async () => {
      if (oldPaths.length) {
        await repo.run(['reset', '-q', '--', ...oldPaths]);
      }

      const paths = [...changes.map(c => c.path), ...oldPaths];

      // `git stash push -- <paths>` records the whole index: what is staged of other files (a file that was
      // added) would be in the stash as well, and conflict when it is unstashed. Those entries are taken out
      // of the index for the stash and put back as they were.
      const chosen = new Set(paths);
      const others = (await repo.stagedPaths()).filter(p => !chosen.has(p));
      let entries = '';
      if (others.length) {
        entries = (await repo.run(['ls-files', '-s', '-z', '--', ...others], { silent: true })).stdout;
        await repo.run(['reset', '-q', '--', ...others], { okCodes: [1] });
      }

      try {
        return await repo.stash(message.trim() || undefined, { includeUntracked: changes.some(c => c.status === 'untracked'), paths });
      } finally {
        if (others.length) {
          const kept = new Set(entries.split('\0').filter(Boolean).map(e => e.slice(e.indexOf('\t') + 1)));
          const removed = others.filter(p => !kept.has(p));

          if (entries) {
            await repo.run(['update-index', '-z', '--index-info'], { input: entries, silent: true }).catch(() => undefined);
          }

          if (removed.length) {
            await repo.run(['update-index', '--force-remove', '--', ...removed], { silent: true }).catch(() => undefined);
          }
        }
      }
    }, { failTitle: 'Stash failed' });
    if (!r.ok) {
      return;
    }

    if (!/^No local changes to save/m.test(r.value.stdout + r.value.stderr)) {
      stashed += changes.length;
    }
  }

  if (stashed) {
    status(`${plural(stashed, 'file')} stashed`);
  } else {
    void vscode.window.showInformationMessage('Nothing was stashed: the files have no changes');
  }
}

/** The revisions a file of a stash is compared between: an untracked file is in the stash's third parent. */
function stashRevs(entry: StashEntry, change: Change): { from: string | undefined; to: string } {
  return change.status === 'untracked' ? { from: undefined, to: `${entry.hash}^3` } : { from: `${entry.hash}^1`, to: entry.hash };
}

/** Lists the files of a stash, the untracked ones included, in the Changes view. */
async function viewStash(ctx: Ctx, repo: Repository, entry: StashEntry): Promise<void> {
  const changes = await repo.stashChanges(entry.hash);
  if (!changes.length) {
    void vscode.window.showInformationMessage('There are no differences');
    return;
  }

  await ctx.showCommitChanges(repo, `Paths Affected by ${entry.ref}`, changes.map(change => ({ change, ...stashRevs(entry, change) })));
}

export async function applyStash(ctx: Ctx, repo: Repository, entry: StashEntry, pop: boolean, reinstateIndex = false): Promise<void> {
  const r = await run(
    ctx,
    repo,
    pop ? 'Popping stash…' : 'Applying stash…',
    () => repo.unstash(entry.ref, { pop, reinstateIndex }),
    {
      failTitle: 'Unstash failed',
      operation: 'Unstash',
      conflictCause: { description: `Conflicts while unstashing ${entry.ref}: ${entry.message}`, theirs: entry.ref },
    },
  );
  if (r.ok) {
    status(pop ? 'Stash popped' : 'Stash applied');
  }
}

export async function dropStash(ctx: Ctx, repo: Repository, entry: StashEntry): Promise<void> {
  const ok = await vscode.window.showWarningMessage(
    `Drop Stash ${entry.ref}?`,
    { modal: true, detail: `"${entry.message}"\n\nThe stashed changes are deleted. This cannot be undone.` },
    'Drop',
  );
  if (!ok) {
    return;
  }

  const r = await run(ctx, repo, 'Dropping stash…', () => repo.stashDrop(entry.ref), { failTitle: 'Drop stash failed' });
  if (r.ok) {
    status(`Dropped ${entry.ref}`);
  }
}

export async function clearStashes(ctx: Ctx, repo: Repository): Promise<void> {
  const n = (await repo.stashList()).length;
  if (!n) {
    void vscode.window.showInformationMessage('There are no stashes');
    return;
  }

  const ok = await vscode.window.showWarningMessage(
    'Clear Stashes?',
    { modal: true, detail: `${n === 1 ? 'The stash' : `All ${n} stashes`} of ${repo.name} will be dropped. This cannot be undone.` },
    'Clear',
  );
  if (!ok) {
    return;
  }

  const r = await run(ctx, repo, 'Clearing stashes…', () => repo.stashClear(), { failTitle: 'Clear stashes failed' });
  if (r.ok) {
    status(n === 1 ? 'Dropped the stash' : `Dropped ${n} stashes`);
  }
}

export async function unstashDialog(ctx: Ctx, repo: Repository): Promise<void> {
  const list = await repo.stashList();
  if (!list.length) {
    void vscode.window.showInformationMessage('There are no stashes');
    return;
  }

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

  qp.onDidTriggerButton(() => {
    qp.hide();
    void clearStashes(ctx, repo);
  });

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
    if (!it) {
      return;
    }

    const mode = await vscode.window.showQuickPick([
      { label: 'Apply Stash', id: 'apply' },
      { label: 'Pop Stash', id: 'pop', description: 'drop the stash after applying' },
      { label: 'Apply Stash and Reinstate Index', id: 'index' },
      { label: 'As New Branch…', id: 'branch' },
    ], { title: `Unstash ${it.entry.ref}` });
    if (!mode) {
      return;
    }

    if (mode.id === 'branch') {
      const name = await vscode.window.showInputBox({ title: 'Unstash', prompt: 'Name of the new branch' });
      if (!name) {
        return;
      }

      await run(ctx, repo, 'Unstashing…', () => repo.unstash(it.entry.ref, { branch: name }), {
        failTitle: 'Unstash failed',
        operation: 'Unstash',
      });
    } else {
      await applyStash(ctx, repo, it.entry, mode.id === 'pop', mode.id === 'index');
    }
  });

  qp.onDidHide(() => qp.dispose());
  qp.show();
}

// ------------------------------------------------------------------ tree view (Stash)

/**
 * Scheme of the resources of the files of a stash: their status is in the query, and the badge and colour
 * come from that, not from what the file is in the working tree.
 */
export const ITEM_SCHEME = 'idem-git-change';
const changeItemUri = (change: { path: string; status: string }) =>
  vscode.Uri.from({ scheme: ITEM_SCHEME, path: '/' + change.path, query: change.status });

const DECORATIONS: Partial<Record<FileStatus, { badge: string; color: string; tooltip: string }>> = {
  modified: { badge: 'M', color: 'idemGit.modifiedFileForeground', tooltip: 'Modified' },
  added: { badge: 'A', color: 'idemGit.addedFileForeground', tooltip: 'Added' },
  deleted: { badge: 'D', color: 'gitDecoration.deletedResourceForeground', tooltip: 'Deleted' },
  renamed: { badge: 'R', color: 'idemGit.renamedFileForeground', tooltip: 'Renamed' },
  copied: { badge: 'C', color: 'idemGit.addedFileForeground', tooltip: 'Copied' },
};

const stashDecorations: vscode.FileDecorationProvider = {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== ITEM_SCHEME) {
      return undefined;
    }

    const d = DECORATIONS[uri.query as FileStatus];
    return d && { badge: d.badge, tooltip: d.tooltip, color: new vscode.ThemeColor(d.color) };
  },
};

type StashNode =
  | { kind: 'repo'; repo: Repository }
  | { kind: 'stash'; repo: Repository; entry: StashEntry }
  | { kind: 'file'; repo: Repository; change: Change; stash: StashEntry };

function fileItem(n: Extract<StashNode, { kind: 'file' }>): vscode.TreeItem {
  // the letter and colour of what the stash did to the file, not of what the file is in the working tree now
  const item = new vscode.TreeItem(path.posix.basename(n.change.path), vscode.TreeItemCollapsibleState.None);
  item.resourceUri = changeItemUri(n.change);
  item.tooltip = n.change.path;
  const dir = path.posix.dirname(n.change.path);
  item.description = dir === '.' ? '' : dir;
  item.contextValue = 'stashFile';
  item.command = { command: 'idemGit.stash.showFileDiff', title: 'Show Diff', arguments: [n] };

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
      if (repos.length === 1) {
        return this.stashes(repos[0]);
      }
      return repos.map(repo => ({ kind: 'repo' as const, repo }));
    }

    if (n.kind === 'repo') {
      return this.stashes(n.repo);
    }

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

/** `stashView`: receives the Stash view, which exists from the start (the Commit view borrows it for its badge). */
export function registerStashViews(ctx: Ctx, stashView?: (view: vscode.TreeView<unknown>) => void): vscode.Disposable[] {
  const stashProvider = new StashTreeProvider(ctx);
  const reg = (id: string, fn: (...a: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
  const stashTree = vscode.window.createTreeView('idemGit.stash', { treeDataProvider: stashProvider });
  stashView?.(stashTree);

  return [
    stashTree,
    vscode.window.registerFileDecorationProvider(stashDecorations),
    reg('idemGit.stash.refresh', () => stashProvider.refresh()),
    reg('idemGit.stash.apply', (n: any) => applyStash(ctx, n.repo, n.entry, false)),
    reg('idemGit.stash.pop', (n: any) => applyStash(ctx, n.repo, n.entry, true)),
    reg('idemGit.stash.drop', (n: any) => dropStash(ctx, n.repo, n.entry)),
    // from the menu of a repository node; from the palette there is no node
    reg('idemGit.stash.clear', async (n?: any) => {
      const r: Repository | undefined = n?.repo ?? await ctx.repos.pick();
      if (r) {
        await clearStashes(ctx, r);
      }
    }),
    reg('idemGit.stash.showFileDiff', async (n: any) => {
      const { from, to } = stashRevs(n.stash, n.change);
      await openChangeDiff(n.repo, n.change, from, to, { title: `${path.posix.basename(n.change.path)} (${n.stash.ref})` });
    }),
  ];
}

export { parseNameStatus, revUri };
