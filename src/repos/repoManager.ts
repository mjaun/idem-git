// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// reporting unregistered repositories and scanning for them again.
//   platform/vcs-impl/src/com/intellij/openapi/vcs/roots/VcsRootErrorsHandler.java
//   platform/vcs-impl/src/com/intellij/openapi/vcs/roots/VcsRootScanner.kt
// Rewritten in TypeScript and modified for Idem Git.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Repository, RepositoryChange } from '../git/repository';
import { Emitter } from '../git/emitter';
import { configureGit, gitVersion } from '../git/exec';
import { debounce } from '../util';
import { DetectedRoot, detectRepositories, isGitRoot } from './repoScan';
import { defaultRepoColor, normalizeColor } from '../common/repoColor';
import type { RepositoryEntry } from '../common/protocol';

const SELECTED_KEY = 'idemGit.selectedRepository';
// kept in the workspace state: per user and machine, in no file of the workspace
const REGISTERED = 'idemGit.registeredRepositories';
const AUTO = 'idemGit.autoRegisterRepositories';
const COLORS = 'idemGit.repositoryColors';

/** The Git executable of the `git.path` setting (the built-in Git extension's); null: the `git` of the PATH. */
export function gitPathSetting(): string | null {
  const p = vscode.workspace.getConfiguration('git').get<string | string[] | null>('path');
  return (Array.isArray(p) ? p[0] : p) || null;
}

