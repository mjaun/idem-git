import * as vscode from 'vscode';
import * as path from 'node:path';
import { Ctx, conflictCount } from './ctx';
import { debounce } from './util';

/**
 * A changed path takes its folders along, so more paths than this are not handed to VS Code:
 * `ideaGit.pathsUnknown` is set instead and the entries that depend on the paths stay enabled.
 */
const MAX_PATHS = 5000;

/**
 * Keeps the context keys up to date that the `enablement` of the commands in package.json refers to,
 * so the entries of VS Code's own menus (the Git submenu of the editor and the Explorer, the view
 * toolbars) are disabled while they cannot be used.
 *
 * A menu knows the file it was opened on (`resourcePath`), so what depends on the file is a list of paths.
 * What depends on the repository is true when it holds for one of the repositories: with several of them
 * the entry asks which one is meant.
 */
export function trackMenuContext(ctx: Ctx): vscode.Disposable {
  const sent = new Map<string, string>();
  const set = (key: string, value: unknown) => {
    const json = JSON.stringify(value);
    if (sent.get(key) === json) return;
    sent.set(key, json);
    void vscode.commands.executeCommand('setContext', `ideaGit.${key}`, value);
  };

  const update = () => {
    const repos = ctx.repos.repositories;
    const idle = repos.filter(r => r.head.operation === 'none');
    set('hasChanges', repos.some(r => r.changes.length > 0));
    set('hasTrackedChanges', repos.some(r => r.changes.some(c => c.status !== 'untracked')));
    set('hasConflicts', repos.some(r => conflictCount(r) > 0));
    set('hasRemotes', repos.some(r => r.remotes.length > 0));
    set('hasStashes', repos.some(r => !!r.stashTip));
    set('canMerge', idle.length > 0);
    set('canRebase', idle.some(r => !!r.head.branch));
    set('canUpdate', idle.some(r => !!r.head.branch && r.remotes.length > 0));

    // files with changes, and the folders they are in (up to the file system root: a folder above a repository counts too)
    const changed = new Set<string>(), rollback = new Set<string>(), addable = new Set<string>(), untracked: string[] = [];
    const withFolders = (into: Set<string>, file: string) => {
      for (let p = file; !into.has(p); p = path.dirname(p)) into.add(p);
    };
    for (const r of repos) {
      for (const c of r.changes) {
        const file = r.abs(c.path);
        withFolders(changed, file);
        if (c.status === 'untracked') { withFolders(addable, file); untracked.push(file); }
        else withFolders(rollback, file);
      }
    }
    const unknown = changed.size > MAX_PATHS;
    set('pathsUnknown', unknown);
    set('changedPaths', unknown ? [] : [...changed]);
    set('rollbackPaths', unknown ? [] : [...rollback]);
    set('addablePaths', unknown ? [] : [...addable]);
    set('untrackedFiles', unknown ? [] : untracked);
  };

  const sub = ctx.repos.onDidChange(debounce(update, 100));
  update();
  return sub;
}
