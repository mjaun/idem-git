import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Repository } from '../git/repository';
import { Change, Commit } from '../common/types';
import { Ctx } from '../ctx';
import { isGitError, run } from '../run';
import { SCHEME, openChangeDiff, revUri } from '../content';
import { plural, shortHash, status } from '../util';
import { savePatch } from './history';
import { hasTrash } from '../trash';

export interface FileTarget { repo: Repository; path: string; }

export function targetOf(ctx: Ctx, uri?: vscode.Uri): FileTarget | undefined {
  const u = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (u?.scheme === SCHEME) {
    // a file at a revision (the left side of a diff, a blamed revision): the commands are about that file
    try {
      const q = JSON.parse(u.query) as { repo: string; path: string };
      const of = ctx.repos.byRoot(q.repo);
      return of && q.path ? { repo: of, path: q.path } : undefined;
    } catch {
      return undefined;
    }
  }

  if (!u || u.scheme !== 'file') {
    return undefined;
  }

  const repo = ctx.repos.forUri(u);
  const rel = repo?.rel(u.fsPath);
  if (!repo || rel === undefined) {
    return undefined;
  }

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
  const tracked = [...groups]
    .map(([repo, changes]): [Repository, Change[]] => [repo, changes.filter(c => c.status !== 'untracked')])
    .filter(g => g[1].length);
  const all = tracked.flatMap(g => g[1]);
  if (!all.length) {
    void vscode.window.showInformationMessage('There are no changes to discard');
    return;
  }

  const hasAdded = all.some(c => c.status === 'added');
  const what = all.length === 1
    ? all[0].path
    : plural(all.length, 'file') + (tracked.length > 1 ? ` in ${tracked.length} repositories` : '');

  // which files: a number alone does not tell whether it is the ones that were meant
  const names = tracked.flatMap(([repo, changes]) => changes.map(c => (tracked.length > 1 ? `${repo.name}/${c.path}` : c.path)));
  const listed = all.length === 1 ? '' : `\n\n${names.slice(0, 10).join('\n')}${names.length > 10 ? `\n… and ${names.length - 10} more` : ''}`;
  const deletes = hasAdded && (await hasTrash())
    ? 'moves them to the trash'
    : 'deletes them permanently';
  const detail = `The changes of ${what} will be discarded: ${all.length === 1 ? 'the file goes' : 'the files go'} back to the last committed state. This cannot be undone.${hasAdded ? `\n\nAdded files stay on disk as untracked files. Discard and Delete Added Files ${deletes}.` : ''}${listed}`;

  const buttons = hasAdded ? ['Discard', 'Discard and Delete Added Files'] : ['Discard'];
  const choice = await vscode.window.showWarningMessage('Discard Changes', { modal: true, detail }, ...buttons);
  if (!choice) {
    return;
  }

  let done = 0;
  for (const [repo, changes] of tracked) {
    const r = await run(
      ctx,
      repo,
      'Discarding changes…',
      () => repo.rollback(changes, choice !== 'Discard' && (p => trashFile(repo, p))),
      { failTitle: 'Discard failed' },
    );
    if (r.ok) {
      done += changes.length;
    }
  }

  if (done) {
    status(`Discarded the changes of ${plural(done, 'file')}`);
  }
}

export async function addToVcs(ctx: Ctx, repo: Repository, paths: string[]): Promise<void> {
  await run(ctx, repo, 'Adding files to Git…', () => repo.add(paths), { failTitle: 'Adding files to Git failed' });
}

export async function addToGitignore(ctx: Ctx, repo: Repository, paths: string[], exclude = false): Promise<void> {
  const file = exclude ? path.join(repo.commonDir, 'info', 'exclude') : path.join(repo.root, '.gitignore');
  await fs.promises.mkdir(path.dirname(file), { recursive: true });

  let text = '';
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch { /* new file */ }

  if (text && !text.endsWith('\n')) {
    text += '\n';
  }

  text += paths.map(p => '/' + p).join('\n') + '\n';
  await fs.promises.writeFile(file, text);
  await repo.refresh({ status: true });
}

/**
 * Add to .gitignore of a file or folder.
 * - The files below it that Git does not know are ignored. A folder Git knows no file of is ignored as a whole,
 *   so that what is created in it later is ignored too.
 * - Without such files, what Git knows is taken out of the repository and ignored: see untrackAndIgnore.
 */
