// "Select in Tree…" of the Paths filter of the Git Log.
import * as vscode from 'vscode';
import { Ctx } from '../../ctx';
import { showError } from '../../run';
import { Repository } from '../../git/repository';
import { channel } from '../../util';
import { PathSel, PathsToHost, PathsToWebview } from '../../common/protocol';
import { createPanel } from './panel';

let pathsPanel: vscode.WebviewPanel | undefined;

/**
 * "Select in Tree…": the tracked files of the repositories as a tree with checkboxes, in an editor tab
 * (the Git Log is often too low for a tree). `selected` is ticked at first; `onSelect` gets the ticked paths.
 */
export function showPathsDialog(
  ctx: Ctx, repos: Repository[], selected: PathSel[], onSelect: (paths: PathSel[]) => void,
): void {
  pathsPanel?.dispose();

  const trees = Promise.all(repos.map(async r => ({ root: r.root, name: r.name, files: await r.trackedFiles() })));
  trees.catch(() => undefined); // reported when the page asks for them

  const panel = pathsPanel = createPanel(ctx, 'idemGit.paths', 'Select Paths to Filter by', 'paths');
  panel.onDidDispose(() => {
    if (pathsPanel === panel) {
      pathsPanel = undefined;
    }
  });

  const page = channel<PathsToWebview, PathsToHost>(panel.webview);
  page.onMessage(async m => {
    try {
      if (m.type === 'ready') {
        void page.post({ type: 'state', repos: await trees, selected });
      } else if (m.type === 'select') {
        panel.dispose();
        onSelect(m.paths);
      } else if (m.type === 'cancel') {
        panel.dispose();
      }
    } catch (e) {
      panel.dispose();
      void showError(ctx, 'Could not list the files', e);
    }
  });
}
