// Message shapes exchanged between the extension host and the webviews.
import { Change, Commit, CommitDetails, HeadInfo, LogFilter, RebaseTodoEntry, RecentAuthor, Ref } from './types';

export interface RepoState {
  root: string;
  name: string;
  head: HeadInfo;
  changes: Change[];
  /** Local changes are stashed for the operation in progress: restored after it (`auto`) or on request. */
  savedChanges?: 'auto' | 'offer';
}

/** What the views say instead of their content while there is no repository. */
export interface SetupState {
  /** Git cannot be run. */
  gitMissing: boolean;
  /** A folder is open in the window. */
  hasFolder: boolean;
  /** The workspace is being looked through for repositories for the first time: none is known yet. */
  searching?: boolean;
}

export interface CommitViewState {
  repos: RepoState[];
  /** Root of the repository the status bar names: what Amend is about while no file is checked. */
  activeRepo?: string;
  setup: SetupState;
  groupBy: 'directory' | 'none';
  /** Show a node per repository when there are several. */
  groupByRepository: boolean;
  /** Files of which only some changes are included in the commit. */
  partial: PartialInfo[];
  /** The commit the view folds the checked changes into (after Fixup… in the Log) instead of committing them. */
  fixup?: { repo: string; hash: string; subject: string };
}

/** A comparison of the Changes view: the files that differ between two revisions, or that commits changed. */
export interface ComparisonState {
  id: string;
  /** What is compared: what the selector of the view names it. */
  title: string;
  /** `commits`: the files that commits changed, a list that never changes. */
  kind: 'compare' | 'commits';
  /** A comparison of two revisions: the working tree is not a side of it, and nothing is restored from it. */
  revisions?: boolean;
  /** The name of the repository, when there are several. */
  repo?: string;
  /** How many files differ. Not known for a comparison with the working tree that was not listed since the files changed. */
  count?: number;
}

export interface PartialInfo {
  repo: string;
  path: string;
  included: number;
  total: number;
}

export interface FileRef {
  repo: string;
  path: string;
}

/** How many users the User filter of the Git Log offers besides "me". */
export const RECENT_USERS = 5;

/** The settings the Log page needs. */
export interface LogConfig {
  pageSize: number;
  /** Pull asks whether to merge or to rebase: no method is stored (`idemGit.updateMethod`). */
  pullAsks: boolean;
}

export interface LogRepoInfo {
  root: string;
  name: string;
  /** The colour that marks its commits among those of other repositories, `#rrggbb`. */
  color: string;
  head: HeadInfo;
  refs: Ref[];
  remotes: string[];
  userName?: string;
  userEmail?: string;
  /** The authors of the newest commits of the current branch, the user included: what the User filter offers. */
  recentUsers: RecentAuthor[];
  favorites: string[];
  /** There are local changes of tracked files (something to commit as a fixup). */
  hasChanges: boolean;
}

/** A commit in the log, with the root of the repository it belongs to. */
/**
 * `inHead`: the commit is in the current branch (reachable from HEAD). `rewritable`: it lies on HEAD's line of
 * history before its first merge commit, so it can be reworded, dropped or squashed. `pushed`: the upstream of
 * the current branch has it already, so there is nothing to push up to it. They come from the
 * repository, not from the commits the page happens to show: a filter does not change them.
 */
export type LogCommit = Commit & {
  repo: string;
  inHead?: boolean;
  rewritable?: boolean;
  pushed?: boolean;
  /** In a comparison of two branches: which of them has the commit, the first (0) or the second (1). */
  side?: 0 | 1;
};

/** What the log page asks of one repository when it loads commits. */
export interface LogLoadPart {
  repo: string;
  filter: LogFilter;
  /** Commits of this repository the page already has. */
  skip: number;
  count: number;
  /** The filter has a range `a...b`: every commit is told its `side`, 0 for a commit of `a` and 1 for one of `b`. */
  sides?: boolean;
}

