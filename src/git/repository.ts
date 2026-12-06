import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { ExecIo, ExecOptions, ExecResult, git, gitBuffer, GitError } from './exec';
import {
  BlameLine, Change, Commit, CommitDetails, FileStatus, HeadInfo, Hunk, LogFilter, OperationState, Ref, StashEntry,
} from './types';

type Listener<T> = (e: T) => void;

export class Emitter<T> {
  private listeners = new Set<Listener<T>>();
  readonly event = (l: Listener<T>): { dispose(): void } => {
    this.listeners.add(l);
    return { dispose: () => this.listeners.delete(l) };
  };

  fire(e: T): void {
    for (const l of [...this.listeners]) {
      try {
        l(e);
      } catch (err) {
        console.error(err);
      }
    }
  }
}

export interface RepositoryChange {
  status: boolean;
  refs: boolean;
}

const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%s'].join('%x1f') + '%x1e';

export function parseLog(stdout: string): Commit[] {
  const commits: Commit[] = [];
  for (const rec of stdout.split('\x1e')) {
    const r = rec.replace(/^\n+/, '');
    if (!r) {
      continue;
    }

    const f = r.split('\x1f');
    if (f.length < 9) {
      continue;
    }

    commits.push({
      hash: f[0],
      parents: f[1] ? f[1].split(' ') : [],
      author: f[2],
      email: f[3],
      authorDate: Number(f[4]),
      committer: f[5],
      committerEmail: f[6],
      commitDate: Number(f[7]),
      subject: f[8],
    });
  }

  return commits;
}

export function parseNameStatus(stdout: string): Change[] {
  const parts = stdout.split('\0');
  const changes: Change[] = [];
  for (let i = 0; i < parts.length;) {
    const code = parts[i++];
    if (!code) {
      continue;
    }

    const c = code[0];
    if (c === 'R' || c === 'C') {
      const oldPath = parts[i++];
      const p = parts[i++];
      changes.push({ path: p, oldPath, status: c === 'R' ? 'renamed' : 'copied' });
    } else {
      const p = parts[i++];
      if (p === undefined) {
        break;
      }

      const status: FileStatus = c === 'A' ? 'added' : c === 'D' ? 'deleted' : c === 'U' ? 'conflict' : 'modified';
      changes.push({ path: p, status });
    }
  }

  return changes;
}

export interface StatusResult {
  head: HeadInfo;
  changes: Change[];
}

export function parseStatus(stdout: string): Omit<StatusResult, 'head'> & { head: Omit<HeadInfo, 'operation'> } {
  const parts = stdout.split('\0');
  const head: Omit<HeadInfo, 'operation'> = { ahead: 0, behind: 0 };
  const changes: Change[] = [];
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) {
      continue;
    }

    const kind = line[0];
    if (kind === '#') {
      const m = /^# branch\.(\S+) (.*)$/.exec(line);
      if (!m) {
        continue;
      }

      if (m[1] === 'oid' && m[2] !== '(initial)') {
        head.hash = m[2];
      } else if (m[1] === 'head' && m[2] !== '(detached)') {
        head.branch = m[2];
      } else if (m[1] === 'upstream') {
        head.upstream = m[2];
      } else if (m[1] === 'ab') {
        const ab = /^\+(\d+) -(\d+)$/.exec(m[2]);
        if (ab) {
          head.ahead = Number(ab[1]);
          head.behind = Number(ab[2]);
        }
      }
    } else if (kind === '1') {
      // 1 XY sub mH mI mW hH hI path
      const f = splitFields(line, 8);
      changes.push({ path: f[8], status: statusFromXY(f[1]), xy: f[1] });
    } else if (kind === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const f = splitFields(line, 9);
      const orig = parts[++i];
      const xy = f[1];
      const st = statusFromXY(xy);
      changes.push({
        path: f[9],
        oldPath: orig,
        status: st === 'deleted' ? 'deleted' : xy.includes('C') ? 'copied' : 'renamed',
        xy,
      });
    } else if (kind === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const f = splitFields(line, 10);
      changes.push({ path: f[10], status: 'conflict', xy: f[1] });
    } else if (kind === '?') {
      // Untracked files are listed one by one, so a directory ("inner/") is a repository of its own inside
      // this one. It is not a change of this repository: git has nothing to compare or to commit there.
      if (line.endsWith('/')) {
        continue;
      }

      changes.push({ path: line.slice(2), status: 'untracked' });
    }
  }

  return { head, changes };
}

