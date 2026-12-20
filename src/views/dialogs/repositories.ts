// The Repositories dialog.
import * as vscode from 'vscode';
import * as os from 'node:os';
import * as path from 'node:path';
import { Ctx } from '../../ctx';
import { showError } from '../../run';
import { channel } from '../../util';
import { RepositoriesToHost, RepositoriesToWebview } from '../../common/protocol';
import { runSetupAction as runSetupLink } from '../../actions/setup';
import { createPanel } from './panel';

let repositoriesPanel: vscode.WebviewPanel | undefined;

/**
 * "Repositories": the registered repositories, in their order and with their colours, and the unregistered
 * ones a scan of the workspace finds.
 * Changes are stored at once (in the workspace state, see `RepoManager`).
 */
export function showRepositoriesDialog(ctx: Ctx): void {
  if (repositoriesPanel) {
    repositoriesPanel.reveal();
    return;
  }

  const repos = ctx.repos;
  const panel = repositoriesPanel = createPanel(ctx, 'idemGit.repositories', 'Repositories', 'repositories');
  const page = channel<RepositoriesToWebview, RepositoriesToHost>(panel.webview);
  let disposed = false;
  let scanning = false;
  const home = os.homedir();

  /** The path as the user reads it: relative to the workspace folder it is in, with `~` for the home directory. */
  const display = (root: string) => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const folder = folders.find(f => root === f.uri.fsPath || root.startsWith(f.uri.fsPath + path.sep));
    if (folder) {
      const rel = path.relative(folder.uri.fsPath, root);
      return folders.length > 1 ? path.join(folder.name, rel) : rel || '.';
    }

    return root === home || root.startsWith(home + path.sep) ? '~' + root.slice(home.length) : root;
  };

  const send = () => {
    if (disposed) {
      return;
    }

    void page.post({
      type: 'state', auto: repos.auto, scanning, gitMissing: repos.gitMissing,
      entries: repos.entries().map(e => ({ ...e, name: path.basename(e.root), path: display(e.root) })),
    });
  };

  const scan = async () => {
    scanning = true;
    send();
    try {
      await repos.scan(true);
    } finally {
      scanning = false;
      send();
    }
  };

  const sub = repos.onDidChangeRegistration(send);

  // Git being found or lost changes what the list can tell
  let gitMissing = repos.gitMissing;
  const sub2 = repos.onDidChange(() => {
    if (repos.gitMissing !== gitMissing) {
      gitMissing = repos.gitMissing;
      send();
    }
  });

  panel.onDidDispose(() => {
    disposed = true;
    sub.dispose();
    sub2.dispose();
    if (repositoriesPanel === panel) {
      repositoriesPanel = undefined;
    }
  });

  page.onMessage(async m => {
    try {
      switch (m.type) {
        case 'ready': case 'rescan':
          await scan();
          break;
        case 'register':
          await repos.register(m.roots);
          break;
        case 'unregister':
          await repos.unregister(m.roots);
          break;
        case 'reorder':
          await repos.reorder(m.roots);
          break;
        case 'setColor':
          await repos.setColor(m.roots, m.color ?? undefined);
          break;
        case 'setAuto':
          // only switching it on looks for repositories; the switch itself is shown before that
          scanning = !!m.value;
          try {
            await repos.setAuto(!!m.value);
          } finally {
            scanning = false;
            send();
          }
          break;
        case 'add': {
          // the folder picker of File > Open Folder…
          const [uri] = (await vscode.window.showOpenDialog({
            title: 'Add Repository', openLabel: 'Add Repository', canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
            defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
          })) ?? [];
          if (!uri) {
            break;
          }

          const root = await repos.add(uri.fsPath);
          if (!root) {
            void vscode.window.showWarningMessage(`No Git repository was found in ${uri.fsPath}`);
          } else if (!disposed) {
            void page.post({ type: 'select', root });
          }
          break;
        }
        case 'setup':
          await runSetupLink(ctx, m.id);
          if (m.id === 'retry') {
            send();
          }
          break;
        case 'close':
          panel.dispose();
          break;
      }
    } catch (e) {
      send();
      void showError(ctx, 'Could not change the repositories', e);
    }
  });
}
