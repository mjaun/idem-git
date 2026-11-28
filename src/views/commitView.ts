import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { Ctx, cfg, conflictCount, showError, status } from '../ctx';
import { Repository } from '../git/repository';
import { Change, Commit } from '../git/types';
import { CommitViewState, FileRef, RepoState } from '../protocol';
import { debounce, plural } from '../util';
import { setupWebview } from '../iconTheme';
import { PartialCommit } from '../partial';
import { openChangeDiff } from '../content';
import * as files from '../actions/files';
import { Shelf, stashFiles } from '../actions/stash';
import { runSetupAction, setupState } from '../actions/setup';
import { abortOperation, continueOperation } from '../actions/remote';
import { fixupCommit } from '../actions/history';

const HISTORY_KEY = 'ideaGit.messageHistory';

export class CommitViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'ideaGit.commit';
  private view: vscode.WebviewView | undefined;
  private pendingInclude = false;
  private pendingMessage: { message: string; amend?: boolean; keepDraft?: boolean } | undefined;
  private fixup: { repo: Repository; commit: Commit } | undefined;
  /** The webview has loaded and takes messages. */
  private loaded = false;
  /** The files "Commit File…" asked to check alone, until the webview can be told. */
  private pendingOnly: FileRef[] | undefined;
  private pendingFocus = false;
  private readonly post = debounce(() => this.sendState(), 50);
  /** Files a change in the editor (un)checked before the webview could be told. */
  private pendingChecks: { files: FileRef[]; value: boolean }[] = [];

  private badgeFallback: { badge?: vscode.ViewBadge } | undefined;

  /**
   * Another view of the Commit view container. The webview exists only once the view has been shown in this
   * window; until then the count of the changes is the badge of that view, so that the icon in the activity
   * bar has it from the start.
   */
  setBadgeFallback(view: { badge?: vscode.ViewBadge }): void {
    this.badgeFallback = view;
    this.updateBadge();
  }

  constructor(private readonly ctx: Ctx, private readonly shelf: Shelf, private readonly partial: PartialCommit) {
    partial.onDidChange(() => this.post());
    partial.setFilesChecked = (files, value) => {
      if (this.loaded && !this.pendingChecks.length) void this.view?.webview.postMessage({ type: 'check', files, value });
      else this.pendingChecks.push({ files, value });
    };
    ctx.repos.onDidChange(() => this.post());
    ctx.changelists.onDidChange(() => this.post());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const setup = setupWebview(view.webview, this.ctx.context.extensionUri, 'commit', 'Commit');
    view.webview.onDidReceiveMessage(m => void this.onMessage(m).catch(e => showError(this.ctx, 'Operation failed', e)));
    view.onDidChangeVisibility(() => { if (view.visible) { this.ctx.repos.refreshAll({ status: true, refs: false }); this.post(); } });
    view.onDidDispose(() => { setup.dispose(); this.view = undefined; this.loaded = false; this.updateBadge(); });
    this.updateBadge();
  }

  setMessage(message: string, amend?: boolean, keepDraft = false): void {
    if (this.view) void this.view.webview.postMessage({ type: 'setMessage', message, amend, keepDraft });
    else this.pendingMessage = { message, amend, keepDraft };
  }

  /** Offers a message (of a commit that was taken back): it does not replace one that is being written, and is in the history either way. */
  offerMessage(message: string): void {
    void this.remember(message).then(() => this.setMessage(message, undefined, true));
  }

  private async remember(message: string): Promise<void> {
    if (!message.trim()) return;
    const history = this.ctx.context.workspaceState.get<string[]>(HISTORY_KEY, []).filter(x => x !== message);
    history.unshift(message);
    await this.ctx.context.workspaceState.update(HISTORY_KEY, history.slice(0, 25));
  }

  startFixup(repo: Repository, commit: Commit): void {
    this.fixup = { repo, commit };
    this.sendState();
  }

  /**
   * Shows the view with the caret in the message; `only` are the files to check, unchecking all others.
   * `includeNew` (the Commit… action) also checks the changes of the active changelist that have appeared
   * since: like in IDEA they are not checked just because the files changed.
   */
  focus(only?: FileRef[], includeNew = false): void {
    if (only?.length) this.pendingOnly = only;
    else if (includeNew) this.pendingInclude = true;
    void vscode.commands.executeCommand('ideaGit.commit.focus').then(() => {
      // a view that is shown for the first time takes the files and the focus once it has loaded
      if (!this.loaded) { this.pendingFocus = true; return; }
      if (this.pendingOnly || this.pendingInclude) this.sendState();
      this.sendFocus();
    });
  }

  private sendFocus(): void {
    if (this.pendingOnly) void this.view?.webview.postMessage({ type: 'checkOnly', files: this.pendingOnly });
    void this.view?.webview.postMessage({ type: 'focusMessage' });
    this.pendingOnly = undefined;
    this.pendingFocus = false;
  }

  /** The changes of a repository that the view lists. */
  private changesOf(r: Repository): Change[] {
    // a nested repository shows up as an untracked folder of the outer one; it has its own entry
    const nested = this.ctx.repos.repositories.map(o => (o === r ? undefined : r.rel(o.root))).filter((p): p is string => !!p);
    return r.changes.filter(c => { const p = c.path.replace(/\/$/, ''); return !nested.some(n => p === n || p.startsWith(n + '/')); });
  }

  /** The number of changes on the icon of the view container: it is there whether the view has been shown or not. */
  private updateBadge(): void {
    // untracked files count too; ignored ones are never part of the changes
    const all = this.ctx.repos.repositories.flatMap(r => this.changesOf(r));
    const unversioned = all.filter(c => c.status === 'untracked').length;
    const tooltip = [[all.length - unversioned, 'changed file'], [unversioned, 'untracked file']] as const;
    const badge = all.length ? { value: all.length, tooltip: tooltip.filter(([n]) => n).map(([n, s]) => plural(n, s)).join(', ') } : undefined;
    if (this.view) this.view.badge = badge;
    // the badges of the views of a container add up: only one of them has the count
    if (this.badgeFallback) this.badgeFallback.badge = this.view ? undefined : badge;
  }

  private buildState(): CommitViewState {
    const cl = this.ctx.changelists;
    const repos: RepoState[] = this.ctx.repos.repositories.map(r => {
      const changed = new Set<string>();
      const changes = this.changesOf(r).map(c => {
        if (c.status === 'untracked') return { ...c, changelist: '' };
        changed.add(c.path);
        return { ...c, changelist: cl.listOf(r.root, c.path) };
      });
      cl.prune(r.root, changed);
      return { root: r.root, name: r.name, head: r.head, changes, savedChanges: r.head.operation === 'none' ? undefined : r.savedChanges?.restore };
    });
    cl.persist();
    // the repository of a pending fixup may have been closed
    if (this.fixup && !this.ctx.repos.repositories.includes(this.fixup.repo)) this.fixup = undefined;
    const fixup = this.fixup && { repo: this.fixup.repo.root, hash: this.fixup.commit.hash, subject: this.fixup.commit.subject };
    return { repos, activeRepo: this.ctx.repos.active?.root, setup: setupState(this.ctx), changelists: cl.lists, groupBy: cfg<'directory' | 'none'>('commit.groupBy', 'directory'), groupByRepository: cfg('commit.groupByRepository', true), partial: this.partial.summary(), fixup };
  }

  /** The message git prepared (root → text) that was offered already. */
  private readonly prepared = new Map<string, string>();

  /**
   * A merge that waits to be committed (conflicts, `--no-commit`) and a squash come with a message that git
   * prepared: it is put into the message box, once, unless something is being written there.
   */
  private async offerPreparedMessages(): Promise<void> {
    for (const repo of this.ctx.repos.repositories) {
      let text = '';
      for (const name of repo.head.operation === 'merge' ? ['MERGE_MSG'] : repo.head.operation === 'none' ? ['SQUASH_MSG'] : []) {
        try {
          text = (await fs.promises.readFile(path.join(repo.gitDir, name), 'utf8')).split('\n').filter(l => !l.startsWith('#')).join('\n').trim();
        } catch { /* nothing prepared */ }
      }
      if (!text) { this.prepared.delete(repo.root); continue; }
      if (this.prepared.get(repo.root) === text) continue;
      this.prepared.set(repo.root, text);
      this.offerMessage(text);
    }
  }

  private sendState(): void {
    void this.offerPreparedMessages();
    this.updateBadge();
    if (!this.view) return;
    void this.view.webview.postMessage({
      type: 'state', state: this.buildState(),
      history: this.ctx.context.workspaceState.get<string[]>(HISTORY_KEY, []),
      includeNew: this.pendingInclude || undefined,
    });
    this.pendingInclude = false;
    // the webview restores what was checked with its first list of changes: what changed since comes after it
    if (this.loaded && this.pendingChecks.length && this.ctx.repos.repositories.length) {
      for (const c of this.pendingChecks.splice(0)) void this.view.webview.postMessage({ type: 'check', ...c });
    }
  }

  private resolve(refs: FileRef[]): Map<Repository, Change[]> {
    const out = new Map<Repository, Change[]>();
    for (const f of refs) {
      const repo = this.ctx.repos.byRoot(f.repo);
      const change = repo?.changes.find(c => c.path === f.path);
      if (!repo || !change) continue;
      const list = out.get(repo) ?? [];
      list.push(change);
      out.set(repo, list);
    }
    return out;
  }

  private async onMessage(m: any): Promise<void> {
    const ctx = this.ctx;
    switch (m.type) {
      case 'ready':
        this.loaded = true;
        this.sendState();
        if (this.pendingFocus) this.sendFocus();
        if (this.pendingMessage) { const p = this.pendingMessage; this.pendingMessage = undefined; this.setMessage(p.message, p.amend, p.keepDraft); }
        break;
      case 'setup':
        await runSetupAction(ctx, m.id);
        break;
      case 'refresh':
        await Promise.all(ctx.repos.repositories.map(r => r.refresh()));
        this.sendState();
        break;
      case 'diff': {
        const entry = [...this.resolve([m.file])][0];
        if (!entry) break;
        const repo = entry[0];
        const change = entry[1][0];
        // a conflict has no diff: double click and Enter open its merge, as in IDEA; a preview shows nothing
        if (change.status === 'conflict') { if (m.preview === false) await ctx.mergeConflict(repo, change.path); break; }
        await openChangeDiff(repo, change, 'HEAD', undefined, { preview: m.preview !== false, preserveFocus: m.preview !== false });
        break;
      }
      case 'open': {
        const repo = ctx.repos.byRoot(m.file.repo);
        if (repo) await vscode.window.showTextDocument(vscode.Uri.file(repo.abs(m.file.path)), { preview: false });
        break;
      }
      case 'amendMessage': {
        const repo = ctx.repos.byRoot(m.repo) ?? ctx.repos.active;
        if (repo?.head.hash) {
          const hash = repo.head.hash;
          const message = await repo.commitMessage(hash);
          void this.view?.webview.postMessage({ type: 'amendMessage', repo: repo.root, hash, subject: message.split('\n')[0], message });
        }
        break;
      }
      case 'setGroupBy':
        await vscode.workspace.getConfiguration('ideaGit').update('commit.groupBy', m.value, vscode.ConfigurationTarget.Global);
        this.sendState();
        break;
      case 'setGroupByRepository':
        await vscode.workspace.getConfiguration('ideaGit').update('commit.groupByRepository', !!m.value, vscode.ConfigurationTarget.Global);
        this.sendState();
        break;
      case 'inclusion':
        this.partial.setChecked(m.files ?? []);
        break;
      case 'clearPartial':
        this.partial.clear(m.files ?? []);
        break;
      case 'commit':
        await this.exclusive(async () => { if (await this.saveEditors()) await this.commit(m); });
        break;
      case 'fixup':
        await this.exclusive(async () => { if (await this.saveEditors()) await this.fixupCommit(m); });
        break;
      case 'cancelFixup':
        this.fixup = undefined;
        this.sendState();
        break;
      case 'action':
        await this.action(m.id, m.files ?? [], m.changelist, m.repo);
        break;
    }
  }

  /**
   * Shelve Changes… of the Shelf view and the palette: shelves what the view has checked, as its toolbar
   * button does; before the view was ever shown, the changes of the active changelist.
   */
  async shelveChanges(): Promise<void> {
    const cl = this.ctx.changelists;
    let refs = (this.partial.checkedFiles() ?? []).filter(f => this.ctx.repos.byRoot(f.repo)?.changes.some(c => c.path === f.path && c.status !== 'conflict'));
    if (!refs.length) {
      refs = this.ctx.repos.repositories.flatMap(r => r.changes
        .filter(c => c.status !== 'untracked' && c.status !== 'conflict' && cl.listOf(r.root, c.path) === cl.active.id)
        .map(c => ({ repo: r.root, path: c.path })));
    }
    if (!refs.length) { void vscode.window.showInformationMessage('There are no changes to shelve: check the files to shelve in the Commit view'); return; }
    await this.action('shelve', refs);
  }

  /**
   * A commit takes the files as they are on disk: what is edited but not saved in the repositories is saved
   * first, as IDEA does, so that it is not left out without a word. False when a file could not be saved.
   */
  private async saveEditors(): Promise<boolean> {
    const repos = this.ctx.repos.repositories;
    const dirty = vscode.workspace.textDocuments.filter(d => d.isDirty && !d.isUntitled && d.uri.scheme === 'file'
      && repos.some(r => { const rel = path.relative(r.root, d.uri.fsPath); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); }));
    if (!dirty.length) return true;
    for (const d of dirty) {
      if (!(await d.save())) {
        void vscode.window.showErrorMessage(`Nothing was committed: ${path.basename(d.uri.fsPath)} could not be saved`);
        return false;
      }
    }
    // the blocks that are left out of the commit are those of the saved files
    await Promise.all(repos.map(r => r.refresh({ status: true })));
    await this.partial.sync();
    return true;
  }

  private committing = false;

  /**
   * A commit takes a while (hooks, signing): until it is done the page shows it and disables its buttons,
   * and a second one (another click, Ctrl+Enter) is not started.
   */
  private async exclusive(fn: () => Promise<void>): Promise<void> {
    if (this.committing) return;
    this.committing = true;
    void this.view?.webview.postMessage({ type: 'busy', busy: true });
    try {
      await fn();
    } finally {
      this.committing = false;
      void this.view?.webview.postMessage({ type: 'busy', busy: false });
    }
  }

  private async commit(m: { message: string; files: FileRef[]; amend: boolean; amendRepo?: string; push: boolean; signOff?: boolean; noVerify?: boolean; author?: string }): Promise<void> {
    const ctx = this.ctx;
    const byRepo = this.resolve(m.files);
    if (m.amend && byRepo.size === 0) {
      // the repository whose commit the view names and whose message it loaded
      const repo = (m.amendRepo ? ctx.repos.byRoot(m.amendRepo) : undefined) ?? ctx.repos.active;
      if (repo) byRepo.set(repo, []);
    }
    if (m.amend && byRepo.size > 1) {
      void vscode.window.showWarningMessage('Amend changes one commit: check the files of one repository only');
      return;
    }
    if (byRepo.size === 0) return;
    for (const repo of byRepo.keys()) {
      if (conflictCount(repo)) {
        ctx.showConflicts(repo);
        void vscode.window.showErrorMessage('Cannot commit: resolve the conflicts first');
        return;
      }
    }
    // A commit on a detached HEAD is on no branch: checking out a branch leaves it behind. A stopped rebase
    // is detached too, but its commits end up on the branch.
    const detached = [...byRepo.keys()].filter(r => !r.head.branch && r.head.operation !== 'rebase');
    if (detached.length) {
      const where = ctx.repos.repositories.length > 1 ? ` in ${detached.map(r => r.name).join(', ')}` : '';
      const ok = await vscode.window.showWarningMessage('Commit on a Detached HEAD', {
        modal: true,
        detail: `The HEAD is detached${where}: the commit will be on no branch, and is left behind when a branch is checked out. To keep it, create a branch from it.`,
      }, 'Commit Anyway');
      if (!ok) return;
    }
    // The commit that concludes a merge is meant to hold the whole result: leaving changes out is asked about.
    const left: string[] = [];
    for (const [repo, changes] of byRepo) {
      if (repo.head.operation !== 'merge') continue;
      const chosen = new Set(changes.map(c => c.path));
      for (const c of repo.changes) {
        if (c.status === 'untracked') continue;
        if (!chosen.has(c.path)) left.push(c.path);
        else if (c.status === 'modified' && this.partial.excludedFor(repo, c.path).length) left.push(`${c.path} (some changes)`);
      }
    }
    if (left.length) {
      const ok = await vscode.window.showWarningMessage('Changes Excluded from Merge Commit', {
        modal: true,
        detail: `Exclude these changed files from the merge commit?\n\n${left.slice(0, 15).join('\n')}${left.length > 15 ? `\n… and ${left.length - 15} more` : ''}`,
      }, 'Commit Anyway');
      if (!ok) return;
    }
    let committed = 0;
    const done: Repository[] = [];
    const affectedLists = new Set<string>();
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Committing…' }, async () => {
        for (const [repo, changes] of byRepo) {
          for (const c of changes) if (c.status !== 'untracked') affectedLists.add(ctx.changelists.listOf(repo.root, c.path));
          const excludedHunks = new Map(changes.map(c => [c.path, this.partial.excludedFor(repo, c.path)] as const).filter(([, x]) => x.length));
          await repo.commit({ message: m.message, changes, amend: m.amend, signOff: m.signOff, noVerify: m.noVerify, author: m.author || undefined, excludedHunks });
          committed += changes.length;
          done.push(repo);
          await repo.refresh();
          ctx.changelists.forget(repo.root, changes.map(c => c.path));
        }
      });
    } catch (e) {
      for (const repo of byRepo.keys()) await repo.refresh();
      void showError(ctx, 'Commit failed', e);
      if (!done.length) return;
    }
    // remember the message
    await this.remember(m.message);
    void this.view?.webview.postMessage({ type: 'committed' });
    this.removeEmptyLists(affectedLists);
    this.sendState();
    const subject = m.message.split('\n')[0];
    const title = m.amend && committed === 0 ? 'Commit amended' : `${plural(committed, 'file')} committed`;
    if (m.push) {
      status(`${title}: ${subject}`);
      for (const repo of done) ctx.showPushDialog(repo);
    } else {
      void vscode.window.showInformationMessage(`${title}: ${subject}`);
    }
  }

  /** Removes the changelists that became empty (non-active ones), like IDEA. */
  private removeEmptyLists(ids: Iterable<string>): void {
    const ctx = this.ctx;
    for (const id of ids) {
      const stillUsed = ctx.repos.repositories.some(r => r.changes.some(c => c.status !== 'untracked' && ctx.changelists.listOf(r.root, c.path) === id));
      ctx.changelists.removeIfEmpty(id, !stillUsed);
    }
  }

  /** "Fixup Commit": folds the checked files of the fixup's repository into its commit. */
  private async fixupCommit(m: { files: FileRef[]; noVerify?: boolean }): Promise<void> {
    const ctx = this.ctx;
    const fixup = this.fixup;
    if (!fixup) return;
    const { repo, commit } = fixup;
    const changes = this.resolve(m.files).get(repo) ?? [];
    if (!changes.length) return;
    if (conflictCount(repo)) {
      ctx.showConflicts(repo);
      void vscode.window.showErrorMessage('Cannot commit: resolve the conflicts first');
      return;
    }
    const affectedLists = new Set(changes.filter(c => c.status !== 'untracked').map(c => ctx.changelists.listOf(repo.root, c.path)));
    const excludedHunks = new Map(changes.map(c => [c.path, this.partial.excludedFor(repo, c.path)] as const).filter(([, x]) => x.length));
    if (await fixupCommit(ctx, repo, commit, changes, { excludedHunks, noVerify: m.noVerify })) {
      this.fixup = undefined;
      ctx.changelists.forget(repo.root, changes.map(c => c.path));
      this.removeEmptyLists(affectedLists);
    }
    this.sendState();
  }

  private async action(id: string, refs: FileRef[], changelistId?: string, repoRoot?: string): Promise<void> {
    const ctx = this.ctx;
    const byRepo = this.resolve(refs);
    const cl = ctx.changelists;
    const first = [...byRepo][0];
    switch (id) {
      case 'rollback':
        await files.rollback(ctx, byRepo);
        break;
      case 'addToVcs':
        for (const [repo, changes] of byRepo) await files.addToVcs(ctx, repo, changes.map(c => c.path));
        break;
      case 'ignore':
      case 'exclude':
        for (const [repo, changes] of byRepo) {
          const untracked = changes.filter(c => c.status === 'untracked').map(c => c.path);
          // a file Git knows is taken out of the repository as well: it stays on disk
          const tracked = changes.filter(c => c.status !== 'untracked' && c.status !== 'conflict' && c.status !== 'deleted').map(c => c.path);
          if (untracked.length) await files.addToGitignore(ctx, repo, untracked, id === 'exclude');
          await files.untrackAndIgnore(ctx, repo, tracked, undefined, id === 'exclude');
        }
        break;
      case 'delete':
        await files.deleteFiles(ctx, [...byRepo].map(([repo, changes]): [Repository, string[]] => [repo, changes.map(c => c.path)]));
        break;
      case 'createPatch':
        if (first) await files.createPatchFromChanges(ctx, first[0], first[1]);
        break;
      case 'history':
        if (first) files.showHistory(ctx, { repo: first[0], path: first[1][0].path });
        break;
      case 'shelve': {
        const count = [...byRepo.values()].reduce((n, changes) => n + changes.length, 0);
        if (!count) return;
        // one question for all files, also when they are of several repositories
        const name = cl.lists.find(l => l.id === changelistId)?.name ?? cl.active.name;
        const v = await vscode.window.showInputBox({ title: 'Shelve Changes', prompt: `Name of the shelved changes (${plural(count, 'file')})`, value: name });
        if (v === undefined) return;
        for (const [repo, changes] of byRepo) await this.shelf.shelve(repo, changes, v || name);
        break;
      }
      case 'stash':
        await stashFiles(ctx, byRepo);
        break;
      case 'newChangelist': {
        const res = await newChangelistInput(cl.lists.map(l => l.name));
        if (!res) return;
        const list = cl.create(res.name, undefined, res.active);
        if (refs.length) cl.move(refs, list.id);
        break;
      }
      case 'editChangelist': {
        const list = cl.lists.find(l => l.id === changelistId);
        if (!list) return;
        const name = await vscode.window.showInputBox({
          title: 'Edit Changelist', prompt: 'Name', value: list.name,
          validateInput: v => (!v.trim() ? 'Cannot create new changelist with empty name' : cl.lists.some(l => l !== list && l.name === v.trim()) ? `A changelist named '${v.trim()}' already exists` : undefined),
        });
        if (!name) return;
        const comment = await vscode.window.showInputBox({ title: 'Edit Changelist', prompt: 'Comment (optional)', value: list.comment ?? '' });
        // Escape cancels the edit: neither the name nor the comment is changed
        if (comment === undefined) return;
        cl.edit(list.id, name.trim(), comment.trim() || undefined);
        break;
      }
      case 'setActiveChangelist':
        if (changelistId) cl.setActive(changelistId);
        break;
      case 'deleteChangelist': {
        const list = cl.lists.find(l => l.id === changelistId);
        if (!list || cl.lists.length <= 1) return;
        const hasChanges = ctx.repos.repositories.some(r => r.changes.some(c => c.status !== 'untracked' && cl.listOf(r.root, c.path) === list.id));
        if (hasChanges) {
          const ok = await vscode.window.showWarningMessage('Delete Changelist',
            { modal: true, detail: `Delete changelist '${list.name}'?\n${list.active
              ? (cl.lists.length === 2 ? `All changes will be moved to '${cl.lists.find(l => l !== list)!.name}', which becomes the active changelist.` : 'All changes will be moved to the changelist you select next, which becomes the active one.')
              : 'All changes will be moved to the active changelist.'}` }, 'Delete');
          if (!ok) return;
        }
        if (list.active) {
          const others = cl.lists.filter(l => l !== list);
          const target = others.length === 1 ? { id: others[0].id } : await vscode.window.showQuickPick(others.map(l => ({ label: l.name, id: l.id })), {
            title: 'Delete Active Changelist', placeHolder: hasChanges ? 'Select the changelist to move the changes to' : 'Select the changelist to make active',
          });
          if (!target) return;
          cl.setActive(target.id);
        }
        cl.remove(list.id);
        break;
      }
      case 'moveToChangelist': {
        if (!refs.length) return;
        type Item = vscode.QuickPickItem & { id?: string };
        const items: Item[] = [...cl.lists.map(l => ({ label: l.name, description: l.active ? 'active' : undefined, id: l.id })), { label: '$(plus) New Changelist…' }];
        const sel = await vscode.window.showQuickPick(items, { title: 'Move to Another Changelist', placeHolder: 'Select changelist' });
        if (!sel) return;
        if (sel.id) cl.move(refs, sel.id);
        else await this.action('newChangelist', refs);
        break;
      }
      case 'resolve': {
        const repo = (repoRoot && ctx.repos.byRoot(repoRoot)) || first?.[0] || ctx.repos.repositories.find(r => conflictCount(r));
        if (repo) ctx.showConflicts(repo);
        break;
      }
      case 'acceptYours':
      case 'acceptTheirs':
        for (const [repo, changes] of byRepo) {
          const rebase = repo.head.operation === 'rebase';
          const side = (id === 'acceptYours') !== rebase ? 'ours' : 'theirs';
          await repo.acceptConflict(changes.filter(c => c.status === 'conflict').map(c => c.path), side);
          await repo.refresh();
        }
        break;
      case 'continue': {
        const repo = ctx.repos.byRoot(repoRoot ?? '');
        if (repo) await continueOperation(ctx, repo);
        break;
      }
      case 'abort': {
        const repo = ctx.repos.byRoot(repoRoot ?? '');
        if (repo) await abortOperation(ctx, repo);
        break;
      }
      case 'copyPath':
        if (first) await vscode.env.clipboard.writeText(first[1].map(c => first[0].abs(c.path)).join('\n'));
        break;
      case 'reveal':
        if (first) await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(first[0].abs(first[1][0].path)));
        break;
    }
    this.post();
  }
}