/**
 * The repositories the extension works with are the registered ones. Scanning the workspace finds
 * repositories; while automatic registration is on they are registered as they are found, otherwise the
 * Repositories dialog lists them for the user to register. A repository that is registered is listed at once
 * and read in the background (`loaded` waits for that).
 *
 * The registered repositories, their colours and the switch are kept in the workspace state, which is the
 * user's own: they are not settings, which would be written to files of the workspace that may be tracked.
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

  constructor(private readonly state: vscode.Memento) {
    this.selectedRoot = state.get<string>(SELECTED_KEY);
    const scanLater = debounce(() => void this.scan().catch(() => undefined), 1000);

    // a repository was created, cloned or deleted
    const dotGit = vscode.workspace.createFileSystemWatcher('**/.git');
    this.disposables.push(
      dotGit, dotGit.onDidCreate(scanLater), dotGit.onDidDelete(scanLater),
      vscode.workspace.onDidChangeWorkspaceFolders(e => void this.foldersChanged(e.removed.map(f => f.uri.fsPath))),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('idemGit.repositoryScanMaxDepth')) {
          void this.scan();
        }
        if (e.affectsConfiguration('git.path')) {
          configureGit({ path: gitPathSetting() });
          void this.scan();
        }
      }),
      vscode.window.onDidChangeWindowState(s => {
        if (s.focused) {
          this.refreshAll({ status: true, refs: true });
        }
      }),
      vscode.workspace.onDidSaveTextDocument(doc => {
        const repo = this.forUri(doc.uri);
        if (repo) {
          void repo.refresh({ status: true });
        }
      }),
    );
  }

  // ---------------------------------------------------------------- registration

  /** Whether repositories found by scanning are registered automatically. */
  get auto(): boolean {
    return this.state.get<boolean>(AUTO, true) !== false;
  }

  private folders(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
  }

  /** The registered roots as absolute paths. They are stored relative to the first workspace folder where they can be. */
  private registeredRoots(): string[] {
    const value = this.state.get<unknown>(REGISTERED);
    const base = this.folders()[0];
    const roots: string[] = [];
    for (const v of Array.isArray(value) ? value : []) {
      const root = this.fromSetting(v, base);
      if (root && !roots.includes(root)) {
        roots.push(root);
      }
    }

    return roots;
  }

  /** The root a stored path names. */
  private fromSetting(v: unknown, base = this.folders()[0]): string | undefined {
    if (typeof v !== 'string' || !v.trim()) {
      return undefined;
    }
    return path.isAbsolute(v) ? path.normalize(v) : base ? path.resolve(base, v) : undefined;
  }

  /** A root as it is stored: relative to the first workspace folder where it can be. */
  private toSetting(root: string, base = this.folders()[0]): string {
    const rel = base ? path.relative(base, root) : root;
    if (rel === '') {
      return '.';
    }

    // inside the first workspace folder or around it
    if (!path.isAbsolute(rel) && (!rel.startsWith('..') || /^(\.\.[\\/]?)+$/.test(rel))) {
      return rel.split(path.sep).join('/');
    }

    return root;
  }

  private async writeRegistered(roots: string[]): Promise<void> {
    const value = roots.map(root => this.toSetting(root));
    await this.state.update(REGISTERED, value);
  }

  // ---------------------------------------------------------------- colours

  /** The assigned colours by root. */
  private assignedColors(): Map<string, string> {
    const value = this.state.get<unknown>(COLORS);
    const colors = new Map<string, string>();
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return colors;
    }

    for (const [key, v] of Object.entries(value)) {
      const root = this.fromSetting(key);
      const color = normalizeColor(v);
      if (root && color) {
        colors.set(root, color);
      }
    }

    return colors;
  }

  private colorCache: Map<string, string> | undefined;

  /**
   * The colour that marks a repository where several are shown together, as `#rrggbb`: the one assigned to
   * it, else that of its position among the repositories.
   */
  colorOf(repo: Repository): string {
    this.colorCache ??= this.assignedColors();
    const registered = this.registered.find(r => r.repo === repo)?.root;
    return this.colorCache.get(registered ?? repo.root)
      ?? this.colorCache.get(repo.root)
      ?? defaultRepoColor(this.repositories.indexOf(repo));
  }

  /** Assigns a colour to registered roots; undefined gives them back the colour of their position. */
  async setColor(roots: string[], color: string | undefined): Promise<void> {
    const hex = color === undefined ? undefined : normalizeColor(color);
    if (color !== undefined && !hex) {
      throw new Error(`Not a colour: ${color}`);
    }

    const current = this.state.get<unknown>(COLORS);
    const value: Record<string, unknown> = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
    for (const root of roots) {
      // however the path was written
      for (const key of Object.keys(value)) {
        if (this.fromSetting(key) === root) {
          delete value[key];
        }
      }

      if (hex) {
        value[this.toSetting(root)] = hex;
      }
    }

    await this.state.update(COLORS, Object.keys(value).length ? value : undefined);
    this.colorsChanged();
  }

  private colorsChanged(): void {
    this.colorCache = undefined;
    this.emitter.fire({ change: { status: false, refs: false }, listChanged: true });
    this.registrationEmitter.fire();
  }

  private queue: Promise<unknown> = Promise.resolve();

  /** Scans and changes of the registrations run one after the other. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** The repositories that were added and are read for the first time, which goes on in the background. */
  private readonly reading = new Map<Repository, Promise<void>>();

  /**
   * Reads a repository that was added. Nothing waits for it, since the status of a large repository takes a
   * while: the repository is listed at once and tells when it has been read, as with every later change.
   */
  private read(repo: Repository): void {
    const done = repo.refresh().catch(() => undefined).finally(() => {
      this.reading.delete(repo);
      // the Repositories dialog shows its branch now
      this.registrationEmitter.fire();
    });
    this.reading.set(repo, done);
  }

  /** Resolves when the repositories that were added have been read. */
  async loaded(): Promise<void> {
    while (this.reading.size) {
      await Promise.all([...this.reading.values()]);
    }
  }

  /** Reads the registered repositories, without looking for others. */
  async load(): Promise<void> {
    await this.enqueue(async () => {
      await this.checkGit();
      await this.sync();
    });
    await this.loaded();
  }

  private async checkGit(): Promise<void> {
    const missing = !(await gitVersion());
    if (missing === this.gitMissing) {
      return;
    }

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
        const maxDepth = vscode.workspace.getConfiguration('idemGit').get<number>('repositoryScanMaxDepth', -1);
        const known = this.registeredRoots();
        this.detected = await detectRepositories(this.folders(), maxDepth, known);
        this.scanned = new Set(this.detected.filter(d => !d.ignored).map(d => d.root));
        const found = this.detected.filter(d => !d.ignored && !known.includes(d.root)).map(d => d.root);
        if (auto && found.length) {
          await this.writeRegistered([...known, ...found]);
        }
      }

      await this.sync();
    }).finally(() => {
      if (!this.searching) {
        return;
      }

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
        if (kept.length < roots.length) {
          await this.writeRegistered(kept);
        }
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

    // the paths of the setting are relative to the first workspace folder, which may be another now
    this.colorCache = undefined;

    for (const root of this.registeredRoots()) {
      let repo: Repository | undefined;
      // without Git a repository cannot be worked with: it is closed until Git is found again
      if (!this.gitMissing && await isGitRoot(root)) {
        repo = this.registered.find(r => r.root === root)?.repo ?? await Repository.open(root);
        // the same repository registered twice (through a link)
        if (repo && [...found].some(r => r !== repo && r.root === repo!.root)) {
          continue;
        }
      }

      registered.push({ root, repo });
      if (repo) {
        found.add(repo);
      }
    }

    this.registered = registered;

    let listChanged = false;
    for (const r of [...this.repositories]) {
      if (!found.has(r)) {
        this.repositories.splice(this.repositories.indexOf(r), 1);
        this.repoDisposables.get(r)?.forEach(d => d.dispose());
        this.repoDisposables.delete(r);
        this.reading.delete(r);
        listChanged = true;
      }
    }

    for (const r of found) {
      if (!this.repositories.includes(r)) {
        this.repositories.push(r);
        this.watch(r);
        listChanged = true;
        this.read(r);
      }
    }

    // in the order they are registered in
    const order = registered.map(r => r.repo);
    const before = [...this.repositories];
    this.repositories.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (this.repositories.some((r, i) => r !== before[i])) {
      listChanged = true;
    }

    void vscode.commands.executeCommand('setContext', 'idemGit.hasRepository', this.repositories.length > 0);
    void vscode.commands.executeCommand('setContext', 'idemGit.gitMissing', this.gitMissing);

    if (this.gitChanged) {
      this.gitChanged = false;
      listChanged = true;
    }

    if (listChanged) {
      this.emitter.fire({ change: { status: true, refs: true }, listChanged: true });
    }

    this.registrationEmitter.fire();
    this.reportInvalid();
  }

  /** Tells the user once about a registered root without a repository. */
  private reportInvalid(): void {
    // without Git every root looks like it has no repository
    if (this.gitMissing) {
      return;
    }

    const invalid = this.registered.filter(r => !r.repo).map(r => r.root);
    for (const root of [...this.reportedInvalid]) {
      if (!invalid.includes(root)) {
        this.reportedInvalid.delete(root);
      }
    }

    const fresh = invalid.filter(root => !this.reportedInvalid.has(root));
    if (!fresh.length) {
      return;
    }

    fresh.forEach(root => this.reportedInvalid.add(root));
    const text = fresh.length === 1
      ? `The directory ${fresh[0]} is registered as a Git repository, but no Git repository was found there.`
      : `These directories are registered as Git repositories, but no Git repository was found there: ${fresh.join(', ')}`;
    void vscode.window.showWarningMessage(text, 'Configure…').then(c => c && vscode.commands.executeCommand('idemGit.repositories'));
  }

  /** The rows of the Repositories dialog: the registered roots, then what the last scan found besides. */
  entries(): RepositoryEntry[] {
    const assigned = this.assignedColors();
    const rows: RepositoryEntry[] = this.registered.map(r => ({
      root: r.root,
      registered: true,
      valid: !!r.repo,
      ignored: false,
      scanned: this.scanned.has(r.root),
      loading: !!r.repo && this.reading.has(r.repo),
      branch: r.repo && !this.reading.has(r.repo) ? r.repo.head.branch ?? 'detached HEAD' : undefined,
      color: r.repo && this.colorOf(r.repo),
      customColor: r.repo ? assigned.has(r.root) || assigned.has(r.repo.root) : undefined,
    }));

    for (const d of this.detected) {
      if (!this.registered.some(r => r.root === d.root || r.repo?.root === d.root)) {
        rows.push({ root: d.root, registered: false, valid: true, ignored: d.ignored, scanned: false });
      }
    }

    return rows;
  }

  /** Registers roots. */
  register(roots: string[]): Promise<void> {
    return this.enqueue(async () => {
      const known = this.registeredRoots();
      const add = roots.filter(r => !known.includes(r));
      if (add.length) {
        await this.writeRegistered([...known, ...add]);
      }

      await this.sync();
    });
  }

  /**
   * Puts the registered roots in the order of `roots`: the order the repositories are listed in everywhere.
   * Roots that are not named keep their order, after the others.
   */
  reorder(roots: string[]): Promise<void> {
    return this.enqueue(async () => {
      const known = this.registeredRoots();
      const order = [...new Set(roots)].filter(r => known.includes(r));
      const next = [...order, ...known.filter(r => !order.includes(r))];
      if (next.some((r, i) => r !== known[i])) {
        await this.writeRegistered(next);
      }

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
      if (!remove.some(r => known.includes(r))) {
        return;
      }

      for (const root of remove) {
        if (!this.detected.some(d => d.root === root) && await isGitRoot(root)) {
          this.detected.push({ root, ignored: false });
        }
      }

      await this.writeRegistered(known.filter(r => !remove.includes(r)));
      await this.sync();
    });
  }

  /**
   * Switches automatic registration, which is told at once. Switching it on then registers what a scan finds;
   * switching it off changes no registration, so nothing is looked for.
   */
  async setAuto(on: boolean): Promise<void> {
    await this.state.update(AUTO, on);
    this.registrationEmitter.fire();
    if (on) {
      await this.scan(true);
    }
  }

  /** Registers the repository a directory is in, for one that scanning does not find. Returns its root. */
  async add(dir: string): Promise<string | undefined> {
    const root = (await Repository.open(dir))?.root;
    if (!root) {
      return undefined;
    }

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
      if (rel === '.git' || rel.startsWith('.git' + path.sep)) {
        return;
      }
      refreshStatus();
    };
    d.push(work, work.onDidChange(onWork), work.onDidCreate(onWork), work.onDidDelete(onWork));

    // The .git directory is usually excluded from workspace watching, so watch it directly.
    for (const dir of new Set([repo.gitDir, repo.commonDir])) {
      try {
        const w = fs.watch(dir, { recursive: true }, (_ev, file) => {
          const f = String(file ?? '').split(path.sep).join('/');
          if (!f || f.endsWith('.lock') || f.startsWith('objects/') || f.startsWith('idem-git/')) {
            return;
          }

          if (f === 'index') {
            refreshStatus();
          } else {
            refreshAll();
          }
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
    for (const r of this.repositories) {
      void r.refresh(what);
    }
  }

  byRoot(root: string): Repository | undefined {
    return this.repositories.find(r => r.root === root);
  }

  forUri(uri: vscode.Uri | undefined): Repository | undefined {
    if (!uri || uri.scheme !== 'file') {
      return undefined;
    }

    let best: Repository | undefined;
    for (const r of this.repositories) {
      if (r.rel(uri.fsPath) !== undefined && (!best || r.root.length > best.root.length)) {
        best = r;
      }
    }

    return best;
  }

  /** Like `forUri`, and also knows the repository of a file shown at a revision (the sides of a diff). */
  forResource(uri: vscode.Uri | undefined): Repository | undefined {
    if (uri?.scheme !== 'idem-git') {
      return this.forUri(uri);
    }

    try {
      return this.byRoot((JSON.parse(uri.query) as { repo: string }).repo);
    } catch {
      return undefined;
    }
  }

  /** The manually selected repository; undefined while the selection follows the active editor ("auto"). */
  get selected(): Repository | undefined {
    return this.selectedRoot === undefined ? undefined : this.byRoot(this.selectedRoot);
  }

  /** Selects a repository, or with undefined goes back to following the active editor. The choice is kept per workspace. */
  select(repo: Repository | undefined): void {
    if (repo?.root === this.selectedRoot) {
      return;
    }

    this.selectedRoot = repo?.root;
    void this.state.update(SELECTED_KEY, this.selectedRoot);
    this.emitter.fire({ change: { status: false, refs: false }, selectionChanged: true });
  }

  /** The selected repository; in auto mode that of the active editor, else the most recently used, else the first. */
  get active(): Repository | undefined {
    const selected = this.selected;
    if (selected) {
      return selected;
    }

    const r = this.forUri(vscode.window.activeTextEditor?.document.uri);
    if (r) {
      this.lastActive = r;
    }

    if (this.lastActive && this.repositories.includes(this.lastActive)) {
      return this.lastActive;
    }

    return this.repositories[0];
  }

  /** Asks the user to pick a repository when there are several. */
  async pick(placeHolder = 'Select repository'): Promise<Repository | undefined> {
    if (this.repositories.length <= 1) {
      return this.repositories[0];
    }

    const active = this.active;
    const items = this.repositories.map(r => ({ label: r.name, description: r.head.branch ?? 'detached HEAD', detail: r.root, repo: r }));
    items.sort((a, b) => (a.repo === active ? -1 : b.repo === active ? 1 : 0));
    const sel = await vscode.window.showQuickPick(items, { placeHolder });
    return sel?.repo;
  }

  dispose(): void {
    this.disposables.forEach(d => d.dispose());
    for (const d of this.repoDisposables.values()) {
      d.forEach(x => x.dispose());
    }
  }
}