export interface LogTab {
  id: string;
  title: string;
  /** Repository of a history or comparison tab. The Log tab shows all repositories. */
  repo: string;
  /** Fixed filter of the tab (file history, branch comparison). */
  filter: LogFilter;
  kind: 'log' | 'history' | 'compare';
  /** What the tab says about itself beyond its title: the whole path of a file history. */
  tooltip?: string;
  /** The short title of a history tab that had to be told apart from one of another file of the same name. */
  plainTitle?: string;
  /**
   * The two branches of a comparison, whose range is `first...second`: the tab lists the commits of the first
   * that the second lacks, and below them those of the second that the first lacks.
   */
  sides?: [string, string];
  closable: boolean;
}

export interface IconDef { img?: string; char?: string; color?: string; font?: string; size?: string; }

export interface IconAssociations {
  file?: string; folder?: string; folderExpanded?: string;
  fileExtensions?: Record<string, string>; fileNames?: Record<string, string>;
  folderNames?: Record<string, string>; folderNamesExpanded?: Record<string, string>;
  languageIds?: Record<string, string>;
}

/** The active file icon theme, prepared for a webview. Keys of the name/extension maps are lower case. */
export interface IconThemeData extends IconAssociations {
  css: string;
  /** Image icons are monochrome masks painted in the text colour (theme flag usesCurrentColor). */
  mask?: boolean;
  defs: Record<string, IconDef>;
  light?: IconAssociations;
  highContrast?: IconAssociations;
  langByExt: Record<string, string>;
  langByName: Record<string, string>;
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
  /** Registered a moment ago: the repository is being read, its branch is not known yet. */
  loading?: boolean;
  branch?: string;
  /** Registered with a repository: the colour that marks it, `#rrggbb`. */
  color?: string;
  /** The colour is assigned, not the one of its position in the list. */
  customColor?: boolean;
}

/** The tracked files of a repository, for the tree of the Paths dialog. */
export interface PathRepo { root: string; name: string; files: string[]; }
/** Paths of one repository, relative to its root. */
export interface PathSel { repo: string; paths: string[]; }

export type { Change, Commit, CommitDetails, HeadInfo, LogFilter, RebaseTodoEntry, Ref };

// ===================================================================================== messages
//
// Per page the two directions: `…ToHost` is what the page posts, `…ToWebview` what the extension posts. Both
// sides take their types from here, so a message that one side changes does not compile on the other.

/** The page has loaded and takes messages. */
export interface ReadyMessage { type: 'ready' }
/** A link of the empty state of a view was clicked (`runSetupAction`). */
export interface SetupMessage { type: 'setup'; id: string }

// ------------------------------------------------------------------ Commit view

/** What the Commit button asks for. */
export interface CommitRequest {
  message: string;
  files: FileRef[];
  amend: boolean;
  /** Root of the repository whose last commit is amended. */
  amendRepo?: string;
  push: boolean;
  signOff?: boolean;
  noVerify?: boolean;
  author?: string;
}

/** The actions of the Commit view on files (`files`) or on a repository (`repo`). */
export type CommitActionId =
  | 'rollback' | 'addToVcs' | 'ignore' | 'exclude' | 'delete' | 'createPatch' | 'history' | 'stash'
  | 'resolve' | 'acceptYours' | 'acceptTheirs' | 'continue' | 'abort' | 'copyPath' | 'reveal';

export type CommitToHost =
  | ReadyMessage
  | SetupMessage
  | { type: 'refresh' }
  /** `preview` false: opened for good (double click, Enter), which for a conflict opens its merge. */
  | { type: 'diff'; file: FileRef; preview: boolean }
  | { type: 'open'; file: FileRef }
  /** Asks for the message of the commit that Amend is about. */
  | { type: 'amendMessage'; repo?: string }
  | { type: 'setGroupBy'; value: 'directory' | 'none' }
  | { type: 'setGroupByRepository'; value: boolean }
  /** The files that are checked. */
  | { type: 'inclusion'; files: FileRef[] }
  /** Files that are included whole again. */
  | { type: 'clearPartial'; files: FileRef[] }
  | ({ type: 'commit' } & CommitRequest)
  | { type: 'fixup'; files: FileRef[]; noVerify?: boolean }
  | { type: 'cancelFixup' }
  | { type: 'action'; id: CommitActionId; files: FileRef[]; repo?: string };

