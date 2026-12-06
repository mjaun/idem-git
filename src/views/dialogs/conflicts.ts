// The Conflicts dialog.
import * as vscode from 'vscode';
import { ConflictCause, Ctx } from '../../ctx';
import { conflictCount, showError } from '../../run';
import { Repository } from '../../git/repository';
import { channel, plural, status } from '../../util';
import { ConflictsToHost, ConflictsToWebview } from '../../common/protocol';
import { afterResolved, describeMerge, onDidResolveAll, openMergeEditor, sideStatus } from '../../merge/resolve';
import { createPanel } from './panel';

/** The open dialogs, by the root of their repository. */
const panels = new Map<string, vscode.WebviewPanel>();

onDidResolveAll(repo => panels.get(repo.root)?.dispose());

export async function showConflictsDialog(ctx: Ctx, repo: Repository, cause?: ConflictCause): Promise<void> {
  const existing = panels.get(repo.root);
  if (existing) {
    existing.reveal();
    return;
  }
  if (!conflictCount(repo)) {
    void vscode.window.showInformationMessage('There are no conflicts');
    return;
  }

  const panel = createPanel(ctx, 'idemGit.conflicts', 'Conflicts', 'conflicts');
  const page = channel<ConflictsToWebview, ConflictsToHost>(panel.webview);
  panels.set(repo.root, panel);

  // no operation of git is in progress after a stash or a patch left conflicts: the one that did it tells
  const labels = repo.head.operation === 'none' && cause
    ? { description: cause.description, yours: repo.head.branch ?? '', theirs: cause.theirs }
    : await describeMerge(repo);
  const rebase = repo.head.operation === 'rebase';

  const send = () => {
    const filesList = repo.changes.filter(c => c.status === 'conflict').map(c => ({
      path: c.path,
      yours: sideStatus(c.xy, rebase ? 3 : 2),
      theirs: sideStatus(c.xy, rebase ? 2 : 3),
    }));

    void page.post({ type: 'state', ...labels, files: filesList });
    if (!filesList.length) {
      panel.dispose();
    }
  };

  const sub = repo.onDidChange(() => send());
  panel.onDidDispose(() => {
    sub.dispose();
    panels.delete(repo.root);
  });

  page.onMessage(async m => {
    try {
      switch (m.type) {
        case 'ready':
          send();
          break;
        case 'accept': {
          const side = (m.side === 'yours') !== rebase ? 'ours' : 'theirs';
          await repo.acceptConflict(m.paths, side);
          await repo.refresh();
          status(`Accepted ${m.side} for ${plural(m.paths.length, 'file')}`);
          await afterResolved(ctx, repo);
          break;
        }
        case 'merge':
          await openMergeEditor(ctx, repo, m.path, labels);
          break;
        case 'close':
          panel.dispose();
          break;
      }
    } catch (e) {
      void showError(ctx, 'Could not resolve the conflicts', e);
    }
  });
}
