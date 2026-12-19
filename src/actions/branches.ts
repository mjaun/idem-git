// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// deleting a branch and restoring it, the smart checkout, updating a branch, the rules for branch names.
//   plugins/git4idea/backend/src/branch/GitDeleteBranchOperation.java
//   plugins/git4idea/backend/src/branch/GitCheckoutOperation.java
//   plugins/git4idea/backend/src/ui/branch/GitBranchCheckoutOperation.kt
//   plugins/git4idea/backend/src/ui/branch/GitBranchActionsUtil.kt
//   plugins/git4idea/backend/src/validators/GitBranchValidator.kt
// Rewritten in TypeScript and modified for Idem Git.

import * as vscode from 'vscode';
import { Repository } from '../git/repository';
import { refMenuWhy } from '../common/refMenu';
import { Ref } from '../common/types';
import { Ctx } from '../ctx';
import { isGitError, pullLabel, run, showError } from '../run';
import { withSavedChanges } from '../features/autoStash';
import { BACK, StepPos, pickStep, runSteps } from '../steps';
import { GIT_MISSING, noRepository } from './setup';
import { resetTo } from './history';
import { fetch, updateProject } from './remote';
import { plural, q, sanitizeBranchName, shortHash, validateRefName, cfg, status } from '../util';

// ------------------------------------------------------------------ checkout

async function smartCheckout(
  ctx: Ctx,
  repo: Repository,
  title: string,
  doCheckout: (force: boolean) => Promise<unknown>,
  failTitle = 'Could not check out',
): Promise<boolean> {
  const r = await run(ctx, repo, title, () => doCheckout(false), { quietError: true });
  if (r.ok) {
    return true;
  }

  const msg = isGitError(r.error) ? r.error.stderr : String(r.error);
  const listed = msg.split('\n').filter(l => /^\t/.test(l)).map(l => l.trim());

  if (/untracked working tree files would be overwritten/.test(msg)) {
    // stashing does not move untracked files out of the way: there is nothing smart to offer
    const shown = listed.slice(0, 3).join(', ') + (listed.length > 3 ? ` and ${listed.length - 3} more` : '');
    void vscode.window.showErrorMessage(`Could not check out: untracked ${listed.length === 1 ? 'file' : 'files'} would be overwritten${shown ? ` (${shown})` : ''}. Move or delete ${listed.length === 1 ? 'it' : 'them'} first.`);
    return false;
  }

  if (/would be overwritten by (checkout|merge)|Please commit your changes or stash them/.test(msg)) {
    const files = listed;
    const choice = await vscode.window.showWarningMessage(
      'Git Checkout Problem',
      {
        modal: true,
        detail: `Local changes to these files would be overwritten by the checkout:\n${files.slice(0, 15).join('\n')}${files.length > 15 ? '\n…' : ''}\n\n` +
          'Smart Checkout stashes the local changes, checks out and unstashes them. Force Checkout discards all local changes, those of other files too.',
      },
      'Smart Checkout', 'Force Checkout',
    );

    if (choice === 'Smart Checkout') {
      const r2 = await run(
        ctx,
        repo,
        title,
        () => withSavedChanges(ctx, repo, 'Checkout', 'auto', () => doCheckout(false)),
        { failTitle: 'Smart checkout failed' },
      );
      return r2.ok;
    }

    if (choice === 'Force Checkout') {
      const r2 = await run(ctx, repo, title, () => doCheckout(true), { failTitle });
      return r2.ok;
    }

    return false;
  }

  void showError(ctx, failTitle, r.error);
  return false;
}

export async function checkout(ctx: Ctx, repo: Repository, ref: Ref): Promise<boolean> {
  if (ref.type === 'remote') {
    const localName = ref.name.slice(ref.name.indexOf('/') + 1);
    const existing = repo.localBranches.find(b => b.name === localName);
    if (existing) {
      if (existing.hash !== ref.hash) {
        // what resetting the local branch costs: the commits that only it has
        const count = (range: string) =>
          repo.run(['rev-list', '--count', range], { silent: true }).then(o => Number(o.stdout.trim()) || 0, () => 0);
        const ahead = await count(`${ref.hash}..${existing.hash}`);
        const behind = await count(`${existing.hash}..${ref.hash}`);

        const differs = ahead
          ? `has ${plural(ahead, 'commit')} that '${ref.name}' does not have${behind ? ` and is ${plural(behind, 'commit')} behind it` : ''}.\n\n` +
            `Reset Local Branch and Checkout makes '${localName}' the same as '${ref.name}': ${ahead === 1 ? 'that commit is' : `these ${ahead} commits are`} dropped from the branch.`
          : `is ${plural(behind, 'commit')} behind '${ref.name}' and has no commits of its own.\n\n` +
            `Reset Local Branch and Checkout moves '${localName}' forward to '${ref.name}'; no commit is lost.`;

        const choice = await vscode.window.showWarningMessage(
          `Checkout ${ref.name}`,
          { modal: true, detail: `Local branch '${localName}' already exists and ${differs}` },
          'Checkout Local Branch', 'Reset Local Branch and Checkout',
        );
        if (!choice) {
          return false;
        }

        if (choice.startsWith('Reset')) {
          // the old tip stays in the Git console, from where the commits can be brought back
          if (ahead) {
            ctx.output.appendLine(`Reset branch ${localName} to ${ref.name} (was ${existing.hash.slice(0, 8)})`);
          }

          const ok = await smartCheckout(ctx, repo, `Checking out ${ref.name}…`, async force => {
            await repo.run(['checkout', ...(force ? ['-f'] : []), '-B', localName, '--track', ref.name]);
          });
          if (ok) {
            status(`Checked out ${localName}`);
          }

          return ok;
        }
      }

      const ok = await smartCheckout(ctx, repo, `Checking out ${localName}…`, force => repo.checkout(localName, { force }));
      if (ok) {
        status(`Checked out ${localName}`);
      }

      return ok;
    }

    const ok = await smartCheckout(ctx, repo, `Checking out ${ref.name}…`, async force => {
      if (force) {
        await repo.run(['checkout', '-f', '-b', localName, '--track', ref.name]);
      } else {
        await repo.checkoutRemote(ref.name, localName);
      }
    });
    if (ok) {
      status(`Checked out new branch ${localName} from ${ref.name}`);
    }

    return ok;
  }

  const ok = await smartCheckout(ctx, repo, `Checking out ${ref.name}…`,
    force => repo.checkout(ref.name, { force, detach: ref.type === 'tag' }));
  if (ok) {
    status(`Checked out ${ref.name}`);
  }

  return ok;
}

export async function checkoutRevision(ctx: Ctx, repo: Repository, rev: string): Promise<void> {
  const ok = await smartCheckout(ctx, repo, `Checking out ${shortHash(rev)}…`, force => repo.checkout(rev, { force, detach: true }));
  if (ok) {
    status(`Checked out ${/^[0-9a-f]{40}$/.test(rev) ? shortHash(rev) : rev}`);
  }
}

export async function checkoutTagOrRevision(ctx: Ctx, repo: Repository): Promise<void> {
  const value = await vscode.window.showInputBox({
    title: 'Checkout',
    prompt: 'Branch, tag or commit hash',
    validateInput: async v => (!v.trim() ? undefined : (await repo.resolve(v.trim())) ? undefined : `Reference '${v.trim()}' not found`),
  });
  if (!value?.trim()) {
    return;
  }

  const ref = repo.findRef(value.trim());
  if (ref && ref.type !== 'tag') {
    await checkout(ctx, repo, ref);
  } else {
    await checkoutRevision(ctx, repo, value.trim());
  }
}

// ------------------------------------------------------------------ create / rename / delete

/**
 * Input box for the name of a branch: of a new one, which may overwrite an existing branch, or of `oldName` renamed.
 * `remote`: the branch is one of that remote, and the name is checked against the other branches there.
 */