export type CommitToWebview =
  /** `history`: the commit messages used before; `includeNew`: files that appear from now on are checked. */
  | { type: 'state'; state: CommitViewState; history: string[]; includeNew?: boolean }
  | { type: 'check'; files: FileRef[]; value: boolean }
  /** These files alone are checked. */
  | { type: 'checkOnly'; files: FileRef[] }
  /** `keepDraft`: a message that is being written stays, unless it is `replaces`. */
  | { type: 'setMessage'; message: string; amend?: boolean; keepDraft?: boolean; replaces?: string }
  /** Takes `message` out of the message box again, unless it was edited. */
  | { type: 'withdrawMessage'; message: string }
  | { type: 'amendMessage'; repo: string; hash: string; subject: string; message: string }
  | { type: 'busy'; busy: boolean }
  | { type: 'committed' }
  | { type: 'focusMessage' };

// ------------------------------------------------------------------ Changes view

export type ChangesToHost =
  | ReadyMessage
  /** The comparison that is shown. */
  | { type: 'select'; id: string }
  /** Without an id: all of them. */
  | { type: 'close'; id?: string }
  | { type: 'refresh'; id: string }
  /** `preview` false: opened for good (double click, Enter). */
  | { type: 'diff'; id: string; path: string; preview: boolean }
  /**
   * Jump to Source, Restore from Commit… (not for a comparison of two revisions) and, for the files of
   * commits, Restore from Commit Before….
   */
  | { type: 'action'; id: string; action: 'open' | 'restore' | 'restoreBefore'; paths: string[] }
  | { type: 'setGrouped'; value: boolean };

export type ChangesToWebview = {
  type: 'state';
  /** The open comparisons, the one shown last first. */
  comparisons: ComparisonState[];
  /** The comparison that is listed, and its files. */
  active?: string;
  changes: Change[];
  /** The paths of `changes` that are not in the working tree: they have no source to jump to. */
  missing: string[];
  /** The files are shown in their directories. */
  grouped: boolean;
};

// ------------------------------------------------------------------ Git Log

/** The actions of the Log: of its commits, of its branches and tags, of the changed files, and of the view. */
export type LogActionId =
  // commits
  | 'copyRevision' | 'createPatch' | 'cherryPick' | 'checkoutRevision' | 'compareVersions' | 'compareWithLocal'
  | 'compareWithHead' | 'reset' | 'revert' | 'reword' | 'fixup' | 'drop' | 'squash' | 'interactiveRebase' | 'pushUpTo'
  | 'mergeCommit' | 'rebaseOntoCommit' | 'rebaseInteractivelyOntoCommit' | 'newBranch' | 'newTag'
  // branches, tags and their repository
  | 'checkout' | 'compare' | 'compareBranches' | 'showFilesDiff' | 'diffWithWorkingTree' | 'compareMergeBaseWithLocal'
  | 'merge' | 'rebaseOnto' | 'rebaseInteractivelyOnto' | 'update' | 'push' | 'pullRebase' | 'pullMerge' | 'setAsUpstream' | 'unsetUpstream'
  | 'rename' | 'delete' | 'pushTag' | 'fetch' | 'manageRemotes'
  // changed files
  | 'openFile' | 'openRepositoryVersion' | 'compareFileWithLocal' | 'compareBeforeWithLocal' | 'revertChanges'
  | 'cherryPickChanges' | 'getFromRevision' | 'getFromBefore' | 'fileHistory' | 'annotate' | 'showInChanges'
  // the view
  | 'refresh' | 'openCommit' | 'showInLog';

/** A changed file of the details pane: `from` is set where several commits changed it together. */
export interface LogShownFile { change: Change; commit: Commit; from?: string }

