import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Emitter, Repository, RepositoryChange } from './git/repository';
import { debounce } from './util';

export class RepoManager implements vscode.Disposable {
  readonly repositories: Repository[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private readonly repoDisposables = new Map<Repository, vscode.Disposable[]>();
  private readonly emitter = new Emitter<{ repo?: Repository; change: RepositoryChange; listChanged?: boolean }>();
  /** Fired when any repository changes or the set of repositories changes. */
  readonly onDidChange = this.emitter.event;
  private lastActive: Repository | undefined;

  constructor() {
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.scan()),
      vscode.window.onDidChangeWindowState(s => { if (s.focused) this.refreshAll({ status: true, refs: true }); }),
      vscode.workspace.onDidSaveTextDocument(doc => {
        const repo = this.forUri(doc.uri);
        if (repo) void repo.refresh({ status: true });
      }),
    );
  }

  async scan(): Promise<void> {
    const found = new Map<string, Repository>();
    const candidates: string[] = [];
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      if (f.uri.scheme !== 'file') continue;
      candidates.push(f.uri.fsPath);
      // also look one level deep for nested repositories
      try {
        for (const e of await fs.promises.readdir(f.uri.fsPath, { withFileTypes: true })) {
          if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')) {
            const sub = path.join(f.uri.fsPath, e.name);
            if (fs.existsSync(path.join(sub, '.git'))) candidates.push(sub);
          }
        }
      } catch { /* ignore */ }
    }
    for (const dir of candidates) {
      const existing = this.repositories.find(r => r.root === dir);
      const repo = existing ?? await Repository.open(dir);
      if (repo && !found.has(repo.root)) found.set(repo.root, this.repositories.find(r => r.root === repo.root) ?? repo);
    }
    let listChanged = false;
    for (const r of [...this.repositories]) {
      if (!found.has(r.root)) {
        this.repositories.splice(this.repositories.indexOf(r), 1);
        this.repoDisposables.get(r)?.forEach(d => d.dispose());
        this.repoDisposables.delete(r);
        listChanged = true;
      }
    }
    for (const r of found.values()) {
      if (!this.repositories.includes(r)) {
        this.repositories.push(r);
        this.watch(r);
        listChanged = true;
        await r.refresh();
      }
    }
    void vscode.commands.executeCommand('setContext', 'ideaGit.hasRepository', this.repositories.length > 0);
    if (listChanged) this.emitter.fire({ change: { status: true, refs: true }, listChanged: true });
  }

  private watch(repo: Repository): void {
    const d: vscode.Disposable[] = [];
    d.push(repo.onDidChange(change => this.emitter.fire({ repo, change })));
    const refreshStatus = debounce(() => void repo.refresh({ status: true }), 400);
    const refreshAll = debounce(() => void repo.refresh({ status: true, refs: true }), 400);

    const work = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(repo.root), '**'));
    const onWork = (uri: vscode.Uri) => {
      const rel = path.relative(repo.root, uri.fsPath);
      if (rel === '.git' || rel.startsWith('.git' + path.sep)) return;
      refreshStatus();
    };
    d.push(work, work.onDidChange(onWork), work.onDidCreate(onWork), work.onDidDelete(onWork));

    // The .git directory is usually excluded from workspace watching, so watch it directly.
    for (const dir of new Set([repo.gitDir, repo.commonDir])) {
      try {
        const w = fs.watch(dir, { recursive: true }, (_ev, file) => {
          const f = String(file ?? '').split(path.sep).join('/');
          if (!f || f.endsWith('.lock') || f.startsWith('objects/') || f.startsWith('idea-git/')) return;
          if (f === 'index') refreshStatus();
          else refreshAll();
        });
        w.on('error', () => undefined);
        d.push({ dispose: () => w.close() });
      } catch {
        const gw = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '**'));
        d.push(gw, gw.onDidChange(refreshAll), gw.onDidCreate(refreshAll), gw.onDidDelete(refreshAll));
      }
    }
    this.repoDisposables.set(repo, d);
  }

  refreshAll(what = { status: true, refs: true }): void {
    for (const r of this.repositories) void r.refresh(what);
  }

  byRoot(root: string): Repository | undefined {
    return this.repositories.find(r => r.root === root);
  }

  forUri(uri: vscode.Uri | undefined): Repository | undefined {
    if (!uri || uri.scheme !== 'file') return undefined;
    let best: Repository | undefined;
    for (const r of this.repositories) {
      if (r.rel(uri.fsPath) !== undefined && (!best || r.root.length > best.root.length)) best = r;
    }
    return best;
  }

  /** Repository of the active editor, else the most recently used, else the first. */
  get active(): Repository | undefined {
    const r = this.forUri(vscode.window.activeTextEditor?.document.uri);
    if (r) this.lastActive = r;
    if (this.lastActive && this.repositories.includes(this.lastActive)) return this.lastActive;
    return this.repositories[0];
  }

  /** Asks the user to pick a repository when there are several. */
  async pick(placeHolder = 'Select repository'): Promise<Repository | undefined> {
    if (this.repositories.length <= 1) return this.repositories[0];
    const active = this.active;
    const items = this.repositories.map(r => ({ label: r.name, description: r.head.branch ?? 'detached HEAD', detail: r.root, repo: r }));
    items.sort((a, b) => (a.repo === active ? -1 : b.repo === active ? 1 : 0));
    const sel = await vscode.window.showQuickPick(items, { placeHolder });
    return sel?.repo;
  }

  dispose(): void {
    this.disposables.forEach(d => d.dispose());
    for (const d of this.repoDisposables.values()) d.forEach(x => x.dispose());
  }
}
