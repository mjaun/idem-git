import * as vscode from 'vscode';
import * as fs from 'node:fs';
import { Ctx } from '../ctx';
import { showError } from '../run';
import { Repository } from '../git/repository';
import { GitError } from '../git/exec';
import { Change, Commit, LogFilter, RecentAuthor, Ref } from '../common/types';
import {
  LogActionId, LogActionMessage, LogCommit, LogConfig, LogLoadPart, LogPickMessage, LogRepoInfo, LogTab, LogToHost,
  LogToWebview, RECENT_USERS,
} from '../common/protocol';
import { debounce, mergeLogs, cfg, status } from '../util';
import { setupWebview } from './iconTheme';
import { openChangeDiff, revTabUri, revUri } from '../content';
import * as br from '../actions/branches';
import { runSetupAction, setupState } from '../actions/setup';
import * as hist from '../actions/history';
import * as files from '../actions/files';
import { fetch } from '../actions/remote';
import { showPathsDialog } from './dialogs/paths';
import { showRemotesDialog } from './dialogs/remotes';

const FAV_KEY = 'idemGit.favoriteBranches';

function logConfig(): LogConfig {
  return { pageSize: cfg('log.pageSize', 2000), pullAsks: cfg('updateMethod', 'ask') === 'ask' };
}

const TABS_KEY = 'idemGit.logTabs';

