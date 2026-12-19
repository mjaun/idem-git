// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the arguments of log, fetch, stash and unstash, the recent branches.
//   plugins/git4idea/backend/src/history/GitLogUtil.java
//   plugins/git4idea/backend/src/log/GitLogProvider.kt
//   plugins/git4idea/backend/src/fetch/GitFetchSpec.kt
//   plugins/git4idea/backend/src/stash/GitStashUtils.kt
//   plugins/git4idea/backend/src/repo/GitRecentCheckoutBranches.kt
// Rewritten in TypeScript and modified for Idem Git.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { ExecIo, ExecOptions, ExecResult, git, gitBuffer, GitError } from './exec';
import {
  BlameLine, Change, Commit, CommitDetails, HeadInfo, Hunk, LogFilter, OperationState, RebaseTodoEntry, RecentAuthor, Ref,
  StashEntry,
} from '../common/types';
import { Emitter } from './emitter';
import { LOG_FORMAT, parseBlame, parseLog, parseNameStatus, parseStatus } from './parse';
import { DiffSide, RawHunk, alignWithEditor, includedParts, parseHunks, renumber } from './hunks';

export interface RepositoryChange {
  status: boolean;
  refs: boolean;
}

export interface CommitOptions {
  message: string;
  /** Changes to include. Untracked files are added first. */
  changes: Change[];
  amend?: boolean;
  author?: string;
  signOff?: boolean;
  noVerify?: boolean;
  /**
   * Partial commit: per path what to leave out: the key of a hunk (see Repository.hunks) for the whole hunk,
   * or `<key>#<n>` for its n-th new line (0-based, see splitHunk).
   */
  excludedHunks?: Map<string, string[]>;
}

export interface PushOptions {
  remote: string;
  /** Local branch (or any refspec source). */
  branch: string;
  /** Remote branch name. */
  target: string;
  force?: boolean;
  setUpstream?: boolean;
  tags?: 'all' | 'follow' | undefined;
  noVerify?: boolean;
}

export type ResetMode = 'soft' | 'mixed' | 'hard' | 'keep';

/** A stash made of the local changes for an operation, to be popped after it. */
export interface SavedChanges {
  /** Hash of the stash. */
  hash: string;
  /** The operation, as in "Uncommitted changes before …". */
  what: string;
  /** After a stopped operation: pop the stash (`auto`) or offer to (`offer`). */
  restore: 'auto' | 'offer';
}

/** A page of the log; `searched`: how many of the commits a search through the changed lines has looked into. */
export interface LogPage {
  commits: Commit[];
  hasMore: boolean;
  searched?: { done: number; total: number };
}

/** A search through messages and changed lines: see `changesSearch` of the repository. */
interface ChangesSearch {
  /** The commits of the log without the text filter, in its order. */
  all: string[];
  byMessage: Set<string>;
  /** How far into `all` the changes are searched. */
  next: number;
  /** The commits found up to there, in the order of the log. */
  found: string[];
}

/** Commits whose changes one git process searches, and how many of these run at a time. */
const SEARCH_PIECE = 250;
const SEARCH_PIECES = 4;
/** How long a page of such a search goes on before it gives what it has. */
const SEARCH_SLICE_MS = 800;

/** The arguments that have git look for the text of a filter in the changed lines. */
function pickaxe(filter: LogFilter): string[] {
  // -G takes an extended regular expression: a plain text is escaped
  const text = filter.text ?? '';
  const pattern = filter.regex ? text : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [`-G${pattern}`, ...(filter.matchCase ? [] : ['-i'])];
}

export class Repository {
  /** Working tree root (absolute, native separators). */
  readonly root: string;
  /** Path of the .git directory for this working tree. */
  readonly gitDir: string;
  /** Shared .git directory (differs from gitDir in linked worktrees). */
  readonly commonDir: string;

  head: HeadInfo = { ahead: 0, behind: 0, operation: 'none' };
  changes: Change[] = [];
  refs: Ref[] = [];
  remotes: string[] = [];
  /** The ignored files, and the ignored directories (with a trailing slash) in place of what is inside them. */
  ignored: string[] = [];
  /** Commit of the latest stash, undefined when nothing is stashed. */
  stashTip: string | undefined;
  /** Local changes that were stashed for the operation that is stopped now (see autoStash.ts). */
  savedChanges: SavedChanges | undefined;

  private readonly changeEmitter = new Emitter<RepositoryChange>();
  readonly onDidChange = this.changeEmitter.event;

  private refreshing: Promise<void> | undefined;
  private pending: RepositoryChange | undefined;
  private refsSignature = '';
  private statusSignature = '';
  private ignoredSet: Set<string> | undefined;
  /** Whether the working tree status has been read: before that `changes` is empty whatever the tree holds. */
  get statusLoaded(): boolean { return this.statusSignature !== ''; }

  constructor(root: string, gitDir: string, commonDir: string) {
    this.root = root;
    this.gitDir = gitDir;
    this.commonDir = commonDir;
  }