/** The name of a new changelist; IDEA's "Set active" checkbox is a toggle button in the input box, as "Checkout branch" of New Branch is. */
function newChangelistInput(existing: string[]): Promise<{ name: string; active: boolean } | undefined> {
  return new Promise(resolve => {
    const input = vscode.window.createInputBox();
    let active = false;
    const refresh = () => {
      input.buttons = [{ iconPath: new vscode.ThemeIcon(active ? 'pass-filled' : 'circle-large-outline'), tooltip: `Set active: ${active ? 'on' : 'off'} (click to toggle)` }];
      input.prompt = `Name of the changelist. Press Enter to create it${active ? ' and make it the active changelist' : ''}`;
    };
    input.title = 'New Changelist';
    input.value = uniqueName(existing);
    refresh();
    const problem = () => {
      const v = input.value.trim();
      return !v ? 'Cannot create new changelist with empty name' : existing.includes(v) ? 'A changelist with that name already exists' : undefined;
    };
    let result: { name: string; active: boolean } | undefined;
    input.onDidChangeValue(() => { input.validationMessage = problem(); });
    input.onDidTriggerButton(() => { active = !active; refresh(); });
    input.onDidAccept(() => {
      input.validationMessage = problem();
      if (input.validationMessage) return;
      result = { name: input.value.trim(), active };
      input.hide();
    });
    input.onDidHide(() => { input.dispose(); resolve(result); });
    input.show();
  });
}

function uniqueName(existing: string[]): string {
  let name = 'New changelist';
  for (let i = 1; existing.includes(name); i++) name = `New changelist (${i})`;
  return name;
}

export { path };