function branchNameInput(
  repo: Repository, title: string, initial: string, prompt: string, oldName?: string, pos?: StepPos, remote?: string,
): Promise<{ name: string; overwrite: boolean } | undefined> {
  const siblings = () => (remote === undefined ? repo.localBranches.map(b => b.name) : remoteBranchNames(repo, remote));
  const where = remote === undefined ? '' : ` on ${remote}`;

  return new Promise(resolve => {
    const input = vscode.window.createInputBox();
    if (pos) {
      input.step = pos.step;
      input.totalSteps = pos.totalSteps;
    }

    input.title = title;
    input.placeholder = 'Branch name';
    input.value = initial;
    input.prompt = prompt;

    let exists = false;
    const validate = () => {
      const name = sanitizeBranchName(input.value);
      exists = false;

      if (!name) {
        input.validationMessage = undefined;
        return false;
      }

      const invalid = validateRefName(name);
      if (invalid) {
        input.validationMessage = invalid;
        return false;
      }

      // names Git takes but that are trouble afterwards: `origin/main` as a local branch makes that name ambiguous
      if (remote === undefined && repo.remoteBranches.some(b => b.name === name)) {
        input.validationMessage = `Branch name ${name} clashes with the remote branch of the same name`;
        return false;
      }

      // a branch is a file in .git/refs/heads: `feature` cannot be next to `feature/x`
      const others = siblings().filter(b => b !== oldName);
      const clash = others.find(b => b.startsWith(name + '/') || name.startsWith(b + '/'));
      if (clash) {
        input.validationMessage = `Branch name ${name} clashes with the existing branch ${clash}${where}`;
        return false;
      }

      if (others.includes(name)) {
        exists = true;
        if (oldName !== undefined) {
          input.validationMessage = `Branch name ${name} already exists${where}`;
          return false;
        }

        input.validationMessage = {
          message: `Branch name ${name} already exists. Press Enter to overwrite the existing branch.`,
          severity: vscode.InputBoxValidationSeverity.Warning,
        };
        return true;
      }

      input.validationMessage = undefined;
      return true;
    };

    input.onDidChangeValue(validate);

    let done = false;
    input.onDidAccept(() => {
      const name = sanitizeBranchName(input.value);
      if (!name) {
        input.validationMessage = oldName === undefined ? 'Specify name for the new branch' : 'Specify the new name of the branch';
        return;
      }
      if (!validate()) {
        return;
      }

      done = true;
      input.hide();
      resolve({ name, overwrite: exists });
    });

    input.onDidHide(() => {
      if (!done) {
        resolve(undefined);
      }
      input.dispose();
    });

    input.show();
  });
}

export async function newBranch(ctx: Ctx, repo: Repository, startPoint?: string, startLabel?: string): Promise<void> {
  const title = startPoint ? `Create Branch from ${startLabel ?? startPoint}` : 'Create New Branch';

  let initial = '';
  if (startPoint && startLabel && !/^[0-9a-f]{7,}$/.test(startLabel)) {
    initial = startLabel.includes('/') && repo.findRef(startLabel)?.type === 'remote' ? startLabel.slice(startLabel.indexOf('/') + 1) : '';
  }

  // overwriting the current branch moves it, which only a checkout does: there is nothing to ask then
  const res = { name: initial, overwrite: false, checkout: true };
  const asksCheckout = () => !(res.overwrite && res.name === repo.head.branch);
  const done = await runSteps(() => [
    async pos => {
      const r = await branchNameInput(repo, title, res.name, 'Name of the new branch', undefined, pos);
      if (r) {
        Object.assign(res, r, { checkout: true });
      }

      return !!r;
    },
    ...(asksCheckout() ? [async (pos: StepPos) => {
      const yes = { label: 'Create and Checkout', description: `switch to ${res.name}` };
      const no = { label: 'Create Only', description: `stay on ${repo.head.branch ?? 'the current commit'}` };
      const r = await pickStep(pos, {
        title,
        placeholder: `Check out the new branch ${res.name}?`,
        items: [yes, no],
        active: yes,
      });
      if (r === BACK || !r) {
        return r;
      }

      res.checkout = r === yes;
      return true;
    }] : []),
  ]);
  if (!done) {
    return;
  }

  if (res.overwrite) {
    const old = await repo.resolve(res.name);
    const ok = await vscode.window.showWarningMessage('Overwrite Branch', {
      modal: true,
      detail: `Branch ${res.name} already exists${old ? ` (at ${shortHash(old)})` : ''}. It will be moved to ${startLabel ?? startPoint ?? 'the current commit'}; commits that are only in ${res.name} will no longer be in any branch.`,
    }, 'Overwrite');
    if (!ok) {
      return;
    }
  }

  if (res.checkout) {
    // checking out the new branch is a checkout like any other: local changes in the way get Smart / Force Checkout
    const ok = await smartCheckout(
      ctx,
      repo,
      `Creating branch ${res.name}…`,
      discard => repo.createBranch(res.name, startPoint, { checkout: true, force: res.overwrite, discard }),
      `Could not create branch ${res.name}`,
    );
    if (ok) {
      status(`Branch ${res.name} was created and checked out`);
    }

    return;
  }

  const r = await run(ctx, repo, `Creating branch ${res.name}…`,
    () => repo.createBranch(res.name, startPoint, { force: res.overwrite }),
    { failTitle: `Could not create branch ${res.name}` });
  if (r.ok) {
    status(`Branch ${res.name} was created`);
  }
}

export async function renameBranch(ctx: Ctx, repo: Repository, branch: Ref): Promise<void> {
  if (branch.type === 'remote') {
    return renameRemoteBranch(ctx, repo, branch);
  }

  const res = await branchNameInput(repo, `Rename Branch ${branch.name}`, branch.name, 'Press Enter to rename', branch.name);
  if (!res || res.name === branch.name) {
    return;
  }

  const r = await run(ctx, repo, `Renaming branch ${branch.name}…`, () => repo.renameBranch(branch.name, res.name), {
    failTitle: `Could not rename ${branch.name} to ${res.name}`,
  });
  if (!r.ok) {
    return;
  }

  // an upstream of the old name usually is to follow; not when the new name is taken there or cannot be next to another
  const done = `Branch ${branch.name} was renamed to ${res.name}`;
  const upstream = branch.upstreamGone ? undefined : repo.remoteBranches.find(b => b.name === branch.upstream);
  const remote = upstream && remoteOf(upstream);
  const free = (onRemote: string) => !remoteBranchNames(repo, onRemote)
    .some(b => b === res.name || b.startsWith(res.name + '/') || res.name.startsWith(b + '/'));
  if (!upstream || !remote || upstream.name !== `${remote}/${branch.name}` || !free(remote)) {
    status(done);
    return;
  }

  const action = 'Rename Remote Branch';
  const choice = await vscode.window.showInformationMessage(done, action);
  if (choice !== action) {
    return;
  }

  // the notification may be clicked much later
  await repo.refresh({ refs: true });
  const now = repo.remoteBranches.find(b => b.name === upstream.name);
  if (!now || !free(remote)) {
    void vscode.window.showWarningMessage(`${upstream.name} was not renamed: ${now ? `${remote}/${res.name} exists by now` : 'it is gone'}.`);
    return;
  }

  await renameRemoteBranch(ctx, repo, now, res.name);
}

function remoteOf(branch: Ref): string {
  return branch.remote ?? branch.name.slice(0, branch.name.indexOf('/'));
}

/** The branches of a remote, named as they are there. */
function remoteBranchNames(repo: Repository, remote: string): string[] {
  return repo.remoteBranches.filter(b => b.name.startsWith(remote + '/')).map(b => b.name.slice(remote.length + 1));
}

/**
 * Renames a branch on its remote, to `to` or to the name that is asked for. The local branches that track it
 * follow the new name; the one that is named like the remote branch was can be renamed as well afterwards.
 */
