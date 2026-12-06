import * as vscode from 'vscode';
import * as path from 'node:path';
import { RepoManager } from './repos/repoManager';
import { Repository } from './git/repository';
import { Change } from './common/types';
import { shortHash } from './util';

export const SCHEME = 'idem-git';

interface Query { repo: string; rev: string; path: string; }

/** URI for a file at a revision. `rev` may be a commit-ish, ':1'/':2'/':3' (index stages), '' (index), 'blob:<hash>' or 'empty'. */
export function revUri(repo: Repository, rev: string, relPath: string): vscode.Uri {
  const q: Query = { repo: repo.root, rev, path: relPath };
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + relPath, query: JSON.stringify(q) });
}

/**
 * The same file at a revision, for an editor tab of its own (Open File at Commit, Blame Commit): the tab is
 * named after the path of the URI, so the commit is part of it and the tab can be told from the one of the
 * working file. The name keeps its extension, which the language of the editor comes from.
 */
export function revTabUri(repo: Repository, rev: string, relPath: string): vscode.Uri {
  const uri = revUri(repo, rev, relPath);
  const slash = uri.path.lastIndexOf('/');
  const short = /^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 8) : rev;
  return uri.with({ path: `${uri.path.slice(0, slash + 1)}${short} · ${uri.path.slice(slash + 1)}` });
}

export class RevisionContentProvider implements vscode.TextDocumentContentProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly repos: RepoManager) {}

  /** The revision a URI names (HEAD, a branch) is another commit now: its content is read again. */
  refresh(uri: vscode.Uri): void { this.emitter.fire(uri); }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = JSON.parse(uri.query) as Query;
    if (q.rev === 'empty') {
      return '';
    }

    const repo = this.repos.byRoot(q.repo);
    if (!repo) {
      return '';
    }

    try {
      return await decode(await repo.show(q.rev, q.path), vscode.Uri.file(repo.abs(q.path)));
    } catch {
      return '';
    }
  }
}

/**
 * The text of a file at a revision, read the way VS Code reads the file itself (`files.encoding`, a byte order
 * mark): otherwise a file that is not UTF-8 differs from its own revisions in every line that is not ASCII.
 */
async function decode(content: Buffer, file: vscode.Uri): Promise<string> {
  // since VS Code 1.100
  const api = vscode.workspace as { decode?: (content: Uint8Array, options: { uri: vscode.Uri }) => Thenable<string> };
  if (typeof api.decode === 'function') {
    try {
      return await api.decode(content, { uri: file });
    } catch { /* as UTF-8 */ }
  }

  return content.toString('utf8').replace(/^\uFEFF/, '');
}

function revLabel(rev: string): string {
  return /^[0-9a-f]{40}$/.test(rev) ? shortHash(rev) : rev;
}

/** Opens a diff for a change between two revisions. `to` undefined = working tree. Returns the two sides. */
export async function openChangeDiff(
  repo: Repository, change: Change, from: string | undefined, to: string | undefined,
  options: { preview?: boolean; preserveFocus?: boolean; title?: string; viewColumn?: vscode.ViewColumn } = {},
): Promise<{ left: vscode.Uri; right: vscode.Uri }> {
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
    ...(options.viewColumn === undefined ? {} : { viewColumn: options.viewColumn }),
  });

  return { left, right };
}