export async function ignoreTarget(ctx: Ctx, t: FileTarget, exclude = false): Promise<void> {
  const below = t.path ? t.path + '/' : '';
  const inside = t.repo.changes.filter(c => c.path === t.path || c.path.startsWith(below));
  const untracked = inside.filter(c => c.status === 'untracked').map(c => c.path);
  const tracked = t.path ? await t.repo.trackedFilesIn(t.path) : [];

  if (untracked.length) {
    const wholeFolder = !!t.path && untracked[0] !== t.path && !tracked.length;
    await addToGitignore(ctx, t.repo, wholeFolder ? [below] : untracked, exclude);
  } else if (tracked.length) {
    if (inside.some(c => c.status === 'conflict')) {
      void vscode.window.showWarningMessage('Cannot ignore a file with conflicts: resolve them first');
      return;
    }

    const isFile = tracked.length === 1 && tracked[0] === t.path;
    await untrackAndIgnore(ctx, t.repo, tracked, isFile ? t.path : below, exclude);
  } else {
    void vscode.window.showInformationMessage('There are no files to ignore');
  }
}

/**
 * Add to .gitignore of files Git knows: they are taken out of the index and ignored, and stay on disk. The next
 * commit deletes them from the repository, which is asked first; a file that was only added is in no commit yet.
 * `folder` is given when the files are all that Git knows of a folder: the folder is ignored as a whole.
 */
export async function untrackAndIgnore(ctx: Ctx, repo: Repository, paths: string[], folder?: string, exclude = false): Promise<void> {
  if (!paths.length) {
    return;
  }

  const added = new Set(repo.changes.filter(c => c.status === 'added').map(c => c.path));
  const committed = paths.filter(p => !added.has(p));
  if (committed.length) {
    const one = committed.length === 1 && !folder?.endsWith('/');
    const name = folder?.endsWith('/') ? folder.slice(0, -1) : committed[0];
    const title = one ? `Stop Tracking "${path.basename(name)}"?`
      : folder?.endsWith('/') ? `Stop Tracking the ${plural(committed.length, 'File')} in "${path.basename(name)}"?`
      : `Stop Tracking ${committed.length} Files?`;
    const listed = `${committed.slice(0, 10).join('\n')}${committed.length > 10 ? `\n… and ${committed.length - 10} more` : ''}`;
    const [it, is, stays] = committed.length === 1 ? ['The file', 'is', 'stays'] : ['The files', 'are', 'stay'];
    const detail = `${listed}\n\n${it} ${stays} on disk and ${is} added to ${exclude ? '.git/info/exclude' : '.gitignore'}. The next commit deletes ${committed.length === 1 ? 'it' : 'them'} from the repository.`;

    const ok = await vscode.window.showWarningMessage(title, { modal: true, detail }, 'Stop Tracking');
    if (!ok) {
      return;
    }
  }

  const r = await run(
    ctx,
    repo,
    'Removing files from the index…',
    () => repo.untrack(folder?.endsWith('/') ? [folder.slice(0, -1)] : paths),
    { failTitle: 'Stop tracking failed' },
  );
  if (r.ok) {
    await addToGitignore(ctx, repo, folder ? [folder] : paths, exclude);
  }
}

/** What one call deletes: a file, or a folder with all that is in it. `files`: how many of the files to delete it stands for. */
interface DeleteTarget { uri: vscode.Uri; name: string; files: number; }

/**
 * What to delete so that the files are gone: a folder in which there is nothing but files to delete is
 * deleted as a whole, in one step instead of one per file (a move to the trash takes its time, and thousands
 * of them take minutes). A folder with anything else in it (unchanged or ignored files, an empty folder, a
 * repository) keeps that: its files are deleted one by one.
 */