export async function renameRemoteBranch(ctx: Ctx, repo: Repository, branch: Ref, to?: string): Promise<void> {
  const remote = remoteOf(branch);
  const name = branch.name.slice(remote.length + 1);

  const res = to !== undefined ? { name: to } : await branchNameInput(
    repo, `Rename Remote Branch ${branch.name}`, name, `Press Enter to rename the branch on ${remote}`, name, undefined, remote,
  );
  if (!res || res.name === name) {
    return;
  }

  const renamed = `${remote}/${res.name}`;
  const tracking = repo.localBranches.filter(b => b.upstream === branch.name).map(b => b.name);
  const r = await run(ctx, repo, `Renaming ${branch.name}…`, async io => {
    try {
      await repo.renameRemoteBranch(remote, name, res.name, branch.hash, io);
    } catch (e) {
      // the remote is not as it was fetched: the branch has moved, or the new name exists there by now
      if (isGitError(e) && /\(stale info\)/.test(e.stderr)) {
        return false;
      }

      throw e;
    }

    for (const b of tracking) {
      await repo.setUpstream(b, renamed).catch(() => undefined);
    }

    return true;
  }, { failTitle: `Could not rename remote branch ${branch.name} to ${renamed}`, cancellable: true });
  if (!r.ok) {
    return;
  }

  if (!r.value) {
    const choice = await vscode.window.showWarningMessage(
      `${branch.name} was not renamed: the branches of ${remote} have changed since they were last fetched. Fetch and rename again.`,
      'Fetch',
    );
    if (choice === 'Fetch') {
      await fetch(ctx, repo);
    }

    return;
  }

  // a local branch of the old name usually is to follow; not when the new name is taken or cannot be next to another
  const taken = (b: Ref) => b.name === res.name || b.name.startsWith(res.name + '/') || res.name.startsWith(b.name + '/');
  const local = tracking.includes(name) && !repo.localBranches.some(b => b.name !== name && taken(b)) ? name : undefined;
  const action = 'Rename Local Branch';
  const choice = await vscode.window.showInformationMessage(
    `Renamed remote branch ${branch.name} to ${renamed}`, ...(local ? [action] : []));
  if (choice !== action) {
    return;
  }

  // the notification may be clicked much later
  await repo.refresh({ refs: true });
  const names = repo.localBranches.map(b => b.name);
  if (!names.includes(name) || names.includes(res.name)) {
    void vscode.window.showWarningMessage(`Branch ${name} was not renamed: ${names.includes(name) ? `${res.name} exists by now` : 'it is gone'}.`);
    return;
  }

  const rr = await run(ctx, repo, `Renaming branch ${name}…`, () => repo.renameBranch(name, res.name), {
    failTitle: `Could not rename ${name} to ${res.name}`,
  });
  if (rr.ok) {
    status(`Branch ${name} was renamed to ${res.name}`);
  }
}

/** What is offered once something is deleted (Restore, …). It waits for its notification, so it comes after all deletions. */
type FollowUp = () => Promise<void>;

const refNames = (refs: Ref[]): string => refs.map(r => r.name).join(', ');

/** "branch feature" for one, "3 branches" for several. */
function oneOrCount(refs: Ref[], one: string, many = `${one}es`): string {
  return refs.length === 1 ? `${one} ${refs[0].name}` : `${refs.length} ${many}`;
}

/** "branch feature" for one, "3 branches: a, b, c" for several. */
function oneOrList(refs: Ref[], one: string, many = `${one}es`): string {
  return refs.length === 1 ? `${one} ${refs[0].name}` : `${refs.length} ${many}: ${refNames(refs)}`;
}

export async function deleteBranch(ctx: Ctx, repo: Repository, branch: Ref): Promise<void> {
  await deleteRefs(ctx, repo, [branch]);
}

/**
 * Deletes branches and tags: the local branches, the remote branches and the tags are each deleted together and
 * asked about once. What the notifications offer afterwards is waited for at the end, so that a notification
 * that stays open does not hold up the next deletion.
 */
export async function deleteRefs(ctx: Ctx, repo: Repository, refs: Ref[]): Promise<void> {
  const of = (type: Ref['type']) => refs.filter(r => r.type === type);
  const remote = of('remote');

  const after = [
    await removeLocalBranches(ctx, repo, of('local'), remote.map(r => r.name)),
    await removeRemoteBranches(ctx, repo, remote),
    await removeTags(ctx, repo, of('tag')),
  ];
  await Promise.all(after.map(f => f?.()));
}

/** Deletes local branches, never the current one. `going`: remote branches that are deleted anyway, so not offered. */
async function removeLocalBranches(ctx: Ctx, repo: Repository, selected: Ref[], going: string[] = []): Promise<FollowUp | undefined> {
  const branches = selected.filter(b => b.name !== repo.head.branch);
  if (!branches.length) {
    return undefined;
  }

  // A notification that offers to restore a branch would be gone after a few seconds, so commits that no other
  // branch or tag has are not discarded without asking. The branches that go do not count as having them.
  const others = ['--not', 'HEAD', ...branches.map(b => `--exclude=refs/heads/${b.name}`), '--all'];
  const lost = new Map<string, number>();
  for (const b of branches) {
    const n = Number((await repo.run(['rev-list', '--count', b.hash, ...others]).then(o => o.stdout, () => '1')).trim()) || 0;
    if (n > 0) {
      lost.set(b.name, n);
    }
  }

  const single = branches.length === 1 ? branches[0] : undefined;
  const viewCommits = (b: Ref) =>
    ctx.openLogTab(repo, `Unmerged: ${b.name}`, { range: `${repo.head.hash ?? 'HEAD'}..${b.hash}` }, 'compare');

  if (lost.size) {
    const choice = single
      ? await vscode.window.showWarningMessage(`Delete Branch ${single.name}?`, {
        modal: true,
        detail: `The branch is not fully merged: ${plural(lost.get(single.name)!, 'commit')} that no other branch or tag contains will be discarded.`,
      }, 'Delete Anyway', 'View Commits')
      : await vscode.window.showWarningMessage(`Delete ${branches.length} Branches?`, {
        modal: true,
        detail: `Not fully merged: ${[...lost].map(([name, n]) => `${name} (${plural(n, 'commit')})`).join(', ')}. `
          + 'The commits that no other branch or tag contains will be discarded.',
      }, 'Delete Anyway');

    if (choice === 'View Commits' && single) {
      viewCommits(single);
    }
    if (choice !== 'Delete Anyway') {
      return undefined;
    }
  }

  await run(
    ctx,
    repo,
    `Deleting ${oneOrCount(branches, 'branch')}…`,
    () => repo.run(['branch', '-D', ...branches.map(b => b.name)]),
    { failTitle: single ? 'Branch was not deleted' : 'Not all branches were deleted' },
  );

  // Git deletes what it can of several branches: those that are gone are told and can be restored
  const deleted = branches.filter(b => !repo.localBranches.some(x => x.name === b.name));
  if (!deleted.length) {
    return undefined;
  }

  // the tips stay in the Git console, from where a branch can be restored when the notification is gone
  for (const b of deleted) {
    ctx.output.appendLine(`Deleted branch ${b.name} (was ${b.hash.slice(0, 8)})`);
  }

  // The upstream may be a local branch (git branch --track feature main): only one on a remote can be deleted
  // there, and only one that no remaining branch tracks.
  const upstreamOf = (b: Ref) => (b.upstream && !b.upstreamGone ? b.upstream : undefined);
  const upstreams = repo.remoteBranches.filter(r =>
    deleted.some(b => upstreamOf(b) === r.name)
    && !going.includes(r.name)
    && !repo.localBranches.some(b => b.upstream === r.name));
  const unmerged = deleted.some(b => lost.has(b.name));

  return async () => {
    const actions = ['Restore'];
    if (unmerged && single) {
      actions.push('View Commits');
    }

    const deleteUpstream = upstreams.length === 1 ? 'Delete Upstream Branch' : 'Delete Upstream Branches';
    if (upstreams.length) {
      actions.push(deleteUpstream);
    }

    const choice = await vscode.window.showInformationMessage(
      `Deleted ${oneOrList(deleted, 'branch')}${unmerged ? '. Unmerged commits were discarded' : ''}`, ...actions);
    if (choice === 'Restore') {
      await restoreBranches(ctx, repo, deleted);
    } else if (choice === 'View Commits' && single) {
      viewCommits(single);
    } else if (choice === deleteUpstream) {
      await deleteUpstreams(ctx, repo, upstreams);
    }
  };
}

async function restoreBranches(ctx: Ctx, repo: Repository, deleted: Ref[]): Promise<void> {
  // the notification may be clicked much later: a branch of that name may exist again
  await repo.refresh({ refs: true });
  const exists = (b: Ref) => repo.localBranches.some(x => x.name === b.name);
  for (const b of deleted.filter(exists)) {
    void vscode.window.showWarningMessage(`Branch ${b.name} exists again, so the deleted one was not restored. It was at ${b.hash.slice(0, 8)}.`);
  }

  const missing = deleted.filter(b => !exists(b));
  if (!missing.length) {
    return;
  }

  const r = await run(ctx, repo, `Restoring ${oneOrCount(missing, 'branch')}…`, async () => {
    for (const b of missing) {
      await repo.createBranch(b.name, b.hash);
      if (b.upstream && !b.upstreamGone) {
        await repo.setUpstream(b.name, b.upstream).catch(() => undefined);
      }
    }
  });
  if (r.ok) {
    status(`Restored ${oneOrCount(missing, 'branch')}`);
  }
}

