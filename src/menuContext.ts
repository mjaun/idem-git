import * as vscode from 'vscode';
import * as path from 'node:path';
import { Ctx, conflictCount } from './ctx';
import { debounce } from './util';
import type { Shelf } from './actions/stash';
import type { Repository } from './git/repository';
import { isAddable } from './git/types';

/**
 * A changed path takes its folders along, so more paths than this are not handed to VS Code:
 * `ideaGit.pathsUnknown` is set instead and the entries that depend on the paths stay enabled.
 */
const MAX_PATHS = 5000;

/** The files and folders VS Code has shown that are remembered, to tell those that are not under version control. */
const MAX_SHOWN = 20000;

/**
 * Whether the Git entries are of no use for a file or folder: it is in none of the repositories, or Git ignores
 * it there. A folder above a repository is not such a one: its entries are about the repositories inside.
 */
export function isUnversioned(repos: readonly Repository[], file: string): boolean {
  let best: Repository | undefined, rel: string | undefined;
  for (const r of repos) {
    if (r.rel(file) !== undefined && (!best || r.root.length > best.root.length)) { best = r; rel = r.rel(file); }
    else if (isInside(r.root, file)) return false;
  }
  return !best || best.isIgnored(rel!);
}

function isInside(file: string, folder: string): boolean {
  const r = path.relative(folder, file);
  return !!r && !r.startsWith('..') && !path.isAbsolute(r);
}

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
        if (isAddable(c)) withFolders(addable, file);
        if (c.status === 'untracked') untracked.push(file);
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

  // The files and folders that are not under version control: Git ignores them, or they are in no repository.
  // A menu tells its file only to the `when` of its entries, which can look a path up in a list but cannot ask:
  // the list holds the paths VS Code has shown so far. It asks for the decoration of each file it shows
  // (Explorer, tabs), and the files of the editors are added.
  const shown = new Set<string>();
  const updateUnversioned = () => {
    const paths: string[] = [];
    for (const p of shown) if (isUnversioned(ctx.repos.repositories, p)) paths.push(p);
    // the paths shown last are the ones a menu is opened on
    set('unversionedPaths', paths.slice(-MAX_PATHS));
  };
  const unversionedLater = debounce(updateUnversioned, 30);
  const show = (uri: vscode.Uri | undefined) => {
    if (uri?.scheme !== 'file' || shown.has(uri.fsPath)) return;
    shown.add(uri.fsPath);
    if (shown.size > MAX_SHOWN) for (const old of shown) { shown.delete(old); break; }
    unversionedLater();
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
    ctx.repos.onDidChange(() => { later(); unversionedLater(); void updateShelves(); }),
    vscode.window.registerFileDecorationProvider({ provideFileDecoration: uri => { show(uri); return undefined; } }),
    vscode.workspace.onDidOpenTextDocument(d => show(d.uri)),
    ctx.changelists.onDidChange(later),
    shelf.onDidChange(() => void updateShelves()),
    vscode.window.onDidChangeActiveTextEditor(updateSelection),
    vscode.window.onDidChangeTextEditorSelection(updateSelection),
  ];
  update();
  vscode.workspace.textDocuments.forEach(d => show(d.uri));
  updateUnversioned();
  void updateShelves();
  updateSelection();
  return vscode.Disposable.from(...subs);
}
