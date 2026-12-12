import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { Ctx } from '../ctx';
import { run, showError } from '../run';
import { Repository } from '../git/repository';
import { Change } from '../common/types';
import { ChangesToHost, ChangesToWebview } from '../common/protocol';
import { openChangeDiff } from '../content';
import { plural, status } from '../util';
import { confirmRestore, trashFile } from '../actions/files';
import { setupWebview } from './iconTheme';

const GROUPING_KEY = 'idemGit.changes.groupByDirectory';
/** How many comparisons are kept: one more closes the one that was shown longest ago. */
export const MAX_COMPARISONS = 10;

interface Comparison {
  id: string;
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
  /**
   * `from` is the merge base of this branch or tag and HEAD. It is looked up again whenever the files are
   * read: a merge or a rebase moves it.
   */
  mergeBaseOf?: string;
  /** The files changed while another comparison was listed: `changes` is read anew when this one is. */
  stale?: boolean;
}

/** The two sides of a file's diff. `from` undefined: the file has no earlier side, `to` undefined: the working tree. */
interface Revs { from: string | undefined; to: string | undefined; }

/** A file a commit changed, as the Log lists it: `from` is the commit's first parent (none for a root commit). */
export interface CommitChange { change: Change; from: string | undefined; to: string; }

const revsOf = (c: Comparison, change: Change): Revs => c.revs?.get(change.path) ?? c;

/**
 * The "Changes" view: the files that differ between two revisions or between a revision and the working tree,
 * and the files that commits changed. It keeps every comparison that was shown until it is closed; the selector
 * above the files chooses the one that is listed.
 */