/** Delete Upstream Branch of the notification of deleted branches, which may be clicked much later. */
async function deleteUpstreams(ctx: Ctx, repo: Repository, upstreams: Ref[]): Promise<void> {
  await repo.refresh({ refs: true });
  const now = repo.remoteBranches.filter(r => upstreams.some(u => u.name === r.name));
  if (!now.length) {
    status(`${refNames(upstreams)} ${upstreams.length === 1 ? 'is' : 'are'} deleted already`);
    return;
  }

  const free: Ref[] = [];
  for (const r of now) {
    const user = repo.localBranches.find(b => b.upstream === r.name);
    if (user) {
      void vscode.window.showWarningMessage(`${r.name} was not deleted: it is the upstream of ${user.name} now.`);
    } else {
      free.push(r);
    }
  }

  await removeRemoteBranches(ctx, repo, free, true);
}

/** Deletes branches on their remotes, with one push per remote. */
async function removeRemoteBranches(ctx: Ctx, repo: Repository, branches: Ref[], skipConfirm = false): Promise<FollowUp | undefined> {
  if (!branches.length) {
    return undefined;
  }

  const single = branches.length === 1;
  const label = `remote ${single ? 'branch' : 'branches'}`;
  const tracking = repo.localBranches.filter(b => b.name !== repo.head.branch && branches.some(r => r.name === b.upstream));

  let alsoLocal = false;
  if (!skipConfirm) {
    const items = ['Delete'];
    if (tracking.length) {
      items.push(`Delete with Local ${tracking.length === 1 ? 'Branch' : 'Branches'} ${refNames(tracking)}`);
    }

    const choice = await vscode.window.showWarningMessage(
      single ? 'Delete Remote Branch' : 'Delete Remote Branches',
      { modal: true, detail: `Delete ${label} ${refNames(branches)}?` },
      ...items,
    );
    if (!choice) {
      return undefined;
    }

    alsoLocal = choice !== 'Delete';
  }

  const byRemote = new Map<string, string[]>();
  for (const b of branches) {
    const remote = remoteOf(b);
    byRemote.set(remote, [...byRemote.get(remote) ?? [], b.name.slice(remote.length + 1)]);
  }

  await run(ctx, repo, `Deleting ${single ? branches[0].name : `${branches.length} remote branches`}…`, async io => {
    for (const [remote, names] of byRemote) {
      await repo.deleteRemoteBranches(remote, names, io);
    }
  }, { failTitle: `Could not delete ${label} ${refNames(branches)}`, cancellable: true });

  // with several remotes, those before the one that failed have their branches deleted
  const deleted = branches.filter(b => !repo.remoteBranches.some(x => x.name === b.name));
  if (!deleted.length) {
    return undefined;
  }

  void vscode.window.showInformationMessage(`Deleted remote ${deleted.length === 1 ? 'branch' : 'branches'} ${refNames(deleted)}`);

  // The local branches go the way every local branch is deleted: commits that nothing else contains are
  // asked about first, and the branches can be restored.
  if (alsoLocal) {
    return removeLocalBranches(ctx, repo, repo.localBranches.filter(b => tracking.some(t => t.name === b.name)));
  }

  return undefined;
}

async function removeTags(ctx: Ctx, repo: Repository, tags: Ref[]): Promise<FollowUp | undefined> {
  if (!tags.length) {
    return undefined;
  }

  // the object a tag names: for an annotated or signed tag that is the tag object, which Restore brings back
  const objects = new Map<string, string>();
  for (const t of tags) {
    const object = await repo.run(['rev-parse', '--verify', '--quiet', `refs/tags/${t.name}`], { silent: true })
      .then(o => o.stdout.trim(), () => '');
    objects.set(t.name, object || t.hash);
  }

  const single = tags.length === 1 ? tags[0] : undefined;
  const where = `in this repository${repo.remotes.length ? ', not on the remote' : ''}`;
  const ok = await vscode.window.showWarningMessage(single ? `Delete Tag ${single.name}?` : `Delete ${tags.length} Tags?`, {
    modal: true,
    detail: single
      ? `The ${objects.get(single.name) !== single.hash ? 'annotated tag' : 'tag'} is deleted ${where}.`
      : `The tags ${refNames(tags)} are deleted ${where}.`,
  }, 'Delete');
  if (!ok) {
    return undefined;
  }

  await run(ctx, repo, `Deleting ${oneOrCount(tags, 'tag', 'tags')}…`, () => repo.run(['tag', '-d', ...tags.map(t => t.name)]), {
    failTitle: single ? 'Tag was not deleted' : 'Not all tags were deleted',
  });

  const deleted = tags.filter(t => !repo.tags.some(x => x.name === t.name));
  if (!deleted.length) {
    return undefined;
  }

  // what the tags were stays in the Git console, from where they can be restored when the notification is gone
  for (const t of deleted) {
    ctx.output.appendLine(`Deleted tag ${t.name} (was ${objects.get(t.name)!.slice(0, 8)})`);
  }

  return async () => {
    const actions = ['Restore'];
    if (repo.remotes.length) {
      actions.push('Delete on Remote');
    }

    const choice = await vscode.window.showInformationMessage(`Deleted ${oneOrList(deleted, 'tag', 'tags')}`, ...actions);
    if (choice === 'Restore') {
      await restoreTags(ctx, repo, deleted, objects);
    } else if (choice === 'Delete on Remote') {
      await deleteTagsOnRemote(ctx, repo, deleted);
    }
  };
}

async function restoreTags(ctx: Ctx, repo: Repository, deleted: Ref[], objects: Map<string, string>): Promise<void> {
  await repo.refresh({ refs: true });
  const exists = (t: Ref) => repo.tags.some(x => x.name === t.name);
  for (const t of deleted.filter(exists)) {
    void vscode.window.showWarningMessage(
      `Tag ${t.name} exists again, so the deleted one was not restored. It was at ${objects.get(t.name)!.slice(0, 8)}.`);
  }

  const missing = deleted.filter(t => !exists(t));
  if (!missing.length) {
    return;
  }

  const r = await run(ctx, repo, `Restoring ${oneOrCount(missing, 'tag', 'tags')}…`, async () => {
    for (const t of missing) {
      await repo.run(['update-ref', `refs/tags/${t.name}`, objects.get(t.name)!, '']);
    }
  }, { failTitle: missing.length === 1 ? 'Tag was not restored' : 'Not all tags were restored' });
  if (r.ok) {
    status(`Restored ${oneOrCount(missing, 'tag', 'tags')}`);
  }
}

async function deleteTagsOnRemote(ctx: Ctx, repo: Repository, tags: Ref[]): Promise<void> {
  const remote = repo.remotes.length === 1
    ? repo.remotes[0]
    : await vscode.window.showQuickPick(repo.remotes, { placeHolder: 'Select remote' });
  if (!remote) {
    return;
  }

  const single = tags.length === 1;
  const sure = await vscode.window.showWarningMessage(
    `Delete ${single ? `Tag ${tags[0].name}` : `${tags.length} Tags`} on ${remote}?`,
    { modal: true, detail: `The ${single ? 'tag is' : `tags ${refNames(tags)} are`} deleted for everyone who uses the remote.` },
    'Delete',
  );
  if (!sure) {
    return;
  }

  const what = oneOrCount(tags, 'tag', 'tags');
  const r = await run(
    ctx,
    repo,
    `Deleting ${what} on ${remote}…`,
    io => repo.run(['push', '--progress', remote, '--delete', ...tags.map(t => `refs/tags/${t.name}`)], io),
    { failTitle: `Could not delete ${what} on ${remote}`, cancellable: true },
  );
  if (r.ok) {
    void vscode.window.showInformationMessage(`Deleted ${what} on ${remote}`);
  }
}

