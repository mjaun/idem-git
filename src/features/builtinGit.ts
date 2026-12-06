import * as vscode from 'vscode';

const DONT_ASK_KEY = 'idemGit.builtinGit.dontAsk';
export const DISABLE = 'Disable';
export const DONT_ASK = "Don't Ask Again";

/** Whether VS Code's built-in Git extension is at work: installed, enabled and not switched off by `git.enabled`. */
export function builtinGitEnabled(): boolean {
  return !!vscode.extensions.getExtension('vscode.git') && vscode.workspace.getConfiguration('git').get('enabled', true);
}

/**
 * VS Code's built-in Git extension shows the same repositories a second time (Source Control view, gutter,
 * status bar, file decorations). On startup this offers to switch it off through its `git.enabled` setting,
 * which the built-in extension applies without a reload. An extension cannot disable another extension itself.
 * Closing the notification asks again on the next start.
 */
export async function offerToDisableBuiltinGit(context: vscode.ExtensionContext): Promise<void> {
  if (context.globalState.get(DONT_ASK_KEY, false)) {
    return;
  }
  if (!vscode.extensions.getExtension('vscode.git')) {
    return; // disabled as an extension, or not there at all
  }

  const config = vscode.workspace.getConfiguration('git');
  if (!config.get('enabled', true)) {
    return;
  }

  const answer = await vscode.window.showInformationMessage(
    'VS Code\'s built-in Git extension is enabled and shows the same repositories as Idem Git. Disable it?',
    DISABLE, DONT_ASK,
  );
  if (answer === DISABLE) {
    // a workspace (folder) value overrides the user setting: clear that too, or Git stays on here
    const set = config.inspect<boolean>('enabled');
    await config.update('enabled', false, vscode.ConfigurationTarget.Global);
    if (set?.workspaceValue) {
      await config.update('enabled', undefined, vscode.ConfigurationTarget.Workspace);
    }
  } else if (answer === DONT_ASK) {
    await context.globalState.update(DONT_ASK_KEY, true);
  }
}
