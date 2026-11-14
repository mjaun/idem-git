// Message shapes exchanged between the extension host and the webviews.
import { Change, Commit, CommitDetails, HeadInfo, LogFilter, Ref } from './git/types';

export interface Changelist {
  id: string;
  name: string;
  comment?: string;
  active: boolean;
}

export interface RepoState {
  root: string;
  name: string;
  head: HeadInfo;
  changes: (Change & { changelist: string })[];
}

export interface CommitViewState {
  repos: RepoState[];
  changelists: Changelist[];
  groupBy: 'directory' | 'none';
  /** Show a node per repository when there are several. */
  groupByRepository: boolean;
  /** Files of which only some changes are included in the commit. */
  partial: PartialInfo[];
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
  head: HeadInfo;
  refs: Ref[];
  remotes: string[];
  userName?: string;
  userEmail?: string;
  favorites: string[];
}

export interface LogTab {
  id: string;
  title: string;
  repo: string;
  /** Fixed filter of the tab (file history, branch comparison). */
  filter: LogFilter;
  kind: 'log' | 'history' | 'compare';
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
