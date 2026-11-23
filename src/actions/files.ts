import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Repository } from '../git/repository';
import { Change, Commit } from '../git/types';
import { Ctx, run, status } from '../ctx';
import { SCHEME, openChangeDiff, revUri } from '../content';
import { plural, shortHash } from '../util';
import { savePatch } from './history';

export interface FileTarget { repo: Repository; path: string; }

export function targetOf(ctx: Ctx, uri?: vscode.Uri): FileTarget | undefined {
  const u = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (u?.scheme === SCHEME) {
    // a file at a revision (the left side of a diff, a blamed revision): the commands are about that file
    try {
      const q = JSON.parse(u.query) as { repo: string; path: string };
      const of = ctx.repos.byRoot(q.repo);
      return of && q.path ? { repo: of, path: q.path } : undefined;
    } catch { return undefined; }
  }
  if (!u || u.scheme !== 'file') return undefined;
  const repo = ctx.repos.forUri(u);
  const rel = repo?.rel(u.fsPath);
  if (!repo || rel === undefined) return undefined;
  return { repo, path: rel };
}

/** The changes of all repositories that are in or below one of the files and folders. */
export function changesUnder(ctx: Ctx, uris: vscode.Uri[]): [Repository, Change[]][] {
  const bases = uris.map(u => u.fsPath);
  const under = (file: string) => bases.some(b => file === b || file.startsWith(b.endsWith(path.sep) ? b : b + path.sep));
  return ctx.repos.repositories.map((r): [Repository, Change[]] => [r, r.changes.filter(c => under(r.abs(c.path)))]);
}

/** Rolls the changes back after one confirmation, whichever number of repositories they are in. */
export async function rollback(ctx: Ctx, groups: Iterable<[Repository, Change[]]>): Promise<void> {
  const tracked = [...groups].map(([repo, changes]): [Repository, Change[]] => [repo, changes.filter(c => c.status !== 'untracked')]).filter(g => g[1].length);
  const all = tracked.flatMap(g => g[1]);
  if (!all.length) { void vscode.window.showInformationMessage('There are no changes to discard'); return; }
  const hasAdded = all.some(c => c.status === 'added');
  const what = all.length === 1 ? all[0].path : plural(all.length, 'file') + (tracked.length > 1 ? ` in ${tracked.length} repositories` : '');
  // which files: a number alone does not tell whether it is the ones that were meant
  const names = tracked.flatMap(([repo, changes]) => changes.map(c => (tracked.length > 1 ? `${repo.name}/${c.path}` : c.path)));
  const listed = all.length === 1 ? '' : `\n\n${names.slice(0, 10).join('\n')}${names.length > 10 ? `\n… and ${names.length - 10} more` : ''}`;
  const detail = `The changes of ${what} will be discarded: ${all.length === 1 ? 'the file goes' : 'the files go'} back to the last committed state. This cannot be undone.${hasAdded ? '\n\nAdded files stay on disk as untracked files. Discard and Delete Added Files moves them to the trash, or deletes them for good where there is none (as in some remote windows).' : ''}${listed}`;
  const buttons = hasAdded ? ['Discard', 'Discard and Delete Added Files'] : ['Discard'];
  const choice = await vscode.window.showWarningMessage('Discard Changes', { modal: true, detail }, ...buttons);
  if (!choice) return;
  let done = 0;
  for (const [repo, changes] of tracked) {
    const r = await run(ctx, repo, 'Discarding changes…', () => repo.rollback(changes, choice !== 'Discard' && (p => trashFile(repo, p))), { failTitle: 'Discard failed' });
    if (r.ok) { done += changes.length; ctx.changelists.forget(repo.root, changes.map(c => c.path)); }
  }
  if (done) status(`Discarded the changes of ${plural(done, 'file')}`);
}

export async function addToVcs(ctx: Ctx, repo: Repository, paths: string[]): Promise<void> {
  await run(ctx, repo, 'Adding files to Git…', () => repo.add(paths), { failTitle: 'Adding files to Git failed' });
}

export async function addToGitignore(ctx: Ctx, repo: Repository, paths: string[], exclude = false): Promise<void> {
  const file = exclude ? path.join(repo.commonDir, 'info', 'exclude') : path.join(repo.root, '.gitignore');
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  let text = '';
  try { text = await fs.promises.readFile(file, 'utf8'); } catch { /* new file */ }
  if (text && !text.endsWith('\n')) text += '\n';
  text += paths.map(p => '/' + p).join('\n') + '\n';
  await fs.promises.writeFile(file, text);
  await repo.refresh({ status: true });
}

/**
 * Deletes files from disk after one confirmation that says so and names them, whichever number of
 * repositories they are in. They go to the trash; where there is none, deleting them for good is asked first.
 */
