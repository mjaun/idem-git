// Message shapes exchanged between the extension host and the webviews.
import { Change, Commit, CommitDetails, HeadInfo, LogFilter, Ref } from './git/types';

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
export type LogCommit = Commit & { repo: string; inHead?: boolean; rewritable?: boolean; pushed?: boolean };

/** What the log page asks of one repository when it loads commits. */
export interface LogLoadPart {
  repo: string;
  filter: LogFilter;
  /** Commits of this repository the page already has. */
  skip: number;
  count: number;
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
  /** The opposite direction of a comparison of two branches: what the tab shows after Swap Branches. */
  swap?: { title: string; filter: LogFilter };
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

export type { Change, Commit, CommitDetails, HeadInfo, LogFilter, Ref };
