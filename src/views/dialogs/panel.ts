import * as vscode from 'vscode';
import { Ctx } from '../../ctx';
import { Repository } from '../../git/repository';
import { Change } from '../../common/types';
import { setupWebview } from '../iconTheme';
import { openChangeDiff } from '../../content';

/** A dialog of the extension: a webview in an editor tab, with the script of its page. */
export function createPanel(ctx: Ctx, id: string, title: string, script: string): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(id, title, { viewColumn: vscode.ViewColumn.Active }, {
    enableScripts: true, retainContextWhenHidden: true,
  });
  panel.iconPath = new vscode.ThemeIcon('git-commit') as any;

  const setup = setupWebview(panel.webview, ctx.context.extensionUri, script, title);
  panel.onDidDispose(() => setup.dispose());

  return panel;
}

/**
 * Diffs of the files listed in a dialog. They open beside the dialog and leave it the focus, so that the
 * dialog is not buried under them, and they go away with the dialog (unless the user kept the tab).
 */
export function dialogDiffs(
  panel: vscode.WebviewPanel,
): (repo: Repository, change: Change, from: string | undefined, to: string) => Promise<void> {
  const opened = new Set<string>();
  const key = (left: vscode.Uri, right: vscode.Uri) => `${left.toString()}\n${right.toString()}`;

  panel.onDidDispose(() => {
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs)
      .filter(t => t.isPreview && t.input instanceof vscode.TabInputTextDiff && opened.has(key(t.input.original, t.input.modified)));
    if (tabs.length) {
      void vscode.window.tabGroups.close(tabs, true).then(undefined, () => undefined);
    }
  });

  return async (repo, change, from, to) => {
    const { left, right } = await openChangeDiff(repo, change, from, to, {
      preview: true,
      preserveFocus: true,
      viewColumn: vscode.ViewColumn.Beside,
    });
    opened.add(key(left, right));
  };
}