export async function deleteTargets(repo: Repository, paths: string[]): Promise<DeleteTarget[]> {
  const wanted = new Set(paths);
  const parents = new Set<string>();
  for (const p of paths) {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) {
      parents.add(p.slice(0, i));
    }
  }

  const target = (rel: string, files: number): DeleteTarget => ({ uri: vscode.Uri.file(repo.abs(rel)), name: rel, files });
  const found = new Set<string>();

  /** The targets in a folder, and whether they are all there is in it. */
  const walk = async (dir: string): Promise<{ targets: DeleteTarget[]; whole: boolean; files: number }> => {
    const targets: DeleteTarget[] = [];
    let whole = true, files = 0;

    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(repo.abs(dir), { withFileTypes: true });
    } catch {
      whole = false;
    }

    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (wanted.has(rel)) {
        found.add(rel);
        targets.push(target(rel, 1));
        files++;
      } else if (e.isDirectory() && parents.has(rel)) {
        const sub = await walk(rel);
        files += sub.files;
        if (sub.whole) {
          targets.push(target(rel, sub.files));
        } else {
          whole = false;
          targets.push(...sub.targets);
        }
      } else {
        whole = false;
      }
    }

    return { targets, whole: whole && entries.length > 0, files };
  };

  const { targets } = await walk('');

  // what the walk did not meet under its name (a file system that ignores case) is deleted on its own
  for (const p of paths) {
    if (!found.has(p) && fs.existsSync(repo.abs(p))) {
      targets.push(target(p, 1));
    }
  }

  return targets;
}

/** Deletes the targets, some at a time, and answers the ones that could not be deleted. */
async function deleteAll(targets: DeleteTarget[], useTrash: boolean): Promise<DeleteTarget[]> {
  const failed: DeleteTarget[] = [];
  let next = 0;

  const worker = async () => {
    while (next < targets.length) {
      const t = targets[next++];
      try {
        await vscode.workspace.fs.delete(t.uri, { useTrash, recursive: true });
      } catch {
        failed.push(t);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(8, targets.length) }, worker));
  return failed;
}

/**
 * Deletes files from disk after one confirmation that says so and names them, whichever number of
 * repositories they are in. They go to the trash, and the confirmation says so; in a window without one it
 * asks to delete them permanently instead. What fails to go to the trash is asked about before it is
 * deleted for good.
 */
export async function deleteFiles(ctx: Ctx, groups: Iterable<[Repository, string[]]>): Promise<void> {
  const all = [...groups].filter(g => g[1].length);
  const names = all.flatMap(([repo, paths]) => paths.map(p => (all.length > 1 ? `${repo.name}/${p}` : p)));
  if (!names.length) {
    return;
  }

  const title = names.length === 1 ? `Delete "${path.basename(names[0])}" from Disk?` : `Delete ${names.length} Files from Disk?`;
  const listed = `${names.slice(0, 10).join('\n')}${names.length > 10 ? `\n… and ${names.length - 10} more` : ''}`;
  const one = names.length === 1;
  const trash = await hasTrash();
  const fate = trash
    ? `${one ? 'The file is' : 'The files are'} moved to the trash.`
    : `${one ? 'The file is' : 'The files are'} deleted permanently. This cannot be undone.`;
  const ok = await vscode.window.showWarningMessage(
    title,
    { modal: true, detail: `${listed}\n\n${fate}` },
    trash ? 'Delete' : 'Delete Permanently',
  );
  if (!ok) {
    return;
  }

  const progress = <T>(fn: () => Promise<T>) =>
    vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Deleting files…' }, fn);
  const rest = await progress(async () =>
    deleteAll((await Promise.all(all.map(([repo, paths]) => deleteTargets(repo, paths)))).flat(), trash));

  // not moved to the trash, or not deleted where there is none
  const noTrash = trash ? rest : [];
  let failed = trash ? [] : rest;
  if (noTrash.length) {
    const count = noTrash.reduce((n, t) => n + t.files, 0);
    const what = count === 1 ? `"${path.basename(noTrash[0].name)}"` : plural(count, 'file');
    const forGood = await vscode.window.showWarningMessage(`Delete ${what} Permanently?`, {
      modal: true, detail: `${what} could not be moved to the trash. Deleting ${count === 1 ? 'it' : 'them'} permanently cannot be undone.`,
    }, 'Delete Permanently');
    if (forGood) {
      failed = await progress(() => deleteAll(noTrash, false));
    }
  }

  for (const [repo] of all) {
    await repo.refresh({ status: true });
  }

  const count = failed.reduce((n, t) => n + t.files, 0);
  if (count) {
    void vscode.window.showErrorMessage(`Could not delete ${count === 1 ? failed[0].name : plural(count, 'file')}`);
  }
}

export async function createPatchFromChanges(_ctx: Ctx, repo: Repository, changes: Change[]): Promise<void> {
  const untracked = changes.filter(c => c.status === 'untracked').map(c => c.path);
  if (untracked.length) {
    await repo.run(['add', '-N', '--', ...untracked]);
  }

  let patch: string;
  try {
    const paths = changes.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
    patch = await repo.diffPatch(paths);
  } finally {
    // the files are unversioned again once the patch is read: asking where to save it takes as long as the user likes
    if (untracked.length) {
      await repo.run(['reset', '-q', '--', ...untracked]).catch(() => undefined);
    }
  }

  await savePatch(repo, patch, 'local_changes');
}