/** An entry of a context menu, a toolbar button or a key of the Log, with what it acts on. */
export interface LogActionMessage {
  type: 'action';
  id: LogActionId;
  repo: string;
  /** The tab it comes from (`openCommit`). */
  tab?: string;
  /** The selected commits. */
  commits?: Commit[];
  /** Full name of the branch or tag. */
  ref?: string;
  /** Full names of the selected branches and tags, when there are several (`delete`, `update`, `pushTag`). */
  refs?: string[];
  /** The selected changed files. */
  changes?: Change[];
  /** `compareWithHead`: the names the menu told the two sides by. */
  name?: string;
  base?: string;
  /** `compareBranches`, `showFilesDiff`: the two branches. */
  a?: string;
  b?: string;
  /** `pushTag`: where to. */
  remote?: string;
  /** `showInChanges`: the files of the details pane. `getFromBefore`: the selected ones, for where their changes start. */
  files?: LogShownFile[];
}

/** A filter of the Log that is chosen with UI of the host; `repos` are the roots the tab shows, `repo` the first. */
export type LogPickMessage = { type: 'pick'; tab: string; repo: string; repos: string[] } & (
  | { key: 'users' | 'branches'; current?: string[] }
  | { key: 'paths'; current?: PathSel[] }
  | { key: 'goto' }
);

export type LogToHost =
  | ReadyMessage
  | SetupMessage
  /** A page of commits of a tab; `reveal`: load as far as that commit. */
  | { type: 'load'; tab: string; req: number; append: boolean; parts: LogLoadPart[]; reveal?: { repo: string; hash: string } }
  | { type: 'details'; repo: string; hashes: string[] }
  | { type: 'contained'; repo: string; hash: string }
  | { type: 'rangeChanges'; repo: string; key: string; from: string; to?: string }
  /** Which of the paths exist in the working tree. */
  | { type: 'localFiles'; req: number; repo: string; paths: string[] }
  | { type: 'closeTab'; id: string }
  | { type: 'diff'; repo: string; change: Change; from?: string; to: string; preview?: boolean }
  /** The commit is not among the loaded ones; `filtered`: the tab has a filter that may hide it. */
  | { type: 'revealFailed'; tab?: string; repo: string; hash: string; label?: string; filtered?: boolean }
  /** Marks the branches as favorites (`on`) or unmarks them. */
  | { type: 'favorite'; repo: string; names: string[]; on: boolean }
  | LogPickMessage
  | LogActionMessage;

export type LogToWebview =
  | { type: 'config'; config: LogConfig }
  | { type: 'init'; repos: LogRepoInfo[]; setup: SetupState; tabs: LogTab[]; active?: string; config: LogConfig }
  | { type: 'repos'; repos: LogRepoInfo[]; setup: SetupState }
  | {
    type: 'commits'; tab: string; req: number; append: boolean; commits: LogCommit[]; hasMore: boolean;
    revealMissing?: boolean; error?: string;
    /** A search through the changed lines is under way: how many commits it has looked into, of how many. */
    searched?: { done: number; total: number };
  }
  | { type: 'details'; repo: string; details: CommitDetails }
  | { type: 'contained'; repo: string; hash: string; containedIn?: string[]; failed?: boolean }
  | { type: 'rangeChanges'; key: string; changes: Change[] }
  | { type: 'localFiles'; req: number; existing: string[] }
  | { type: 'openTab'; tab: LogTab; background?: boolean }
  | { type: 'reveal'; tab?: string; repo: string; hash: string; label?: string; resetFilters?: boolean }
  | { type: 'filterValue'; tab: string; key: 'paths'; value: PathSel[] }
  | { type: 'filterValue'; tab: string; key: 'users' | 'branches'; value: string[] }
  /** The repository the status bar names is another one: a Repository filter on *Current* follows it. */
  | { type: 'activeRepo'; root?: string };

// ------------------------------------------------------------------ Paths dialog