  static async open(dir: string): Promise<Repository | undefined> {
    try {
      const r = await git(dir, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'], { silent: true });
      const [top, gitDir, common] = r.stdout.split('\n');
      if (!top || !gitDir) {
        return undefined;
      }

      const root = path.normalize(top);
      return new Repository(root, path.normalize(gitDir), path.resolve(dir, common || gitDir));
    } catch {
      return undefined;
    }
  }

  get name(): string {
    return path.basename(this.root);
  }

  run(args: string[], options?: ExecOptions): Promise<ExecResult> {
    return git(this.root, args, options);
  }

  abs(relPath: string): string {
    return path.join(this.root, relPath);
  }

  /** Repo-relative path with forward slashes, or undefined when outside the repository. */
  rel(absPath: string): string | undefined {
    const r = path.relative(this.root, absPath);
    if (r.startsWith('..') || path.isAbsolute(r)) {
      return undefined;
    }
    return r.split(path.sep).join('/');
  }

  /** Whether Git ignores the file or directory (`.gitignore`, the exclude file), or it is part of the `.git` directory. */
  isIgnored(relPath: string): boolean {
    if (relPath === '.git' || relPath.startsWith('.git/')) {
      return true;
    }
    if (!relPath || !this.ignored.length) {
      return false;
    }

    const set = this.ignoredSet ??= new Set(this.ignored);
    if (set.has(relPath)) {
      return true;
    }

    for (let end = relPath.length; end > 0; end = relPath.lastIndexOf('/', end - 1)) {
      if (set.has(relPath.slice(0, end) + '/')) {
        return true;
      }
    }

    return false;
  }

  // ---------------------------------------------------------------- refresh

  /** Refreshes status (and refs when requested); coalesces concurrent requests. */
  refresh(what: Partial<RepositoryChange> = { status: true, refs: true }): Promise<void> {
    const want: RepositoryChange = { status: !!what.status, refs: !!what.refs };
    if (this.refreshing) {
      this.pending = {
        status: want.status || !!this.pending?.status,
        refs: want.refs || !!this.pending?.refs,
      };
      return this.refreshing.then(() => this.drain());
    }

    this.refreshing = this.doRefresh(want).finally(() => { this.refreshing = undefined; });
    return this.refreshing.then(() => this.drain());
  }

  private drain(): Promise<void> {
    if (this.pending && !this.refreshing) {
      const p = this.pending;
      this.pending = undefined;
      return this.refresh(p);
    }

    return this.refreshing ?? Promise.resolve();
  }

  private async doRefresh(want: RepositoryChange): Promise<void> {
    const changed: RepositoryChange = { status: false, refs: false };
    try {
      if (want.status) {
        const [r, ignored] = await Promise.all([
          this.run(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { silent: true }),
          // an ignored directory is listed as such, not file by file
          this.run(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { silent: true })
            .then(x => x.stdout, () => ''),
        ]);

        const parsed = parseStatus(r.stdout);
        const operation = this.detectOperation();
        const rebasing = operation === 'rebase' ? this.rebasedBranch() : undefined;
        const sig = r.stdout + '|' + operation + '|' + (rebasing ?? '') + '|' + ignored;
        if (sig !== this.statusSignature) {
          this.statusSignature = sig;
          this.ignored = ignored.split('\0').filter(Boolean);
          this.ignoredSet = undefined;

          const headChanged = parsed.head.hash !== this.head.hash || parsed.head.branch !== this.head.branch;
          this.head = { ...parsed.head, operation, rebasing };
          this.changes = parsed.changes;
          changed.status = true;
          if (headChanged) {
            want.refs = true;
          }
        }
      }

      if (want.refs) {
        const [refs, remotes] = await Promise.all([this.loadRefs(), this.loadRemotes()]);
        const sig = JSON.stringify([refs, remotes, this.stashTip]);
        if (sig !== this.refsSignature) {
          this.refsSignature = sig;
          this.refs = refs;
          this.remotes = remotes;
          changed.refs = true;
        }
      }
    } catch (e) {
      console.error('idem-git: refresh failed', e);
    }

    if (changed.status || changed.refs) {
      this.changeEmitter.fire(changed);
    }
  }

  /**
   * Names the operation in progress and the very run of it (what it started from): a button of a notification
   * that was shown for one merge is not a button for the next one. Undefined while there is none.
   */
  operationId(): string | undefined {
    const op = this.detectOperation();
    if (op === 'none') {
      return undefined;
    }

    const files = op === 'rebase' ? ['rebase-merge/orig-head', 'rebase-apply/orig-head']
      : op === 'merge' ? ['MERGE_HEAD']
      : op === 'cherry-pick' ? ['CHERRY_PICK_HEAD', 'ORIG_HEAD']
      : ['REVERT_HEAD', 'ORIG_HEAD'];

    let mark = '';
    for (const f of files) {
      try {
        mark += fs.readFileSync(path.join(this.gitDir, f), 'utf8').trim() + ' ';
      } catch { /* not this kind */ }
    }

    return `${op} ${mark.trim()}`;
  }

  /** The operation in progress right now, read from the files of the repository (`head.operation` is as of the last refresh). */
  detectOperation(): OperationState {
    const has = (f: string) => fs.existsSync(path.join(this.gitDir, f));

    if (has('rebase-merge') || has('rebase-apply')) {
      return 'rebase';
    }
    if (has('MERGE_HEAD')) {
      return 'merge';
    }
    if (has('CHERRY_PICK_HEAD')) {
      return 'cherry-pick';
    }
    if (has('REVERT_HEAD')) {
      return 'revert';
    }

    return 'none';
  }

  /** The branch a rebase in progress is rebasing; undefined when it rebases a detached HEAD. */
  private rebasedBranch(): string | undefined {
    for (const dir of ['rebase-merge', 'rebase-apply']) {
      try {
        const name = fs.readFileSync(path.join(this.gitDir, dir, 'head-name'), 'utf8').trim();
        if (name.startsWith('refs/heads/')) {
          return name.slice('refs/heads/'.length);
        }
      } catch { /* not this kind of rebase */ }
    }

    return undefined;
  }

  private async loadRemotes(): Promise<string[]> {
    const r = await this.run(['remote'], { silent: true });
    return r.stdout.split('\n').filter(Boolean);
  }

  private async loadRefs(): Promise<Ref[]> {
    const fmt = ['%(refname)', '%(objectname)', '%(*objectname)', '%(upstream:short)', '%(upstream:track)', '%(HEAD)'].join('%1f');
    const r = await this.run(
      ['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash'],
      { silent: true },
    );

    const refs: Ref[] = [];
    this.stashTip = undefined;
    for (const line of r.stdout.split('\n')) {
      if (!line) {
        continue;
      }

      const [full, obj, peeled, upstream, track, headMark] = line.split('\x1f');
      if (full === 'refs/stash') {
        this.stashTip = obj;
        continue;
      }

      if (full.startsWith('refs/heads/')) {
        const ref: Ref = { name: full.slice(11), fullName: full, type: 'local', hash: obj };
        if (upstream) {
          ref.upstream = upstream;
          if (track === '[gone]') {
            ref.upstreamGone = true;
          }

          const a = /ahead (\d+)/.exec(track);
          const b = /behind (\d+)/.exec(track);
          ref.ahead = a ? Number(a[1]) : 0;
          ref.behind = b ? Number(b[1]) : 0;
        }

        if (headMark === '*') {
          ref.current = true;
        }

        refs.push(ref);
      } else if (full.startsWith('refs/remotes/')) {
        const name = full.slice(13);
        if (name.endsWith('/HEAD')) {
          continue;
        }

        refs.push({ name, fullName: full, type: 'remote', hash: obj, remote: name.slice(0, name.indexOf('/')) });
      } else if (full.startsWith('refs/tags/')) {
        refs.push({ name: full.slice(10), fullName: full, type: 'tag', hash: peeled || obj });
      }
    }

    return refs;
  }

  get localBranches(): Ref[] { return this.refs.filter(r => r.type === 'local'); }
  get remoteBranches(): Ref[] { return this.refs.filter(r => r.type === 'remote'); }
  get tags(): Ref[] { return this.refs.filter(r => r.type === 'tag'); }
  get currentBranch(): Ref | undefined { return this.refs.find(r => r.type === 'local' && r.name === this.head.branch); }

  findRef(name: string): Ref | undefined {
    return this.refs.find(r => r.name === name) ?? this.refs.find(r => r.fullName === name);
  }

  /** Branch names recently checked out (most recent first), derived from the reflog. */
  async recentBranches(limit = 5): Promise<string[]> {
    try {
      const r = await this.run(['reflog', '-n', '300', '--format=%gs'], { silent: true });
      const seen = new Set<string>();
      const local = new Set(this.localBranches.map(b => b.name));
      for (const line of r.stdout.split('\n')) {
        const m = /^checkout: moving from (\S+) to (\S+)$/.exec(line);
        if (!m) {
          continue;
        }

        for (const n of [m[2], m[1]]) {
          if (local.has(n) && n !== this.head.branch) {
            seen.add(n);
          }
        }

        if (seen.size >= limit) {
          break;
        }
      }

      return [...seen].slice(0, limit);
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------- log

  /** The arguments of `git log` that choose the commits of a filter, in the order the log shows them. */
  private logArgs(filter: LogFilter, format: string): string[] {
    const args = ['log', `--format=${format}`, '--date-order'];

    for (const u of filter.users ?? []) {
      args.push(`--author=${u}`);
    }

    if (filter.after) {
      args.push(`--since=${filter.after}`);
    }
    if (filter.before) {
      args.push(`--until=${filter.before}`);
    }

    if (filter.text) {
      args.push(`--grep=${filter.text}`);
      if (!filter.matchCase) {
        args.push('-i');
      }
      args.push(filter.regex ? '--extended-regexp' : '--fixed-strings');
    }

    let paths = filter.paths ?? [];
    const lines = filter.lines && paths.length === 1;
    if (lines) {
      args.push('--no-patch', `-L${filter.lines!.start},${filter.lines!.end}:${paths[0]}`);
      paths = [];
    } else if (filter.follow && paths.length === 1) {
      args.push('--follow');
    }

    if (filter.range) {
      args.push(filter.range);
    } else if (lines) {
      // a line history starts from exactly one revision
      args.push(filter.branches?.[0] ?? 'HEAD');
    } else if (filter.branches?.length) {
      args.push(...filter.branches);
    } else {
      args.push('HEAD', '--branches', '--remotes', '--tags');
    }

    args.push('--');
    args.push(...paths);
    return args;
  }

  /**
   * The commits of a range `a...b`, which only one of the two has, by hash: 0 for a commit of `a`, 1 for one
   * of `b`.
   */
  async sidesOf(range: string, io: ExecIo = {}): Promise<Map<string, 0 | 1>> {
    const r = await this.run(['rev-list', '--left-right', range, '--'], { ...io, silent: true });
    const out = new Map<string, 0 | 1>();
    for (const line of r.stdout.split('\n')) {
      if (line) {
        out.set(line.slice(1), line[0] === '>' ? 1 : 0);
      }
    }

    return out;
  }

  /** Runs a log; an empty repository has no HEAD and counts as having no commits. */
  private async runLog(args: string[], options: ExecOptions = {}): Promise<string> {
    const r = await this.run(args, { ...options, okCodes: [128, 129], silent: true });
    if (r.code !== 0) {
      if (/does not have any commits yet|bad revision 'HEAD'|unknown revision/.test(r.stderr)) {
        return '';
      }
      throw new GitError(args, r.code, r.stdout, r.stderr);
    }

    return r.stdout;
  }

  /** Commits of the log of a filter. Stopping it through `io.signal` rejects with an error that `isCancelled` tells. */
  async log(filter: LogFilter, skip: number, maxCount: number, io: ExecIo = {}): Promise<Commit[]> {
    const args = this.logArgs(filter, LOG_FORMAT);
    args.splice(3, 0, `--max-count=${maxCount}`, ...(skip > 0 ? [`--skip=${skip}`] : []));
    return parseLog(await this.runLog(args, io));
  }

  /**
   * A page of the log of a filter, and whether the log may go on after it. A text filter that also looks
   * into the changed lines gives what it has found within about a second: the page may be short or empty
   * while there is more, and the next page searches on from there (`more`: the page continues a log,
   * where one without it is the log loaded anew).
   */
  async logPage(filter: LogFilter, skip: number, maxCount: number, io: ExecIo = {}, more = skip > 0): Promise<LogPage> {
    if (!filter.text || !filter.inChanges) {
      const commits = await this.log(filter, skip, maxCount, io);
      return { commits, hasMore: commits.length >= maxCount };
    }

    const s = await this.changesSearch(filter, !more, io);
    const until = Date.now() + SEARCH_SLICE_MS;
    while (s.found.length < skip + maxCount && s.next < s.all.length && Date.now() < until) {
      await this.searchOn(s, filter, io);
    }

    const page = s.found.slice(skip, skip + maxCount);
    const hasMore = s.found.length > skip + maxCount || s.next < s.all.length;
    const searched = { done: s.next, total: s.all.length };
    if (!page.length) {
      return { commits: [], hasMore, searched };
    }

    const r = await this.run(
      ['log', `--format=${LOG_FORMAT}`, '--no-walk=unsorted', '--stdin'],
      { ...io, input: page.join('\n') + '\n', silent: true },
    );
    return { commits: parseLog(r.stdout), hasMore, searched };
  }

  /**
   * Whether the log of a text filter that also looks into the changed lines has the commit (a full hash).
   * It asks about that commit alone: where in the log it is, only the search down to it tells.
   */
  async logSearchHas(filter: LogFilter, hash: string, io: ExecIo = {}): Promise<boolean> {
    const s = await this.changesSearch(filter, false, io);
    if (!s.all.includes(hash)) {
      return false;
    }
    if (s.byMessage.has(hash) || s.found.includes(hash)) {
      return true;
    }
    if (s.next > s.all.indexOf(hash)) {
      return false; // the search is past it
    }

    const args = ['log', '--format=%H', '--no-walk', ...pickaxe(filter), hash, '--', ...(filter.paths ?? [])];
    return (await this.run(args, { ...io, silent: true })).stdout.includes(hash);
  }

  /** The searches through messages and changed lines that are under way, by filter: the pages of a search go on with it. */
  private searches = new Map<string, ChangesSearch>();

  /**
   * The search of a text filter that also looks into the changed lines. Git has no "message or changes":
   * the commits of the log are listed (`all`), those whose message matches as well, and the changes are
   * searched piece by piece (`searchOn`). `fresh`: the log is loaded anew, so a search that was made for
   * other commits (something was committed or fetched since) starts again.
   */
  private async changesSearch(filter: LogFilter, fresh: boolean, io: ExecIo): Promise<ChangesSearch> {
    const { text: _text, ...rest } = filter;
    const key = JSON.stringify(filter);
    const hashes = async (args: string[]) => (await this.runLog(args, io)).split('\n').filter(Boolean);

    let s = this.searches.get(key);
    if (s && !fresh) {
      return s;
    }

    // both walk the history, which takes seconds when it is long
    const byMessage = hashes(this.logArgs(filter, '%H'));
    byMessage.catch(() => undefined); // told below, when the first is through
    const all = await hashes(this.logArgs(rest, '%H'));
    if (s && s.all.length === all.length && s.all.every((h, i) => h === all[i])) {
      return s;
    }

    s = { all, byMessage: new Set(await byMessage), next: 0, found: [] };
    if (filter.follow || filter.lines) {
      // The history of a file under its earlier names, or of lines: only the walk through the history
      // knows which changes of a commit belong to it, so git searches them in one go.
      const inChanges = this.logArgs(rest, '%H');
      inChanges.splice(3, 0, ...pickaxe(filter));
      const found = new Set([...s.byMessage, ...await hashes(inChanges)]);
      s.found = all.filter(h => found.has(h));
      s.next = all.length;
    }

    this.searches.delete(key);
    this.searches.set(key, s);
    if (this.searches.size > 4) {
      this.searches.delete(this.searches.keys().next().value!);
    }

    return s;
  }

  /** Searches the changes of the next commits of the log, several pieces at a time. */
  private async searchOn(s: ChangesSearch, filter: LogFilter, io: ExecIo): Promise<void> {
    const from = s.next;
    const commits = s.all.slice(from, from + SEARCH_PIECE * SEARCH_PIECES);
    const pieces: string[][] = [];
    for (let i = 0; i < commits.length; i += SEARCH_PIECE) {
      pieces.push(commits.slice(i, i + SEARCH_PIECE));
    }

    const args = ['log', '--format=%H', '--no-walk=unsorted', '--stdin', ...pickaxe(filter), '--', ...(filter.paths ?? [])];
    const outputs = await Promise.all(pieces.map(p => this.run(args, { ...io, input: p.join('\n') + '\n', silent: true })));
    const found = new Set(outputs.flatMap(r => r.stdout.split('\n')));

    // another page of the same search may have got here meanwhile
    if (s.next === from) {
      s.found.push(...commits.filter(h => found.has(h) || s.byMessage.has(h)));
      s.next = from + commits.length;
    }
  }

  /**
   * The row of a commit (a full hash) in the log of a filter, -1 when the log does not have it. One walk
   * of the history, where paging towards the commit walks it once per page.
   */
  async logIndexOf(filter: LogFilter, hash: string): Promise<number> {
    const out = await this.runLog(this.logArgs(filter, '%H'));
    const at = out.indexOf(hash);
    return at < 0 ? -1 : at / (hash.length + 1);
  }

  /** How many commits of the log of a filter are committed at `time` (seconds) or later. */
  async logCountSince(filter: LogFilter, time: number): Promise<number> {
    const out = await this.runLog(this.logArgs(filter, '%ct'));
    let n = 0;
    for (const l of out.split('\n')) {
      if (l && Number(l) >= time) {
        n++;
      }
    }

    return n;
  }

  /**
   * What a commit of a file history changed in the file of the filter, under the name the file had then.
   * Undefined when the filter is not the history of one file or the commit changed something else (a merge,
   * a commit of a folder's history).
   */
  async historyChange(filter: LogFilter, hash: string): Promise<Change | undefined> {
    const p = filter.paths?.length === 1 ? filter.paths[0].replace(/\/+$/, '') : undefined;
    if (!p || p === '.') {
      return undefined;
    }

    let changes: Change[] | undefined;
    if (filter.follow && !filter.lines) {
      // the log that fills the tab, with the names: only that walk knows what the file was called at a commit
      const args = this.logArgs(filter, '%x1e%H');
      args.splice(3, 0, '--name-status', '-z');
      const rec = (await this.runLog(args)).split('\x1e').find(r => r.startsWith(hash));
      if (rec) {
        changes = parseNameStatus(rec.slice(hash.length).replace(/^\0?\n?/, ''));
      }
    }

    if (!changes?.length) {
      const [commit] = await this.log({ range: hash }, 0, 1);
      if (!commit) {
        return undefined;
      }
      changes = (await this.commitChanges(hash, commit.parents)).filter(c => c.path === p);
    }

    return changes.length === 1 && !changes[0].path.startsWith(p + '/') ? changes[0] : undefined;
  }

  async commitDetails(hash: string): Promise<CommitDetails> {
    const fmt = LOG_FORMAT.replace('%x1e', '%x1f%B%x1e');
    const r = await this.run(['show', '-s', `--format=${fmt}`, hash], { silent: true });
    const rec = r.stdout.split('\x1e')[0];
    const body = rec.split('\x1f')[9] ?? '';
    const commit = parseLog(rec + '\x1e')[0];
    const changes = await this.commitChanges(hash, commit.parents);
    return { ...commit, body: body.replace(/\s+$/, ''), changes };
  }

  /** Changes of a commit relative to its first parent. */
  async commitChanges(hash: string, parents: string[]): Promise<Change[]> {
    const args = parents.length === 0
      ? ['diff-tree', '-r', '-M', '--name-status', '-z', '--root', '--no-commit-id', hash]
      : ['diff', '-M', '--name-status', '-z', parents[0], hash];
    const r = await this.run(args, { silent: true });
    return parseNameStatus(r.stdout);
  }

  /** Changes between two revisions; when `to` is omitted compares against the working tree. */
  async diffNameStatus(from: string, to?: string, paths: string[] = []): Promise<Change[]> {
    const args = ['diff', '-M', '--name-status', '-z', from];
    if (to) {
      args.push(to);
    }
    args.push('--', ...paths);

    const r = await this.run(args, { silent: true });
    return parseNameStatus(r.stdout);
  }

  async branchesContaining(hash: string): Promise<string[]> {
    const r = await this.run(['branch', '-a', '--contains', hash, '--format=%(refname:short)'], { silent: true });
    return r.stdout.split('\n').filter(l => l && !l.startsWith('(') && !l.endsWith('/HEAD'));
  }

  async resolve(rev: string): Promise<string | undefined> {
    const r = await this.run(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { okCodes: [1, 128], silent: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const r = await this.run(['merge-base', '--is-ancestor', ancestor, descendant], { okCodes: [1, 128], silent: true });
    return r.code === 0;
  }

  /**
   * Which of the commits are in the current branch (`inHead`), and which of those lie on HEAD's first-parent
   * line before its first merge commit (`rewritable`: a rebase can rewrite them without replaying a merge).
   * `pushed`: those of the current branch that its upstream branch has already (none without an upstream).
   */
  async headMembership(hashes: Iterable<string>): Promise<{ inHead: Set<string>; rewritable: Set<string>; pushed: Set<string> }> {
    const wanted = new Set(hashes);

    const list = async (args: string[]): Promise<Set<string>> => {
      const r = await this.run(['rev-list', ...args], { silent: true, okCodes: [128, 129] });
      const out = new Set<string>();
      if (r.code === 0) {
        for (const h of r.stdout.split('\n')) {
          if (wanted.has(h)) {
            out.add(h);
          }
        }
      }

      return out;
    };

    if (!wanted.size || !this.head.hash) {
      return { inHead: new Set(), rewritable: new Set(), pushed: new Set() };
    }

    const merge = (await this.run(
      ['rev-list', '--first-parent', '--min-parents=2', '--max-count=1', 'HEAD'],
      { silent: true, okCodes: [128, 129] },
    )).stdout.trim();
    const inHead = await list(['HEAD']);
    // without a merge commit on the way, HEAD's line is all of its history
    const rewritable = merge ? await list(['--first-parent', `${merge}..HEAD`]) : inHead;

    // what the upstream branch lacks is short, what it has is all of its history: so the outgoing ones are listed
    const pushed = new Set<string>();
    const outgoing = this.head.branch
      ? await this.run(['rev-list', '@{upstream}..HEAD'], { silent: true, okCodes: [128, 129] })
      : undefined;
    if (outgoing?.code === 0) {
      const local = new Set(outgoing.stdout.split('\n'));
      for (const h of inHead) {
        if (!local.has(h)) {
          pushed.add(h);
        }
      }
    }

    return { inHead, rewritable, pushed };
  }

  async mergeBase(a: string, b: string): Promise<string | undefined> {
    const r = await this.run(['merge-base', a, b], { okCodes: [1, 128], silent: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  async authors(): Promise<string[]> {
    const r = await this.run(['shortlog', '-sn', '--all', '--no-merges'], { silent: true, okCodes: [128] });
    return r.stdout.split('\n').map(l => l.replace(/^\s*\d+\s+/, '')).filter(Boolean);
  }

  /**
   * The authors of the newest commits of the current branch, the most recent first, each with the time of
   * their newest commit (seconds). The search ends after `scan` commits: it must not read a long history
   * for a rare author.
   */
  async recentAuthors(limit: number, scan = 2000): Promise<RecentAuthor[]> {
    const r = await this.run(['log', `-n${scan}`, '--format=%at %aN', 'HEAD'], { silent: true, okCodes: [128] });
    const newest = new Map<string, number>();

    for (const line of r.code === 0 ? r.stdout.split('\n') : []) {
      const at = line.indexOf(' ');
      const name = line.slice(at + 1);
      const time = Number(line.slice(0, at));
      if (at > 0 && name && time > (newest.get(name) ?? -1)) {
        newest.set(name, time);
      }
    }

    return [...newest]
      .map(([name, time]) => ({ name, time }))
      .sort((a, b) => b.time - a.time)
      .slice(0, limit);
  }

  /** Repo-relative paths of all files in the index. */
  async trackedFiles(): Promise<string[]> {
    const r = await this.run(['ls-files', '-z'], { silent: true });
    return r.stdout.split('\0').filter(Boolean);
  }

  /** Repo-relative paths of the files in the index that are the file or below the folder. */
  async trackedFilesIn(fileOrFolder: string): Promise<string[]> {
    const r = await this.run(['ls-files', '-z', '--', `:(literal)${fileOrFolder}`], { silent: true });
    return [...new Set(r.stdout.split('\0').filter(Boolean))];
  }

  /** Takes files and folders out of the index. They stay on disk: the next commit deletes them from the repository only. */
  async untrack(paths: string[]): Promise<void> {
    await this.run(['rm', '-r', '-q', '--cached', '--', ...paths.map(p => `:(literal)${p}`)]);
  }

  /**
   * Whether the change is a file that was taken out of the index and kept on disk (see untrack): Git reports
   * a deletion, and the file is there. Committing it must not read the file, discarding it must not write it.
   */
  isUntracking(c: Change): boolean {
    return c.status === 'deleted' && c.xy === 'D.' && fs.existsSync(this.abs(c.path));
  }

  async config(key: string): Promise<string | undefined> {
    const r = await this.run(['config', '--get', key], { okCodes: [1], silent: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  // ---------------------------------------------------------------- content

  /** File content at a revision. `rev` may be a commit-ish, ":1"/":2"/":3" for index stages, "" for the index, or "blob:<hash>". */
  async show(rev: string, relPath: string): Promise<Buffer> {
    if (rev.startsWith('blob:')) {
      return gitBuffer(this.root, ['cat-file', 'blob', rev.slice(5)]);
    }

    const spec = rev.startsWith(':') || rev === '' ? `${rev || ':'}${rev.length > 1 ? ':' : ''}${relPath}` : `${rev}:${relPath}`;
    return gitBuffer(this.root, ['show', spec]);
  }

  async blame(
    relPath: string,
    options: { rev?: string; contents?: string; ignoreWhitespace?: boolean; detectMoves?: 'none' | 'file' | 'all' } = {},
  ): Promise<BlameLine[]> {
    const args = ['blame', '--porcelain'];

    if (options.ignoreWhitespace) {
      args.push('-w');
    }

    if (options.detectMoves === 'file') {
      args.push('-M');
    }
    if (options.detectMoves === 'all') {
      args.push('-M', '-C');
    }

    if (options.rev) {
      args.push(options.rev);
    } else if (options.contents !== undefined) {
      args.push('--contents', '-');
    }

    args.push('--', relPath);
    const r = await this.run(args, { input: options.rev ? undefined : options.contents, silent: true });
    return parseBlame(r.stdout);
  }

  // ---------------------------------------------------------------- working tree operations

  async add(paths: string[]): Promise<void> {
    if (paths.length) {
      await this.run(['add', '--', ...paths]);
    }
  }

  /**
   * Raw zero-context diff of a file against HEAD, split into header and hunks (latin1 to stay byte-exact).
   * `content`: what to take for the file instead of what is on disk (the unsaved text of an editor).
   */
  private async rawHunks(p: string, content?: Buffer): Promise<{ header: string; hunks: RawHunk[] }> {
    const diff = ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U0'];
    const buf = content ? await this.diffOfContent(p, content, diff) : await gitBuffer(this.root, [...diff, 'HEAD', '--', p]);
    return parseHunks(buf.toString('latin1'), hunks => alignWithEditor(hunks, inserted => this.diffSide(p, inserted, content)));
  }

  /**
   * The lines of one side of the diff of a file: the new one (`inserted`: the working tree, or `content`) or
   * the one of HEAD. Undefined when it cannot be read.
   */
  private async diffSide(p: string, inserted: boolean, content?: Buffer): Promise<DiffSide | undefined> {
    try {
      const buf = inserted ? content ?? await fs.promises.readFile(this.abs(p)) : await this.show('HEAD', p);
      const lines = buf.toString('latin1').split('\n');
      // a last line without a newline cannot change places
      return { lines, end: lines.length - 1 };
    } catch {
      return undefined;
    }
  }

  /**
   * The diff of HEAD against `content` as the file `p`: the diff of the working tree, were the content saved.
   * The content becomes a blob the way `git add` would make it (line endings, clean filters), in an object
   * directory of its own that is thrown away: the repository gets nothing of it.
   */
  private async diffOfContent(p: string, content: Buffer, diff: string[]): Promise<Buffer> {
    const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'idem-git-objects-'));
    try {
      const env = { GIT_OBJECT_DIRECTORY: tmp, GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(this.commonDir, 'objects') };
      const blob = (await gitBuffer(this.root, ['hash-object', '-w', '--path', p, '--stdin'], { input: content, env }))
        .toString('latin1')
        .trim();
      return await gitBuffer(this.root, [...diff, `HEAD:${p}`, blob], { env });
    } finally {
      await fs.promises.rm(tmp, { recursive: true, force: true });
    }
  }

  /**
   * Changed blocks of a tracked file (working tree against HEAD); empty for binary or unchanged files.
   * `content`: the unsaved text of the file in an editor, to get the blocks as they are shown there.
   */
  async hunks(p: string, content?: Buffer): Promise<Hunk[]> {
    if (!this.head.hash) {
      return [];
    }

    try {
      return (await this.rawHunks(p, content)).hunks.map(({ text: _text, ...h }) => h);
    } catch {
      return [];
    }
  }

  /**
   * Commits through a temporary index so that only the selected hunks of some files are included,
   * then brings the real index in line with the new HEAD for the committed paths.
   *
   * During a merge, cherry-pick or revert (`unstage` given) the temporary index starts as a copy of the real
   * one, which holds the result of the operation, and the staged files that are not committed are taken out
   * of it. They stay staged in the real index.
   */
  private async commitPartial(o: CommitOptions, commitArgs: string[], unstage?: string[]): Promise<ExecResult> {
    const tmp = path.join(this.gitDir, `idem-git-index-${process.pid}-${Date.now()}`);
    const env = { GIT_INDEX_FILE: tmp };
    const all: string[] = [];
    const full: string[] = [];
    try {
      if (unstage) {
        await fs.promises.copyFile(path.join(this.gitDir, 'index'), tmp);
      } else if (this.head.hash) {
        await this.run(['read-tree', 'HEAD'], { env });
      }

      const patches: Buffer[] = [];
      const reset = [...(unstage ?? [])];
      const removed: string[] = [];
      for (const c of o.changes) {
        all.push(c.path);

        // deleted from the repository and kept on disk: `add` would take the file in again
        if (this.isUntracking(c)) {
          removed.push(c.path);
          continue;
        }

        const excluded = o.excludedHunks?.get(c.path);
        if (excluded?.length && c.status === 'modified') {
          const { header, hunks } = await this.rawHunks(c.path);
          const keep = hunks.flatMap(h => includedParts(h, excluded));
          if (keep.length === hunks.length && keep.every((h, i) => h === hunks[i])) {
            full.push(c.path);
          } else {
            // the patch applies to the version of HEAD
            if (unstage) {
              reset.push(c.path);
            }
            if (keep.length) {
              patches.push(Buffer.from(header + renumber(keep), 'latin1'));
            }
          }

          continue;
        }

        full.push(c.path);
        if (c.oldPath && c.status === 'renamed') {
          full.push(c.oldPath);
          all.push(c.oldPath);
        }
      }

      if (reset.length) {
        await this.run(['reset', '-q', 'HEAD', '--', ...reset], { env, okCodes: [1] });
      }
      if (full.length) {
        await this.run(['add', '-A', '--', ...full], { env });
      }
      if (removed.length) {
        await this.run(['rm', '-q', '--cached', '--ignore-unmatch', '--', ...removed], { env });
      }

      for (const patch of patches) {
        await this.run(['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], { env, input: patch });
      }

      const r = await this.run(commitArgs, { env, input: o.message });
      if (all.length) {
        await this.run(['reset', '-q', 'HEAD', '--', ...all], { okCodes: [1] });
      }

      return r;
    } finally {
      for (const f of [tmp, tmp + '.lock']) {
        await fs.promises.rm(f, { force: true });
      }
    }
  }

  /** Paths that differ between the index and HEAD. */
  async stagedPaths(): Promise<string[]> {
    const r = await this.run(['diff', '--cached', '--name-only', '--no-renames', '-z'], { silent: true });
    return r.stdout.split('\0').filter(Boolean);
  }

  async commit(o: CommitOptions): Promise<ExecResult> {
    const inOperation = this.detectOperation() !== 'none';

    // a file that is deleted from the repository and kept on disk is committed through the temporary index too:
    // `commit --only` and `add` read the file, which would commit it again
    const hasPartial = o.changes.some(c => (c.status === 'modified' && o.excludedHunks?.get(c.path)?.length) || this.isUntracking(c));

    const untracked = o.changes.filter(c => c.status === 'untracked').map(c => c.path);
    if (untracked.length && !hasPartial && !inOperation) {
      await this.run(['add', '--', ...untracked]);
    }

    const paths = new Set<string>();
    for (const c of o.changes) {
      paths.add(c.path);
      if (c.oldPath && c.status === 'renamed') {
        paths.add(c.oldPath);
      }
    }

    const args = ['commit'];
    if (o.amend) {
      args.push('--amend');
    }

    // amending the message alone: a commit that has no changes (an empty one) stays what it is
    if (o.amend && !o.changes.length) {
      args.push('--allow-empty');
    }

    if (o.author) {
      args.push(`--author=${o.author}`);
    }
    if (o.signOff) {
      args.push('--signoff');
    }
    if (o.noVerify) {
      args.push('--no-verify');
    }
    args.push('-F', '-');

    if (inOperation) {
      // Git cannot commit some paths only (`--only`) during a merge, cherry-pick or revert: the commit is the
      // index. The selection is honoured all the same: what is staged but not selected stays out of the commit.
      const unstage = (await this.stagedPaths()).filter(p => !paths.has(p));
      if (unstage.length || hasPartial) {
        return this.commitPartial(o, args, unstage);
      }

      if (paths.size) {
        await this.run(['add', '-A', '--', ...paths]);
      }

      return this.run(args, { input: o.message });
    }

    if (hasPartial) {
      return this.commitPartial(o, args);
    }

    // Commit exactly the selected files regardless of what is staged.
    args.push('--only');
    if (paths.size) {
      args.push('--', ...paths);
    }

    try {
      return await this.run(args, { input: o.message });
    } catch (e) {
      // nothing was committed (a hook, no identity): the files that were added for it are unversioned as before,
      // and stay checked for the next try
      if (untracked.length) {
        await this.run(['rm', '-q', '--cached', '--ignore-unmatch', '--', ...untracked], { okCodes: [1, 128] }).catch(() => undefined);
      }

      throw e;
    }
  }

  /**
   * Reverts local changes of the given files to HEAD.
   * Added files become unversioned unless `deleteAdded` is set: `true` deletes them for good, a function is
   * handed each of them to delete it its own way (through the trash).
   */
  async rollback(changes: Change[], deleteAdded: boolean | ((path: string) => Promise<void>) = false): Promise<void> {
    const tracked: string[] = [];
    const reset: string[] = [];
    const remove: string[] = [];
    const added: string[] = [];
    for (const c of changes) {
      if (c.status === 'untracked') {
        continue;
      }

      if (c.status === 'added') {
        reset.push(c.path);
        if (deleteAdded) {
          added.push(c.path);
        }
      } else if (c.status === 'renamed' || c.status === 'copied') {
        reset.push(c.path);
        remove.push(c.path);
        if (c.oldPath && c.status === 'renamed') {
          tracked.push(c.oldPath);
        }
      } else if (this.isUntracking(c)) {
        // tracked again; the file on disk is the user's and stays as it is
        reset.push(c.path);
      } else {
        tracked.push(c.path);
      }
    }

    if (reset.length) {
      await this.run(['reset', '-q', 'HEAD', '--', ...reset], { okCodes: [1] });
    }

    if (tracked.length) {
      if (this.head.hash) {
        await this.run(['checkout', 'HEAD', '--', ...tracked]);
      }
    }

    for (const p of remove) {
      await fs.promises.rm(this.abs(p), { force: true });
    }

    for (const p of added) {
      if (typeof deleteAdded === 'function') {
        await deleteAdded(p);
      } else {
        await fs.promises.rm(this.abs(p), { force: true });
      }
    }
  }

  async acceptConflict(paths: string[], side: 'ours' | 'theirs'): Promise<void> {
    const toAdd: string[] = [];
    const toRemove: string[] = [];
    for (const p of paths) {
      const stage = side === 'ours' ? 2 : 3;
      const r = await this.run(['ls-files', '-s', '--', p], { silent: true });
      const exists = r.stdout.split('\n').some(l => new RegExp(`^\\d+ [0-9a-f]+ ${stage}\\t`).test(l));
      if (exists) {
        await this.run(['checkout', `--${side}`, '--', p]);
        toAdd.push(p);
      } else {
        toRemove.push(p);
      }
    }

    if (toAdd.length) {
      await this.run(['add', '--', ...toAdd]);
    }
    if (toRemove.length) {
      await this.run(['rm', '-q', '--ignore-unmatch', '--', ...toRemove]);
    }
  }

  // ---------------------------------------------------------------- branch operations

  checkout(ref: string, opts: { detach?: boolean; force?: boolean } = {}): Promise<ExecResult> {
    const args = ['checkout'];
    if (opts.force) {
      args.push('-f');
    }
    if (opts.detach) {
      args.push('--detach');
    }

    args.push(ref);
    return this.run(args);
  }

  /** Creates a local tracking branch from a remote branch and checks it out. */
  checkoutRemote(remoteBranch: string, localName: string): Promise<ExecResult> {
    return this.run(['checkout', '-b', localName, '--track', remoteBranch]);
  }

  /** `force`: an existing branch of that name is moved; `discard` (with `checkout`): local changes in the way are thrown away. */
  async createBranch(
    name: string,
    startPoint: string | undefined,
    opts: { checkout?: boolean; force?: boolean; discard?: boolean } = {},
  ): Promise<void> {
    const sp = startPoint ? [startPoint] : [];
    if (opts.checkout) {
      await this.run(['checkout', ...(opts.discard ? ['-f'] : []), opts.force ? '-B' : '-b', name, '--no-track', ...sp]);
    } else {
      await this.run(['branch', ...(opts.force ? ['-f'] : []), '--no-track', name, ...sp]);
    }
  }

  renameBranch(oldName: string, newName: string): Promise<ExecResult> {
    return this.run(['branch', '-m', oldName, newName]);
  }

  deleteBranch(name: string, force = false): Promise<ExecResult> {
    return this.run(['branch', force ? '-D' : '-d', name]);
  }

  /**
   * Git cannot rename a branch of a remote: the commit of the branch is pushed under the new name and the old name
   * is deleted, in one transaction where the server can do that. `hash` is where the branch is as far as this
   * repository knows. The push is refused when the branch is elsewhere by now (its newer commits would be lost
   * with the old name), and when the new name exists on the remote.
   */
  async renameRemoteBranch(remote: string, oldName: string, newName: string, hash: string, io: ExecIo = {}): Promise<void> {
    const push = (...args: string[]) => this.run(['push', '--progress', ...args], io);
    const create = [`--force-with-lease=refs/heads/${newName}:`, remote, `${hash}:refs/heads/${newName}`];
    const remove = [`--force-with-lease=refs/heads/${oldName}:${hash}`, remote, `:refs/heads/${oldName}`];

    try {
      await push('--atomic', create[0], remove[0], remote, create[2], remove[2]);
    } catch (e) {
      if (!(e instanceof GitError) || !/does not support --atomic/.test(e.stderr)) {
        throw e;
      }

      // the new name first: when the second push fails, the branch has two names and none is lost
      await push(...create);
      await push(...remove);
    }
  }

  deleteRemoteBranches(remote: string, branches: string[], io: ExecIo = {}): Promise<ExecResult> {
    return this.run(['push', '--progress', remote, '--delete', ...branches], io);
  }

  setUpstream(branch: string, upstream: string): Promise<ExecResult> {
    return this.run(['branch', `--set-upstream-to=${upstream}`, branch]);
  }

  unsetUpstream(branch: string): Promise<ExecResult> {
    return this.run(['branch', '--unset-upstream', branch]);
  }

  merge(ref: string, options: string[] = []): Promise<ExecResult> {
    return this.run(['merge', ...options, ref]);
  }

  rebase(onto: string, options: string[] = []): Promise<ExecResult> {
    return this.run(['rebase', ...options, onto], { env: { GIT_EDITOR: 'true' } });
  }

  cherryPick(hashes: string[], opts: { recordOrigin?: boolean } = {}): Promise<ExecResult & { skipped: number }> {
    return this.pickSkippingEmpty(['cherry-pick', ...(opts.recordOrigin ? ['-x'] : []), ...hashes]);
  }

  /**
   * Runs a cherry-pick or its continuation. A commit whose changes the branch has already would leave the
   * cherry-pick stopped on an empty commit that `--continue` never gets past: it is skipped, and
   * the cherry-pick goes on with the commits after it. `skipped` says how many were.
   */
  private async pickSkippingEmpty(args: string[]): Promise<ExecResult & { skipped: number }> {
    let skipped = 0;
    for (let next = args; ; next = ['cherry-pick', '--skip']) {
      try {
        return { ...await this.run(next, { env: { GIT_EDITOR: 'true' } }), skipped };
      } catch (e) {
        const empty = e instanceof GitError
          && /The previous cherry-pick is now empty/.test(e.stderr + e.stdout)
          && this.detectOperation() === 'cherry-pick';
        if (!empty || skipped >= 1000) {
          throw e;
        }

        skipped++;
      }
    }
  }

  revert(hashes: string[]): Promise<ExecResult> {
    return this.run(['revert', '--no-edit', ...hashes], { env: { GIT_EDITOR: 'true' } });
  }

  reset(target: string, mode: ResetMode): Promise<ExecResult> {
    return this.run(['reset', `--${mode}`, target]);
  }

  continueOperation(): Promise<ExecResult> {
    const op = this.detectOperation();
    const env = { GIT_EDITOR: 'true' };

    if (op === 'merge') {
      return this.run(['commit', '--no-edit'], { env });
    }
    if (op === 'none') {
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    }
    if (op === 'cherry-pick') {
      return this.pickSkippingEmpty(['cherry-pick', '--continue']);
    }

    return this.run([op, '--continue'], { env });
  }

  abortOperation(): Promise<ExecResult> {
    const op = this.detectOperation();
    if (op === 'none') {
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    }
    return this.run([op, '--abort']);
  }

  skipRebaseCommit(): Promise<ExecResult> {
    return this.run(['rebase', '--skip'], { env: { GIT_EDITOR: 'true' } });
  }

  /** Whether `git tag` signs every tag it creates (tag.gpgSign): such a tag needs a message. */
  async signsTags(): Promise<boolean> {
    const r = await this.run(['config', '--type=bool', '--get', 'tag.gpgSign'], { okCodes: [1, 128], silent: true });
    return r.code === 0 && r.stdout.trim() === 'true';
  }

  createTag(name: string, target: string, message?: string, force = false, io: ExecIo = {}): Promise<ExecResult> {
    const args = ['tag'];
    if (force) {
      args.push('-f');
    }
    if (message) {
      args.push('-a', '-m', message);
    }
    args.push(name, target);

    // Nobody could answer an editor or a passphrase prompt on a terminal: without the editor git fails for
    // lack of a message, and without a terminal to draw on the passphrase prompt of gpg fails as well.
    return this.run(args, { env: { GIT_EDITOR: 'true', GPG_TTY: undefined }, ...io });
  }

  deleteTag(name: string): Promise<ExecResult> {
    return this.run(['tag', '-d', name]);
  }

  // ---------------------------------------------------------------- remote operations

  fetch(remote?: string, opts: { prune?: boolean; all?: boolean } = {}, io: ExecIo = {}): Promise<ExecResult> {
    const args = ['fetch', '--progress', '--recurse-submodules=no'];
    if (opts.prune !== false) {
      args.push('--prune');
    }
    if (remote) {
      args.push(remote);
    } else if (opts.all !== false) {
      args.push('--all');
    }

    return this.run(args, io);
  }

  pull(remote: string, branch: string, mode: 'merge' | 'rebase', options: string[] = [], io: ExecIo = {}): Promise<ExecResult> {
    const args = ['pull', '--progress', mode === 'rebase' ? '--rebase' : '--no-rebase', ...options, remote, branch];
    return this.run(args, { env: { GIT_EDITOR: 'true' }, ...io });
  }

  push(o: PushOptions, io: ExecIo = {}): Promise<ExecResult> {
    const args = ['push', '--porcelain', '--progress'];
    if (o.force) {
      args.push('--force-with-lease');
    }
    if (o.setUpstream) {
      args.push('--set-upstream');
    }
    if (o.tags === 'all') {
      args.push('--tags');
    } else if (o.tags === 'follow') {
      args.push('--follow-tags');
    }
    if (o.noVerify) {
      args.push('--no-verify');
    }

    args.push(o.remote, `${o.branch}:refs/heads/${o.target}`);
    return this.run(args, io);
  }

  pushTags(remote: string, tags: string[], io: ExecIo = {}): Promise<ExecResult> {
    return this.run(['push', '--progress', remote, ...tags.map(t => `refs/tags/${t}`)], io);
  }

  async remoteUrls(): Promise<{ name: string; fetchUrl: string; pushUrl: string }[]> {
    const r = await this.run(['remote', '-v'], { silent: true });
    const map = new Map<string, { name: string; fetchUrl: string; pushUrl: string }>();
    for (const line of r.stdout.split('\n')) {
      const m = /^(\S+)\t(.+) \((fetch|push)\)$/.exec(line);
      if (!m) {
        continue;
      }

      const e = map.get(m[1]) ?? { name: m[1], fetchUrl: '', pushUrl: '' };
      if (m[3] === 'fetch') {
        e.fetchUrl = m[2];
      } else {
        e.pushUrl = m[2];
      }
      map.set(m[1], e);
    }

    return [...map.values()];
  }

  // ---------------------------------------------------------------- stash

  async stashList(): Promise<StashEntry[]> {
    const r = await this.run(['stash', 'list', '--format=%gd%x1f%H%x1f%gs%x1f%ct'], { silent: true, okCodes: [128] });
    const out: StashEntry[] = [];
    for (const line of r.stdout.split('\n')) {
      if (!line) {
        continue;
      }

      const [ref, hash, subject, date] = line.split('\x1f');
      const idx = Number(/\{(\d+)\}/.exec(ref)?.[1] ?? 0);
      const m = /^(?:WIP on|On) ([^:]+): (.*)$/.exec(subject);
      out.push({ index: idx, ref, hash, message: m ? m[2] : subject, branch: m?.[1], date: Number(date) });
    }

    return out;
  }

  stash(message?: string, opts: { keepIndex?: boolean; includeUntracked?: boolean; paths?: string[] } = {}): Promise<ExecResult> {
    const args = ['stash', 'push'];
    if (opts.keepIndex) {
      args.push('--keep-index');
    }
    if (opts.includeUntracked) {
      args.push('--include-untracked');
    }
    if (message) {
      args.push('-m', message);
    }
    if (opts.paths?.length) {
      args.push('--', ...opts.paths);
    }

    return this.run(args);
  }

  private async stashTipNow(): Promise<string | undefined> {
    const r = await this.run(['rev-parse', '-q', '--verify', 'refs/stash'], { silent: true, okCodes: [1] });
    return r.stdout.trim() || undefined;
  }

  /**
   * Stashes the local changes for an operation. Answers the hash of the stash, or undefined when git had
   * nothing to save (all there is are untracked files): there is nothing to restore then.
   */
  async autoStash(message: string): Promise<string | undefined> {
    const before = await this.stashTipNow();
    await this.stash(message);
    const after = await this.stashTipNow();
    return after && after !== before ? after : undefined;
  }

  /** Pops the stash with this hash, wherever it is in the list by now. Answers false when it is gone. */
  async popStash(hash: string): Promise<boolean> {
    const entry = (await this.stashList()).find(e => e.hash === hash);
    if (!entry) {
      return false;
    }

    await this.unstash(entry.ref, { pop: true });
    return true;
  }

  unstash(ref: string, opts: { pop?: boolean; reinstateIndex?: boolean; branch?: string } = {}): Promise<ExecResult> {
    if (opts.branch) {
      return this.run(['stash', 'branch', opts.branch, ref]);
    }

    const args = ['stash', opts.pop ? 'pop' : 'apply'];
    if (opts.reinstateIndex) {
      args.push('--index');
    }

    args.push(ref);
    return this.run(args);
  }

  stashDrop(ref: string): Promise<ExecResult> { return this.run(['stash', 'drop', ref]); }
  stashClear(): Promise<ExecResult> { return this.run(['stash', 'clear']); }

  /**
   * Files of a stash. The untracked files of a stash made with `--include-untracked` are not part of the
   * stash commit itself but of its third parent: they are listed with the status `untracked`.
   */
  async stashChanges(ref: string): Promise<Change[]> {
    const r = await this.run(['diff', '-M', '--name-status', '-z', `${ref}^1`, ref], { silent: true });
    const changes = parseNameStatus(r.stdout);

    const u = await this.run(['ls-tree', '-r', '--name-only', '-z', `${ref}^3`], { silent: true, okCodes: [128] });
    if (u.code === 0) {
      for (const p of u.stdout.split('\0')) {
        if (p) {
          changes.push({ path: p, status: 'untracked' });
        }
      }
    }

    return changes;
  }

  // ---------------------------------------------------------------- history rewriting

  /**
   * Runs a non-interactive "interactive rebase" using a prepared todo list.
   * `entries` are ordered oldest first; `base` is the parent of the oldest entry (undefined = --root).
   */
  async rebaseWithTodo(base: string | undefined, entries: RebaseTodoEntry[], options: string[] = []): Promise<ExecResult> {
    const dir = path.join(this.gitDir, 'idem-git');
    await fs.promises.mkdir(dir, { recursive: true });

    const lines: string[] = [];
    let n = 0;
    const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    for (const e of entries) {
      if (e.action === 'drop') {
        lines.push(`drop ${e.hash}`);
        continue;
      }

      const action = e.action === 'reword' ? 'pick' : e.action === 'squash' ? 'fixup' : e.action;
      lines.push(`${action} ${e.hash}`);

      if (e.message !== undefined && e.action !== 'edit') {
        const file = path.join(dir, `message-${n++}.txt`);
        await fs.promises.writeFile(file, e.message.endsWith('\n') ? e.message : e.message + '\n');
        lines.push(`exec git commit --amend --no-verify --allow-empty -q -F ${shq(file.split(path.sep).join('/'))}`);
      }
    }

    const todo = path.join(dir, 'rebase-todo');
    await fs.promises.writeFile(todo, lines.join('\n') + '\n');

    const args = ['rebase', '-i', '--no-autosquash', '--keep-empty', ...options];
    if (base) {
      args.push(base);
    } else {
      args.push('--root');
    }

    return this.run(args, {
      env: { GIT_SEQUENCE_EDITOR: `cp ${shq(todo.split(path.sep).join('/'))}`, GIT_EDITOR: 'true' },
    });
  }

  /** Commits from `base` (exclusive) to HEAD, oldest first. */
  async commitsSince(base: string | undefined): Promise<Commit[]> {
    const args = ['log', `--format=${LOG_FORMAT}`, '--reverse', '--topo-order', base ? `${base}..HEAD` : 'HEAD'];
    const r = await this.run(args, { silent: true });
    return parseLog(r.stdout);
  }

  async commitMessage(hash: string): Promise<string> {
    const r = await this.run(['show', '-s', '--format=%B', hash], { silent: true });
    return r.stdout.replace(/\s+$/, '');
  }

  /** Commits that are in `branch` but not in `upstream` (newest first). */
  async outgoing(branch: string, upstream: string | undefined): Promise<Commit[]> {
    const args = ['log', `--format=${LOG_FORMAT}`, '--max-count=1000', branch];
    if (upstream) {
      args.push(`^${upstream}`);
    } else {
      args.push('--not', '--remotes');
    }

    const r = await this.run(args, { silent: true, okCodes: [128] });
    return parseLog(r.stdout);
  }

  async formatPatch(hashes: string[]): Promise<string> {
    let out = '';
    for (const h of hashes) {
      const r = await this.run(['format-patch', '-1', '--stdout', h], { silent: true });
      out += r.stdout;
    }

    return out;
  }

  async diffPatch(paths: string[], staged = false): Promise<string> {
    const r = await this.run(['diff', '--binary', ...(staged ? ['--cached'] : ['HEAD']), '--', ...paths], { silent: true });
    return r.stdout;
  }

  applyPatch(patch: string, opts: { threeWay?: boolean; reverse?: boolean; check?: boolean } = {}): Promise<ExecResult> {
    const args = ['apply', '--whitespace=nowarn'];
    if (opts.threeWay) {
      args.push('--3way');
    }
    if (opts.reverse) {
      args.push('-R');
    }
    if (opts.check) {
      args.push('--check');
    }

    args.push('-');
    return this.run(args, { input: patch });
  }
}
