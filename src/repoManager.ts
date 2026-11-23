import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Emitter, Repository, RepositoryChange } from './git/repository';
import { configureGit, gitVersion } from './git/exec';
import { debounce } from './util';
import { DetectedRoot, detectRepositories, isGitRoot } from './repoScan';

const SELECTED_KEY = 'ideaGit.selectedRepository';
const REGISTERED = 'registeredRepositories';
const AUTO = 'autoRegisterRepositories';

/** The Git executable of the `git.path` setting (the built-in Git extension's); null: the `git` of the PATH. */
export function gitPathSetting(): string | null {
  const p = vscode.workspace.getConfiguration('git').get<string | string[] | null>('path');
  return (Array.isArray(p) ? p[0] : p) || null;
}

/** A row of the Repositories dialog. */
export interface RepositoryEntry {
  /** Absolute path of the root. */
  root: string;
  registered: boolean;
  /** Registered: a repository was found there. */
  valid: boolean;
  /** Unregistered: ignored by the repository around it. */
  ignored: boolean;
  /** Registered: the last scan found it and registers it, while automatic registration is on. */
  scanned: boolean;
  branch?: string;
}

/**
 * The repositories the extension works with are the registered ones: the `ideaGit.registeredRepositories`
 * workspace setting. Scanning the workspace finds repositories; while `ideaGit.autoRegisterRepositories` is on
 * they are registered as they are found, otherwise the Repositories dialog lists them for the user to register.
 */
