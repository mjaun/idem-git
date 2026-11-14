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

export type { Change, Commit, CommitDetails, HeadInfo, LogFilter, Ref };