export async function deleteFiles(ctx: Ctx, groups: Iterable<[Repository, string[]]>): Promise<void> {
  const all = [...groups].filter(g => g[1].length);
  const names = all.flatMap(([repo, paths]) => paths.map(p => (all.length > 1 ? `${repo.name}/${p}` : p)));
  if (!names.length) return;
  const title = names.length === 1 ? `Delete "${path.basename(names[0])}" from Disk?` : `Delete ${names.length} Files from Disk?`;
  const listed = `${names.slice(0, 10).join('\n')}${names.length > 10 ? `\n… and ${names.length - 10} more` : ''}`;
  const ok = await vscode.window.showWarningMessage(title, { modal: true, detail: `${listed}\n\n${names.length === 1 ? 'The file is' : 'The files are'} moved to the trash.` }, 'Delete');
  if (!ok) return;
  const files = all.flatMap(([repo, paths]) => paths.map(p => ({ uri: vscode.Uri.file(repo.abs(p)), name: p })));
  const noTrash: typeof files = [];
  for (const f of files) {
    try { await vscode.workspace.fs.delete(f.uri, { useTrash: true, recursive: true }); } catch { noTrash.push(f); }
  }
  const failed: string[] = [];
  if (noTrash.length) {
    const what = noTrash.length === 1 ? `"${path.basename(noTrash[0].name)}"` : plural(noTrash.length, 'file');
    const forGood = await vscode.window.showWarningMessage(`Delete ${what} Permanently?`, {
      modal: true, detail: `${what} could not be moved to the trash. Deleting ${noTrash.length === 1 ? 'it' : 'them'} permanently cannot be undone.`,
    }, 'Delete Permanently');
    for (const f of forGood ? noTrash : []) {
      try { await vscode.workspace.fs.delete(f.uri, { useTrash: false, recursive: true }); } catch { failed.push(f.name); }
    }
  }
  for (const [repo] of all) await repo.refresh({ status: true });
  if (failed.length) void vscode.window.showErrorMessage(`Could not delete ${failed.length === 1 ? failed[0] : plural(failed.length, 'file')}`);
}

export async function createPatchFromChanges(_ctx: Ctx, repo: Repository, changes: Change[]): Promise<void> {
  const untracked = changes.filter(c => c.status === 'untracked').map(c => c.path);
  if (untracked.length) await repo.run(['add', '-N', '--', ...untracked]);
  try {
    const paths = changes.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
    const patch = await repo.diffPatch(paths);
    await savePatch(repo, patch, 'local_changes');
  } finally {
    if (untracked.length) await repo.run(['reset', '-q', '--', ...untracked]).catch(() => undefined);
  }
}

// ------------------------------------------------------------------ current file

export function showHistory(ctx: Ctx, t: FileTarget): void {
  // the root of the repository is '.' as in the path filter of the Log: Git refuses an empty pathspec
  ctx.openLogTab(t.repo, `History: ${path.posix.basename(t.path) || t.repo.name}`, { paths: [t.path || '.'], follow: true }, 'history');
}

export async function compareWithSame(_ctx: Ctx, t: FileTarget): Promise<void> {
  const change = t.repo.changes.find(c => c.path === t.path) ?? { path: t.path, status: 'modified' as const };
  await openChangeDiff(t.repo, change, 'HEAD', undefined, { preview: false });
}

export async function compareWithBranch(_ctx: Ctx, t: FileTarget): Promise<void> {
  const repo = t.repo;
  const items = [
    ...repo.localBranches.map(b => ({ label: `$(git-branch) ${b.name}`, ref: b.name })),
    ...repo.remoteBranches.map(b => ({ label: `$(git-branch) ${b.name}`, ref: b.name })),
    ...repo.tags.map(b => ({ label: `$(tag) ${b.name}`, ref: b.name })),
  ];
  const sel = await vscode.window.showQuickPick(items, { title: 'Select Branch to Compare', placeHolder: 'Branch or tag' });
  if (!sel) return;
  await vscode.commands.executeCommand('vscode.diff', revUri(repo, sel.ref, t.path), vscode.Uri.file(repo.abs(t.path)),
    `${path.posix.basename(t.path)} (${sel.ref} ↔ Local)`, { preview: false });
}