export class LogViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'idemGit.log';
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private queue: LogToWebview[] = [];
  /** The load each tab waits for, by tab id. */
  private loads = new Map<string, AbortController>();
  private tabs: LogTab[] = [];
  private readonly users = new Map<string, { name?: string; email?: string }>();
  private readonly recentUsers = new Map<string, { head?: string; users: RecentAuthor[] }>();
  /** The current repository as the page knows it. */
  private activeRoot: string | undefined;

  constructor(private readonly ctx: Ctx) {
    const saved = ctx.context.workspaceState.get<LogTab[]>(TABS_KEY, []);
    if (Array.isArray(saved)) {
      this.tabs = saved.filter(t => t && typeof t.id === 'string' && typeof t.repo === 'string' && !!t.filter);
    }

    // comparisons that were saved when a tab showed one direction, with the other one to swap to
    for (const t of this.tabs as (LogTab & { swap?: unknown })[]) {
      const [base, ref] = (t.filter.range ?? '').split('..');
      if (t.kind === 'compare' && t.swap && base && ref && !ref.startsWith('.')) {
        delete t.swap;
        Object.assign(t, comparison(ref, base));
      }
    }

    const changed = debounce(() => this.sendRepos(), 100);
    ctx.repos.onDidChange(e => {
      if (e.change.refs || e.listChanged || e.change.status) {
        changed();
      }
    });

    // the current repository follows the active editor, or is the one selected in the status bar
    ctx.repos.onDidChange(() => this.sendActive());
    ctx.context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => this.sendActive()));

    ctx.context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('idemGit.log.pageSize') || e.affectsConfiguration('idemGit.updateMethod')) {
        this.postMessage({ type: 'config', config: logConfig() });
      }
    }));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    const setup = setupWebview(view.webview, this.ctx.context.extensionUri, 'log', 'Git Log');
    view.webview.onDidReceiveMessage((m: LogToHost) => void this.onMessage(m).catch(e => showError(this.ctx, 'Operation failed', e)));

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

  private postMessage(m: LogToWebview): void {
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

    // read again only when the current branch has moved: this runs on every refresh
    let recent = this.recentUsers.get(repo.root);
    if (!recent || recent.head !== repo.head.hash) {
      // one more than the menu shows: the user is "me" there
      recent = { head: repo.head.hash, users: await repo.recentAuthors(RECENT_USERS + 1) };
      this.recentUsers.set(repo.root, recent);
    }

    return {
      root: repo.root, name: repo.name, color: this.ctx.repos.colorOf(repo),
      head: repo.head, refs: repo.refs, remotes: repo.remotes,
      userName: user.name, userEmail: user.email, recentUsers: recent.users, favorites: this.favorites(repo),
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
  private async loadPart(p: LogLoadPart, signal: AbortSignal, more: boolean): Promise<LoadedPart> {
    const repo = this.ctx.repos.byRoot(p.repo);
    if (!repo) {
      return { commits: [], hasMore: false };
    }

    const filter: LogFilter = { ...p.filter };
    const [page, sides] = await Promise.all([
      repo.logPage(filter, p.skip, p.count, { signal }, more),
      p.sides && filter.range ? repo.sidesOf(filter.range, { signal }) : undefined,
    ]);
    const hasMore = page.hasMore;
    let commits = page.commits;

    // a text filter that looks like a hash also matches commits by hash
    if (p.skip === 0 && filter.text && /^[0-9a-fA-F]{7,40}$/.test(filter.text.trim())) {
      const h = await repo.resolve(filter.text.trim());
      if (h && !commits.some(c => c.hash === h)) {
        const [c] = await repo.log({ range: h }, 0, 1);
        // a comparison has the commits of its two branches only
        if (c && (!sides || sides.has(c.hash))) {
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
        ...(sides ? { side: sides.get(c.hash) ?? 0 } : {}),
      })),
      hasMore,
      searched: page.searched,
    };
  }

  /**
   * Makes the parts of a page reach a commit the log navigates to: its repository's part up to the commit,
   * the others up to its time, so that the merged list gets there as well. One request then, instead of
   * a page after the other, each of which has git walk the history again. False when the log lacks the commit.
   * Not so for a text filter that looks into the changed lines: the row of the commit is known only when the
   * changes of the commits above it are searched, so the page is told whether the log has the commit and
   * asks for page after page of the search until it is there.
   */
  private async extendTo(parts: LogLoadPart[], root: string, hash: string, signal: AbortSignal): Promise<boolean> {
    const target = parts.find(p => p.repo === root);
    const repo = this.ctx.repos.byRoot(root);
    if (!target || !repo) {
      return false;
    }

    if (target.filter.text && target.filter.inChanges) {
      return repo.logSearchHas(target.filter, hash, { signal });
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

  openTab(repo: Repository, title: string, filter: LogFilter, kind: 'history' | 'compare', sides?: LogTab['sides']): void {
    // A history is the tab of its files (and of the commit it goes up to), whatever they are called: two
    // files of the same name have a tab each. A comparison is the tab of its two branches, whichever is first.
    const subject = (f: LogFilter) => JSON.stringify([f.paths ?? [], f.range ?? '']);
    const existing = this.tabs.find(t => t.repo === repo.root && t.kind === kind && (kind === 'history'
      ? subject(t.filter) === subject(filter)
      : t.title === title || (!!sides && !!t.sides && sides.every(s => t.sides!.includes(s)))));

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
    Object.assign(tab, { title, filter, sides, tooltip });

    this.saveTabs();
    void this.show();
    this.postMessage({ type: 'openTab', tab });
  }

  /** Tells the page which repository is the current one, when that is another one than it knows. */
  private sendActive(): void {
    const root = this.ctx.repos.active?.root;
    // a page that is not up yet learns it with its first message
    if (!this.ready || root === this.activeRoot) {
      return;
    }

    this.activeRoot = root;
    this.postMessage({ type: 'activeRepo', root });
  }

  /** The extra tabs (file histories, comparisons, further logs) come back after a reload of the window. */
  private saveTabs(): void {
    void this.ctx.context.workspaceState.update(TABS_KEY, this.tabs.length ? this.tabs : undefined);
  }

  /** A tab with the commits of `ref` that `base` lacks, and below them those of `base` that `ref` lacks. */
  openComparison(repo: Repository, ref: string, base: string): void {
    const { title, filter, sides } = comparison(ref, base);
    this.openTab(repo, title, filter, 'compare', sides);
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

    const again = { type: 'reveal' as const, tab: m.tab, repo: repo.root, hash: m.hash, label: m.label };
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

  private async onMessage(m: LogToHost): Promise<void> {
    const ctx = this.ctx;
    const repo = 'repo' in m && m.repo ? ctx.repos.byRoot(m.repo) : undefined;

    switch (m.type) {
      case 'ready':
        await this.sendInit();
        break;
      case 'setup':
        await runSetupAction(ctx, m.id);
        break;
      case 'load':
        await this.load(m);
        break;
      case 'details':
        if (repo) {
          await this.sendDetails(repo, m.hashes);
        }
        break;
      case 'contained':
        // asked for again after the refs changed
        if (repo) {
          this.sendContained(repo, m.hash);
        }
        break;
      case 'rangeChanges':
        // combined changes for a multi-commit selection or a compare tab
        if (repo) {
          this.postMessage({ type: 'rangeChanges', key: m.key, changes: await repo.diffNameStatus(m.from, m.to) });
        }
        break;
      case 'localFiles':
        await this.sendLocalFiles(repo, m);
        break;
      case 'closeTab':
        this.tabs = this.tabs.filter(t => t.id !== m.id);
        this.saveTabs();
        break;
      case 'diff':
        if (repo) {
          const inPreview = m.preview !== false;
          await openChangeDiff(repo, m.change, m.from, m.to, { preview: inPreview, preserveFocus: inPreview });
        }
        break;
      case 'revealFailed':
        if (repo) {
          await this.revealFailed(repo, m);
        }
        break;
      case 'favorite':
        if (repo) {
          await this.setFavorites(repo, m.names, m.on);
        }
        break;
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

  /** The page is up: it gets the repositories, the tabs and the settings, and then what was posted before it was. */
  private async sendInit(): Promise<void> {
    const ctx = this.ctx;
    this.ready = true;
    const repos = await Promise.all(ctx.repos.repositories.map(r => this.repoInfo(r)));

    this.activeRoot = ctx.repos.active?.root;
    const init: LogToWebview = {
      type: 'init', repos, setup: setupState(ctx), tabs: this.tabs, active: this.activeRoot,
      config: logConfig(),
    };
    void this.view?.webview.postMessage(init);

    for (const q of this.queue.splice(0)) {
      void this.view?.webview.postMessage(q);
    }
  }

  /**
   * Loads a page of commits of a tab, of all its repositories in one list, and posts it. A failure is
   * posted as well, for the place of the list. A tab that asks again (the next letter of a text filter) no
   * longer waits for what it asked before: git stops walking the history for it.
   */
  private async load(m: Extract<LogToHost, { type: 'load' }>): Promise<void> {
    this.loads.get(m.tab)?.abort();
    const loading = new AbortController();
    this.loads.set(m.tab, loading);

    try {
      // A branch or revision of the filter may exist in some of the repositories only: the others have
      // no commits to show. When no repository knows it, the error is reported.
      const missing = m.reveal
        ? !(await this.extendTo(m.parts, m.reveal.repo, m.reveal.hash, loading.signal))
        : undefined;

      const results = await Promise.all(m.parts.map(p => this.loadPart(p, loading.signal, !!m.append).catch((e: unknown) => {
        if (/bad revision|unknown revision/.test(e instanceof GitError ? e.stderr : '')) {
          return e as GitError;
        }
        throw e;
      })));

      const logs = results.filter((r): r is LoadedPart => !(r instanceof GitError));
      if (!logs.length && results.length) {
        throw results[0];
      }

      const { commits, hasMore } = mergeLogs(logs);
      const searches = logs.flatMap(l => l.searched ?? []);
      const searched = hasMore && searches.length
        ? { done: searches.reduce((n, s) => n + s.done, 0), total: searches.reduce((n, s) => n + s.total, 0) }
        : undefined;
      this.postMessage({
        type: 'commits',
        tab: m.tab,
        req: m.req,
        append: !!m.append,
        commits,
        hasMore,
        revealMissing: missing,
        searched,
      });
    } catch (e) {
      if (loading.signal.aborted) {
        return;
      }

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
    } finally {
      if (this.loads.get(m.tab) === loading) {
        this.loads.delete(m.tab);
      }
    }
  }

  /** Posts the details of the selected commits, one by one, each followed by the branches that contain it. */
  private async sendDetails(repo: Repository, hashes: string[]): Promise<void> {
    for (const hash of hashes.slice(0, 50)) {
      const d = await repo.commitDetails(hash);
      this.postMessage({ type: 'details', repo: repo.root, details: d });
      this.sendContained(repo, hash);
    }
  }

  /** Which of the files exist in the working tree: the files' context menu depends on it. */
  private async sendLocalFiles(repo: Repository | undefined, m: { req: number; paths: string[] }): Promise<void> {
    const paths: string[] = repo ? m.paths : [];
    const found = await Promise.all(paths.map(p => fs.promises.access(repo!.abs(p)).then(() => true, () => false)));
    this.postMessage({ type: 'localFiles', req: m.req, existing: paths.filter((_, i) => found[i]) });
  }

  /** Makes a branch a favourite of its repository, or no favourite any more. */
  /** Marks the branches as favorites (`on`) or unmarks them. */
  private async setFavorites(repo: Repository, names: string[], on: boolean): Promise<void> {
    const ctx = this.ctx;
    const all = ctx.context.workspaceState.get<Record<string, string[]>>(FAV_KEY, {});
    const cur = new Set(this.favorites(repo));

    for (const name of names) {
      if (on) {
        cur.add(name);
      } else {
        cur.delete(name);
      }
    }

    all[repo.root] = [...cur];
    await ctx.context.workspaceState.update(FAV_KEY, all);
    await this.sendRepos();
  }

  /** Filter popups that need host UI (user list, path picker). */
  private async pickFilter(repo: Repository, m: LogPickMessage): Promise<void> {
    // the repositories the log shows; `repo` is the first of them
    const shown = (m.repos ?? []).map(r => this.ctx.repos.byRoot(r)).filter((r): r is Repository => !!r);
    if (!shown.length) {
      shown.push(repo);
    }

    if (m.key === 'users') {
      const authors = [...new Set((await Promise.all(shown.map(r => r.authors()))).flat())];
      const current = m.current ?? [];

      // "me" of the User menu is a user like the others here: it stays ticked when it is part of the filter
      const items: vscode.QuickPickItem[] = [
        { label: 'me', description: 'the user of this repository' },
        ...authors.map(a => ({ label: a })),
      ];
      const sel = await pickMany('Select User', 'User name', items, current);

      if (sel) {
        this.postMessage({ type: 'filterValue', tab: m.tab, key: m.key, value: sel.map(s => s.label) });
      }
    } else if (m.key === 'paths') {
      // a tree of our own in an editor tab: the host's open dialog cannot expand folders on remote and web hosts
      showPathsDialog(this.ctx, shown, m.current ?? [], paths => {
        this.postMessage({ type: 'filterValue', tab: m.tab, key: m.key, value: paths });
        void this.show();
      });
    } else if (m.key === 'branches') {
      const current = m.current ?? [];
      const refs = shown.flatMap(r => r.refs);
      const names = (type: Ref['type']) => [...new Set(refs.filter(r => r.type === type).map(r => r.name))];
      const group = (label: string, list: string[]): vscode.QuickPickItem[] => (list.length
        ? [{ label, kind: vscode.QuickPickItemKind.Separator }, ...list.map(name => ({ label: name }))]
        : []);

      const head: vscode.QuickPickItem = { label: 'HEAD', description: 'the current branch' };
      const listed = [...group('Local', names('local')), ...group('Remote', names('remote')), ...group('Tags', names('tag'))];
      // what the filter has besides: hashes, ranges. Listed, so that it stays ticked, and first, so that it is seen
      const known = new Set(['HEAD', ...listed.map(i => i.label)]);
      const items = [head, ...group('Other', current.filter(c => !known.has(c))), ...listed];

      // a hash or a range (a..b) is not in the list: it is typed, several of them separated by commas
      const sel = await pickMany('Select Branch', 'Branch, tag, hash or range (a..b)', items, current, true);
      if (sel) {
        this.postMessage({ type: 'filterValue', tab: m.tab, key: m.key, value: [...new Set(sel.map(i => i.label))] });
      }
    } else if (m.key === 'goto') {
      const v = await vscode.window.showInputBox({ title: 'Go to Hash/Branch/Tag', prompt: 'Hash, branch or tag name' });
      if (!v?.trim()) {
        return;
      }

      // A log looks in the repositories that its filters leave out too, after the ones it shows: going there
      // then offers to reset the filters. A history or a comparison has its repository only.
      const tab = this.tabs.find(t => t.id === m.tab);
      const others = !tab || tab.kind === 'log' ? this.ctx.repos.repositories.filter(r => !shown.includes(r)) : [];

      for (const r of [...shown, ...others]) {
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

  /**
   * An entry of a context menu, a toolbar button or a key of the page. Most actions are in the tables
   * below the class, by what they act on; the ones here need the view itself.
   */
  private async action(repo: Repository, m: LogActionMessage): Promise<void> {
    const commits = m.commits ?? [];
    const a: LogAction = {
      ctx: this.ctx,
      repo,
      m,
      commits,
      c: commits[0],
      ref: m.ref ? repo.findRef(m.ref) : undefined,
      refs: (m.refs ?? []).map(name => repo.findRef(name)).filter((r): r is Ref => !!r),
      changes: m.changes ?? [],
    };

    const handler = Object.hasOwn(logActions, m.id) ? logActions[m.id as keyof typeof logActions] : undefined;
    if (handler) {
      await handler(a);
      return;
    }

    switch (m.id) {
      case 'refresh':
        await repo.refresh();
        await this.sendRepos();
        break;
      case 'openCommit':
        await this.openCommit(a);
        break;
      case 'showInLog':
        if (a.c) {
          this.reveal(repo, a.c.hash);
        }
        break;
    }
  }

  /**
   * Double click or Enter on a commit of a history tab: the diff of the file, or the changed files of a
   * folder history. In the other tabs they do nothing: the changed files are in the details pane.
   */
  private async openCommit({ ctx, repo, c, m }: LogAction): Promise<void> {
    const tab = this.tabs.find(t => t.id === m.tab);
    if (!c || tab?.kind !== 'history') {
      return;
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
  }
}

/**
 * A Quick Pick with a tick per item, the ones of `current` ticked: the ticked items, or nothing when it is
 * dismissed. With `typed`, text that matches no item is taken as further values, separated by commas.
 */
function pickMany(
  title: string,
  placeholder: string,
  items: vscode.QuickPickItem[],
  current: string[],
  typed = false,
): Promise<vscode.QuickPickItem[] | undefined> {
  const qp = vscode.window.createQuickPick();
  qp.title = title;
  qp.placeholder = placeholder;
  qp.canSelectMany = true;
  qp.items = items;
  qp.selectedItems = items.filter(i => i.kind !== vscode.QuickPickItemKind.Separator && current.includes(i.label));

  return new Promise(resolve => {
    qp.onDidAccept(() => {
      const value = qp.value.trim();
      // Text was typed and Enter pressed: the first item it leaves in the list is meant. A list with ticks
      // highlights no item by itself, so the item is looked for here when there is none.
      const match = qp.activeItems[0]
        ?? items.find(i => i.label.toLowerCase() === value.toLowerCase())
        ?? items.find(i => i.kind !== vscode.QuickPickItemKind.Separator && i.label.toLowerCase().includes(value.toLowerCase()));

      if (!value || (match && qp.selectedItems.length)) {
        resolve([...qp.selectedItems]);
      } else if (match) {
        resolve([match]);
      } else {
        const values = typed ? value.split(',').map(s => s.trim()).filter(Boolean) : [];
        resolve([...qp.selectedItems, ...values.map(label => ({ label }))]);
      }
      qp.hide();
    });

    qp.onDidHide(() => {
      resolve(undefined);
      qp.dispose();
    });

    qp.show();
  });
}

/** What an action of the Log acts on, taken from its message. */
interface LogAction {
  ctx: Ctx;
  repo: Repository;
  /** The message itself, for what only single actions use (`name`, `base`, `a`, `b`, `remote`, `files`, `tab`). */
  m: LogActionMessage;
  /** The selected commits. */
  commits: Commit[];
  /** The first of the commits. An action of a branch or of the toolbar has none, although the type does not say so. */
  c: Commit;
  /** The branch or tag of the message, when the repository has it. */
  ref: Ref | undefined;
  /** The branches and tags of the message that the repository has, when it lists several. */
  refs: Ref[];
  /** The selected changed files. */
  changes: Change[];
}

/** Carries an action out. What it returns is awaited, so that a failure reaches the caller. */
type LogActionHandler = (a: LogAction) => unknown;

/** The actions of the commits' context menu. */
const commitActions = {
  copyRevision,
  createPatch: ({ ctx, repo, commits }) => hist.createPatch(ctx, repo, commits),
  cherryPick: ({ ctx, repo, commits }) => hist.cherryPick(ctx, repo, commits),
  checkoutRevision: ({ ctx, repo, c }) => br.checkoutRevision(ctx, repo, c.hash),
  compareVersions: ({ ctx, repo, commits }) => hist.compareVersions(ctx, repo, commits[0], commits[1]),
  compareWithLocal: ({ ctx, repo, c }) => hist.compareWithLocal(ctx, repo, c),

  // the commits that only the commit, or only what is checked out, has: by the names the menu told them by
  compareWithHead: ({ ctx, repo, c, m }) =>
    ctx.compareInLog(repo, m.name ?? c.hash.slice(0, 8), m.base ?? repo.head.branch ?? 'HEAD'),

  // to a commit of the log, or to the branch or tag of the Branches pane, which is named as it is there
  reset: ({ ctx, repo, c, ref }) =>
    (c ? hist.resetTo(ctx, repo, c.hash, c.subject, c.author) : ref ? hist.resetTo(ctx, repo, ref.name) : undefined),
  revert: ({ ctx, repo, commits }) => hist.revertCommits(ctx, repo, commits),
  reword: ({ ctx, repo, c }) => hist.reword(ctx, repo, c),
  fixup: ({ ctx, repo, c }) => hist.startFixup(ctx, repo, c),
  drop: ({ ctx, repo, commits }) => hist.dropCommits(ctx, repo, commits),
  squash: ({ ctx, repo, commits }) => hist.squashCommits(ctx, repo, commits),
  interactiveRebase: ({ ctx, repo, c }) => hist.interactiveRebase(ctx, repo, c),
  pushUpTo,

  // by the name the menu chose for the commit (a branch or tag on it), which Git and the notifications repeat
  mergeCommit: ({ ctx, repo, c, ref }) => br.merge(ctx, repo, ref?.name ?? c.hash),
  rebaseOntoCommit: ({ ctx, repo, c, ref }) => br.rebaseOnto(ctx, repo, ref?.name ?? c.hash),
  rebaseInteractivelyOntoCommit: ({ ctx, repo, c, ref }) => br.rebaseInteractivelyOnto(ctx, repo, ref?.name ?? c.hash),
  newBranch: ({ ctx, repo, c, ref }) => br.newBranch(ctx, repo, c ? c.hash : ref?.name, c ? c.hash.slice(0, 8) : ref?.name),
  newTag: ({ ctx, repo, c, ref }) => br.newTag(ctx, repo, c ? c.hash : ref?.name ?? 'HEAD'),
} satisfies Record<string, LogActionHandler>;

/** The actions of the branches and tags, and of the repository they are in. */
const branchActions = {
  checkout: onRef(({ ctx, repo }, ref) => br.checkout(ctx, repo, ref)),
  compare: onRef(({ ctx, repo }, ref) => br.compareWithCurrent(ctx, repo, ref.name)),
  compareBranches: ({ ctx, repo, m }) => (m.a && m.b ? ctx.compareInLog(repo, m.b, m.a) : undefined),
  showFilesDiff: ({ ctx, repo, m }) => (m.a && m.b ? br.showFilesDiff(ctx, repo, m.a, m.b) : undefined),
  diffWithWorkingTree: onRef(({ ctx, repo }, ref) => br.showDiffWithWorkingTree(ctx, repo, ref.name)),
  compareMergeBaseWithLocal: onRef(({ ctx, repo }, ref) => br.compareMergeBaseWithLocal(ctx, repo, ref.name)),
  merge: onRef(({ ctx, repo }, ref) => br.merge(ctx, repo, ref.name)),
  rebaseOnto: onRef(({ ctx, repo }, ref) => br.rebaseOnto(ctx, repo, ref.name)),
  rebaseInteractivelyOnto: onRef(({ ctx, repo }, ref) => br.rebaseInteractivelyOnto(ctx, repo, ref.name)),
  update: onRefs(({ ctx, repo }, refs) =>
    (refs.length === 1 ? br.updateBranch(ctx, repo, refs[0]) : br.updateBranches(ctx, repo, refs))),
  push: ({ ctx, repo, ref }) => ctx.showPushDialog(repo, { branch: ref?.name }),
  pullRebase: onRef((a, ref) => pullRemoteBranch(a, ref, 'rebase')),
  pullMerge: onRef((a, ref) => pullRemoteBranch(a, ref, 'merge')),
  setAsUpstream: onRef(({ ctx, repo }, ref) => br.setAsUpstream(ctx, repo, ref)),
  unsetUpstream: onRef(({ ctx, repo }, ref) => br.unsetUpstream(ctx, repo, ref)),
  rename: onRef(({ ctx, repo }, ref) => br.renameBranch(ctx, repo, ref)),
  delete: onRefs(({ ctx, repo }, refs) => br.deleteRefs(ctx, repo, refs)),
  pushTag: onRefs(({ ctx, repo, m }, refs) => (m.remote ? br.pushTags(ctx, repo, refs, m.remote) : undefined)),
  fetch: ({ ctx, repo }) => fetch(ctx, repo),
  manageRemotes: ({ ctx, repo }) => showRemotesDialog(ctx, repo),
} satisfies Record<string, LogActionHandler>;

/** The actions of the changed files of a commit. */
const fileActions = {
  openFile,
  openRepositoryVersion,
  compareFileWithLocal,
  compareBeforeWithLocal,
  revertChanges: ({ ctx, repo, c, changes }) => files.revertSelectedChanges(ctx, repo, c, changes),
  cherryPickChanges: ({ ctx, repo, c, changes }) => files.cherryPickSelectedChanges(ctx, repo, c, changes),
  getFromRevision: ({ ctx, repo, c, changes }) => files.getFromRevision(ctx, repo, c.hash, changes),
  getFromBefore,
  fileHistory,
  annotate,
  showInChanges,
} satisfies Record<string, LogActionHandler>;

/** The actions that need the view itself: see `LogViewProvider.action`. */
type ViewActionId = 'refresh' | 'openCommit' | 'showInLog';

/** All the actions that do not need the view, by the `id` of the message: every id has its handler. */
const logActions: Record<Exclude<LogActionId, ViewActionId>, LogActionHandler> = { ...commitActions, ...branchActions, ...fileActions };

/** An action of a branch or tag: it does nothing when the message names none that the repository has. */
function onRef(run: (a: LogAction, ref: Ref) => unknown): LogActionHandler {
  return a => (a.ref ? run(a, a.ref) : undefined);
}

/** An action of the selected branches and tags: of the one the message names, or of the several it lists. */
function onRefs(run: (a: LogAction, refs: Ref[]) => unknown): LogActionHandler {
  return a => {
    const refs = a.refs.length ? a.refs : a.ref ? [a.ref] : [];
    return refs.length ? run(a, refs) : undefined;
  };
}

/** Copies the hashes of the selected commits. */
async function copyRevision({ commits, c }: LogAction): Promise<void> {
  await vscode.env.clipboard.writeText(commits.map(x => x.hash).join(' '));
  status(commits.length === 1 ? `Copied ${c.hash.slice(0, 8)}` : `Copied ${commits.length} commit hashes`);
}

/** Opens the Push dialog for the commits up to the selected one. */
async function pushUpTo({ ctx, repo, c }: LogAction): Promise<void> {
  // a commit the upstream branch has already: pushing "up to" it could only move the remote branch back
  const head = repo.head.branch ? repo.findRef(repo.head.branch) : undefined;
  const upstream = head?.upstream && !head.upstreamGone ? head.upstream : undefined;
  if (upstream && await repo.isAncestor(c.hash, upstream)) {
    void vscode.window.showInformationMessage(`Nothing to push: ${upstream} has commit ${c.hash.slice(0, 8)} already.`);
    return;
  }

  ctx.showPushDialog(repo, { upTo: c.hash });
}

/** Pulls a remote branch (`origin/main`) into what is checked out. */
async function pullRemoteBranch({ ctx, repo }: LogAction, ref: Ref, how: 'rebase' | 'merge'): Promise<void> {
  const i = ref.name.indexOf('/');
  await br.pull(ctx, repo, ref.name.slice(0, i), ref.name.slice(i + 1), how);
}

/** Opens the working tree file of the first selected change. */
async function openFile({ repo, changes }: LogAction): Promise<void> {
  if (changes[0]) {
    await vscode.window.showTextDocument(vscode.Uri.file(repo.abs(changes[0].path)), { preview: false });
  }
}

/** Opens the files as the commit has them; a file it deleted as its parent has it. */
async function openRepositoryVersion({ repo, c, changes }: LogAction): Promise<void> {
  for (const ch of changes) {
    const rev = ch.status === 'deleted' ? c.parents[0] : c.hash;
    if (rev) {
      await vscode.window.showTextDocument(revTabUri(repo, rev, ch.path), { preview: false });
    }
  }
}

/** Compares the files as the commit has them with the working tree. */
async function compareFileWithLocal({ repo, c, changes }: LogAction): Promise<void> {
  for (const ch of changes) {
    await openChangeDiff(repo, { path: ch.path, status: 'modified' }, c.hash, undefined, { preview: false });
  }
}

/** Compares the files as they were before the commit with the working tree. */
async function compareBeforeWithLocal({ repo, c, changes }: LogAction): Promise<void> {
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
}

/** Restores the files as they were before the commit; before the oldest one where several commits changed a file together. */
async function getFromBefore({ ctx, repo, c, changes, m }: LogAction): Promise<void> {
  const from = new Map(m.files?.map(f => [f.change.path, f.from]));
  await files.getFromBefore(ctx, repo, c.hash, changes.map(change => ({ change, from: from.get(change.path) ?? c.parents[0] })));
}

/** Opens a history tab for the first selected file, from the commit backwards. */
function fileHistory({ ctx, repo, c, changes }: LogAction): void {
  if (changes[0]) {
    ctx.openLogTab(
      repo,
      `History: ${changes[0].path.split('/').pop()}`,
      { paths: [changes[0].path], follow: true, range: c?.hash },
      'history',
    );
  }
}

/** Opens the first selected file as the commit has it, with its blame annotations. */
async function annotate({ repo, c, changes }: LogAction): Promise<void> {
  if (changes[0] && c) {
    const doc = await vscode.workspace.openTextDocument(revTabUri(repo, c.hash, changes[0].path));
    await vscode.window.showTextDocument(doc, { preview: false });
    await vscode.commands.executeCommand('idemGit.annotate');
  }
}

/** Shows the files of the details pane in the Changes view. */
async function showInChanges({ ctx, repo, commits, c, m }: LogAction): Promise<void> {
  // the files of the details pane: those of the selected commits
  const shown = m.files ?? [];
  const title = commits.length === 1 ? `Commit ${c.hash.slice(0, 8)}` : `${commits.length} Commits`;
  await ctx.showCommitChanges(
    repo,
    title,
    shown.map(f => ({ change: f.change, from: f.from ?? f.commit.parents[0], to: f.commit.hash })),
  );
}

/** What makes a tab the comparison of two branches: the commits that only one of them has, of either one. */
function comparison(ref: string, base: string): Required<Pick<LogTab, 'title' | 'filter' | 'sides'>> {
  return { title: `${ref} ↔ ${base}`, filter: { range: `${ref}...${base}` }, sides: [ref, base] };
}

/** One repository's share of a page of the log. */
interface LoadedPart {
  commits: LogCommit[];
  hasMore: boolean;
  searched?: { done: number; total: number };
}

/**
 * Why the commits could not be loaded, for the place of the list. A text filter that is no regular
 * expression is the user's to put right, and is told as that rather than in git's words
 * ("command line, '(abc': Unmatched ( or \(").
 */
export function logFailure(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // the search through the messages names the text, the one through the changed lines (-G) does not
  const inChanges = /^(?:fatal: )?invalid regex: (.+)$/m.exec(msg);
  const pattern = e instanceof GitError ? e.args.find(a => a.startsWith('-G'))?.slice(2) : undefined;
  const bad = /^command line, '([\s\S]*)': (.+)$/m.exec(msg) ?? (inChanges && pattern !== undefined ? [msg, pattern, inChanges[1]] : null);
  return bad
    ? `'${bad[1]}' is not a valid regular expression: ${bad[2].trim().replace(/\.$/, '')}. Correct it, or switch Regex off to search for the text as it is.`
    : msg;
}