export async function pushTags(ctx: Ctx, repo: Repository, refs: Ref[], remote: string): Promise<void> {
  const tags = refs.filter(r => r.type === 'tag');
  if (!tags.length) {
    return;
  }

  const what = oneOrCount(tags, 'tag', 'tags');
  const r = await run(ctx, repo, `Pushing ${what}…`, io => repo.pushTags(remote, tags.map(t => t.name), io), {
    failTitle: 'Push failed',
    cancellable: true,
  });
  if (r.ok) {
    void vscode.window.showInformationMessage(`Pushed ${what} to ${remote}`);
  }
}

export async function newTag(ctx: Ctx, repo: Repository, target = 'HEAD'): Promise<void> {
  const hash = (await repo.resolve(target)) ?? target;
  const name = await vscode.window.showInputBox({
    title: `Create New Tag on ${/^[0-9a-f]{40}$/.test(hash) ? shortHash(hash) : target}`,
    prompt: 'Name of the new tag',
    validateInput: v => !v ? undefined
      : /\s/.test(v) ? 'Tag name must not contain spaces'
      : repo.tags.some(t => t.name === v) ? `Tag ${v} already exists`
      : validateRefName(v)?.replace('Branch', 'Tag'),
  });
  if (!name) {
    return;
  }

  // tag.gpgSign makes every tag a signed one, which has a message: git would open an editor for it
  const signed = await repo.signsTags();
  const message = signed ? (await vscode.window.showInputBox({
    title: `Create Signed Tag ${name}`,
    prompt: 'Message of the tag (tag.gpgSign is set: the tag is signed, and a signed tag has a message)',
    value: name,
    validateInput: v => v.trim() ? undefined : 'A signed tag needs a message',
  }))?.trim() : undefined;
  if (signed && !message) {
    return;
  }

  // signing may wait for a key to be unlocked: that can be stopped
  const r = await run(ctx, repo, `Creating tag ${name}…`, io => repo.createTag(name, hash, message, false, io), {
    failTitle: `Could not create tag ${name}`,
    cancellable: signed,
  });
  if (r.ok) {
    status(`Created tag ${name}`);
  }
}

// ------------------------------------------------------------------ merge / rebase

/** `--squash` and `--no-commit` leave the merged changes in the working tree: nothing is merged before they are committed. */
const notCommitted = (options: string[]) => options.includes('--squash') || options.includes('--no-commit');

async function mergedNotCommitted(ctx: Ctx, repo: Repository, from: string, into: string): Promise<void> {
  const n = repo.changes.filter(c => c.status !== 'untracked').length;
  if (!n && repo.head.operation === 'none') {
    void vscode.window.showInformationMessage('Already up to date');
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `The changes of ${from} are in the working tree${n ? ` (${plural(n, 'file')})` : ''}, but not committed. Commit them to finish the merge into ${into}.`,
    'Commit…',
  );
  if (choice) {
    ctx.focusCommit();
  }
}

/**
 * Runs a merge or a rebase: local changes that are in the way are stashed and come back
 * afterwards (when it stops on conflicts: once it is continued or aborted). A rebase refuses to start with
 * any change to a tracked file (`always`); a merge only when it would overwrite one, which git tells before
 * it touches anything. `restored` is undefined when nothing had to be stashed.
 */
async function preservingChanges<T>(
  ctx: Ctx,
  repo: Repository,
  what: string,
  always: boolean,
  fn: () => Promise<T>,
): Promise<{ value: T; restored?: boolean | 'later' }> {
  const saving = () => withSavedChanges(ctx, repo, what, 'auto', fn);
  if (always) {
    return repo.changes.some(c => c.status !== 'untracked') ? saving() : { value: await fn() };
  }

  try {
    return { value: await fn() };
  } catch (e) {
    if (!localChangesInTheWay(e)) {
      throw e;
    }
    return saving();
  }
}

export async function merge(ctx: Ctx, repo: Repository, refName: string, options: string[] = []): Promise<void> {
  const cur = repo.head.branch ?? 'HEAD';
  const r = await run(
    ctx,
    repo,
    `Merging ${refName}…`,
    () => preservingChanges(ctx, repo, 'Merge', false, () => repo.merge(refName, options)),
    { failTitle: `Merge of ${refName} failed`, operation: 'Merge' },
  );
  if (!r.ok) {
    return;
  }

  // the changes could not be brought back: that has been told, and is not to be followed by a success message
  if (r.value.restored === false) {
    return;
  }
  if (r.value.restored === true) {
    status('Local changes were stashed for the merge and restored');
  }

  const out = r.value.value.stdout;
  if (/Already up to date/i.test(out)) {
    void vscode.window.showInformationMessage('Already up to date');
    return;
  }

  if (notCommitted(options)) {
    void mergedNotCommitted(ctx, repo, refName, cur);
    return;
  }

  const ref = repo.findRef(refName);
  const actions = ref?.type === 'local' && ref.name !== cur ? ['Delete Branch'] : [];
  const choice = await vscode.window.showInformationMessage(`Merged ${refName} into ${cur}`, ...actions);
  if (choice && ref) {
    await deleteBranch(ctx, repo, ref);
  }
}

export async function rebaseOnto(ctx: Ctx, repo: Repository, onto: string, options: string[] = []): Promise<boolean> {
  const cur = repo.head.branch;
  if (!cur) {
    void vscode.window.showErrorMessage('Rebase is not possible in the detached HEAD state');
    return false;
  }

  const r = await run(ctx, repo, `Rebasing ${cur} onto ${onto}…`,
    () => preservingChanges(ctx, repo, 'Rebase', !options.includes('--autostash'), () => repo.rebase(onto, options)),
    { failTitle: 'Rebase failed', operation: 'Rebase' });
  if (!r.ok) {
    return false;
  }

  if (r.value.restored === false) {
    return true;
  }
  if (r.value.restored === true) {
    status('Local changes were stashed for the rebase and restored');
  }

  void vscode.window.showInformationMessage(`Rebased ${cur} onto ${onto}`);
  return true;
}

/** Makes a remote branch the upstream (tracked branch) of the current branch. */
export async function setAsUpstream(ctx: Ctx, repo: Repository, ref: Ref): Promise<void> {
  const cur = repo.head.branch;
  if (!cur || ref.type !== 'remote') {
    return;
  }

  const r = await run(ctx, repo, `Setting upstream of ${cur}…`, () => repo.setUpstream(cur, ref.name), {
    failTitle: `Could not set ${ref.name} as upstream of ${cur}`,
  });
  if (r.ok) {
    status(`Branch ${cur} now tracks ${ref.name}`);
  }
}

export async function unsetUpstream(ctx: Ctx, repo: Repository, branch: Ref): Promise<void> {
  if (branch.type !== 'local' || !branch.upstream) {
    return;
  }

  const r = await run(ctx, repo, `Unsetting upstream of ${branch.name}…`, () => repo.unsetUpstream(branch.name), {
    failTitle: `Could not unset upstream of ${branch.name}`,
  });
  if (r.ok) {
    status(`Branch ${branch.name} no longer tracks ${branch.upstream}`);
  }
}

// ------------------------------------------------------------------ compare

export function compareWithCurrent(ctx: Ctx, repo: Repository, refName: string): void {
  const cur = repo.head.branch ?? 'HEAD';
  ctx.compareInLog(repo, refName, cur);
}

export async function showDiffWithWorkingTree(ctx: Ctx, repo: Repository, refName: string): Promise<void> {
  await ctx.showChanges(repo, `${refName} ↔ Local`, refName);
}

/**
 * Compares the working tree with the commit where `refName` and what is checked out parted: the changes made
 * here that `refName` lacks, without those it got since.
 */
export async function compareMergeBaseWithLocal(ctx: Ctx, repo: Repository, refName: string): Promise<void> {
  const found = await ctx.showMergeBaseChanges(repo, `Merge base of ${refName} ↔ Local`, refName);
  if (!found) {
    void vscode.window.showWarningMessage(`${q(refName)} and ${q(repo.head.branch ?? 'HEAD')} have no commit in common`);
  }
}