function splitFields(line: string, n: number): string[] {
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < n; i++) {
    const sp = line.indexOf(' ', pos);
    out.push(line.slice(pos, sp));
    pos = sp + 1;
  }

  out.push(line.slice(pos));
  return out;
}

function statusFromXY(xy: string): FileStatus {
  const x = xy[0];
  const y = xy[1];
  if (x === 'D' || y === 'D') {
    return 'deleted';
  }
  if (x === 'A' || y === 'A') {
    return 'added';
  }

  return 'modified';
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

export interface RebaseTodoEntry {
  action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop' | 'edit';
  hash: string;
  /** New message for reword, or for the resulting commit of a squash group (set on the group's last entry). */
  message?: string;
}

/** A stash made of the local changes for an operation, to be popped after it. */
export interface SavedChanges {
  /** Hash of the stash. */
  hash: string;
  /** The operation, as in "Uncommitted changes before …". */
  what: string;
  /** After a stopped operation: pop the stash (`auto`) or offer to (`offer`). */
  restore: 'auto' | 'offer';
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

  /** Runs a log; an empty repository has no HEAD and counts as having no commits. */
  private async runLog(args: string[]): Promise<string> {
    const r = await this.run(args, { okCodes: [128, 129], silent: true });
    if (r.code !== 0) {
      if (/does not have any commits yet|bad revision 'HEAD'|unknown revision/.test(r.stderr)) {
        return '';
      }
      throw new GitError(args, r.code, r.stdout, r.stderr);
    }

    return r.stdout;
  }

  async log(filter: LogFilter, skip: number, maxCount: number): Promise<Commit[]> {
    const args = this.logArgs(filter, LOG_FORMAT);
    args.splice(3, 0, `--max-count=${maxCount}`, ...(skip > 0 ? [`--skip=${skip}`] : []));
    return parseLog(await this.runLog(args));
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
    const text = buf.toString('latin1');
    const first = text.search(/^@@ /m);
    if (first < 0) {
      return { header: text, hunks: [] };
    }

    const hunks: RawHunk[] = [];
    for (const part of text.slice(first).split(/^(?=@@ )/m)) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(part);
      if (!m) {
        continue;
      }

      hunks.push({
        key: '', text: part, splittable: false,
        oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]), newLines: m[4] === undefined ? 1 : Number(m[4]),
      });
    }

    await this.alignWithEditor(p, hunks, content);

    const seen = new Map<string, number>();
    for (const h of hunks) {
      const body = h.text.slice(h.text.indexOf('\n') + 1);
      const digest = crypto.createHash('sha1').update(body, 'latin1').digest('hex').slice(0, 16);
      const n = seen.get(digest) ?? 0;
      seen.set(digest, n + 1);
      h.key = `${digest}:${n}`;

      // a missing newline at the end of the file ties the last lines together: such a hunk stays whole
      h.splittable = h.newLines > 1 && !/^\\/m.test(body);
    }

    return { header: text.slice(0, first), hunks };
  }

  /**
   * Moves pure insertions and deletions to where VS Code's diff editor shows them. Where a block starts or ends
   * with a line equal to its neighbour (a blank line, a brace) it can sit at several places; Git and the editor
   * choose differently, and the checkboxes belong on the lines the editor highlights. The patch stays equivalent.
   */
  private async alignWithEditor(p: string, hunks: RawHunk[], content?: Buffer): Promise<void> {
    const pure = (h: RawHunk) => (h.oldLines === 0) !== (h.newLines === 0) && !/^\\/m.test(h.text);
    if (!hunks.some(pure)) {
      return;
    }

    const read = async (inserted: boolean): Promise<{ lines: string[]; end: number } | undefined> => {
      try {
        const buf = inserted ? content ?? await fs.promises.readFile(this.abs(p)) : await this.show('HEAD', p);
        const lines = buf.toString('latin1').split('\n');
        // a last line without a newline cannot change places
        return { lines, end: lines.length - 1 };
      } catch {
        return undefined;
      }
    };

    const files = new Map<boolean, { lines: string[]; end: number } | undefined>();
    for (let i = 0; i < hunks.length; i++) {
      const h = hunks[i];
      if (!pure(h)) {
        continue;
      }

      const inserted = h.oldLines === 0;
      if (!files.has(inserted)) {
        files.set(inserted, await read(inserted));
      }
      const file = files.get(inserted);
      if (!file) {
        continue;
      }

      // the block in the file that has it, as 0-based [start, end); the hunks beside it bound the way it can go
      const side = (x: RawHunk) => inserted
        ? { start: x.newLines ? x.newStart - 1 : x.newStart, len: x.newLines }
        : { start: x.oldLines ? x.oldStart - 1 : x.oldStart, len: x.oldLines };
      const { start, len } = side(h);
      const prev = i > 0 ? side(hunks[i - 1]) : undefined;
      const min = prev ? prev.start + prev.len + 1 : 0;
      const max = i + 1 < hunks.length ? side(hunks[i + 1]).start - 1 : file.end;

      const delta = bestShift(file.lines, start, start + len, min, max);
      if (!delta) {
        continue;
      }

      h.oldStart += delta;
      h.newStart += delta;
      const body = file.lines.slice(start + delta, start + len + delta).map(l => (inserted ? '+' : '-') + l + '\n').join('');
      h.text = `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${body}`;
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

  deleteRemoteBranch(remote: string, branch: string, io: ExecIo = {}): Promise<ExecResult> {
    return this.run(['push', '--progress', remote, '--delete', branch], io);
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

  pushTag(remote: string, tag: string, io: ExecIo = {}): Promise<ExecResult> {
    return this.run(['push', '--progress', remote, `refs/tags/${tag}`], io);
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

type RawHunk = Hunk & { text: string };

/**
 * How far VS Code's diff moves the inserted (or deleted) lines [start, end) of a file, staying within [min, max]:
 * of all equivalent places the one whose borders are indented least, the topmost of equally good ones
 * (shiftDiffToBetterPosition of its default diff algorithm).
 */
function bestShift(lines: string[], start: number, end: number, min: number, max: number): number {
  const limit = 100;
  let up = 0;
  while (up < limit && start - up - 1 >= min && lines[start - up - 1] === lines[end - up - 1]) {
    up++;
  }

  let down = 0;
  while (down < limit && end + down < max && lines[start + down] === lines[end + down]) {
    down++;
  }

  if (!up && !down) {
    return 0;
  }

  const indent = (i: number) => (i < 0 || i >= lines.length ? 0 : /^[ \t]*/.exec(lines[i])![0].length);
  let best = 0;
  let bestCost = Infinity;
  for (let d = -up; d <= down; d++) {
    // the border in the other file lies between the same two lines as the block's outer neighbours
    const cost = 2 * (indent(start + d - 1) + indent(end + d)) + indent(start + d) + indent(end + d - 1);
    if (cost < bestCost) {
      bestCost = cost;
      best = d;
    }
  }

  return best;
}

/** What of a hunk is committed, given the excluded hunk keys and `<key>#<line>` entries of its file. */
function includedParts(h: RawHunk, excluded: string[]): RawHunk[] {
  if (excluded.includes(h.key)) {
    return [];
  }

  const prefix = h.key + '#';
  const lines = new Set(excluded.filter(x => x.startsWith(prefix)).map(x => Number(x.slice(prefix.length))));
  return lines.size && h.splittable ? splitHunk(h, lines) : [h];
}

/**
 * Splits a zero-context hunk into the hunks that remain when some of its new lines are left out.
 * The n-th new line replaces the n-th old line; old lines beyond the new ones go with the last new line,
 * new lines beyond the old ones are insertions of their own. Leaving a new line out keeps its old lines.
 */
export function splitHunk(h: RawHunk, excludedLines: Set<number>): RawHunk[] {
  const rows = h.text.slice(h.text.indexOf('\n') + 1).split('\n');
  if (rows[rows.length - 1] === '') {
    rows.pop();
  }

  const old = rows.filter(r => r.startsWith('-'));
  const add = rows.filter(r => r.startsWith('+'));

  const out: { from: number; to: number; added: string[] }[] = [];
  for (let i = 0; i < add.length; i++) {
    if (excludedLines.has(i)) {
      continue;
    }

    // the old lines [from, to) this new line replaces
    const from = Math.min(i, old.length);
    const to = i >= old.length ? old.length : i === add.length - 1 ? old.length : i + 1;
    const last = out[out.length - 1];
    if (last && last.to === from) {
      last.to = to;
      last.added.push(add[i]);
    } else {
      out.push({ from, to, added: [add[i]] });
    }
  }

  return out.map(p => {
    const oldLines = p.to - p.from;
    // an insertion names the old line it follows
    const oldStart = oldLines ? h.oldStart + p.from : old.length ? h.oldStart + old.length - 1 : h.oldStart;
    const body = [...old.slice(p.from, p.to), ...p.added].map(r => r + '\n').join('');
    return { key: '', oldStart, oldLines, newStart: 0, newLines: p.added.length, splittable: false, text: '@@\n' + body };
  });
}

/**
 * Joins a subset of zero-context hunks into a patch body. The new-side line numbers are recomputed
 * as if only these hunks existed: `git apply --unidiff-zero` positions pure insertions by them.
 */
function renumber(hunks: RawHunk[]): string {
  let delta = 0;
  let out = '';
  for (const h of hunks) {
    const newStart = h.oldLines === 0 ? h.oldStart + 1 + delta : h.newLines === 0 ? h.oldStart - 1 + delta : h.oldStart + delta;
    const body = h.text.slice(h.text.indexOf('\n') + 1);
    out += `@@ -${h.oldStart},${h.oldLines} +${newStart},${h.newLines} @@\n${body}`;
    delta += h.newLines - h.oldLines;
  }

  return out;
}

export function parseBlame(stdout: string): BlameLine[] {
  interface Meta { author: string; email: string; date: number; subject: string; path: string; previous?: { hash: string; path: string } }

  const metas = new Map<string, Meta>();
  const lines: BlameLine[] = [];
  const rows = stdout.split('\n');
  let cur: { hash: string; origLine: number } | undefined;
  let meta: Meta | undefined;

  for (const row of rows) {
    if (row.startsWith('\t')) {
      if (cur && meta) {
        lines.push({
          hash: cur.hash, origLine: cur.origLine, author: meta.author, email: meta.email, date: meta.date,
          subject: meta.subject, origPath: meta.path, previous: meta.previous,
        });
      }

      continue;
    }

    const h = /^([0-9a-f]{40}) (\d+) (\d+)/.exec(row);
    if (h) {
      cur = { hash: h[1], origLine: Number(h[2]) };
      meta = metas.get(h[1]);
      if (!meta) {
        meta = { author: '', email: '', date: 0, subject: '', path: '' };
        metas.set(h[1], meta);
      }

      continue;
    }

    if (!meta) {
      continue;
    }

    const sp = row.indexOf(' ');
    const key = sp < 0 ? row : row.slice(0, sp);
    const val = sp < 0 ? '' : row.slice(sp + 1);
    if (key === 'author') {
      meta.author = val;
    } else if (key === 'author-mail') {
      meta.email = val.replace(/[<>]/g, '');
    } else if (key === 'author-time') {
      meta.date = Number(val);
    } else if (key === 'summary') {
      meta.subject = val;
    } else if (key === 'filename') {
      meta.path = val;
    } else if (key === 'previous') {
      const i = val.indexOf(' ');
      meta.previous = { hash: val.slice(0, i), path: val.slice(i + 1) };
    }
  }

  return lines;
}
