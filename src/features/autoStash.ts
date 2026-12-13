// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// saving the local changes for an operation and restoring them after it.
//   plugins/git4idea/backend/src/util/GitPreservingProcess.kt
// Rewritten in TypeScript and modified for Idem Git.

// Local changes that are stashed for an operation (checkout, rebase, cherry-pick, revert) and come back
// after it. Only a stash the operation really made is ever popped,
// and it is found by its hash: stashes of the user are never touched.
//
// An operation that stops (on conflicts, or to edit a commit) keeps its stash until it is continued or
// aborted. That is remembered next to the repository, so it also survives a reload of the window.
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Repository, SavedChanges } from '../git/repository';
import { Ctx } from '../ctx';
import { conflictCount } from '../run';
import { status } from '../util';

const settled = new Map<Repository, { promise: Promise<void>; resolve: () => void }>();
const loaded = new WeakSet<Repository>();
const busy = new WeakSet<Repository>();

const recordFile = (repo: Repository) => path.join(repo.gitDir, 'idem-git', 'autostash.json');

async function remember(repo: Repository, saved: SavedChanges | undefined): Promise<void> {
  repo.savedChanges = saved;
  try {
    if (saved) {
      await fs.promises.mkdir(path.dirname(recordFile(repo)), { recursive: true });
      await fs.promises.writeFile(recordFile(repo), JSON.stringify(saved));
    } else {
      await fs.promises.rm(recordFile(repo), { force: true });
    }
  } catch { /* the stash is still there for the user */ }
}

/**
 * Pops the stash made for `what`. When that fails the changes stay in the stash and the user is told so:
 * answers whether they are back.
 */
export async function restoreSavedChanges(ctx: Ctx, repo: Repository, saved: SavedChanges): Promise<boolean> {
  let problem: string | undefined;
  try {
    if (!(await repo.popStash(saved.hash))) {
      problem = 'the stash that was made no longer exists';
    }
  } catch {
    problem = '';
  }

  await repo.refresh();
  if (problem === undefined) {
    return true;
  }

  const conflicts = conflictCount(repo) > 0;
  const text = problem ? `Local changes were not restored after ${saved.what}: ${problem}.`
    : conflicts ? `Local changes were not restored after ${saved.what}: unstashing them left conflicts. They are still in the stash. Resolve the conflicts and drop the stash.`
    : `Local changes were not restored after ${saved.what}. They are in the stash "Uncommitted changes before ${saved.what}".`;
  const actions = problem ? [] : conflicts ? ['Resolve…', 'View Stash'] : ['View Stash'];

  // conflicts open the Conflicts window, whatever caused them: the notification is gone after a while, the conflicts are not
  if (!problem && conflicts) {
    ctx.showConflicts(repo, {
      description: `Conflicts while bringing back the local changes that were stashed before ${saved.what}:`,
      theirs: 'Stashed changes',
    });
  }

  void vscode.window.showWarningMessage(text, ...actions).then(c => {
    if (c === 'Resolve…') {
      ctx.showConflicts(repo);
    }
    if (c === 'View Stash') {
      void vscode.commands.executeCommand('idemGit.stash.focus');
    }
  });

  return false;
}

/** Tells that the changes saved before `what` are in the stash, with a button to get them back. */
function offerRestore(ctx: Ctx, repo: Repository, saved: SavedChanges): void {
  void vscode.window
    .showInformationMessage(`Local changes were saved to the stash before ${saved.what}.`, 'Restore', 'View Stash')
    .then(async c => {
      if (c === 'View Stash') {
        void vscode.commands.executeCommand('idemGit.stash.focus');
      }

      if (c !== 'Restore') {
        return;
      }

      if (repo.detectOperation() !== 'none') {
        void vscode.window.showWarningMessage(`Cannot restore the local changes during ${repo.detectOperation()}. They are in the stash.`);
        return;
      }

      if (await restoreSavedChanges(ctx, repo, saved)) {
        status('Local changes restored');
      }
    });
}

/**
 * Stashes the local changes, runs the operation and brings the changes back:
 * - at once when the operation is over (`restore: 'offer'`: only when it succeeded, else Restore is offered);
 * - when it stopped half way, after it is continued or aborted (`'offer'`: Restore is offered then).
 *
 * `restored` is `false` when the changes could not be brought back (the user has been told), and `'later'`
 * while the operation is stopped.
 */
export async function withSavedChanges<T>(
  ctx: Ctx, repo: Repository, what: string, restore: SavedChanges['restore'], fn: () => Promise<T>,
): Promise<{ value: T; restored: boolean | 'later' }> {
  const hash = await repo.autoStash(`Uncommitted changes before ${what}`);
  if (!hash) {
    return { value: await fn(), restored: true };
  }

  const saved: SavedChanges = { hash, what, restore };
  let restored: boolean | 'later';
  let value: T;
  try {
    value = await fn();
  } catch (e) {
    if (repo.detectOperation() !== 'none') {
      await pend(repo, saved);
    } else if (restore === 'offer') {
      offerRestore(ctx, repo, saved);
    } else {
      await restoreSavedChanges(ctx, repo, saved);
    }
    throw e;
  }

  if (repo.detectOperation() !== 'none') {
    await pend(repo, saved);
    restored = 'later';
  } else {
    restored = await restoreSavedChanges(ctx, repo, saved);
  }

  return { value, restored };
}

async function pend(repo: Repository, saved: SavedChanges): Promise<void> {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  settled.set(repo, { promise, resolve });
  await remember(repo, saved);
}

/** Resolves once the changes saved for a stopped operation of the repository have been dealt with. */
export function savedChangesSettled(repo: Repository): Promise<void> {
  return settled.get(repo)?.promise ?? Promise.resolve();
}

async function check(ctx: Ctx, repo: Repository): Promise<void> {
  if (!loaded.has(repo)) {
    loaded.add(repo);
    try {
      repo.savedChanges ??= JSON.parse(await fs.promises.readFile(recordFile(repo), 'utf8')) as SavedChanges;
    } catch { /* nothing saved */ }
  }

  const saved = repo.savedChanges;
  // the files of the repository tell whether the operation is over: the last refresh may be older than the stash
  if (!saved || busy.has(repo) || repo.detectOperation() !== 'none') {
    return;
  }

  busy.add(repo);
  try {
    await remember(repo, undefined);
    if (saved.restore === 'auto') {
      await restoreSavedChanges(ctx, repo, saved);
    } else {
      offerRestore(ctx, repo, saved);
    }
  } finally {
    busy.delete(repo);
    settled.get(repo)?.resolve();
    settled.delete(repo);
  }
}

/** Brings saved changes back when the operation they were saved for is continued or aborted. */
export function watchSavedChanges(ctx: Ctx): vscode.Disposable {
  const all = () => {
    for (const repo of ctx.repos.repositories) {
      void check(ctx, repo);
    }
  };

  all();
  return ctx.repos.onDidChange(all);
}