/** Compare Merge Base with Local… of the Command Palette: asks for the branch or tag. */
export async function compareMergeBaseWithLocalOf(ctx: Ctx, repo: Repository): Promise<void> {
  const cur = repo.head.branch;
  const items = [
    ...repo.localBranches.filter(b => b.name !== cur).map(b => ({ label: `$(git-branch) ${b.name}`, ref: b.name })),
    ...repo.remoteBranches.map(b => ({ label: `$(git-branch) ${b.name}`, ref: b.name })),
    ...repo.tags.map(b => ({ label: `$(tag) ${b.name}`, ref: b.name })),
  ];

  const sel = await vscode.window.showQuickPick(items, {
    title: 'Compare Merge Base with Local',
    placeHolder: `Branch or tag: the changes since it and ${cur ? q(cur) : 'HEAD'} parted are shown`,
  });
  if (sel) {
    await compareMergeBaseWithLocal(ctx, repo, sel.ref);
  }
}

export async function showFilesDiff(ctx: Ctx, repo: Repository, a: string, b: string): Promise<void> {
  await ctx.showChanges(repo, `${a} ↔ ${b}`, a, b);
}

// ------------------------------------------------------------------ update / pull

export async function updateBranch(ctx: Ctx, repo: Repository, branch: Ref): Promise<void> {
  if (!branch.upstream || branch.upstreamGone) {
    void vscode.window.showWarningMessage(`Branch ${q(branch.name)} has no upstream branch`);
    return;
  }

  const i = branch.upstream.indexOf('/');
  const remote = branch.upstream.slice(0, i);
  const remoteBranch = branch.upstream.slice(i + 1);

  if (branch.name === repo.head.branch) {
    // the current branch is pulled into, the way Pull does it: by the configured method, or asking for it
    await updateProject(ctx, repo);
    return;
  }

  const r = await run(
    ctx,
    repo,
    `Pulling ${branch.name}…`,
    () => repo.run(['fetch', remote, `${remoteBranch}:${branch.name}`]),
    { quietError: true },
  );
  if (r.ok) {
    status(`Pulled ${branch.name}`);
  } else {
    const msg = isGitError(r.error) ? r.error.stderr : '';
    if (/non-fast-forward|rejected/.test(msg)) {
      void vscode.window.showWarningMessage(`Could not pull ${branch.name}: it has diverged from ${branch.upstream}. Check out the branch and pull.`);
    } else {
      void showError(ctx, `Pull of ${branch.name} failed`, r.error);
    }
  }
}

/**
 * Pull of several local branches: those that are not checked out are fast-forwarded with one fetch per remote,
 * the current one is pulled into as Pull does it. A branch without an upstream branch is left out.
 */
export async function updateBranches(ctx: Ctx, repo: Repository, branches: Ref[]): Promise<void> {
  const tracking = branches.filter(b => b.type === 'local' && b.upstream && !b.upstreamGone && b.upstream.includes('/'));
  const current = tracking.find(b => b.name === repo.head.branch);
  const others = tracking.filter(b => b !== current);

  const byRemote = new Map<string, Ref[]>();
  for (const b of others) {
    const remote = b.upstream!.slice(0, b.upstream!.indexOf('/'));
    byRemote.set(remote, [...byRemote.get(remote) ?? [], b]);
  }

  if (others.length) {
    // Git updates what it can and names the branches it could not fast-forward
    const rejected = new Set<string>();
    const r = await run(ctx, repo, `Pulling ${plural(others.length, 'branch', 'branches')}…`, async () => {
      for (const [remote, list] of byRemote) {
        try {
          await repo.run(['fetch', remote, ...list.map(b => `${b.upstream!.slice(remote.length + 1)}:${b.name}`)]);
        } catch (e) {
          const refused = isGitError(e) ? [...e.stderr.matchAll(/^ ! \[rejected\]\s+\S+\s+->\s+(\S+)/gm)].map(m => m[1]) : [];
          if (!refused.length) {
            throw e;
          }

          refused.forEach(name => rejected.add(name));
        }
      }
    }, { quietError: true });
    if (!r.ok) {
      void showError(ctx, 'Pull failed', r.error);
      return;
    }

    const pulled = others.filter(b => !rejected.has(b.name));
    const diverged = others.filter(b => rejected.has(b.name));
    if (pulled.length) {
      status(`Pulled ${refNames(pulled)}`);
    }
    if (diverged.length === 1) {
      void vscode.window.showWarningMessage(`Could not pull ${diverged[0].name}: it has diverged from ${diverged[0].upstream}. Check out the branch and pull.`);
    } else if (diverged.length) {
      void vscode.window.showWarningMessage(`Could not pull ${refNames(diverged)}: they have diverged from their upstream branches. Check out a branch to pull it.`);
    }
  }

  if (current) {
    await updateProject(ctx, repo);
  }
}

/** Git refused to merge because it would overwrite local changes to tracked files (untracked ones cannot be stashed away). */
function localChangesInTheWay(e: unknown): boolean {
  if (!isGitError(e)) {
    return false;
  }

  const text = `${e.stdout}\n${e.stderr}`;
  return /would be overwritten by merge|commit your changes or stash them/i.test(text) && !/untracked working tree files/i.test(text);
}

/**
 * Rebase onto `onto` with --interactive: the rebase dialog plans the rebase of the current branch onto it;
 * nothing is rebased before Start Rebasing.
 */
export async function rebaseInteractivelyOnto(ctx: Ctx, repo: Repository, onto: string, options: string[] = []): Promise<void> {
  if (!repo.head.branch) {
    void vscode.window.showErrorMessage('Rebase is not possible in the detached HEAD state');
    return;
  }

  const base = await repo.resolve(onto);
  if (base && (await repo.commitsSince(base)).length) {
    // the todo list is written by the dialog: of the options only --update-refs has a say then
    ctx.showRebaseDialog(repo, base, { name: onto, options: options.filter(o => o === '--update-refs') });
    return;
  }

  // no commits of its own: there is nothing to edit, the branch is only moved
  await rebaseOnto(ctx, repo, onto, options);
}

/** `signal`: aborting it stops the pull, as its own Cancel button does. Answers once the pull is over; its summary does not hold it up. */
export async function pull(
  ctx: Ctx,
  repo: Repository,
  remote: string,
  branch: string,
  mode: 'merge' | 'rebase',
  options: string[] = [],
  signal?: AbortSignal,
): Promise<boolean> {
  const before = repo.head.hash;

  // Local changes that are in the way are stashed and come back afterwards (when the
  // pull stops on conflicts: once it is continued or aborted). A rebase refuses to start with any change to
  // a tracked file; a merge only when it would overwrite one, which git tells before it touches anything.
  const r = await run(
    ctx,
    repo,
    `Pulling ${repo.name}…`,
    io => preservingChanges(ctx, repo, 'Pull', mode === 'rebase', () => repo.pull(remote, branch, mode, options, io)),
    { failTitle: 'Pull failed', operation: mode === 'rebase' ? 'Rebase' : 'Merge', cancellable: signal ?? true },
  );
  if (!r.ok) {
    return false;
  }

  // the changes could not be brought back: that has been told, and is not to be followed by a success message
  if (r.value.restored === false) {
    return true;
  }
  if (r.value.restored === true) {
    status('Local changes were stashed for the pull and restored');
  }

  const after = repo.head.hash;
  if (notCommitted(options) && before === after) {
    void mergedNotCommitted(ctx, repo, `${remote}/${branch}`, repo.head.branch ?? 'HEAD');
    return true;
  }
  if (before === after || !before || !after) {
    void vscode.window.showInformationMessage('Already up to date');
    return true;
  }

  let summary = 'Pull successful';
  let incoming = after;
  try {
    const files = (await repo.diffNameStatus(before, after)).length;

    // a merge commit this update created is not an incoming commit
    const parents = (await repo.run(['rev-list', '--parents', '-n', '1', after], { silent: true })).stdout.trim().split(' ').slice(1);
    incoming = parents.length === 2 && parents[0] === before ? parents[1] : after;

    if (mode === 'rebase') {
      // neither are the own commits that were rebased: the incoming ones end at what was fetched
      const fetched = await repo.resolve('FETCH_HEAD');
      if (fetched && await repo.isAncestor(fetched, after)) {
        incoming = fetched;
      }
    }

    const commits = (await repo.run(['rev-list', '--count', `${before}..${incoming}`], { silent: true })).stdout.trim();
    summary = `${files} ${files === 1 ? 'file' : 'files'} changed in ${commits} ${commits === '1' ? 'commit' : 'commits'}`;
  } catch { /* keep generic summary */ }

  // not awaited: the notification stays until it is closed, and what follows a pull (the push that was rejected) does not wait for that
  void vscode.window.showInformationMessage(summary, 'View Commits').then(choice => {
    if (choice) {
      ctx.openLogTab(repo, 'Pull Info', { range: `${before}..${mode === 'rebase' ? incoming : after}` }, 'compare');
    }
  });

  return true;
}