export type PathsToHost = ReadyMessage | { type: 'select'; paths: PathSel[] } | { type: 'cancel' };
/** `selected` is the current filter: its paths are ticked when the tab opens. */
export type PathsToWebview = { type: 'state'; repos: PathRepo[]; selected: PathSel[] };

// ------------------------------------------------------------------ Repositories dialog

/** A repository as the dialog lists it: `path` is how the user reads its root. */
export interface RepositoryRow extends RepositoryEntry { name: string; path: string }

export type RepositoriesToHost =
  | ReadyMessage
  | SetupMessage
  | { type: 'rescan' }
  | { type: 'register' | 'unregister' | 'reorder'; roots: string[] }
  /** `color` null: the colour of the position in the list again. */
  | { type: 'setColor'; roots: string[]; color: string | null }
  | { type: 'setAuto'; value: boolean }
  | { type: 'add' }
  | { type: 'close' };

export type RepositoriesToWebview =
  | { type: 'state'; auto: boolean; scanning: boolean; gitMissing: boolean; entries: RepositoryRow[] }
  | { type: 'select'; root: string };

// ------------------------------------------------------------------ Remotes dialog

export interface RemoteInfo { name: string; fetchUrl: string; pushUrl: string }

export type RemotesToHost = ReadyMessage | { type: 'add' } | { type: 'edit' | 'remove'; name: string } | { type: 'close' };

export type RemotesToWebview =
  /** `reset`: the dialog starts anew, for another repository; `repo`: its name, when there are several. */
  | { type: 'state'; reset: boolean; repo?: string; remotes: RemoteInfo[] }
  | { type: 'select'; name: string };

// ------------------------------------------------------------------ Push dialog

export interface PushState {
  repo: string; root: string; source: string; remote: string; target: string; remotes: string[]; remoteBranches: string[];
  isNew: boolean; setUpstream: boolean; commits: Commit[]; behind: number;
}

/** The options of a push as the page sends them. */
export interface PushChoice {
  force: boolean;
  tags?: 'all' | 'follow';
  noVerify?: boolean;
}

export type PushToHost =
  | ReadyMessage
  | { type: 'setTarget'; remote?: string; target?: string }
  | { type: 'editTarget' | 'editRemote' | 'fetch' | 'cancel' }
  | { type: 'details'; hash: string }
  | { type: 'diff'; hash: string; change: Change }
  | ({ type: 'push' } & PushChoice);

export type PushToWebview =
  | ({ type: 'state' } & PushState)
  | { type: 'details'; details: CommitDetails }
  /** What the dialog is busy with, or nothing any more. */
  | { type: 'busy'; label?: string };

// ------------------------------------------------------------------ Interactive rebase dialog

export type RebaseToHost =
  | ReadyMessage
  /** The planned actions as they are now, or none: the host keeps them for a tab that is closed without Cancel. */
  | { type: 'plan'; entries?: RebaseTodoEntry[] }
  | { type: 'details'; hash: string }
  | { type: 'diff'; hash: string; change: Change }
  | { type: 'cancel'; dirty: boolean }
  | { type: 'start'; entries: RebaseTodoEntry[] };

export type RebaseToWebview =
  /** `messages`: the full messages by hash; `changed`: the commits were read again; `plan`: the plan to start with. */
  | {
    type: 'state'; branch: string; onto?: string; commits: Commit[]; messages: Record<string, string>;
    changed: boolean; plan?: RebaseTodoEntry[];
  }
  | { type: 'busy'; label?: string }
  | { type: 'failed'; message: string }
  | { type: 'details'; details: CommitDetails };

// ------------------------------------------------------------------ Conflicts dialog

export type ConflictSide = 'Modified' | 'Deleted' | 'Added';
export interface ConflictRow { path: string; yours: ConflictSide; theirs: ConflictSide }

export type ConflictsToHost =
  | ReadyMessage
  | { type: 'accept'; side: 'yours' | 'theirs'; paths: string[] }
  | { type: 'merge'; path: string }
  | { type: 'close' };

export type ConflictsToWebview = { type: 'state'; description: string; yours: string; theirs: string; files: ConflictRow[] };