// ------------------------------------------------------------------ current file

/** The history of a file is that of the current branch; the Branch filter of the tab shows others. */
export async function showHistory(ctx: Ctx, t: FileTarget): Promise<void> {
  // a folder of unversioned files only (the menu cannot tell: Git lists the files, not their folders)
  if (t.path && !(await t.repo.run(['ls-files', '--', t.path], { silent: true }).then(r => r.stdout.trim(), () => 'unknown'))
    && !(await t.repo.run(['rev-list', '-n', '1', 'HEAD', '--', t.path], { silent: true }).then(r => r.stdout.trim(), () => 'unknown'))) {
    void vscode.window.showInformationMessage(`${t.path} has no history: it is not under version control`);
    return;
  }

  // the root of the repository is '.' as in the path filter of the Log: Git refuses an empty pathspec
  ctx.openLogTab(
    t.repo,
    `History: ${path.posix.basename(t.path) || t.repo.name}`,
    { paths: [t.path || '.'], follow: true, branches: ['HEAD'] },
    'history',
  );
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
  if (!sel) {
    return;
  }

  // a file the branch does not have is not compared with nothing
  const there = await repo.run(['cat-file', '-e', `${sel.ref}:${t.path}`], { silent: true }).then(() => true, () => false);
  if (!there) {
    void vscode.window.showWarningMessage(`File ${t.path} does not exist in ${sel.ref}`);
    return;
  }

  await vscode.commands.executeCommand('vscode.diff', revUri(repo, sel.ref, t.path), vscode.Uri.file(repo.abs(t.path)),
    `${path.posix.basename(t.path)} (${sel.ref} ↔ Local)`, { preview: false });
}

export async function compareWithRevision(_ctx: Ctx, t: FileTarget): Promise<void> {
  const repo = t.repo;
  const commits = await repo.log({ paths: [t.path], follow: true, branches: ['HEAD'] }, 0, 500);
  if (!commits.length) {
    void vscode.window.showInformationMessage('The file has no history');
    return;
  }

  const items = commits.map((c: Commit) => ({
    label: c.subject, description: `${shortHash(c.hash)}  ${c.author}`, detail: new Date(c.authorDate * 1000).toLocaleString(), commit: c,
  }));
  const sel = await vscode.window.showQuickPick(items, {
    title: `File History: ${path.posix.basename(t.path)}`,
    matchOnDescription: true,
    placeHolder: 'Select commit to compare with',
  });
  if (!sel) {
    return;
  }

  await vscode.commands.executeCommand('vscode.diff', revUri(repo, sel.commit.hash, t.path), vscode.Uri.file(repo.abs(t.path)),
    `${path.posix.basename(t.path)} (${shortHash(sel.commit.hash)} ↔ Local)`, { preview: false });
}

/** Asks before "Restore from Commit" replaces (`take`) and deletes (`remove`) working tree files. */
export async function confirmRestore(repo: Repository, take: string[], remove: string[], from: string): Promise<boolean> {
  const exists = (p: string) => fs.existsSync(repo.abs(p));
  const overwritten = take.filter(exists), deleted = remove.filter(exists);
  if (!overwritten.length && !deleted.length) {
    return true; // only brings missing files back
  }

  const name = (ps: string[]) => (ps.length === 1 ? ps[0] : plural(ps.length, 'file'));
  const parts: string[] = [];
  if (overwritten.length) {
    parts.push(`${name(overwritten)} will be overwritten with the content from ${from}; uncommitted changes will be lost.`);
  }
  if (deleted.length) {
    const fate = (await hasTrash()) ? 'moved to the trash' : 'deleted permanently';
    parts.push(`${name(deleted)} ${deleted.length === 1 ? 'does' : 'do'} not exist in ${from} and will be ${fate}.`);
  }

  return !!(await vscode.window.showWarningMessage('Restore from Commit', { modal: true, detail: parts.join('\n') }, 'Restore'));
}

