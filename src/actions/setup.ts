import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Ctx } from '../ctx';
import { showError } from '../run';
import { status } from '../util';
import { git } from '../git/exec';
import { Repository } from '../git/repository';
import { isGitRoot } from '../repos/repoScan';
import type { SetupState } from '../common/protocol';

export const GIT_MISSING = 'Git is not installed. Install Git and add it to the PATH, or point the git.path setting to its executable.';
const DOWNLOAD = 'Download Git';
const OPEN_SETTING = 'Open Setting';
const CREATE = 'Create Git Repository…';
const CLONE = 'Clone Repository…';
const REPOSITORIES = 'Repositories…';

export function downloadGit(): void {
  void vscode.env.openExternal(vscode.Uri.parse('https://git-scm.com/downloads'));
}

export function openGitPathSetting(): void {
  void vscode.commands.executeCommand('workbench.action.openSettings', 'git.path');
}

/** Tells that Git cannot be run. A changed `git.path` is picked up without a reload. */
export function reportGitMissing(): void {
  void vscode.window.showErrorMessage(GIT_MISSING, DOWNLOAD, OPEN_SETTING).then(c => {
    if (c === DOWNLOAD) {
      downloadGit();
    } else if (c === OPEN_SETTING) {
      openGitPathSetting();
    }
  });
}

/** Says why a command has no repository to act on, and offers the ways to get one. */
export function noRepository(ctx: Ctx): void {
  if (ctx.repos.gitMissing) {
    reportGitMissing();
    return;
  }

  void vscode.window.showInformationMessage('No Git repository is registered in the workspace', CREATE, CLONE, REPOSITORIES).then(c => {
    if (c === CREATE) {
      void vscode.commands.executeCommand('idemGit.init');
    } else if (c === CLONE) {
      void vscode.commands.executeCommand('idemGit.clone');
    } else if (c === REPOSITORIES) {
      void vscode.commands.executeCommand('idemGit.repositories');
    }
  });
}

const workspaceFolders = () => (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
const isUnder = (dir: string, parent: string) => dir === parent || dir.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/**
 * Makes the extension work with a repository that was just created or cloned: inside the workspace it is
 * registered; elsewhere (the registrations are those of the workspace) opening its folder is offered.
 */
async function adopt(ctx: Ctx, dir: string, done: string): Promise<void> {
  if (workspaceFolders().some(f => isUnder(dir, f))) {
    await ctx.repos.add(dir);
    status(done);
    return;
  }

  const OPEN = 'Open', NEW_WINDOW = 'Open in New Window';
  const c = await vscode.window.showInformationMessage(`${done}. Open the folder to work with it?`, OPEN, NEW_WINDOW);
  if (c) {
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), { forceNewWindow: c === NEW_WINDOW });
  }
}

/** Create Git Repository… (`git init`), in the given folder or one the user selects. */
export async function createRepository(ctx: Ctx, folder?: vscode.Uri): Promise<void> {
  if (ctx.repos.gitMissing) {
    reportGitMissing();
    return;
  }

  if (!folder) {
    [folder] = (await vscode.window.showOpenDialog({
      title: 'Create Git Repository', openLabel: 'Create Repository', canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    })) ?? [];
    if (!folder) {
      return;
    }
  }

  const dir = folder.fsPath;
  if (await isGitRoot(dir)) {
    // nothing to create: `git init` would only reinitialise it
    await adopt(ctx, dir, `${dir} is already a Git repository`);
    return;
  }

  const around = await Repository.open(dir);
  if (around) {
    const c = await vscode.window.showWarningMessage(
      `The selected directory ${dir} is already under Git.`,
      { modal: true, detail: `It is part of the repository ${around.root}. Create a new Git repository inside it?` }, 'Create');
    if (c !== 'Create') {
      return;
    }
  }

  try {
    await git(dir, ['init']);
  } catch (e) {
    void showError(ctx, 'Could not create the Git repository', e);
    return;
  }

  await adopt(ctx, dir, `Git repository created in ${dir}`);
}

/** The directory name `git clone` would choose for a URL. */
export function cloneDirectoryName(url: string): string {
  const name = url.trim().replace(/[/\\]+$/, '').replace(/\.git$/i, '').split(/[/\\:]/).pop() ?? '';
  return name.replace(/[<>:"|?*]/g, '');
}

/** Clone Repository…: asks for the URL, the parent directory and the directory name. */
export async function cloneRepository(ctx: Ctx): Promise<void> {
  if (ctx.repos.gitMissing) {
    reportGitMissing();
    return;
  }

  const title = 'Clone Repository';
  const url = (await vscode.window.showInputBox({
    title,
    prompt: 'Repository URL',
    placeHolder: 'https://example.com/team/project.git or git@example.com:team/project.git',
    ignoreFocusOut: true,
    validateInput: v => (v.trim() ? undefined : 'Enter the URL of the repository'),
  }))?.trim();
  if (!url) {
    return;
  }

  const first = workspaceFolders()[0];
  const [parentUri] = (await vscode.window.showOpenDialog({
    title: 'Clone Repository: Parent Directory',
    openLabel: 'Select as Parent Directory',
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    defaultUri: vscode.Uri.file(first ? path.dirname(first) : os.homedir()),
  })) ?? [];
  if (!parentUri) {
    return;
  }

  const parent = parentUri.fsPath;

  const occupied = (name: string) => {
    try {
      return fs.readdirSync(path.join(parent, name)).length > 0;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  };

  const name = (await vscode.window.showInputBox({
    title, prompt: `Directory name in ${parent}`, value: cloneDirectoryName(url), ignoreFocusOut: true,
    validateInput: v => {
      const n = v.trim();
      if (!n) {
        return 'Enter the name of the directory to clone into';
      }
      if (/[/\\]/.test(n) || n === '.' || n === '..') {
        return 'Enter a directory name, not a path';
      }
      return occupied(n) ? `The directory ${path.join(parent, n)} already exists and is not empty` : undefined;
    },
  }))?.trim();
  if (!name) {
    return;
  }

  const dir = path.join(parent, name);
  let cancelled = false;

  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Cloning ${url}…`, cancellable: true },
      (_p, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => {
          cancelled = true;
          abort.abort();
        });

        return git(parent, ['clone', url, dir], { signal: abort.signal });
      },
    );
  } catch (e) {
    if (!cancelled) {
      void showError(ctx, 'Clone failed', e);
    }
    return;
  }

  await adopt(ctx, dir, `Cloned ${url} into ${dir}`);
}

export function setupState(ctx: Ctx): SetupState {
  const hasFolder = !!vscode.workspace.workspaceFolders?.length;
  const searching = hasFolder && ctx.repos.searching && !ctx.repos.repositories.length;
  return { gitMissing: ctx.repos.gitMissing, hasFolder, ...(searching ? { searching } : {}) };
}

/** The links of the views' empty state. */
export async function runSetupAction(ctx: Ctx, id: string): Promise<void> {
  switch (id) {
    case 'init':
      await vscode.commands.executeCommand('idemGit.init');
      break;
    case 'clone':
      await vscode.commands.executeCommand('idemGit.clone');
      break;
    case 'repositories':
      await vscode.commands.executeCommand('idemGit.repositories');
      break;
    case 'openFolder':
      await vscode.commands.executeCommand('workbench.action.files.openFolder');
      break;
    case 'downloadGit':
      downloadGit();
      break;
    case 'gitPath':
      openGitPathSetting();
      break;
    // looks for Git again
    case 'retry':
      await ctx.repos.scan();
      break;
  }
}