// ------------------------------------------------------------------ branches popup

/** `unavailable`: the entry is shown with the reason as its description and does nothing (a quick pick cannot grey out). */
type Item = vscode.QuickPickItem & { run?: () => unknown; ref?: Ref; unavailable?: boolean };

const sep = (label = ''): Item => ({ label, kind: vscode.QuickPickItemKind.Separator });

function trackText(b: Ref): string {
  const parts: string[] = [];
  if (b.behind) {
    parts.push(`↙${b.behind > 99 ? '99+' : b.behind}`);
  }
  if (b.ahead) {
    parts.push(`↗${b.ahead > 99 ? '99+' : b.ahead}`);
  }

  return parts.join(' ');
}

/**
 * The actions of a branch or tag in the Branches popup: the entries of its menu in the Log's Branches pane.
 * What that menu greys out, by the same rules, is left out here (a quick pick cannot grey out).
 */
export function branchActions(ctx: Ctx, repo: Repository, ref: Ref): Item[] {
  const cur = repo.head.branch;
  const curQ = cur ? q(cur) : 'HEAD';
  const isCurrent = ref.type === 'local' && ref.name === cur;
  const why = refMenuWhy(repo, ref);

  const items: Item[] = [];
  const add = (label: string, fn: () => unknown, reason?: string) => {
    if (!reason) {
      items.push({ label, run: fn });
    }
  };

  if (ref.type === 'tag') {
    add(`Compare with ${curQ}`, () => compareWithCurrent(ctx, repo, ref.name));
    add('Compare with Local', () => showDiffWithWorkingTree(ctx, repo, ref.name));
    add('Compare Merge Base with Local', () => compareMergeBaseWithLocal(ctx, repo, ref.name));
    items.push(sep());
    add('Checkout', () => checkout(ctx, repo, ref), why.checkout);
    items.push(sep());
    add('Reset Current Branch to Here…', () => resetTo(ctx, repo, ref.name));
    items.push(sep());
    add(`Merge into ${curQ}`, () => merge(ctx, repo, ref.name), why.merge);
    items.push(sep());
    for (const remote of repo.remotes) {
      add(`Push to ${remote}`, () => pushTags(ctx, repo, [ref], remote));
    }
    items.push(sep());
    add('Delete', () => deleteBranch(ctx, repo, ref));

    return trimSeps(items);
  }

  // what makes no sense for the current branch is left out, as in the pane
  if (!isCurrent) {
    add(`Compare with ${curQ}`, () => compareWithCurrent(ctx, repo, ref.name));
  }
  add('Compare with Local', () => showDiffWithWorkingTree(ctx, repo, ref.name));
  if (!isCurrent) {
    add('Compare Merge Base with Local', () => compareMergeBaseWithLocal(ctx, repo, ref.name));
  }
  items.push(sep());
  if (!isCurrent) {
    add('Checkout', () => checkout(ctx, repo, ref));
  }
  add('New Branch…', () => newBranch(ctx, repo, ref.name, ref.name));
  items.push(sep());
  if (!isCurrent) {
    add('Reset Current Branch to Here…', () => resetTo(ctx, repo, ref.name));
    items.push(sep());
    add(`Merge into ${curQ}`, () => merge(ctx, repo, ref.name), why.merge);
    add(`Rebase ${curQ} onto`, () => rebaseOnto(ctx, repo, ref.name), why.rebaseOnto);
    add(`Interactively Rebase ${curQ} onto…`, () => rebaseInteractivelyOnto(ctx, repo, ref.name), why.rebaseOnto);
  }
  items.push(sep());

  if (ref.type === 'local') {
    add(isCurrent ? pullLabel() : 'Pull', () => updateBranch(ctx, repo, ref), why.update);
    add('Push…', () => ctx.showPushDialog(repo, { branch: ref.name }));
    add('Unset Upstream', () => unsetUpstream(ctx, repo, ref), why.unsetUpstream);
  } else {
    const i = ref.name.indexOf('/');
    const remote = ref.name.slice(0, i);
    const rb = ref.name.slice(i + 1);
    add(`Pull into ${curQ} Using Rebase`, () => pull(ctx, repo, remote, rb, 'rebase'), why.pull);
    add(`Pull into ${curQ} Using Merge`, () => pull(ctx, repo, remote, rb, 'merge'), why.pull);
    add(`Set as Upstream for ${curQ}`, () => setAsUpstream(ctx, repo, ref), why.setAsUpstream);
  }

  items.push(sep());
  add('Rename…', () => renameBranch(ctx, repo, ref));
  if (!isCurrent) {
    add('Delete', () => deleteBranch(ctx, repo, ref));
  }

  return trimSeps(items);
}

function trimSeps(items: Item[]): Item[] {
  const out: Item[] = [];
  for (const it of items) {
    if (it.kind === vscode.QuickPickItemKind.Separator
      && (out.length === 0 || out[out.length - 1].kind === vscode.QuickPickItemKind.Separator)) {
      continue;
    }
    out.push(it);
  }

  while (out.length && out[out.length - 1].kind === vscode.QuickPickItemKind.Separator) {
    out.pop();
  }

  return out;
}

export async function showBranchActions(ctx: Ctx, repo: Repository, ref: Ref, back?: () => void): Promise<void> {
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = ref.type === 'tag' ? `Tag ${q(ref.name)}` : `Branch ${q(ref.name)}`;
  qp.items = branchActions(ctx, repo, ref);
  qp.placeholder = 'Select action';
  if (back) {
    qp.buttons = [vscode.QuickInputButtons.Back];
  }

  qp.onDidTriggerButton(() => {
    qp.hide();
    back?.();
  });

  qp.onDidAccept(() => {
    const it = qp.selectedItems[0];
    qp.hide();
    void it?.run?.();
  });

  qp.onDidHide(() => qp.dispose());
  qp.show();
}