/** Removes a working tree file through the trash where there is one. */
export async function trashFile(repo: Repository, p: string): Promise<void> {
  const uri = vscode.Uri.file(repo.abs(p));
  if (!fs.existsSync(uri.fsPath)) {
    return;
  }

  if (await hasTrash()) {
    try {
      await vscode.workspace.fs.delete(uri, { useTrash: true, recursive: false });
      return;
    } catch {
      // this file does not go there
    }
  }

  await vscode.workspace.fs.delete(uri, { useTrash: false, recursive: false });
}

/** What "Restore from Commit" does to the working tree: the paths to take from a revision and those to remove. */
export interface RestorePlan { take: { path: string; rev: string }[]; remove: string[]; }

/** Adds what makes a changed file what it is on the newer side of its change, the revision `to`. */
export function planRestore(plan: RestorePlan, ch: Change, to: string): void {
  if (ch.status === 'deleted') {
    plan.remove.push(ch.path);
  } else {
    plan.take.push({ path: ch.path, rev: to });
  }
}

/** Adds what makes a changed file what it was on the older side of its change, `from` (undefined: nothing was there). */
export function planRestoreBefore(plan: RestorePlan, ch: Change, from: string | undefined): void {
  if (from === undefined || ch.status === 'added' || ch.status === 'copied') {
    plan.remove.push(ch.path);
  } else if (ch.status === 'renamed' && ch.oldPath) {
    plan.take.push({ path: ch.oldPath, rev: from });
    plan.remove.push(ch.path);
  } else {
    plan.take.push({ path: ch.path, rev: from });
  }
}

/** How the question and the status bar name the revision before the commit `to`, which a root commit does not have. */
export const beforeLabel = (from: string | undefined, to: string) => (from ? shortHash(from) : `the commit before ${shortHash(to)}`);

/** Makes the working tree files what the plan says. */
export async function restoreFiles(repo: Repository, plan: RestorePlan): Promise<void> {
  for (const p of plan.remove) {
    await trashFile(repo, p);
  }

  for (const t of plan.take) {
    const buf = await repo.show(t.rev, t.path);
    await fs.promises.mkdir(path.dirname(repo.abs(t.path)), { recursive: true });
    await fs.promises.writeFile(repo.abs(t.path), buf);
  }
}

async function restore(ctx: Ctx, repo: Repository, plan: RestorePlan, from: string): Promise<void> {
  if (!(await confirmRestore(repo, plan.take.map(t => t.path), plan.remove, from))) {
    return;
  }

  await run(ctx, repo, 'Restoring from commit…', () => restoreFiles(repo, plan), { failTitle: 'Restore from commit failed' });
}

/** "Restore from Commit": overwrite the working tree files with their content at a revision. */
export async function getFromRevision(ctx: Ctx, repo: Repository, rev: string, changes: Change[]): Promise<void> {
  const plan: RestorePlan = { take: [], remove: [] };
  for (const ch of changes) {
    planRestore(plan, ch, rev);
  }

  await restore(ctx, repo, plan, shortHash(rev));
}

/**
 * "Restore from Commit Before": make the working tree files what they were before the commit `rev` changed
 * them. `from` of a file is the revision its change starts from, undefined for a root commit.
 */
export async function getFromBefore(
  ctx: Ctx, repo: Repository, rev: string, changes: { change: Change; from: string | undefined }[],
): Promise<void> {
  const plan: RestorePlan = { take: [], remove: [] };
  for (const { change, from } of changes) {
    planRestoreBefore(plan, change, from);
  }

  const revs = [...new Set(changes.map(c => c.from))];
  await restore(ctx, repo, plan, revs.length === 1 ? beforeLabel(revs[0], rev) : 'the commits before');
}

/**
 * Applies the changes of some files of a commit to the working tree. Where the lines are as the patch expects
 * them it is simply applied, whatever else was changed in the file. Otherwise Git merges (`--3way`, leaving
 * conflicts), which it only does for files that have no local changes.
 */
async function applyToWorkingTree(repo: Repository, patch: string, paths: string[], reverse: boolean): Promise<void> {
  try {
    await repo.applyPatch(patch, { reverse });
    return;
  } catch { /* does not apply as it is: merge */ }

  // a file that was only touched counts as changed until the index is refreshed
  await repo.run(['update-index', '-q', '--refresh'], { okCodes: [1], silent: true });

  try {
    await repo.applyPatch(patch, { reverse, threeWay: true });
  } catch (e) {
    const changed = isGitError(e) ? [...(e.stderr + e.stdout).matchAll(/^error: (.+): does not match index$/gm)].map(m => m[1]) : [];
    if (!changed.length) {
      throw e;
    }

    throw new Error(`The local changes of ${changed.length === 1 ? changed[0] : plural(changed.length, 'file')} are in the way: the changes of the commit do not fit the ${changed.length === 1 ? 'file' : 'files'} as ${changed.length === 1 ? 'it is' : 'they are'} now. Commit, stash or discard the local changes first.`);
  } finally {
    await repo.run(['reset', '-q', '--', ...paths], { okCodes: [1] });
  }
}

