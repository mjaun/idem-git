import * as vscode from 'vscode';
import * as path from 'node:path';
import { RepoManager } from './repoManager';
import { Repository } from './git/repository';
import { Change } from './git/types';
import { shortHash } from './util';

export const SCHEME = 'idea-git';

interface Query { repo: string; rev: string; path: string; }

/** URI for a file at a revision. `rev` may be a commit-ish, ':1'/':2'/':3' (index stages), '' (index) or 'empty'. */
export function revUri(repo: Repository, rev: string, relPath: string): vscode.Uri {
  const q: Query = { repo: repo.root, rev, path: relPath };
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + relPath, query: JSON.stringify(q) });
}

export class RevisionContentProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly repos: RepoManager) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = JSON.parse(uri.query) as Query;
    if (q.rev === 'empty') return '';
    const repo = this.repos.byRoot(q.repo);
    if (!repo) return '';
    try {
      return (await repo.show(q.rev, q.path)).toString('utf8');
    } catch {
      return '';
    }
  }
}

function revLabel(rev: string): string {
  return /^[0-9a-f]{40}$/.test(rev) ? shortHash(rev) : rev;
}

/** Opens a diff for a change between two revisions. `to` undefined = working tree. */
export async function openChangeDiff(
  repo: Repository, change: Change, from: string | undefined, to: string | undefined,
  options: { preview?: boolean; preserveFocus?: boolean; title?: string } = {},
): Promise<void> {
  const name = path.posix.basename(change.path);
  const leftPath = change.oldPath ?? change.path;
  const leftMissing = change.status === 'added' || change.status === 'untracked' || from === undefined;
  const rightMissing = change.status === 'deleted';
  const left = leftMissing ? revUri(repo, 'empty', leftPath) : revUri(repo, from!, leftPath);
  const right = rightMissing
    ? revUri(repo, 'empty', change.path)
    : to === undefined ? vscode.Uri.file(repo.abs(change.path)) : revUri(repo, to, change.path);
  const fromLabel = leftMissing ? 'added' : revLabel(from!);
  const toLabel = rightMissing ? 'deleted' : to === undefined ? 'Local' : revLabel(to);
  const title = options.title ?? `${name} (${fromLabel} ↔ ${toLabel})`;
  await vscode.commands.executeCommand('vscode.diff', left, right, title, {
    preview: options.preview ?? true,
    preserveFocus: options.preserveFocus ?? false,
  });
}

/** Opens the multi-file diff editor for a set of changes. */
export async function openChangesDiff(repo: Repository, title: string, changes: Change[], from: string, to: string | undefined): Promise<void> {
  if (changes.length === 0) {
    void vscode.window.showInformationMessage('There are no differences.');
    return;
  }
  const resources = changes.map(c => {
    const left = c.status === 'added' || c.status === 'untracked' ? undefined : revUri(repo, from, c.oldPath ?? c.path);
    const right = c.status === 'deleted' ? undefined : to === undefined ? vscode.Uri.file(repo.abs(c.path)) : revUri(repo, to, c.path);
    return [vscode.Uri.file(repo.abs(c.path)), left, right];
  });
  try {
    await vscode.commands.executeCommand('vscode.changes', title, resources);
  } catch {
    await openChangeDiff(repo, changes[0], from, to, { preview: false });
  }
}