export class RepoManager implements vscode.Disposable {
  readonly repositories: Repository[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private readonly repoDisposables = new Map<Repository, vscode.Disposable[]>();
  private readonly emitter = new Emitter<{ repo?: Repository; change: RepositoryChange; listChanged?: boolean; selectionChanged?: boolean }>();
  /** Fired when any repository changes, the set of repositories changes or another repository is selected. */
  readonly onDidChange = this.emitter.event;
  private readonly registrationEmitter = new Emitter<void>();
  /** Fired when the registered, the invalid or the detected roots may have changed. */
  readonly onDidChangeRegistration = this.registrationEmitter.event;
  private lastActive: Repository | undefined;
  /** Registered roots, each with its repository unless none was found there. */
  private registered: { root: string; repo?: Repository }[] = [];
  /** What the last scan found, and the repositories that were unregistered since. */
  private detected: DetectedRoot[] = [];
  /** The roots automatic registration registers: what the last scan found and nothing around ignores. */
  private scanned = new Set<string>();
  /** Invalid registrations the user was told about. */
  private readonly reportedInvalid = new Set<string>();

  /** Root of the repository selected in the status bar; undefined: follow the active editor. */
  private selectedRoot: string | undefined;
  /** Git cannot be run: not installed, or `git.path` points nowhere. Then no repository can be opened. */
  gitMissing = false;
  /** The workspace has not been looked through yet: that there is no repository is not known before. */
  searching = true;

  constructor(private readonly state?: vscode.Memento) {
    this.selectedRoot = state?.get<string>(SELECTED_KEY);
    const scanLater = debounce(() => void this.scan().catch(() => undefined), 1000);
    // a repository was created, cloned or deleted
    const dotGit = vscode.workspace.createFileSystemWatcher('**/.git');
    this.disposables.push(
      dotGit, dotGit.onDidCreate(scanLater), dotGit.onDidDelete(scanLater),
      vscode.workspace.onDidChangeWorkspaceFolders(e => void this.foldersChanged(e.removed.map(f => f.uri.fsPath))),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration(`ideaGit.${AUTO}`) || e.affectsConfiguration('ideaGit.repositoryScanMaxDepth')) void this.scan();
        else if (e.affectsConfiguration(`ideaGit.${REGISTERED}`)) void this.enqueue(() => this.sync());
        if (e.affectsConfiguration('git.path')) {
          configureGit({ path: gitPathSetting() });
          void this.scan();
        }
      }),
      vscode.window.onDidChangeWindowState(s => { if (s.focused) this.refreshAll({ status: true, refs: true }); }),
      vscode.workspace.onDidSaveTextDocument(doc => {
        const repo = this.forUri(doc.uri);
        if (repo) void repo.refresh({ status: true });
      }),
    );
  }

  // ---------------------------------------------------------------- registration

  /** Whether repositories found by scanning are registered automatically. */
  get auto(): boolean {
    return vscode.workspace.getConfiguration('ideaGit').get<boolean>(AUTO, true) !== false;
  }

  private folders(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
  }

  /** The registered roots as absolute paths. The setting has them relative to the first workspace folder where it can. */
  private registeredRoots(): string[] {
    const value = vscode.workspace.getConfiguration('ideaGit').get<unknown>(REGISTERED);
    const base = this.folders()[0];
    const roots: string[] = [];
    for (const v of Array.isArray(value) ? value : []) {
      if (typeof v !== 'string' || !v.trim()) continue;
      const root = path.isAbsolute(v) ? path.normalize(v) : base ? path.resolve(base, v) : undefined;
      if (root && !roots.includes(root)) roots.push(root);
    }
    return roots;
  }

  private async writeRegistered(roots: string[]): Promise<void> {
    const base = this.folders()[0];
    const value = roots.map(root => {
      const rel = base ? path.relative(base, root) : root;
      if (rel === '') return '.';
      // inside the first workspace folder or around it
      if (!path.isAbsolute(rel) && (!rel.startsWith('..') || /^(\.\.[\\/]?)+$/.test(rel))) return rel.split(path.sep).join('/');
      return root;
    });
    await vscode.workspace.getConfiguration('ideaGit').update(REGISTERED, value, vscode.ConfigurationTarget.Workspace);
  }

  private queue: Promise<unknown> = Promise.resolve();

  /** Scans and changes of the registrations run one after the other. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Reads the registered repositories, without looking for others. */
  load(): Promise<void> {
    return this.enqueue(async () => {
      await this.checkGit();
      await this.sync();
    });
  }

  private async checkGit(): Promise<void> {
    const missing = !(await gitVersion());
    if (missing === this.gitMissing) return;
    this.gitMissing = missing;
    this.gitChanged = true;
  }
  private gitChanged = false;

  /**
   * Looks for repositories and registers the new ones, while automatic registration is on. While it is off
   * only a `forced` scan (the Repositories dialog) looks for repositories, and registers none of them.
   * In any case the registered repositories are read again.
   */
  scan(forced = false): Promise<void> {
    return this.enqueue(async () => {
      await this.checkGit();
      const auto = this.auto;
      if (auto || forced) {
        const maxDepth = vscode.workspace.getConfiguration('ideaGit').get<number>('repositoryScanMaxDepth', -1);
        const known = this.registeredRoots();
        this.detected = await detectRepositories(this.folders(), maxDepth, known);
        this.scanned = new Set(this.detected.filter(d => !d.ignored).map(d => d.root));
        const found = this.detected.filter(d => !d.ignored && !known.includes(d.root)).map(d => d.root);
        if (auto && found.length) await this.writeRegistered([...known, ...found]);
      }
      await this.sync();
    }).finally(() => {
      if (!this.searching) return;
      this.searching = false;
      // the views said that they are looking for repositories: now they say what was found
      this.emitter.fire({ change: { status: false, refs: false }, listChanged: true });
    });
  }

  /** With automatic registration, the repositories of a folder that left the workspace are unregistered with it. */
  private async foldersChanged(removed: string[]): Promise<void> {
    if (removed.length && this.auto) {
      await this.enqueue(async () => {
        const folders = this.folders();
        const under = (root: string, dirs: string[]) => dirs.some(d => root === d || root.startsWith(d + path.sep));
        const roots = this.registered.map(r => r.root);
        const kept = roots.filter(root => !under(root, removed) || under(root, folders));
        if (kept.length < roots.length) await this.writeRegistered(kept);
      });
    }
    await this.scan();
    // the views tell a window without a folder from one without a repository
    this.emitter.fire({ change: { status: false, refs: false }, listChanged: true });
  }

  /** Makes `repositories` the registered ones. */
  private async sync(): Promise<void> {
    const registered: { root: string; repo?: Repository }[] = [];
    const found = new Set<Repository>();
    for (const root of this.registeredRoots()) {
      let repo: Repository | undefined;
      // without Git a repository cannot be worked with: it is closed until Git is found again
      if (!this.gitMissing && await isGitRoot(root)) {
        repo = this.registered.find(r => r.root === root)?.repo ?? await Repository.open(root);
        // the same repository registered twice (through a link)
        if (repo && [...found].some(r => r !== repo && r.root === repo!.root)) continue;
      }
      registered.push({ root, repo });
      if (repo) found.add(repo);
    }
    this.registered = registered;
    let listChanged = false;
    for (const r of [...this.repositories]) {
      if (!found.has(r)) {
        this.repositories.splice(this.repositories.indexOf(r), 1);
        this.repoDisposables.get(r)?.forEach(d => d.dispose());
        this.repoDisposables.delete(r);
        listChanged = true;
      }
    }
    for (const r of found) {
      if (!this.repositories.includes(r)) {
        this.repositories.push(r);
        this.watch(r);
        listChanged = true;
        await r.refresh();
      }
    }
    // in the order they are registered in
    const order = registered.map(r => r.repo);
    this.repositories.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    void vscode.commands.executeCommand('setContext', 'ideaGit.hasRepository', this.repositories.length > 0);
    void vscode.commands.executeCommand('setContext', 'ideaGit.gitMissing', this.gitMissing);
    if (this.gitChanged) { this.gitChanged = false; listChanged = true; }
    if (listChanged) this.emitter.fire({ change: { status: true, refs: true }, listChanged: true });
    this.registrationEmitter.fire();
    this.reportInvalid();
  }

  /** Tells the user once about a registered root without a repository. */
  private reportInvalid(): void {
    // without Git every root looks like it has no repository
    if (this.gitMissing) return;
    const invalid = this.registered.filter(r => !r.repo).map(r => r.root);
    for (const root of [...this.reportedInvalid]) if (!invalid.includes(root)) this.reportedInvalid.delete(root);
    const fresh = invalid.filter(root => !this.reportedInvalid.has(root));
    if (!fresh.length) return;
    fresh.forEach(root => this.reportedInvalid.add(root));
    const text = fresh.length === 1
      ? `The directory ${fresh[0]} is registered as a Git repository, but no Git repository was found there.`
      : `These directories are registered as Git repositories, but no Git repository was found there: ${fresh.join(', ')}`;
    void vscode.window.showWarningMessage(text, 'Configure…').then(c => c && vscode.commands.executeCommand('ideaGit.repositories'));
  }

  /** The rows of the Repositories dialog: the registered roots, then what the last scan found besides. */
  entries(): RepositoryEntry[] {
    const rows: RepositoryEntry[] = this.registered.map(r => ({
      root: r.root, registered: true, valid: !!r.repo, ignored: false, scanned: this.scanned.has(r.root), branch: r.repo ? r.repo.head.branch ?? 'detached HEAD' : undefined,
    }));
    for (const d of this.detected) {
      if (!this.registered.some(r => r.root === d.root || r.repo?.root === d.root)) rows.push({ root: d.root, registered: false, valid: true, ignored: d.ignored, scanned: false });
    }
    return rows;
  }

  /** Registers roots. */
  register(roots: string[]): Promise<void> {
    return this.enqueue(async () => {
      const known = this.registeredRoots();
      const add = roots.filter(r => !known.includes(r));
      if (add.length) await this.writeRegistered([...known, ...add]);
      await this.sync();
    });
  }

  /**
   * Takes roots out of the registered ones. Their repositories stay listed as unregistered. While automatic
   * registration is on, a repository that scanning finds cannot be removed: a scan would register it again.
   * One that was registered by hand (added from elsewhere, or ignored by the repository around it) can, as
   * can a root without a repository.
   */
  unregister(roots: string[]): Promise<void> {
    return this.enqueue(async () => {
      const auto = this.auto;
      const remove = roots.filter(root => !auto || !this.scanned.has(root) || this.registered.some(r => r.root === root && !r.repo));
      const known = this.registeredRoots();
      if (!remove.some(r => known.includes(r))) return;
      for (const root of remove) {
        if (!this.detected.some(d => d.root === root) && await isGitRoot(root)) this.detected.push({ root, ignored: false });
      }
      await this.writeRegistered(known.filter(r => !remove.includes(r)));
      await this.sync();
    });
  }

  /** Switches automatic registration; switching it on registers what a scan finds. */
  async setAuto(on: boolean): Promise<void> {
    await vscode.workspace.getConfiguration('ideaGit').update(AUTO, on, vscode.ConfigurationTarget.Workspace);
    await this.scan(true);
  }

  /** Registers the repository a directory is in, for one that scanning does not find. Returns its root. */
  async add(dir: string): Promise<string | undefined> {
    const root = (await Repository.open(dir))?.root;
    if (!root) return undefined;
    const target = await isGitRoot(dir) ? dir : root;
    await this.register([target]);
    return target;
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