export async function showBranchesPopup(ctx: Ctx, repoArg?: Repository): Promise<void> {
  const repo = repoArg ?? ctx.repos.active;
  if (!repo) {
    noRepository(ctx);
    return;
  }

  await repo.refresh({ refs: true, status: true });
  const recent = await repo.recentBranches();
  const cur = repo.head.branch;
  const op = repo.head.operation;

  /** `why`: the reason the entry cannot be used now. */
  const cmd = (label: string, command: string, why?: string | false): Item => (why
    ? { label, description: why, unavailable: true }
    : { label, run: () => vscode.commands.executeCommand(command, repo.root) });

  const noRemote = !repo.remotes.length && 'No remotes are defined';
  // a rebase detaches the HEAD for as long as it takes: that is not what is in the way then
  const detached = !cur && (op === 'rebase' ? 'Unfinished rebase' : 'Detached HEAD');

  const items: Item[] = [
    // Fetch comes first: the entry that Enter runs when the popup opens.
    cmd('$(repo-fetch) Fetch', 'idemGit.fetch', noRemote),
    cmd(`$(arrow-down) ${pullLabel()}`, 'idemGit.updateProject', (op !== 'none' && `Unfinished ${op}`) || detached || noRemote),
    cmd('$(arrow-up) Push…', 'idemGit.push', detached || noRemote),
    cmd('$(git-commit) Commit…', 'idemGit.commit'),
    cmd('Manage Remotes…', 'idemGit.manageRemotes'),
    sep(),
  ];

  if (op === 'rebase') {
    items.push(
      cmd('Continue Rebase', 'idemGit.continueOperation'),
      cmd('Skip Commit', 'idemGit.skipCommit'),
      cmd('Abort Rebase', 'idemGit.abortOperation'),
    );
  }
  if (op === 'merge') {
    items.push(cmd('Abort Merge', 'idemGit.abortOperation'));
  }
  if (op === 'cherry-pick') {
    items.push(cmd('Continue Cherry-Pick', 'idemGit.continueOperation'), cmd('Abort Cherry-Pick', 'idemGit.abortOperation'));
  }
  if (op === 'revert') {
    items.push(cmd('Abort Revert', 'idemGit.abortOperation'));
  }

  items.push(cmd('$(plus) New Branch…', 'idemGit.newBranch'), cmd('Checkout Tag or Commit…', 'idemGit.checkoutRevision'));

  const branchItem = (b: Ref): Item => {
    const isCur = b.type === 'local' && b.name === cur;
    const iconName = b.type === 'tag' ? 'tag' : isCur ? 'target' : 'git-branch';
    const track = b.type === 'local' ? trackText(b) : '';

    return {
      label: `$(${iconName}) ${b.name}`,
      description: [track, b.type === 'local' && b.upstream ? b.upstream : ''].filter(Boolean).join('  '),
      ref: b,
      buttons: [{ iconPath: new vscode.ThemeIcon('chevron-right'), tooltip: 'Actions' }],
    };
  };

  const locals = repo.localBranches.slice().sort((a, b) => (a.name === cur ? -1 : b.name === cur ? 1 : a.name.localeCompare(b.name)));

  if (recent.length) {
    items.push(sep('Recent'));
    for (const n of recent) {
      const b = repo.findRef(n);
      if (b) {
        items.push(branchItem(b));
      }
    }
  }

  items.push(sep('Local'));
  items.push(...locals.map(branchItem));

  if (repo.remoteBranches.length) {
    items.push(sep('Remote'));
    items.push(...repo.remoteBranches.map(branchItem));
  }

  if (repo.tags.length) {
    items.push(sep('Tags'));
    items.push(...repo.tags.slice().reverse().slice(0, 200).map(branchItem));
  }

  const qp = vscode.window.createQuickPick<Item>();
  qp.title = ctx.repos.repositories.length > 1 ? `Git Branches in ${repo.name}` : 'Git Branches';
  qp.placeholder = 'Search for branches and actions';
  qp.matchOnDescription = true;
  qp.items = items;

  const reopen = () => void showBranchesPopup(ctx, repo);
  qp.onDidTriggerItemButton(e => {
    if (e.item.ref) {
      qp.hide();
      void showBranchActions(ctx, repo, e.item.ref, reopen);
    }
  });

  qp.onDidAccept(() => {
    const it = qp.selectedItems[0];
    if (!it || it.unavailable) {
      return;
    }

    qp.hide();
    if (it.ref) {
      void showBranchActions(ctx, repo, it.ref, reopen);
    } else {
      void it.run?.();
    }
  });

  qp.onDidHide(() => qp.dispose());
  qp.show();
}

export function createBranchStatusBar(ctx: Ctx): vscode.Disposable {
  const item = vscode.window.createStatusBarItem('idemGit.branch', vscode.StatusBarAlignment.Left, 10000);
  item.name = 'Git Branch (Idem Git)';
  item.command = 'idemGit.branches';

  const update = () => {
    const repo = ctx.repos.active;
    if (!repo) {
      item.hide();
      return;
    }

    const h = repo.head;
    // during a rebase the HEAD is detached, yet it is a branch that is being rebased
    const name = h.branch ?? h.rebasing ?? (h.hash ? shortHash(h.hash) : 'no commits');
    const prefix = h.operation === 'merge' ? 'Merging '
      : h.operation === 'rebase' ? 'Rebasing '
      : h.operation === 'cherry-pick' ? 'Cherry-picking in '
      : h.operation === 'revert' ? 'Reverting in '
      : '';
    const arrows = (h.behind ? ` ↙${h.behind}` : '') + (h.ahead ? ` ↗${h.ahead}` : '');
    item.text = `$(${h.branch || h.rebasing ? 'git-branch' : 'warning'}) ${prefix}${name}${arrows}`;

    const tip = new vscode.MarkdownString();
    tip.appendMarkdown(
      h.branch ? `Git Branch: **${h.branch}**`
        : h.rebasing ? `Rebasing branch **${h.rebasing}**`
        : `Detached HEAD: no branch is checked out`,
    );
    if (ctx.repos.repositories.length > 1) {
      tip.appendMarkdown(`\n\nRepository: ${repo.name}`);
    }

    if (h.ahead && h.behind) {
      tip.appendMarkdown(`\n\n${h.behind} incoming and ${h.ahead} outgoing commits`);
    } else if (h.behind) {
      tip.appendMarkdown(`\n\n${h.behind} incoming ${h.behind === 1 ? 'commit' : 'commits'}`);
    } else if (h.ahead) {
      tip.appendMarkdown(`\n\n${h.ahead} outgoing ${h.ahead === 1 ? 'commit' : 'commits'}`);
    }

    item.tooltip = tip;
    item.backgroundColor = h.operation !== 'none' ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    item.show();
  };

  const subs = [ctx.repos.onDidChange(update), vscode.window.onDidChangeActiveTextEditor(update)];
  update();
  return vscode.Disposable.from(item, ...subs);
}

/** Asks which repository the status bar and the Branches popup are about: a fixed one, or that of the active editor. */
export async function selectRepository(ctx: Ctx): Promise<void> {
  const repos = ctx.repos.repositories;
  // nothing to select: the dialog registers repositories
  if (!repos.length) {
    await vscode.commands.executeCommand('idemGit.repositories');
    return;
  }

  const selected = ctx.repos.selected;
  const mark = (on: boolean) => (on ? '$(check) ' : '$(blank) ');
  type RepoItem = vscode.QuickPickItem & { repo?: Repository; auto?: boolean; configure?: boolean };
  const items: RepoItem[] = [
    { label: `${mark(!selected)}Auto`, description: 'the repository of the active editor', auto: true },
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    ...repos.map((r): RepoItem => ({
      label: mark(r === selected) + r.name,
      description: `${r.head.branch ?? 'detached HEAD'}  ·  ${r.root}`,
      repo: r,
    })),
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    { label: '$(blank) Repositories…', description: 'register and unregister repositories', configure: true },
  ];

  const sel = await vscode.window.showQuickPick(items, {
    title: 'Select Repository',
    placeHolder: 'Repository of the status bar and the Branches popup',
    matchOnDescription: true,
  });
  if (sel?.configure) {
    await vscode.commands.executeCommand('idemGit.repositories');
  } else if (sel) {
    ctx.repos.select(sel.auto ? undefined : sel.repo);
  }
}

/**
 * Names the repository the branch item is about, left of it. A click selects a repository when there are
 * several and leads to the Repositories dialog.
 */
export function createRepositoryStatusBar(ctx: Ctx): vscode.Disposable {
  const item = vscode.window.createStatusBarItem('idemGit.repository', vscode.StatusBarAlignment.Left, 10001);
  item.name = 'Git Repository (Idem Git)';

  const update = () => {
    const repo = ctx.repos.active;
    const tip = new vscode.MarkdownString();

    if (ctx.repos.gitMissing) {
      item.text = '$(warning) Git Not Installed';
      tip.appendMarkdown(`${GIT_MISSING}\n\nClick for the download and the setting`);
    } else if (!repo && ctx.repos.searching && vscode.workspace.workspaceFolders?.length) {
      item.text = '$(loading~spin) Looking for Repositories…';
      tip.appendMarkdown('The workspace is being looked through for Git repositories');
    } else if (!repo) {
      item.text = '$(repo) No Repository';
      tip.appendMarkdown('No Git repository is registered\n\nClick to open Repositories…');
    } else if (ctx.repos.repositories.length < 2) {
      item.text = `$(repo) ${repo.name}`;
      tip.appendMarkdown(`Git Repository: **${repo.name}**\n\nClick to open Repositories…`);
    } else {
      const pinned = !!ctx.repos.selected;
      item.text = `$(repo) ${repo.name}${pinned ? ' $(pinned)' : ''}`;
      tip.appendMarkdown(`Git Repository: **${repo.name}**\n\n${pinned ? 'Selected manually' : 'Auto: follows the active editor'}\n\nClick to select a repository or open Repositories…`);
    }

    // without Git the click leads to what helps: the download and the git.path setting
    item.command = ctx.repos.gitMissing ? 'idemGit.gitMissing'
      : ctx.repos.repositories.length < 2 ? 'idemGit.repositories'
      : 'idemGit.selectRepository';
    item.tooltip = tip;
    item.show();
  };

  const subs = [ctx.repos.onDidChange(update), vscode.window.onDidChangeActiveTextEditor(update)];
  update();
  return vscode.Disposable.from(item, ...subs);
}
