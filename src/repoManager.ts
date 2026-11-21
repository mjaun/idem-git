import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Emitter, Repository, RepositoryChange } from './git/repository';
import { debounce } from './util';

const SELECTED_KEY = 'ideaGit.selectedRepository';

export class RepoManager implements vscode.Disposable {
  readonly repositories: Repository[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private readonly repoDisposables = new Map<Repository, vscode.Disposable[]>();
  private readonly emitter = new Emitter<{ repo?: Repository; change: RepositoryChange; listChanged?: boolean; selectionChanged?: boolean }>();
  /** Fired when any repository changes, the set of repositories changes or another repository is selected. */
  readonly onDidChange = this.emitter.event;
  private lastActive: Repository | undefined;
  /** Roots of repositories discovered because a file inside them was opened. */
  private readonly detected = new Set<string>();
  private readonly checkedDirs = new Set<string>();

  /** Root of the repository selected in the status bar; undefined: follow the active editor. */
  private selectedRoot: string | undefined;

  constructor(private readonly state?: vscode.Memento) {
    this.selectedRoot = state?.get<string>(SELECTED_KEY);
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.scan()),
      vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('ideaGit.repositoryScanMaxDepth')) void this.scan(); }),
      vscode.window.onDidChangeActiveTextEditor(e => void this.detect(e?.document.uri)),
      vscode.workspace.onDidOpenTextDocument(doc => void this.detect(doc.uri)),
      vscode.window.onDidChangeWindowState(s => { if (s.focused) this.refreshAll({ status: true, refs: true }); }),
      vscode.workspace.onDidSaveTextDocument(doc => {
        const repo = this.forUri(doc.uri);
        if (repo) void repo.refresh({ status: true });
      }),
    );
  }

  private scanning: Promise<void> = Promise.resolve();

  /** Looks for repositories. Scans run one after the other, so two of them never register the same repository. */
  scan(): Promise<void> {
    const next = this.scanning.then(() => this.doScan());
    this.scanning = next.catch(() => undefined);
    return next;
  }

  private async doScan(): Promise<void> {
    const found = new Map<string, Repository>();
    const candidates: string[] = [];
    const maxDepth = vscode.workspace.getConfiguration('ideaGit').get<number>('repositoryScanMaxDepth', 2);
    // Nested repositories: look below the workspace folders, without descending into a repository found on the way.
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > maxDepth) return;
      let entries: fs.Dirent[];
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (!e.isDirectory() || e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const sub = path.join(dir, e.name);
        if (fs.existsSync(path.join(sub, '.git'))) candidates.push(sub);
        else await walk(sub, depth + 1);
      }
    };
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      if (f.uri.scheme !== 'file') continue;
      candidates.push(f.uri.fsPath);
      await walk(f.uri.fsPath, 1);
    }
    // Repositories found through opened files stay as long as they exist.
    for (const dir of this.detected) {
      if (fs.existsSync(path.join(dir, '.git'))) candidates.push(dir); else this.detected.delete(dir);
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

  /**
   * Registers the repository that directly contains the file when it is not known yet, e.g. a
   * repository nested deeper than the scan depth or one outside the workspace.
   */
  async detect(uri: vscode.Uri | undefined): Promise<void> {
    if (!uri || uri.scheme !== 'file') return;
    const known = this.forUri(uri)?.root;
    for (let dir = path.dirname(uri.fsPath); dir !== known && !this.checkedDirs.has(dir); dir = path.dirname(dir)) {
      this.checkedDirs.add(dir);
      if (fs.existsSync(path.join(dir, '.git'))) {
        this.detected.add(dir);
        await this.scan();
        return;
      }
      if (path.dirname(dir) === dir) return;
    }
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

  /** Like `forUri`, and also knows the repository of a file shown at a revision (the sides of a diff). */
  forResource(uri: vscode.Uri | undefined): Repository | undefined {
    if (uri?.scheme !== 'idea-git') return this.forUri(uri);
    try { return this.byRoot((JSON.parse(uri.query) as { repo: string }).repo); } catch { return undefined; }
  }

  /** The manually selected repository; undefined while the selection follows the active editor ("auto"). */
  get selected(): Repository | undefined {
    return this.selectedRoot === undefined ? undefined : this.byRoot(this.selectedRoot);
  }

  /** Selects a repository, or with undefined goes back to following the active editor. The choice is kept per workspace. */
  select(repo: Repository | undefined): void {
    if (repo?.root === this.selectedRoot) return;
    this.selectedRoot = repo?.root;
    void this.state?.update(SELECTED_KEY, this.selectedRoot);
    this.emitter.fire({ change: { status: false, refs: false }, selectionChanged: true });
  }

  /** The selected repository; in auto mode that of the active editor, else the most recently used, else the first. */
  get active(): Repository | undefined {
    const selected = this.selected;
    if (selected) return selected;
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