export class ChangesViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'idemGit.changes';

  private view: vscode.WebviewView | undefined;
  /** The page has loaded and takes messages. */
  private loaded = false;
  /** The state as the page has it. */
  private sent = '';
  private readonly disposables: vscode.Disposable[] = [];

  /** The comparisons, the one shown last first. */
  private list: Comparison[] = [];
  private lastId = 0;
  /** The id of the comparison that is listed. */
  private active: string | undefined;
  private grouped: boolean;
  /** The view is there: it is hidden while there is nothing to compare. */
  private shown = false;

  constructor(private readonly ctx: Ctx) {
    this.grouped = ctx.context.workspaceState.get(GROUPING_KEY, true);
    this.disposables.push(
      ctx.repos.onDidChange(e => {
        // the comparisons of a repository that is closed go with it
        const open = this.list.filter(c => ctx.repos.repositories.includes(c.repo));
        if (open.length !== this.list.length) {
          this.list = open;
        }

        // A comparison with the working tree follows the local changes: the one that is listed now, the others
        // when they are chosen. `update` also tells which of the files exist in the working tree.
        for (const c of this.list) {
          if (c.repo === e.repo && c.to === undefined && !c.revs) {
            c.stale = true;
          }
        }

        void this.update();
      }),
    );
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const setup = setupWebview(view.webview, this.ctx.context.extensionUri, 'changes', 'Changes');
    view.webview.onDidReceiveMessage((m: ChangesToHost) => void this.onMessage(m).catch(e => showError(this.ctx, 'Operation failed', e)));

    view.onDidDispose(() => {
      setup.dispose();
      this.view = undefined;
      this.loaded = false;
    });
  }

  private async onMessage(m: ChangesToHost): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.loaded = true;
        this.sent = '';
        await this.update();
        break;
      case 'select':
        this.active = m.id;
        await this.update();
        break;
      case 'close':
        await this.close(m.id);
        break;
      case 'refresh':
        await this.refresh(m.id);
        break;
      case 'diff':
        await this.showDiff(m.id, m.path, m.preview !== false);
        break;
      case 'action':
        if (m.action === 'open') {
          await this.jumpToSource(m.id, m.paths ?? []);
        } else {
          await this.restore(m.id, m.paths ?? []);
        }
        break;
      case 'setGrouped':
        this.grouped = !!m.value;
        await this.ctx.context.workspaceState.update(GROUPING_KEY, this.grouped);
        await this.update();
        break;
    }
  }

  private state(): ChangesToWebview {
    const multi = this.ctx.repos.repositories.length > 1;
    const listed = this.list.find(c => c.id === this.active);
    return {
      type: 'state',
      comparisons: this.list.map(c => ({
        id: c.id,
        title: c.title,
        kind: c.revs ? 'commits' : 'compare',
        repo: multi ? c.repo.name : undefined,
        count: c.stale ? undefined : c.changes.length,
      })),
      active: this.active,
      changes: listed?.changes ?? [],
      missing: (listed?.changes ?? []).map(ch => ch.path).filter(p => !fs.existsSync(listed!.repo.abs(p))),
      grouped: this.grouped,
    };
  }

  /** Shows or hides the view with the comparisons, and tells the page what is not as it has it. */
  private async update(): Promise<void> {
    if (!this.list.some(c => c.id === this.active)) {
      this.active = this.list[0]?.id;
    }

    const listed = this.list.find(c => c.id === this.active);
    if (listed?.stale) {
      await this.load(listed);
    }

    if (this.shown !== this.list.length > 0) {
      this.shown = this.list.length > 0;
      await vscode.commands.executeCommand('setContext', 'idemGit.changes.active', this.shown);
    }

    if (!this.loaded) {
      return; // `ready` asks for it
    }

    const m = this.state();
    const sig = JSON.stringify(m);
    if (sig !== this.sent) {
      this.sent = sig;
      void this.view?.webview.postMessage(m);
    }
  }

  /** Lists the files that differ between `from` and `to` (the working tree when omitted) and brings the view up. */
  async show(repo: Repository, title: string, from: string, to?: string): Promise<void> {
    const changes = await repo.diffNameStatus(from, to);
    if (changes.length === 0) {
      void vscode.window.showInformationMessage('There are no differences');
      return;
    }

    await this.open({ repo, title, from, to, changes });
  }

  /**
   * Lists the files that differ between the merge base of `ref` and HEAD, and the working tree: what was
   * changed here since the two parted, without what `ref` got since. Returns false when they share no commit.
   */
  async showMergeBase(repo: Repository, title: string, ref: string): Promise<boolean> {
    const base = await repo.mergeBase(ref, 'HEAD');
    if (!base) {
      return false;
    }

    const changes = await repo.diffNameStatus(base);
    if (changes.length === 0) {
      void vscode.window.showInformationMessage('There are no differences');
      return true;
    }

    await this.open({ repo, title, from: base, to: undefined, changes, mergeBaseOf: ref });
    return true;
  }

  /** Lists the files commits changed, each compared between its own commit and that commit's parent. */
  async showCommitChanges(repo: Repository, title: string, files: CommitChange[]): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await this.open({
      repo, title, from: files[0].from ?? files[0].to, to: files[0].to,
      changes: files.map(f => f.change),
      revs: new Map(files.map(f => [f.change.path, { from: f.from, to: f.to }])),
    });
  }

  /**
   * Adds the comparison and brings it up. What is shown a second time is the same entry, first in the list
   * again: the title names what is compared.
   */
  private async open(c: Omit<Comparison, 'id'>): Promise<void> {
    const i = this.list.findIndex(o => o.repo === c.repo && o.title === c.title && !o.revs === !c.revs);
    const id = i < 0 ? `c${++this.lastId}` : this.list[i].id;
    if (i >= 0) {
      this.list.splice(i, 1);
    }

    this.list.unshift({ ...c, id });
    this.list.length = Math.min(this.list.length, MAX_COMPARISONS);

    this.active = id;
    await this.update();
    await vscode.commands.executeCommand(`${ChangesViewProvider.viewId}.focus`);
  }

  /** Reads the files of a comparison anew. */
  private async load(c: Comparison): Promise<void> {
    c.stale = false;
    if (c.revs) {
      return;
    }

    try {
      if (c.mergeBaseOf) {
        c.from = await c.repo.mergeBase(c.mergeBaseOf, 'HEAD') ?? c.from;
      }
      c.changes = await c.repo.diffNameStatus(c.from, c.to);
    } catch { /* e.g. the revision is gone: the list stays */ }
  }

  private async refresh(id: string): Promise<void> {
    const c = this.list.find(x => x.id === id);
    if (c) {
      await this.load(c);
      await this.update();
    }
  }

  /** Closes a comparison, or all of them: the one that was next to the closed one is listed then. */
  private async close(id?: string): Promise<void> {
    const i = this.list.findIndex(c => c.id === id);
    this.list = id === undefined ? [] : this.list.filter(c => c.id !== id);
    if (this.active === id) {
      this.active = (this.list[i] ?? this.list[i - 1])?.id;
    }

    await this.update();
  }

  private find(id: string, paths: string[]): { c: Comparison; changes: Change[] } | undefined {
    const c = this.list.find(x => x.id === id);
    return c && { c, changes: paths.map(p => c.changes.find(ch => ch.path === p)).filter((ch): ch is Change => !!ch) };
  }

  /** `preview`: opened by a click, in a preview tab that leaves the focus in the list. */
  private async showDiff(id: string, filePath: string, preview: boolean): Promise<void> {
    const found = this.find(id, [filePath]);
    if (!found?.changes.length) {
      return;
    }

    const { from, to } = revsOf(found.c, found.changes[0]);
    await openChangeDiff(found.c.repo, found.changes[0], from, to, { preview, preserveFocus: preview });
  }

  private async jumpToSource(id: string, paths: string[]): Promise<void> {
    const found = this.find(id, paths);
    for (const change of found?.changes ?? []) {
      try {
        await vscode.window.showTextDocument(vscode.Uri.file(found!.c.repo.abs(change.path)), { preview: false });
      } catch {
        void vscode.window.showWarningMessage(`${path.posix.basename(change.path)} does not exist in the working tree`);
      }
    }
  }

  /**
   * "Restore from Commit": makes the working tree files what they are in the revision the working tree is
   * compared with, or in the newer one of two compared revisions.
   */
  private async restore(id: string, paths: string[]): Promise<void> {
    const found = this.find(id, paths);
    if (!found?.changes.length) {
      return;
    }

    const { c, changes } = found;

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
}