/** "Revert Selected Changes" of a commit: apply the reverse patch of those files to the working tree. */
export async function revertSelectedChanges(ctx: Ctx, repo: Repository, commit: Commit, changes: Change[]): Promise<void> {
  const parent = commit.parents[0];
  const paths = changes.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path]));

  const r = await run(ctx, repo, 'Reverting changes…', async () => {
    const args = parent
      ? ['diff', '--binary', parent, commit.hash, '--', ...paths]
      : ['show', '--binary', '--format=', commit.hash, '--', ...paths];
    const patch = (await repo.run(args, { silent: true })).stdout;
    await applyToWorkingTree(repo, patch, paths, true);
  }, { failTitle: 'Could not revert the changes', operation: 'Revert' });
  if (r.ok) {
    status(`Reverted ${plural(changes.length, 'change')} from ${shortHash(commit.hash)}`);
  }
}

export async function cherryPickSelectedChanges(ctx: Ctx, repo: Repository, commit: Commit, changes: Change[]): Promise<void> {
  const parent = commit.parents[0];
  const paths = changes.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path]));

  const r = await run(ctx, repo, 'Applying changes…', async () => {
    const args = parent
      ? ['diff', '--binary', parent, commit.hash, '--', ...paths]
      : ['show', '--binary', '--format=', commit.hash, '--', ...paths];
    const patch = (await repo.run(args, { silent: true })).stdout;
    await applyToWorkingTree(repo, patch, paths, false);
  }, { failTitle: 'Could not apply the changes', operation: 'Cherry-pick' });
  if (r.ok) {
    status(`Applied ${plural(changes.length, 'change')} from ${shortHash(commit.hash)}`);
  }
}

/** A change as the view of a change marker in the gutter hands it over (1-based lines; an end of 0: nothing on that side). */
interface GutterChange {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
}

/**
 * Revert Change of the view that opens from a change marker in the gutter: the lines of the editor become
 * what they are in HEAD again. It is an edit of the editor, so undo brings the change back.
 */
export async function revertGutterChange(ctx: Ctx, uri: vscode.Uri, change: GutterChange): Promise<void> {
  const repo = ctx.repos.forUri(uri);
  const rel = repo?.rel(uri.fsPath);
  if (!repo || !rel) {
    return;
  }

  const doc = await vscode.workspace.openTextDocument(uri);
  const inHead = repo.changes.find(c => c.path === rel)?.oldPath ?? rel;
  const original = (await repo.show('HEAD', inHead)).toString('utf8').split(/\r?\n/);
  const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const lines = change.originalEndLineNumber === 0 ? [] : original.slice(change.originalStartLineNumber - 1, change.originalEndLineNumber);

  const edit = new vscode.WorkspaceEdit();
  if (change.modifiedEndLineNumber === 0) {
    // deleted lines come back below the line they followed
    const after = change.modifiedStartLineNumber;
    if (after < doc.lineCount) {
      edit.replace(uri, new vscode.Range(after, 0, after, 0), lines.join(eol) + eol);
    } else {
      const end = doc.lineAt(doc.lineCount - 1).range.end;
      edit.replace(uri, new vscode.Range(end, end), eol + lines.join(eol));
    }
  } else {
    const first = change.modifiedStartLineNumber - 1;
    const last = change.modifiedEndLineNumber - 1;
    if (lines.length) {
      edit.replace(uri, new vscode.Range(first, 0, last, doc.lineAt(last).text.length), lines.join(eol));
    } else if (last + 1 < doc.lineCount) {
      edit.replace(uri, new vscode.Range(first, 0, last + 1, 0), '');
    } else {
      edit.replace(
        uri,
        new vscode.Range(first > 0 ? doc.lineAt(first - 1).range.end : new vscode.Position(0, 0), doc.lineAt(last).range.end),
        '',
      );
    }
  }

  await vscode.workspace.applyEdit(edit);
}
