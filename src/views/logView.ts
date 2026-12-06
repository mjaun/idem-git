import * as vscode from 'vscode';
import * as fs from 'node:fs';
import { Ctx, cfg, showError, status } from '../ctx';
import { Repository } from '../git/repository';
import { GitError } from '../git/exec';
import { Change, Commit, LogFilter, Ref } from '../git/types';
import { LogCommit, LogLoadPart, LogRepoInfo, LogTab } from '../protocol';
import { debounce, mergeLogs } from '../util';
import { setupWebview } from '../iconTheme';
import { openChangeDiff, revTabUri, revUri } from '../content';
import * as br from '../actions/branches';
import { runSetupAction, setupState } from '../actions/setup';
import * as hist from '../actions/history';
import * as files from '../actions/files';
import { fetch } from '../actions/remote';
import { showPathsDialog, showRemotesDialog } from './dialogs';

const FAV_KEY = 'idemGit.favoriteBranches';
const TABS_KEY = 'idemGit.logTabs';

export class LogViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'idemGit.log';
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private queue: unknown[] = [];
  private tabs: LogTab[] = [];
  private readonly users = new Map<string, { name?: string; email?: string }>();

  constructor(private readonly ctx: Ctx) {
    const saved = ctx.context.workspaceState.get<LogTab[]>(TABS_KEY, []);
    if (Array.isArray(saved)) {
      this.tabs = saved.filter(t => t && typeof t.id === 'string' && typeof t.repo === 'string' && !!t.filter);
    }

    const changed = debounce(() => this.sendRepos(), 100);
    ctx.repos.onDidChange(e => {
      if (e.change.refs || e.listChanged || e.change.status) {
        changed();
      }
    });

    ctx.context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('idemGit.log.pageSize')) {
        this.postMessage({ type: 'config', config: { pageSize: cfg('log.pageSize', 2000) } });
      }
    }));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    const setup = setupWebview(view.webview, this.ctx.context.extensionUri, 'log', 'Git Log');
    view.webview.onDidReceiveMessage(m => void this.onMessage(m).catch(e => showError(this.ctx, 'Operation failed', e)));

    view.onDidChangeVisibility(() => {
      if (view.visible) {
        this.ctx.repos.refreshAll();
      }
    });

    view.onDidDispose(() => {
      setup.dispose();
      this.view = undefined;
      this.ready = false;
    });
  }

  private postMessage(m: unknown): void {
    if (this.view && this.ready) {
      void this.view.webview.postMessage(m);
    } else {
      this.queue.push(m);
    }
  }

  private async show(): Promise<void> {
    await vscode.commands.executeCommand('idemGit.log.focus');
  }

  private favorites(repo: Repository): string[] {
    const all = this.ctx.context.workspaceState.get<Record<string, string[]>>(FAV_KEY, {});
    return all[repo.root] ?? ['main', 'master', 'origin/main', 'origin/master'];
  }

  private async repoInfo(repo: Repository): Promise<LogRepoInfo> {
    let user = this.users.get(repo.root);
    if (!user) {
      user = { name: await repo.config('user.name'), email: await repo.config('user.email') };
      this.users.set(repo.root, user);
    }

    return {
      root: repo.root, name: repo.name, color: this.ctx.repos.colorOf(repo),
      head: repo.head, refs: repo.refs, remotes: repo.remotes,
      userName: user.name, userEmail: user.email, favorites: this.favorites(repo),
      hasChanges: repo.changes.some(c => c.status !== 'untracked'),
    };
  }

  private async sendRepos(): Promise<void> {
    if (!this.view) {
      return;
    }

    const repos = await Promise.all(this.ctx.repos.repositories.map(r => this.repoInfo(r)));
    this.postMessage({ type: 'repos', repos, setup: setupState(this.ctx) });
  }

  /** Tells the page which branches contain a commit, or that this could not be found out. */
  private sendContained(repo: Repository, hash: string): void {
    void repo.branchesContaining(hash).then(
      containedIn => this.postMessage({ type: 'contained', repo: repo.root, hash, containedIn }),
      () => this.postMessage({ type: 'contained', repo: repo.root, hash, failed: true }));
  }

  /** One repository's share of a page of the log. */
  private async loadPart(p: LogLoadPart): Promise<{ commits: LogCommit[]; hasMore: boolean }> {
    const repo = this.ctx.repos.byRoot(p.repo);
    if (!repo) {
      return { commits: [], hasMore: false };
    }

    const filter: LogFilter = { ...p.filter };
    let commits = await repo.log(filter, p.skip, p.count);
    const hasMore = commits.length >= p.count;

    // a text filter that looks like a hash also matches commits by hash
    if (p.skip === 0 && filter.text && /^[0-9a-fA-F]{7,40}$/.test(filter.text.trim())) {
      const h = await repo.resolve(filter.text.trim());
      if (h && !commits.some(c => c.hash === h)) {
        const [c] = await repo.log({ range: h }, 0, 1);
        if (c) {
          commits = [c, ...commits];
        }
      }
    }

    const { inHead, rewritable, pushed } = await repo.headMembership(commits.map(c => c.hash));
    return {
      commits: commits.map(c => ({
        ...c,
        repo: repo.root,
        inHead: inHead.has(c.hash) || undefined,
        rewritable: rewritable.has(c.hash) || undefined,
        pushed: pushed.has(c.hash) || undefined,
      })),
      hasMore,
    };
  }

  /**
   * Makes the parts of a page reach a commit the log navigates to: its repository's part up to the commit,
   * the others up to its time, so that the merged list gets there as well. One request then, instead of
   * a page after the other, each of which has git walk the history again. False when the log lacks the commit.
   */
  private async extendTo(parts: LogLoadPart[], root: string, hash: string): Promise<boolean> {
    const target = parts.find(p => p.repo === root);
    const repo = this.ctx.repos.byRoot(root);
    if (!target || !repo) {
      return false;
    }

    const extend = (p: LogLoadPart, rows: number) => {
      if (rows > p.skip) {
        p.count += rows - p.skip;
      }
    };

    const [index, [commit]] = await Promise.all([
      repo.logIndexOf(target.filter, hash),
      repo.log({ range: hash }, 0, 1).catch(() => []),
    ]);
    if (index < 0) {
      return false;
    }

    extend(target, index + 1);
    await Promise.all(parts.map(async p => {
      const other = p === target ? undefined : this.ctx.repos.byRoot(p.repo);
      // a repository that lacks a branch of the filter has nothing to show
      if (other && commit) {
        extend(p, await other.logCountSince(p.filter, commit.commitDate).catch(() => 0));
      }
    }));

    return true;
  }

  openTab(repo: Repository, title: string, filter: LogFilter, kind: 'history' | 'compare', swap?: LogTab['swap']): void {
    // A history is the tab of its files (and of the commit it goes up to), whatever they are called: two
    // files of the same name have a tab each. A swapped comparison is the tab of its two branches still.
    const subject = (f: LogFilter) => JSON.stringify([f.paths ?? [], f.range ?? '']);
    const existing = this.tabs.find(t => t.repo === repo.root && t.kind === kind && (kind === 'history'
      ? subject(t.filter) === subject(filter)
      : t.title === title || (!!swap && t.swap?.title === title)));

    let tooltip: string | undefined;
    if (kind === 'history' && filter.paths?.length) {
      const paths = filter.paths.join(', ');
      tooltip = `History of ${paths}${filter.range ? ` up to ${filter.range.slice(0, 8)}` : ''}`;

      // another file of the same name has its history open: both tabs tell which file they are about
      const twins = this.tabs.filter(t =>
        t !== existing && t.kind === 'history' && t.repo === repo.root && (t.title === title || t.plainTitle === title));
      if (twins.length) {
        for (const t of twins) {
          if (t.plainTitle || !t.filter.paths?.length) {
            continue;
          }

          t.plainTitle = t.title;
          t.title = `History: ${t.filter.paths.join(', ')}`;
          this.postMessage({ type: 'openTab', tab: t, background: true });
        }

        title = `History: ${paths}`;
      }
    }

    const tab: LogTab = existing ?? {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      title,
      repo: repo.root,
      filter,
      kind,
      closable: true,
    };
    if (!existing) {
      this.tabs.push(tab);
    }
    Object.assign(tab, { title, filter, swap, tooltip });

    this.saveTabs();
    void this.show();
    this.postMessage({ type: 'openTab', tab });
  }

  /** The extra tabs (file histories, comparisons, further logs) come back after a reload of the window. */
  private saveTabs(): void {
    void this.ctx.context.workspaceState.update(TABS_KEY, this.tabs.length ? this.tabs : undefined);
  }

  /** A tab with the commits of `ref` that `base` lacks; Swap Branches turns it into the opposite. */
  openComparison(repo: Repository, ref: string, base: string): void {
    const side = (a: string, b: string) => ({ title: `${a} ↔ ${b}`, filter: { range: `${b}..${a}` } });
    const shown = side(ref, base);
    this.openTab(repo, shown.title, shown.filter, 'compare', side(base, ref));
  }

  reveal(repo: Repository, hash: string): void {
    void this.show();
    this.postMessage({ type: 'reveal', repo: repo.root, hash });
  }

  /**
   * The log could not go to a commit. Its filters are not dropped silently: the message offers to
   * reset them, or to look in a log tab without filters.
   */
  private async revealFailed(repo: Repository, m: { tab?: string; hash: string; label?: string; filtered?: boolean }): Promise<void> {
    const what = m.label ?? `Commit '${m.hash.slice(0, 8)}'`;
    if (!m.filtered) {
      void vscode.window.showWarningMessage(`${what} not found`);
      return;
    }

    const again = { type: 'reveal', tab: m.tab, repo: repo.root, hash: m.hash, label: m.label };
    const choice = await vscode.window.showWarningMessage(
      `${what} doesn't match the filters`,
      'View and Reset Filters',
      'View in New Tab',
    );
    if (choice === 'View and Reset Filters') {
      this.postMessage({ ...again, resetFilters: true });
    } else if (choice === 'View in New Tab') {
      // a log of all the repositories, like the Log tab, without filters
      const n = this.tabs.filter(t => t.kind === 'log').length + 2;
      const tab: LogTab = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        title: `Log (${n})`,
        repo: '',
        filter: {},
        kind: 'log',
        closable: true,
      };
      this.tabs.push(tab);
      this.saveTabs();
      this.postMessage({ type: 'openTab', tab });
      this.postMessage({ ...again, tab: tab.id });
    }
  }

  private async onMessage(m: any): Promise<void> {
    const ctx = this.ctx;
    const repo = m.repo ? ctx.repos.byRoot(m.repo) : undefined;

    switch (m.type) {
      case 'ready': {
        this.ready = true;
        const repos = await Promise.all(ctx.repos.repositories.map(r => this.repoInfo(r)));

        void this.view?.webview.postMessage({
          type: 'init', repos, setup: setupState(ctx), tabs: this.tabs, active: ctx.repos.active?.root,
          config: { pageSize: cfg('log.pageSize', 2000) },
        });

        for (const q of this.queue.splice(0)) {
          void this.view?.webview.postMessage(q);
        }

        break;
      }
      case 'setup':
        await runSetupAction(ctx, m.id);
        break;
      case 'load': {
        try {
          // A branch or revision of the filter may exist in some of the repositories only: the others have
          // no commits to show. When no repository knows it, the error is reported.
          const missing = m.reveal
            ? !(await this.extendTo(m.parts as LogLoadPart[], m.reveal.repo, m.reveal.hash))
            : undefined;

          const results = await Promise.all((m.parts as LogLoadPart[]).map(p => this.loadPart(p).catch((e: unknown) => {
            if (/bad revision|unknown revision/.test(e instanceof GitError ? e.stderr : '')) {
              return e as GitError;
            }
            throw e;
          })));

          const logs = results.filter((r): r is { commits: LogCommit[]; hasMore: boolean } => !(r instanceof GitError));
          if (!logs.length && results.length) {
            throw results[0];
          }

          const { commits, hasMore } = mergeLogs(logs);
          this.postMessage({
            type: 'commits',
            tab: m.tab,
            req: m.req,
            append: !!m.append,
            commits,
            hasMore,
            revealMissing: missing,
          });
        } catch (e) {
          // the page keeps what it shows when more commits could not be loaded
          this.postMessage({
            type: 'commits',
            tab: m.tab,
            req: m.req,
            append: !!m.append,
            commits: [],
            hasMore: !!m.append,
            error: logFailure(e),
          });
        }
        break;
      }
      case 'details': {
        if (!repo) {
          break;
        }

        for (const hash of (m.hashes as string[]).slice(0, 50)) {
          const d = await repo.commitDetails(hash);
          this.postMessage({ type: 'details', repo: repo.root, details: d });
          this.sendContained(repo, hash);
        }

        break;
      }
      case 'contained':
        // asked for again after the refs changed
        if (repo) {
          this.sendContained(repo, m.hash);
        }
        break;
      case 'rangeChanges': {
        // combined changes for a multi-commit selection or a compare tab
        if (!repo) {
          break;
        }

        const changes = await repo.diffNameStatus(m.from, m.to);
        this.postMessage({ type: 'rangeChanges', key: m.key, changes });
        break;
      }
      case 'localFiles': {
        // which of the files exist in the working tree: the files' context menu depends on it
        const paths: string[] = repo ? m.paths : [];
        const found = await Promise.all(paths.map(p => fs.promises.access(repo!.abs(p)).then(() => true, () => false)));
        this.postMessage({ type: 'localFiles', req: m.req, existing: paths.filter((_, i) => found[i]) });
        break;
      }
      case 'closeTab':
        this.tabs = this.tabs.filter(t => t.id !== m.id);
        this.saveTabs();
        break;
      case 'swapTab': {
        const tab = this.tabs.find(t => t.id === m.id);
        if (!tab?.swap) {
          break;
        }

        const { title, filter } = tab;
        Object.assign(tab, tab.swap, { swap: { title, filter } });
        this.saveTabs();
        this.postMessage({ type: 'openTab', tab });
        break;
      }
      case 'diff': {
        if (!repo) {
          break;
        }

        const change: Change = m.change;
        await openChangeDiff(repo, change, m.from, m.to, { preview: m.preview !== false, preserveFocus: m.preview !== false });
        break;
      }
      case 'revealFailed':
        if (repo) {
          await this.revealFailed(repo, m);
        }
        break;
      case 'favorite': {
        if (!repo) {
          break;
        }

        const all = ctx.context.workspaceState.get<Record<string, string[]>>(FAV_KEY, {});
        const cur = new Set(this.favorites(repo));

        if (cur.has(m.name)) {
          cur.delete(m.name);
        } else {
          cur.add(m.name);
        }

        all[repo.root] = [...cur];
        await ctx.context.workspaceState.update(FAV_KEY, all);
        await this.sendRepos();
        break;
      }
      case 'pick':
        if (repo) {
          await this.pickFilter(repo, m);
        }
        break;
      case 'action':
        if (repo) {
          await this.action(repo, m);
        }
        break;
    }
  }

  /** Filter popups that need host UI (user list, path picker). */
  private async pickFilter(repo: Repository, m: any): Promise<void> {
    const reply = (value: unknown, extra: Record<string, unknown> = {}) =>
      this.postMessage({ type: 'filterValue', tab: m.tab, key: m.key, value, ...extra });

    // the repositories the log shows; `repo` is the first of them
    const shown = ((m.repos ?? []) as string[]).map(r => this.ctx.repos.byRoot(r)).filter((r): r is Repository => !!r);
    if (!shown.length) {
      shown.push(repo);
    }

    if (m.key === 'users') {
      const authors = [...new Set((await Promise.all(shown.map(r => r.authors()))).flat())];
      const current: string[] = m.current ?? [];

      const qp = vscode.window.createQuickPick();
      qp.title = 'Select User';
      qp.placeholder = 'User name';
      qp.canSelectMany = true;

      // "me" of the User menu is a user like the others here: it stays ticked when it is part of the filter
      const items: vscode.QuickPickItem[] = [
        { label: 'me', description: 'the user of this repository' },
        ...authors.map(a => ({ label: a })),
      ];
      qp.items = items;
      qp.selectedItems = items.filter(i => current.includes(i.label));

      const sel = await new Promise<readonly vscode.QuickPickItem[] | undefined>(resolve => {
        qp.onDidAccept(() => {
          // a name was typed and Enter pressed without ticking anyone: the user that is highlighted is meant
          resolve(qp.selectedItems.length || !qp.value.trim() ? [...qp.selectedItems] : qp.activeItems.slice(0, 1));
          qp.hide();
        });

        qp.onDidHide(() => {
          resolve(undefined);
          qp.dispose();
        });

        qp.show();
      });

      if (sel) {
        reply(sel.map(s => s.label));
      }
    } else if (m.key === 'paths') {
      // a tree of our own in an editor tab: the host's open dialog cannot expand folders on remote and web hosts
      showPathsDialog(this.ctx, shown, m.current ?? [], paths => {
        reply(paths);
        void this.show();
      });
    } else if (m.key === 'branches') {
      const v = await vscode.window.showInputBox({
        title: 'Select Branch',
        prompt: 'Branch names or ranges (a..b), separated by commas',
        value: (m.current ?? []).join(', '),
      });
      if (v !== undefined) {
        reply(v.split(/[,\n]/).map(s => s.trim()).filter(Boolean));
      }
    } else if (m.key === 'goto') {
      const v = await vscode.window.showInputBox({ title: 'Go to Hash/Branch/Tag', prompt: 'Hash, branch or tag name' });
      if (!v?.trim()) {
        return;
      }

      for (const r of shown) {
        const hash = await r.resolve(v.trim());
        // in the tab that asked: a history or a comparison is searched itself, not left for the Log tab
        if (hash) {
          this.postMessage({ type: 'reveal', tab: m.tab, repo: r.root, hash, label: `Commit or reference '${v.trim()}'` });
          return;
        }
      }

      void vscode.window.showWarningMessage(`Commit or reference '${v.trim()}' not found`);
    }
  }

  private async action(repo: Repository, m: any): Promise<void> {
    const ctx = this.ctx;
    const commits: Commit[] = m.commits ?? [];
    const c = commits[0];
    const ref: Ref | undefined = m.ref ? repo.findRef(m.ref) : undefined;
    const changes: Change[] = m.changes ?? [];

    switch (m.id as string) {
      // ---- commit context menu
      case 'copyRevision':
        await vscode.env.clipboard.writeText(commits.map(x => x.hash).join(' '));
        status(commits.length === 1 ? `Copied ${c.hash.slice(0, 8)}` : `Copied ${commits.length} commit hashes`);
        break;
      case 'createPatch':
        await hist.createPatch(ctx, repo, commits);
        break;
      case 'cherryPick':
        await hist.cherryPick(ctx, repo, commits);
        break;
      case 'checkoutRevision':
        await br.checkoutRevision(ctx, repo, c.hash);
        break;
      case 'compareVersions':
        await hist.compareVersions(ctx, repo, commits[0], commits[1]);
        break;
      case 'compareWithLocal':
        await hist.compareWithLocal(ctx, repo, c);
        break;

      // the commits that only the commit, or only what is checked out, has: by the names the menu told them by
      case 'compareWithHead':
        ctx.compareInLog(repo, m.name ?? c.hash.slice(0, 8), m.base ?? repo.head.branch ?? 'HEAD');
        break;
      case 'reset':
        await hist.resetTo(ctx, repo, c.hash, c.subject, c.author);
        break;
      case 'revert':
        await hist.revertCommits(ctx, repo, commits);
        break;
      case 'reword':
        await hist.reword(ctx, repo, c);
        break;
      case 'fixup':
        await hist.startFixup(ctx, repo, c);
        break;
      case 'drop':
        await hist.dropCommits(ctx, repo, commits);
        break;
      case 'squash':
        await hist.squashCommits(ctx, repo, commits);
        break;
      case 'interactiveRebase':
        await hist.interactiveRebase(ctx, repo, c);
        break;
      case 'pushUpTo': {
        // a commit the upstream branch has already: pushing "up to" it could only move the remote branch back
        const head = repo.head.branch ? repo.findRef(repo.head.branch) : undefined;
        const upstream = head?.upstream && !head.upstreamGone ? head.upstream : undefined;
        if (upstream && await repo.isAncestor(c.hash, upstream)) {
          void vscode.window.showInformationMessage(`Nothing to push: ${upstream} has commit ${c.hash.slice(0, 8)} already.`);
          break;
        }

        ctx.showPushDialog(repo, { upTo: c.hash });
        break;
      }

      // by the name the menu chose for the commit (a branch or tag on it), which Git and the notifications repeat
      case 'mergeCommit':
        await br.merge(ctx, repo, ref?.name ?? c.hash);
        break;
      case 'rebaseOntoCommit':
        await br.rebaseOnto(ctx, repo, ref?.name ?? c.hash);
        break;
      case 'rebaseInteractivelyOntoCommit':
        await br.rebaseInteractivelyOnto(ctx, repo, ref?.name ?? c.hash);
        break;
      case 'newBranch':
        await br.newBranch(ctx, repo, c ? c.hash : ref?.name, c ? c.hash.slice(0, 8) : ref?.name);
        break;
      case 'newTag':
        await br.newTag(ctx, repo, c ? c.hash : ref?.name ?? 'HEAD');
        break;

      // ---- branch actions
      case 'checkout':
        if (ref) {
          await br.checkout(ctx, repo, ref);
        }
        break;
      case 'compare':
        if (ref) {
          br.compareWithCurrent(ctx, repo, ref.name);
        }
        break;
      case 'compareBranches':
        ctx.compareInLog(repo, m.b, m.a);
        break;
      case 'showFilesDiff':
        await br.showFilesDiff(ctx, repo, m.a, m.b);
        break;
      case 'diffWithWorkingTree':
        if (ref) {
          await br.showDiffWithWorkingTree(ctx, repo, ref.name);
        }
        break;
      case 'merge':
        if (ref) {
          await br.merge(ctx, repo, ref.name);
        }
        break;
      case 'rebaseOnto':
        if (ref) {
          await br.rebaseOnto(ctx, repo, ref.name);
        }
        break;
      case 'rebaseInteractivelyOnto':
        if (ref) {
          await br.rebaseInteractivelyOnto(ctx, repo, ref.name);
        }
        break;
      case 'update':
        if (ref) {
          await br.updateBranch(ctx, repo, ref);
        }
        break;
      case 'push':
        ctx.showPushDialog(repo, { branch: ref?.name });
        break;
      case 'pullRebase':
      case 'pullMerge':
        if (ref) {
          const i = ref.name.indexOf('/');
          await br.pull(ctx, repo, ref.name.slice(0, i), ref.name.slice(i + 1), m.id === 'pullRebase' ? 'rebase' : 'merge');
        }
        break;
      case 'setAsUpstream':
        if (ref) {
          await br.setAsUpstream(ctx, repo, ref);
        }
        break;
      case 'unsetUpstream':
        if (ref) {
          await br.unsetUpstream(ctx, repo, ref);
        }
        break;
      case 'rename':
        if (ref) {
          await br.renameBranch(ctx, repo, ref);
        }
        break;
      case 'delete':
        if (ref) {
          await br.deleteBranch(ctx, repo, ref);
        }
        break;
      case 'pushTag':
        if (ref) {
          await br.pushTag(ctx, repo, ref, m.remote);
        }
        break;
      case 'fetch':
        await fetch(ctx, repo);
        break;
      case 'manageRemotes':
        showRemotesDialog(ctx, repo);
        break;
      case 'refresh':
        await repo.refresh();
        await this.sendRepos();
        break;

      // ---- changed files
      case 'openFile':
        if (changes[0]) {
          await vscode.window.showTextDocument(vscode.Uri.file(repo.abs(changes[0].path)), { preview: false });
        }
        break;
      case 'openRepositoryVersion':
        for (const ch of changes) {
          const rev = ch.status === 'deleted' ? c.parents[0] : c.hash;
          if (rev) {
            await vscode.window.showTextDocument(revTabUri(repo, rev, ch.path), { preview: false });
          }
        }
        break;
      case 'compareFileWithLocal':
        for (const ch of changes) {
          await openChangeDiff(repo, { path: ch.path, status: 'modified' }, c.hash, undefined, { preview: false });
        }
        break;
      case 'compareBeforeWithLocal':
        for (const ch of changes) {
          if (c.parents[0]) {
            await openChangeDiff(
              repo,
              { path: ch.path, oldPath: ch.oldPath, status: 'modified' },
              c.parents[0],
              undefined,
              { preview: false },
            );
          }
        }
        break;
      case 'revertChanges':
        await files.revertSelectedChanges(ctx, repo, c, changes);
        break;
      case 'cherryPickChanges':
        await files.cherryPickSelectedChanges(ctx, repo, c, changes);
        break;
      case 'getFromRevision':
        await files.getFromRevision(ctx, repo, c.hash, changes);
        break;
      case 'fileHistory':
        if (changes[0]) {
          ctx.openLogTab(
            repo,
            `History: ${changes[0].path.split('/').pop()}`,
            { paths: [changes[0].path], follow: true, range: c?.hash },
            'history',
          );
        }
        break;
      case 'annotate':
        if (changes[0] && c) {
          const doc = await vscode.workspace.openTextDocument(revTabUri(repo, c.hash, changes[0].path));
          await vscode.window.showTextDocument(doc, { preview: false });
          await vscode.commands.executeCommand('idemGit.annotate');
        }
        break;
      case 'showInChanges': {
        // the files of the details pane: those of the selected commits
        const shown: { change: Change; commit: Commit; from?: string }[] = m.files ?? [];
        const title = commits.length === 1 ? `Commit ${c.hash.slice(0, 8)}` : `${commits.length} Commits`;
        await ctx.showCommitChanges(
          repo,
          title,
          shown.map(f => ({ change: f.change, from: f.from ?? f.commit.parents[0], to: f.commit.hash })),
        );
        break;
      }
      case 'openCommit': {
        // Double click or Enter on a commit of a history tab: the diff of the file, or the changed files of a
        // folder history. In the other tabs they do nothing: the changed files are in the details pane.
        const tab = this.tabs.find(t => t.id === m.tab);
        if (!c || tab?.kind !== 'history') {
          break;
        }

        const change = await repo.historyChange(tab.filter, c.hash);
        if (change) {
          await openChangeDiff(repo, change, c.parents[0], c.hash, { preview: false });
        } else {
          const all = await repo.commitChanges(c.hash, c.parents);
          await ctx.showCommitChanges(
            repo,
            `Commit ${c.hash.slice(0, 8)}`,
            all.map(change => ({ change, from: c.parents[0], to: c.hash })),
          );
        }

        break;
      }
      case 'showInLog':
        if (c) {
          this.reveal(repo, c.hash);
        }
        break;
    }
  }
}

/**
 * Why the commits could not be loaded, for the place of the list. A text filter that is no regular
 * expression is the user's to put right, and is told as that rather than in git's words
 * ("command line, '(abc': Unmatched ( or \(").
 */
export function logFailure(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const bad = /^command line, '([\s\S]*)': (.+)$/m.exec(msg);
  return bad
    ? `'${bad[1]}' is not a valid regular expression: ${bad[2].trim().replace(/\.$/, '')}. Correct it, or switch Regex off to search for the text as it is.`
    : msg;
}
