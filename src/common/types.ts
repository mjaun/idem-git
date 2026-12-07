// Shared between extension host and webviews (types, and what can be told from them alone).

export type FileStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'conflict'
  | 'ignored';

export interface Change {
  /** Repo-relative path with forward slashes. */
  path: string;
  /** Previous path for renames / copies. */
  oldPath?: string;
  status: FileStatus;
  /** Raw XY from porcelain (for conflicts e.g. "UU", "AA", "DU"). */
  xy?: string;
}

/** The letter a status has beside the name of a file (those of VS Code's Explorer), and what it stands for. */
export const STATUS_BADGES: Record<FileStatus, { badge?: string; tooltip: string }> = {
  modified: { badge: 'M', tooltip: 'Modified' },
  added: { badge: 'A', tooltip: 'Added' },
  deleted: { badge: 'D', tooltip: 'Deleted' },
  renamed: { badge: 'R', tooltip: 'Renamed' },
  copied: { badge: 'C', tooltip: 'Copied' },
  untracked: { badge: 'U', tooltip: 'Unversioned' },
  conflict: { badge: '!', tooltip: 'Conflict' },
  ignored: { tooltip: 'Ignored' },
};

/**
 * Whether Add has something to do for the file: Git does not know it, or its changes are not all in the index
 * (Y of the porcelain XY). A conflict is not added: that would mark it as resolved.
 */
export function isAddable(c: Change): boolean {
  if (c.status === 'untracked') {
    return true;
  }
  return c.status !== 'conflict' && !!c.xy && c.xy[1] !== '.';
}

export type RefType = 'local' | 'remote' | 'tag';

export interface Ref {
  /** Short name, e.g. "main", "origin/main", "v1.0". */
  name: string;
  /** Full name, e.g. refs/heads/main. */
  fullName: string;
  type: RefType;
  /** Commit hash the ref points to (peeled for annotated tags). */
  hash: string;
  /** Short upstream name (local branches only). */
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** True when the configured upstream no longer exists. */
  upstreamGone?: boolean;
  /** Remote name for remote branches. */
  remote?: string;
  current?: boolean;
}

export interface Commit {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  /** Seconds since epoch. */
  authorDate: number;
  committer: string;
  committerEmail: string;
  commitDate: number;
  subject: string;
}

export interface CommitDetails extends Commit {
  body: string;
  changes: Change[];
  /** Branches containing the commit, undefined while not loaded. */
  containedIn?: string[];
}

export type OperationState = 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export interface HeadInfo {
  /** Current branch name or undefined when detached. */
  branch?: string;
  hash?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  operation: OperationState;
  /** During a rebase (the HEAD is detached then): the branch that is being rebased, if it is one. */
  rebasing?: string;
}

/** An author with the time (seconds) of their newest commit in the current branch. */
export interface RecentAuthor {
  name: string;
  time: number;
}

export interface StashEntry {
  index: number;
  /** stash@{n} */
  ref: string;
  hash: string;
  message: string;
  branch?: string;
  date: number;
}

export interface LogFilter {
  /** Branch / ref names; empty = all refs. */
  branches?: string[];
  /** Explicit revision range such as "main..feature". */
  range?: string;
  users?: string[];
  /** Seconds since epoch. */
  after?: number;
  before?: number;
  text?: string;
  regex?: boolean;
  matchCase?: boolean;
  /** The text is also looked for in the lines the commits added or removed. */
  inChanges?: boolean;
  paths?: string[];
  /** Follow renames (single file history). */
  follow?: boolean;
  /** History of a line range of the single path (git log -L). */
  lines?: { start: number; end: number };
}

/** One block of changed lines of a file, working tree against HEAD. */
export interface Hunk {
  /** Stable across unrelated edits of the file: derived from the changed lines themselves. */
  key: string;
  oldStart: number;
  oldLines: number;
  /** First changed line (1-based) in the working tree file; for a pure deletion the line before it. */
  newStart: number;
  newLines: number;
  /** Whether single lines of the block can be committed without the rest (it has several new lines). */
  splittable: boolean;
}

export interface BlameLine {
  hash: string;
  author: string;
  email: string;
  /** Seconds since epoch. */
  date: number;
  subject: string;
  /** Original line number (1-based) in the blamed commit. */
  origLine: number;
  /** Path of the file in the blamed commit. */
  origPath: string;
  previous?: { hash: string; path: string };
}

export interface RebaseTodoEntry {
  action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop' | 'edit';
  hash: string;
  /** New message for reword, or for the resulting commit of a squash group (set on the group's last entry). */
  message?: string;
}
