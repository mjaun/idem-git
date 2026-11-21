import * as vscode from 'vscode';
import * as path from 'node:path';
import { Ctx, conflictCount } from './ctx';
import { debounce } from './util';
import type { Shelf } from './actions/stash';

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
export function trackMenuContext(ctx: Ctx, shelf: Shelf): vscode.Disposable {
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
    set('severalRepositories', repos.length > 1);
    set('canMerge', idle.length > 0);
    set('canRebase', idle.some(r => !!r.head.branch));
    set('canUpdate', idle.some(r => !!r.head.branch && r.remotes.length > 0));
    set('operationInProgress', idle.length < repos.length);
    set('rebaseInProgress', repos.some(r => r.head.operation === 'rebase'));
    // Shelve Silently shelves the tracked changes of the active changelist
    const active = ctx.changelists.active.id;
    set('canShelve', repos.some(r => r.changes.some(c => c.status !== 'untracked' && ctx.changelists.listOf(r.root, c.path) === active)));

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

  let shelfCheck = 0;
  const updateShelves = async () => {
    const check = ++shelfCheck;
    const lists = await Promise.all(ctx.repos.repositories.map(r => shelf.list(r)));
    if (check === shelfCheck) set('hasShelves', lists.some(l => l.length > 0));
  };

  // Show History for Selection is for the file whose editor has the selection, wherever the menu is opened
  const updateSelection = () => {
    const ed = vscode.window.activeTextEditor;
    set('selectionFiles', ed && !ed.selection.isEmpty && ed.document.uri.scheme === 'file' ? [ed.document.uri.fsPath] : []);
  };

  const later = debounce(update, 100);
  const subs = [
    ctx.repos.onDidChange(() => { later(); void updateShelves(); }),
    ctx.changelists.onDidChange(later),
    shelf.onDidChange(() => void updateShelves()),
    vscode.window.onDidChangeActiveTextEditor(updateSelection),
    vscode.window.onDidChangeTextEditorSelection(updateSelection),
  ];
  update();
  void updateShelves();
  updateSelection();
  return vscode.Disposable.from(...subs);
}
