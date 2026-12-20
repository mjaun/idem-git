// Activates the real extension against the stubbed VS Code API (test/stub/vscode.ts) and a temporary
// Git repository, and lets a test act like the user: run commands, send the messages the webviews send
// when something is clicked, and answer prompts.
/* eslint-disable @typescript-eslint/no-explicit-any */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as stub from './stub/vscode';
import { activate } from '../src/extension';

export { stub };
export const ui = stub.ui;

// Keep the user's and the machine's Git configuration out of the tests.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true',
  GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 'tester@example.com',
  GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 'tester@example.com',
});

const leftovers: string[] = [];
process.on('exit', () => {
  for (const d of leftovers) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

// The timers of the extension that are about to fire (its debounced updates of the views and the menus), so
// that `settle` does not have to wait a fixed time for them: it runs them early once nothing else is going on.
// The timers of the harness itself are not among them: it keeps the original `setTimeout`.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

// up to the 250 ms after which the changed blocks of an editor are read again; the refresh after a change in the
// working tree (400 ms), the blame after an edit (600 ms) and the scan for repositories (1 s) are left alone
const SHORT = 300;
const shortTimers = new Map<NodeJS.Timeout, { run: () => void; due: number }>();

globalThis.setTimeout = Object.assign(function (fn: (...args: any[]) => void, ms?: number, ...args: any[]): NodeJS.Timeout {
  if (typeof fn !== 'function' || (ms ?? 0) > SHORT) {
    return realSetTimeout(fn, ms, ...args);
  }

  const run = () => {
    shortTimers.delete(t);
    fn(...args);
  };

  const t: NodeJS.Timeout = realSetTimeout(run, ms);
  shortTimers.set(t, { run, due: Date.now() + (ms ?? 0) });
  return t;
}, realSetTimeout) as typeof setTimeout;

globalThis.clearTimeout = ((t: any) => {
  shortTimers.delete(t);
  realClearTimeout(t);
}) as typeof clearTimeout;

const sleep = (ms: number) => new Promise<void>(r => realSetTimeout(r, ms));

function childProcesses(): number {
  return ((process as any)._getActiveHandles() as { constructor: { name: string } }[])
    .filter(h => h.constructor.name === 'ChildProcess')
    .length;
}

/** A git process runs or a file is being read or written. */
function working(): boolean {
  return process.getActiveResourcesInfo().some(r => r === 'ProcessWrap' || r.startsWith('FSReq'));
}

/** Runs the pending short timer that is due first now: nothing else would happen until it fires anyway. */
function runNextTimer(): void {
  const [timer, next] = [...shortTimers].reduce((a, b) => (b[1].due < a[1].due ? b : a));
  realClearTimeout(timer);
  next.run();
}

/**
 * Waits until the extension has finished what an action started. Needed because webview message handlers
 * and prompts run detached from the caller. Without an argument it returns as soon as no git process runs,
 * no file is read or written and no timer of up to 300 ms is pending (the debounced updates), for a few
 * turns of the event loop; such a timer is run early instead of waited for once the rest has come to rest.
 * With `quiet` it waits until no git process has been running for that many milliseconds, for what starts
 * later than that or to let real time pass.
 */
export async function settle(quiet?: number): Promise<void> {
  const until = Date.now() + 30000;

  if (quiet === undefined) {
    for (let calm = 0; Date.now() < until;) {
      calm = working() ? 0 : calm + 1;
      if (calm > CALM_TURNS) {
        if (!shortTimers.size) {
          return;
        }
        runNextTimer();
        calm = 0;
      }

      // a turn of the event loop including its timers, so that what a finished process or timer set off has started
      await new Promise<void>(r => setImmediate(r));
      if (calm % 4 === 0) {
        await sleep(1);
      }
    }
  } else {
    for (let calm = 0; Date.now() < until; await sleep(10)) {
      calm = childProcesses() === 0 ? calm + 10 : 0;
      if (calm >= quiet) {
        return;
      }
    }
  }

  throw new Error('The extension did not settle within 30 s');
}

const CALM_TURNS = 8;

/** A webview of the extension, driven from the test. */
export class Page {
  constructor(readonly webview: stub.StubWebview) {}

  /** Sends what the page sends when the user acts in it, and waits for the extension to finish. */
  async send(message: Record<string, unknown>): Promise<void> {
    await this.webview.received.fireAsync(message);
    await settle();
  }

  /** The last message of a type the extension posted to the page. */
  last(type: string): any { return this.webview.last(type); }
  posted(type: string): any[] { return this.webview.posted.filter(m => m?.type === type); }
  clear(): void { this.webview.posted.length = 0; }
}

/** The comparison the Changes view lists (see `Harness.compared`). */
export interface Compared {
  id: string | undefined;
  /** What is compared: what the selector names. Undefined when there is no comparison. */
  title: string | undefined;
  files: string[];
  /** The files that are not in the working tree. */
  missing: string[];
  /** The titles of all comparisons, as the selector lists them. */
  all: string[];
  grouped: boolean;
  node(rel: string): { change: any };
  /** A click on the file (`preview` false: a double click). */
  diff(rel: string, preview?: boolean): Promise<void>;
  jumpToSource(...paths: string[]): Promise<void>;
  restore(...paths: string[]): Promise<void>;
  restoreBefore(...paths: string[]): Promise<void>;
  refresh(): Promise<void>;
  close(): Promise<void>;
}

export interface Fixture {
  /** Skip the remote (`origin` is a bare repository next to the working copy otherwise). */
  noRemote?: boolean;
  /** The window opens with another view container showing: the Commit and the Log view do not exist until `showViews`. */
  closedViews?: boolean;
  /** What the workspace state holds from the window before the reload, given the root of the repository. */
  workspaceState?: (root: string) => Record<string, unknown>;
  /** Called after the standard history exists and before the extension starts. */
  setup?: (h: { root: string; git: (...args: string[]) => string; write: (rel: string, content: string) => void }) => void;
}

let current: Harness | undefined;

/** What the workspace state of the running extension holds under a key. */
export const stored = (key: string): unknown => current?.context.workspaceState.get(key);

/** No setting was written: the settings files of the workspace are not the extension's to change. */
export const settingsWritten = (): string[] => [...stub.state.configTargets.keys()];

export class Harness {
  readonly base: string;
  readonly root: string;
  readonly origin: string;
  context: any;
  commit!: Page;
  /** The Commit view itself, for its badge in the activity bar. */
  commitView!: stub.StubView;
  log!: Page;

  constructor() {
    this.base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'idem-git-it-')));
    this.root = path.join(this.base, 'work');
    this.origin = path.join(this.base, 'origin.git');
  }

  /** Runs git in the working copy (or another directory with `{ cwd }` as the first argument). */
  git = (...args: (string | { cwd: string })[]): string => {
    const cwd = typeof args[0] === 'object' ? (args.shift() as { cwd: string }).cwd : this.root;
    return execFileSync('git', args as string[], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\n$/, '');
  };

  write = (rel: string, content: string): void => {
    const file = path.join(this.root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  read = (rel: string): string => fs.readFileSync(path.join(this.root, rel), 'utf8');
  exists = (rel: string): boolean => fs.existsSync(path.join(this.root, rel));
  abs = (rel: string): string => path.join(this.root, rel);
  uri = (rel: string): stub.Uri => stub.Uri.file(this.abs(rel));
  /** Full hash of a revision. */
  rev = (r = 'HEAD'): string => this.git('rev-parse', r);
  /** Subjects of the commits reachable from a revision, newest first. */
  subjects = (r = 'HEAD', n = 20): string[] => this.git('log', `-${n}`, '--format=%s', r).split('\n').filter(Boolean);
  branch = (): string => this.git('rev-parse', '--abbrev-ref', 'HEAD');
  status = (): string => this.git('status', '--porcelain');

  /**
   * The standard history: main with "initial" (a.txt, b.txt), "add c" (src/c.ts) and "change a";
   * branch `feature` with "feature work" (f.txt) on top of "add c"; tag v1 on "add c";
   * origin with main (tracked) and feature.
   */
  private fixture(f: Fixture): void {
    fs.mkdirSync(this.root, { recursive: true });
    const { git, write } = this;

    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Tester');
    git('config', 'user.email', 'tester@example.com');

    let t = 1700000000;
    const commit = (msg: string) => {
      t += 3600;
      execFileSync('git', ['commit', '-q', '-m', msg], {
        cwd: this.root,
        env: { ...process.env, GIT_AUTHOR_DATE: `${t} +0000`, GIT_COMMITTER_DATE: `${t} +0000` },
      });
    };

    write('a.txt', 'a1\na2\na3\na4\na5\na6\na7\na8\n');
    write('b.txt', 'b1\n');
    git('add', '.');
    commit('initial');

    write('src/c.ts', 'export const c = 1;\n');
    git('add', '.');
    commit('add c');
    git('tag', 'v1');

    git('checkout', '-q', '-b', 'feature');
    write('f.txt', 'feature\n');
    git('add', '.');
    commit('feature work');

    git('checkout', '-q', 'main');
    write('a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\na8\n');
    git('add', '.');
    commit('change a');

    if (!f.noRemote) {
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', this.origin]);
      git('remote', 'add', 'origin', this.origin);
      git('push', '-q', '-u', 'origin', 'main');
      git('push', '-q', 'origin', 'feature');
    }

    f.setup?.({ root: this.root, git: this.git as (...a: string[]) => string, write });
  }

  async start(f: Fixture = {}): Promise<this> {
    current = this;
    stub.reset();
    this.fixture(f);
    stub.control.setFolders([this.root]);
    this.context = stub.createContext(path.resolve(__dirname, '..'), path.join(this.base, 'storage'));

    for (const [k, v] of Object.entries(f.workspaceState?.(this.root) ?? {})) {
      await this.context.workspaceState.update(k, v);
    }

    await activate(this.context);
    if (!f.closedViews) {
      await this.showViews();
    }

    return this;
  }

  /** The user opens the views for the first time in this window: VS Code creates their webviews only then. */
  async showViews(): Promise<void> {
    this.commitView = stub.control.resolveView('idemGit.commit');
    this.commit = new Page(this.commitView.webview);
    this.log = new Page(stub.control.resolveView('idemGit.log').webview);
    await this.commit.send({ type: 'ready' });
    await this.log.send({ type: 'ready' });
  }

  /** Runs a command of the extension like the command palette or a menu would. */
  async run(command: string, ...args: unknown[]): Promise<unknown> {
    assert.ok(stub.state.commands.has(command), `command ${command} is not registered`);
    const result = await stub.commands.executeCommand(command, ...args);
    await settle();
    return result;
  }

  /** Re-reads the repository state after the test changed files behind the extension's back. */
  async refresh(): Promise<void> {
    await this.run('idemGit.refresh');
  }

  /** The changes the Commit view shows, as "status path" lines. */
  changes(): string[] {
    const s = this.commit.last('state');
    return (s?.state?.repos ?? s?.repos ?? []).flatMap((r: any) => r.changes.map((c: any) => `${c.status} ${c.path}`)).sort();
  }

  /** Opens a file in the (stub) editor, as clicking it in the Explorer would. */
  async open(rel: string, line = 0): Promise<stub.StubEditor> {
    const editor = await stub.window.showTextDocument(this.uri(rel), { selection: new stub.Range(line, 0, line, 0) });
    await settle();
    return editor;
  }

  /** The panel (Push, Rebase, Conflicts dialog) opened last, as a page. */
  panel(viewType?: string): Page & { panel: stub.StubPanel } {
    const p = [...stub.state.panels].reverse().find(x => !x.disposed && (!viewType || x.viewType === viewType));
    assert.ok(p, `no open panel${viewType ? ' ' + viewType : ''}`);
    return Object.assign(new Page(p.webview), { panel: p });
  }

  /** Opens the diff of a file against HEAD (Git → Show Diff); the editor is its right-hand side. */
  async openDiff(rel: string, line = 0): Promise<stub.StubEditor> {
    const left = stub.Uri.from({ scheme: 'idem-git', path: '/' + rel, query: JSON.stringify({ repo: this.root, rev: 'HEAD', path: rel }) });
    const editor = await stub.window.showTextDocument(this.uri(rel), { selection: new stub.Range(line, 0, line, 0), diffOriginal: left });
    await settle();
    return editor;
  }

  /** Nodes of a tree view (Stash) of the extension. */
  async tree(id: string, parent?: unknown): Promise<any[]> {
    const provider = stub.state.treeProviders.get(id);
    assert.ok(provider, `no tree ${id}`);
    return (await provider.getChildren(parent)) ?? [];
  }

  private changesPage: Page | undefined;

  /** The page of the Changes view: VS Code creates it when the view is shown for the first time. */
  async changesView(): Promise<Page> {
    if (!this.changesPage) {
      this.changesPage = new Page(stub.control.resolveView('idemGit.changes').webview);
      await this.changesPage.send({ type: 'ready' });
    }

    return this.changesPage;
  }

  /**
   * The comparison the Changes view lists: its title, the paths of its files, and what the page sends when the
   * user acts on them.
   */
  async compared(): Promise<Compared> {
    const page = await this.changesView();
    const m = page.last('state');
    const c = m.comparisons.find((x: any) => x.id === m.active);
    const send = (message: Record<string, unknown>) => page.send({ id: c.id, ...message });

    return {
      id: c?.id,
      title: c?.title,
      files: m.changes.map((x: any) => x.path).sort(),
      missing: m.missing,
      all: m.comparisons.map((x: any) => x.title),
      grouped: m.grouped,
      node: rel => {
        const change = m.changes.find((x: any) => x.path === rel);
        assert.ok(change, `${rel} is not listed`);
        return { change };
      },
      diff: (rel, preview = true) => send({ type: 'diff', path: rel, preview }),
      jumpToSource: (...paths) => send({ type: 'action', action: 'open', paths }),
      restore: (...paths) => send({ type: 'action', action: 'restore', paths }),
      restoreBefore: (...paths) => send({ type: 'action', action: 'restoreBefore', paths }),
      refresh: () => send({ type: 'refresh' }),
      close: () => send({ type: 'close' }),
    };
  }

  /** Diff editors the extension opened: [title, left, right]. */
  diffs(): { title: string; left: stub.Uri; right: stub.Uri }[] {
    return stub.control.executed('vscode.diff').map(a => ({ left: a[0], right: a[1], title: a[2] }));
  }

  async dispose(): Promise<void> {
    await settle();

    for (const d of this.context?.subscriptions ?? []) {
      try {
        d.dispose();
      } catch { /* ignore */ }
    }

    for (const p of stub.state.panels) {
      p.dispose();
    }

    // delayed refreshes may still run git in the folder: remove it when the process ends
    leftovers.push(this.base);
  }
}

/** The manifest of the extension (package.json), for the tests of what it contributes. */
export function packageJson(): any {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
}

/** A file of the repository as the pages of the Commit view name it. */
export const fileRef = (h: Harness, p: string) => ({ repo: h.root, path: p });

/** What the Commit view shows: the state the extension posted to it last. */
export const commitState = (h: Harness): any => h.commit.last('state').state;

/** The message the Commit view sends for the Commit button with the given files checked. */
export const commitMessage = (h: Harness, message: string, paths: string[], extra: Record<string, unknown> = {}) => ({
  type: 'commit',
  message,
  files: paths.map(p => fileRef(h, p)),
  amend: false, push: false, signOff: false, noVerify: false, author: '',
  ...extra,
});

/** The Commit button with the given files checked. */
export const commitFiles = (h: Harness, message: string, paths: string[], extra: Record<string, unknown> = {}) =>
  h.commit.send(commitMessage(h, message, paths, extra));

/** Changes files behind the extension's back (`null` deletes one) and lets it notice. */
export async function editFiles(h: Harness, files: Record<string, string | null>): Promise<void> {
  for (const [p, text] of Object.entries(files)) {
    if (text === null) {
      fs.rmSync(h.abs(p));
    } else {
      h.write(p, text);
    }
  }
  await h.refresh();
}

let req = 0;

/**
 * Sends a `load` of the Log page (for the tab `main` unless the message names another) under a request number
 * of its own and returns the answer of the extension to it.
 */
export async function loadLog(h: Harness, message: Record<string, unknown>): Promise<any> {
  const id = ++req;
  await h.log.send({ type: 'load', tab: 'main', req: id, ...message });
  return h.log.posted('commits').find(m => m.req === id);
}

/** Loads commits like the Log page does for a tab and returns the answer of the extension. */
export function loadPage(
  h: Harness,
  filter: Record<string, unknown> = {},
  o: { skip?: number; count?: number; tab?: string } = {},
): Promise<any> {
  return loadLog(h, {
    tab: o.tab ?? 'main',
    append: !!o.skip,
    parts: [{ repo: h.root, filter, skip: o.skip ?? 0, count: o.count ?? 100 }],
  });
}

/** The commit object the Log page holds for the row with the subject. */
export async function logCommit(h: Harness, subject: string): Promise<any> {
  const c = (await loadPage(h)).commits.find((x: any) => x.subject === subject);
  assert.ok(c, `no commit "${subject}" in the log`);
  return c;
}

/** Starts the extension on a fresh repository, runs the test body and cleans up. */
export async function withHarness(fn: (h: Harness) => Promise<void>, f: Fixture = {}): Promise<void> {
  const h = new Harness();
  try {
    await h.start(f);
    await fn(h);

    assert.deepEqual(ui.answers, [], 'answers that no prompt consumed');
    const broken = ui.log.filter(l => l.severity === 'stub-error').map(l => l.title);
    assert.deepEqual(broken, [], 'prompts that could not be answered');
  } finally {
    await h.dispose();
  }
}