export async function compareWithRevision(_ctx: Ctx, t: FileTarget): Promise<void> {
  const repo = t.repo;
  const commits = await repo.log({ paths: [t.path], follow: true }, 0, 500);
  if (!commits.length) { void vscode.window.showInformationMessage('The file has no history'); return; }
  const items = commits.map((c: Commit) => ({
    label: c.subject, description: `${shortHash(c.hash)}  ${c.author}`, detail: new Date(c.authorDate * 1000).toLocaleString(), commit: c,
  }));
  const sel = await vscode.window.showQuickPick(items, { title: `File History: ${path.posix.basename(t.path)}`, matchOnDescription: true, placeHolder: 'Select commit to compare with' });
  if (!sel) return;
  await vscode.commands.executeCommand('vscode.diff', revUri(repo, sel.commit.hash, t.path), vscode.Uri.file(repo.abs(t.path)),
    `${path.posix.basename(t.path)} (${shortHash(sel.commit.hash)} ↔ Local)`, { preview: false });
}

/** Asks before "Restore from Commit" replaces (`take`) and deletes (`remove`) working tree files. */
export async function confirmRestore(repo: Repository, take: string[], remove: string[], from: string): Promise<boolean> {
  const exists = (p: string) => fs.existsSync(repo.abs(p));
  const overwritten = take.filter(exists), deleted = remove.filter(exists);
  if (!overwritten.length && !deleted.length) return true; // only brings missing files back
  const name = (ps: string[]) => (ps.length === 1 ? ps[0] : plural(ps.length, 'file'));
  const parts: string[] = [];
  if (overwritten.length) parts.push(`${name(overwritten)} will be overwritten with the content from ${from}; uncommitted changes will be lost.`);
  if (deleted.length) parts.push(`${name(deleted)} ${deleted.length === 1 ? 'does' : 'do'} not exist in ${from} and will be moved to the trash.`);
  return !!(await vscode.window.showWarningMessage('Restore from Commit', { modal: true, detail: parts.join('\n') }, 'Restore'));
}

/** Removes a working tree file through the trash where there is one. */
export async function trashFile(repo: Repository, p: string): Promise<void> {
  const uri = vscode.Uri.file(repo.abs(p));
  if (!fs.existsSync(uri.fsPath)) return;
  try {
    await vscode.workspace.fs.delete(uri, { useTrash: true, recursive: false });
  } catch {
    await vscode.workspace.fs.delete(uri, { useTrash: false, recursive: false });
  }
}

/** "Restore from Commit": overwrite the working tree files with their content at a revision. */
export async function getFromRevision(ctx: Ctx, repo: Repository, rev: string, changes: Change[]): Promise<void> {
  const remove = changes.filter(c => c.status === 'deleted').map(c => c.path);
  const take = changes.filter(c => c.status !== 'deleted').map(c => c.path);
  if (!(await confirmRestore(repo, take, remove, shortHash(rev)))) return;
  await run(ctx, repo, 'Restoring from commit…', async () => {
    for (const p of remove) await trashFile(repo, p);
    for (const p of take) {
      const buf = await repo.show(rev, p);
      await fs.promises.mkdir(path.dirname(repo.abs(p)), { recursive: true });
      await fs.promises.writeFile(repo.abs(p), buf);
    }
  }, { failTitle: 'Restore from commit failed' });
}

/** "Revert Selected Changes" of a commit: apply the reverse patch of those files to the working tree. */
export async function revertSelectedChanges(ctx: Ctx, repo: Repository, commit: Commit, changes: Change[]): Promise<void> {
  const parent = commit.parents[0];
  const paths = changes.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
  const r = await run(ctx, repo, 'Reverting changes…', async () => {
    const args = parent ? ['diff', '--binary', parent, commit.hash, '--', ...paths] : ['show', '--binary', '--format=', commit.hash, '--', ...paths];
    const patch = (await repo.run(args, { silent: true })).stdout;
    await repo.applyPatch(patch, { reverse: true, threeWay: true });
    await repo.run(['reset', '-q', '--', ...paths], { okCodes: [1] });
  }, { failTitle: 'Could not revert the changes', operation: 'Revert' });
  if (r.ok) status(`Reverted ${plural(changes.length, 'change')} from ${shortHash(commit.hash)}`);
}

export async function cherryPickSelectedChanges(ctx: Ctx, repo: Repository, commit: Commit, changes: Change[]): Promise<void> {
  const parent = commit.parents[0];
  const paths = changes.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
  const r = await run(ctx, repo, 'Applying changes…', async () => {
    const args = parent ? ['diff', '--binary', parent, commit.hash, '--', ...paths] : ['show', '--binary', '--format=', commit.hash, '--', ...paths];
    const patch = (await repo.run(args, { silent: true })).stdout;
    await repo.applyPatch(patch, { threeWay: true });
    await repo.run(['reset', '-q', '--', ...paths], { okCodes: [1] });
  }, { failTitle: 'Could not apply the changes', operation: 'Cherry-pick' });
  if (r.ok) status(`Applied ${plural(changes.length, 'change')} from ${shortHash(commit.hash)}`);
}
