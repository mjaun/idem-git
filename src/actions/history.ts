// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the message of squashed commits, reword, undoing an edit of the history, applying commits over local changes.
//   plugins/git4idea/backend/src/rebase/GitSquashedCommitsMessage.kt
//   plugins/git4idea/backend/src/rebase/GitRewordOperation.kt
//   plugins/git4idea/backend/src/rebase/log/GitCommitEditingOperationResult.kt
//   plugins/git4idea/backend/src/applyChanges/GitApplyChangesProcess.kt
// Rewritten in TypeScript and modified for Idem Git.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Repository, ResetMode } from '../git/repository';
import { Change, Commit, RebaseTodoEntry } from '../common/types';
import { Ctx } from '../ctx';
import { isGitError, run, showError } from '../run';
import { savedChangesSettled, withSavedChanges } from '../features/autoStash';
import { plural, shortHash, cfg, status } from '../util';
import { BACK, Back, StepPos, inputStep, pickStep, runSteps } from '../steps';

/** Everything from this line on is not part of a message that is edited in an editor tab (as `git commit --cleanup=scissors`). */
const SCISSORS = '# ------------------------ >8 ------------------------';
let messageEdits = 0;

/** The message in the text of the editor tab: what is above the scissors line. A `#` line above it is part of the message. */
export function editedMessage(text: string): string {
  const lines = text.split(/\r?\n/);
  const cut = lines.indexOf(SCISSORS);
  return (cut < 0 ? lines : lines.slice(0, cut)).join('\n').trim();
}

/** What `inputMessage` answers when its "Open in Editor" button is pressed. */
const EDITOR = Symbol('editor');

/** The single-line input box: the message, `EDITOR` for its "Open in Editor" button, undefined when cancelled. */
function inputMessage(title: string, prompt: string, initial: string): Promise<string | typeof EDITOR | undefined> {
  const input = vscode.window.createInputBox();
  input.title = title;
  input.prompt = `${prompt} (the button opens an editor, for a message of several lines)`;
  input.value = initial;
  input.ignoreFocusOut = true;

  const editor: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Open in Editor (to add a description)' };
  input.buttons = [editor];

  return new Promise(resolve => {
    const invalid = (): boolean => {
      input.validationMessage = input.value.trim() ? undefined : 'Specify commit message';
      return !!input.validationMessage;
    };

    input.onDidChangeValue(() => void invalid());

    input.onDidAccept(() => {
      if (invalid()) {
        return;
      }

      resolve(input.value.trim());
      input.hide();
    });

    input.onDidTriggerButton(b => {
      if (b === editor) {
        resolve(EDITOR);
        input.hide();
      }
    });

    input.onDidHide(() => {
      resolve(undefined);
      input.dispose();
    });

    input.show();
  });
}

/**
 * Lets the user edit a commit message. A single-line message is edited in an input box, whose button moves it
 * to an editor tab; a longer one opens in that tab at once. The tab shows a temporary file of its own (two
 * edits never share one) that is read when the tab is closed.
 *
 * Returns undefined when the edit was cancelled, the message is empty or it is the `initial` one: closing the
 * tab untouched changes nothing. Closing a tab is not a decision either: with `confirm` the user is asked
 * whether to go on with the message (the button is `confirm.button`).
 */
export async function editMessage(
  repo: Repository, title: string, prompt: string, initial: string,
  confirm?: { title: string; question: string; button: string },
): Promise<string | undefined> {
  let text = initial;
  if (!initial.includes('\n')) {
    const v = await inputMessage(title, prompt, initial);
    if (v === undefined) {
      return undefined;
    }
    if (v !== EDITOR) {
      return v;
    }

    text = initial + '\n\n';
  }

  const dir = path.join(repo.gitDir, 'idem-git', `message-${Date.now().toString(36)}-${++messageEdits}`);
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'COMMIT_EDITMSG');

  const how = confirm
    ? 'Edit the message above, save and close this tab: you are asked to confirm before anything is changed.'
    : 'Edit the message above, save and close this tab to apply. An unchanged or empty message changes nothing.';
  const footer = `\n${SCISSORS}\n# ${title}: ${prompt}\n# ${how}\n# This line and everything below it is ignored.\n`;
  await fs.promises.writeFile(file, text + '\n' + footer);

  const uri = vscode.Uri.file(file);
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, { preview: false });

  const msg = await new Promise<string>(resolve => {
    const sub = vscode.window.tabGroups.onDidChangeTabs(async e => {
      const closed = e.closed.some(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString());
      if (!closed) {
        return;
      }

      sub.dispose();

      let edited = '';
      try {
        edited = await fs.promises.readFile(file, 'utf8');
      } catch { /* cancelled */ }

      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      resolve(editedMessage(edited));
    });
  });

  if (!msg) {
    return undefined;
  }
  if (!confirm) {
    return msg === initial.trim() ? undefined : msg;
  }

  const subject = msg.split('\n')[0];
  const ok = await vscode.window.showWarningMessage(
    confirm.title,
    { modal: true, detail: `${confirm.question}\n\n${subject.length > 100 ? subject.slice(0, 100) + '…' : subject}` },
    confirm.button,
  );

  return ok ? msg : undefined;
}

// ------------------------------------------------------------------ simple commit operations

/**
 * Cherry-picks or reverts (`fn`). Local changes that are in the way are not stashed unasked: the
 * failure offers to stash them and retry. They come back by themselves when the operation succeeds; when it
 * stops on conflicts they stay in the stash and Restore is offered once it is continued or aborted.
 */
async function applyCommits<T>(
  ctx: Ctx,
  repo: Repository,
  name: 'Cherry-Pick' | 'Revert',
  title: string,
  apply: () => Promise<T>,
  done: string | ((result: T) => string),
): Promise<void> {
  const opts = {
    failTitle: `${name === 'Revert' ? 'Revert' : 'Cherry-pick'} failed`,
    operation: name === 'Revert' ? 'Revert' : 'Cherry-pick',
  };

  let success = typeof done === 'string' ? done : '';
  const fn = typeof done === 'string' ? apply : async () => {
    const result = await apply();
    success = done(result);
    return result;
  };

  const r = await run(ctx, repo, title, fn, { ...opts, quietError: true });
  if (r.ok) {
    void vscode.window.showInformationMessage(success);
    return;
  }
  if (r.conflicts) {
    return;
  }

  const msg = isGitError(r.error) ? r.error.stderr : r.error instanceof Error ? r.error.message : String(r.error);
  const untracked = /untracked working tree files would be overwritten/i.test(msg);
  if (untracked || !/local changes|would be overwritten|index contains uncommitted|commit your changes or stash/i.test(msg)) {
    void showError(ctx, opts.failTitle, r.error);
    return;
  }

  const files = msg.split('\n').filter(l => /^\t/.test(l)).map(l => l.trim());
  const choice = await vscode.window.showErrorMessage(
    `${opts.failTitle}: local changes${files.length ? ` to ${files.length === 1 ? files[0] : plural(files.length, 'file')}` : ''} are in the way. Commit, stash or discard them first.`,
    'Stash Changes and Retry');
  if (!choice) {
    return;
  }

  const r2 = await run(ctx, repo, title, () => withSavedChanges(ctx, repo, name, 'offer', fn), opts);
  if (r2.ok && r2.value.restored !== false) {
    void vscode.window.showInformationMessage(success);
  }
}

export async function cherryPick(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  // apply oldest first
  const ordered = commits.slice().reverse();
  await applyCommits(
    ctx,
    repo,
    'Cherry-Pick',
    ordered.length === 1 ? `Cherry-picking '${ordered[0].subject}'…` : `Cherry-picking ${ordered.length} commits…`,
    () => repo.cherryPick(ordered.map(c => c.hash), { recordOrigin: cfg('cherryPick.addSuffix', false) }),
    ({ skipped }) => {
      const where = repo.head.branch ?? 'the current branch';
      if (skipped >= ordered.length) {
        return ordered.length === 1
          ? `Nothing was cherry-picked: ${where} has the changes of ${shortHash(ordered[0].hash)} ${ordered[0].subject} already`
          : `Nothing was cherry-picked: ${where} has the changes of these ${ordered.length} commits already`;
      }

      const picked = ordered.length - skipped;
      return `Cherry-pick successful: ${ordered.length === 1 ? `${shortHash(ordered[0].hash)} ${ordered[0].subject}` : plural(picked, 'commit')}`
        + (skipped ? ` (${plural(skipped, 'commit')} skipped: ${where} has ${skipped === 1 ? 'its' : 'their'} changes already)` : '');
    },
  );
}

export async function revertCommits(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  if (commits.some(c => c.parents.length > 1)) {
    void vscode.window.showWarningMessage('Merge commits cannot be reverted');
    return;
  }

  await applyCommits(
    ctx,
    repo,
    'Revert',
    `Reverting ${plural(commits.length, 'commit')}…`,
    () => repo.revert(commits.map(c => c.hash)),
    `Revert successful: ${commits.length === 1 ? `${shortHash(commits[0].hash)} ${commits[0].subject}` : plural(commits.length, 'commit')}`,
  );
}

/** Asks for the reset mode and resets. As a step of a longer prompt (`pos`), answers BACK when its Back button is pressed. */
export async function resetTo(
  ctx: Ctx,
  repo: Repository,
  target: string,
  subject?: string,
  author?: string,
  pos?: StepPos,
): Promise<Back | void> {
  const cur = repo.head.branch ?? `HEAD (${shortHash(repo.head.hash ?? '')})`;
  const last = ctx.context.workspaceState.get<ResetMode>('idemGit.resetMode', 'mixed');

  const modes: (vscode.QuickPickItem & { mode: ResetMode })[] = [
    { label: 'Soft', mode: 'soft', detail: "Files won't change, differences will be staged for commit." },
    { label: 'Mixed', mode: 'mixed', detail: "Files won't change, differences won't be staged." },
    { label: 'Hard', mode: 'hard', detail: 'Files will be reverted to the state of the selected commit. Warning: any local changes will be lost.' },
    { label: 'Keep', mode: 'keep', detail: 'Files will be reverted to the state of the selected commit, but local changes will be kept intact.' },
  ];

  const label = /^[0-9a-f]{40}$/.test(target) ? shortHash(target) : target;
  const sel = await pickStep(pos, {
    title: `Git Reset: ${cur} → ${label}${subject ? ` "${subject.length > 40 ? subject.slice(0, 40) + '…' : subject}"` : ''}${author ? ` by ${author}` : ''}`,
    placeholder: 'Moves the current branch to the selected commit; the mode decides what becomes of the files and the index',
    items: modes,
    // Hard is never proposed: Enter alone must not discard local changes
    active: modes.find(m => m.mode === (last === 'hard' ? 'mixed' : last)),
  });
  if (sel === BACK) {
    return BACK;
  }
  if (!sel) {
    return;
  }

  // the commits the reset takes off the branch
  const leaving = Number(
    (await repo.run(['rev-list', '--count', `${target}..HEAD`], { silent: true }).then(o => o.stdout, () => '0')).trim(),
  ) || 0;

  if (sel.mode === 'hard') {
    await repo.refresh({ status: true });
    const lost = repo.changes.filter(c => c.status !== 'untracked');
    if (lost.length) {
      const ok = await vscode.window.showWarningMessage('Hard Reset', {
        modal: true,
        detail: `The uncommitted changes of ${lost.length === 1 ? lost[0].path : plural(lost.length, 'file')} will be lost. This cannot be undone.` +
          (leaving ? `\n\n${plural(leaving, 'commit')} will leave ${cur}; Undo in the notification brings ${leaving === 1 ? 'it' : 'them'} back, the uncommitted changes not.` : ''),
      }, 'Reset');
      if (!ok) {
        return;
      }
    }
  }

  await ctx.context.workspaceState.update('idemGit.resetMode', sel.mode);

  const oldHead = repo.head.hash;
  const r = await run(ctx, repo, 'Resetting…', () => repo.reset(target, sel.mode), { failTitle: 'Reset failed' });
  if (!r.ok) {
    return;
  }

  if (!oldHead || repo.head.hash === oldHead) {
    status(`Reset successful: ${cur} → ${label}`);
    return;
  }

  // Undo moves the branch back in the same mode (what a hard reset discarded stays discarded). The old tip
  // is in the Git console as well, for when the notification is gone.
  ctx.output.appendLine(`Reset ${cur} to ${label} (was ${oldHead.slice(0, 8)})`);
  const undoMode: ResetMode = sel.mode === 'hard' ? 'keep' : sel.mode;
  void undoable(
    ctx,
    repo,
    `Reset ${cur} to ${label}${leaving ? `: ${plural(leaving, 'commit')} left the branch` : ''}`,
    oldHead,
    [],
    undoMode,
  );
}

export async function resetHead(ctx: Ctx, repo: Repository): Promise<void> {
  let target = 'HEAD';

  const askTarget = async (pos: StepPos) => {
    const v = await inputStep(pos, {
      title: 'Reset HEAD', prompt: 'Commit to reset to: a branch, tag, hash or an expression like HEAD~1', value: target,
      validate: async v => ((await repo.resolve(v.trim())) ? undefined : 'There is no such commit'),
    });
    if (!v || v === BACK) {
      return v === BACK ? v : undefined;
    }

    target = v.trim();
    return true;
  };

  // the mode is the last step: it resets, unless Back is pressed
  const reset = async (pos: StepPos) => (await resetTo(ctx, repo, target, undefined, undefined, pos)) === BACK ? BACK : true;
  await runSteps(() => [askTarget, reset]);
}

async function checkEditable(repo: Repository, commits: Commit[], what: string, allowMerge = false): Promise<boolean> {
  const fail = (m: string) => {
    void vscode.window.showWarningMessage(m);
    return false;
  };

  if (!repo.head.hash) {
    return fail('The repository has no commits yet');
  }
  if (repo.head.operation !== 'none') {
    return fail(`Cannot ${what} during ${repo.head.operation}`);
  }

  for (const c of commits) {
    if (!allowMerge && c.parents.length > 1) {
      return fail(`The selected commit has ${c.parents.length} parents`);
    }
    if (!(await repo.isAncestor(c.hash, 'HEAD'))) {
      return fail('The commit is not in the current branch');
    }
  }

  return true;
}

/**
 * Builds a todo for all commits after the parent of the oldest selected commit, with `edit` applied to it, and
 * rebases by it. Local changes are stashed for it and come back when the rebase is over; `restored` is false
 * when the rebase went through but they could not be brought back (the user has been told).
 */
async function rewrite(
  ctx: Ctx,
  repo: Repository,
  oldest: Commit,
  title: string,
  edit: (entries: RebaseTodoEntry[], commits: Commit[]) => void | Promise<void>,
): Promise<{ ok: boolean; restored: boolean }> {
  const base = oldest.parents[0];
  const commits = await repo.commitsSince(base);
  if (commits.some(c => c.parents.length > 1)) {
    void vscode.window.showWarningMessage(`${title}: there are merge commits between the selected commit and HEAD, which cannot be rewritten`);
    return { ok: false, restored: true };
  }

  const entries: RebaseTodoEntry[] = commits.map(c => ({ action: 'pick', hash: c.hash }));
  await edit(entries, commits);

  const dirty = repo.changes.some(c => c.status !== 'untracked');
  const r = await run(ctx, repo, `${title}…`, async () => {
    if (!dirty) {
      await repo.rebaseWithTodo(base, entries);
      return true;
    }

    return (await withSavedChanges(ctx, repo, title, 'auto', () => repo.rebaseWithTodo(base, entries))).restored !== false;
  }, { failTitle: `${title} failed`, operation: 'Rebase' });

  return { ok: r.ok, restored: !r.ok || r.value };
}

/**
 * Tells that an operation moved the branch from `oldHead` to where it is now, with an Undo button. Undo is
 * refused once the branch has moved on: resetting then would take the commits made since with it.
 */
export async function undoable(
  ctx: Ctx,
  repo: Repository,
  message: string,
  oldHead: string,
  extra: string[] = [],
  mode: ResetMode = 'keep',
): Promise<string | undefined> {
  const newHead = repo.head.hash;
  const branch = repo.head.branch;

  const choice = await vscode.window.showInformationMessage(message, 'Undo', ...extra);
  if (choice === 'Undo') {
    await repo.refresh({ status: true });
    if (repo.head.hash !== newHead || repo.head.branch !== branch || repo.head.operation !== 'none') {
      void vscode.window.showErrorMessage('Cannot undo: the repository has already been changed');
      return undefined;
    }

    const r = await run(ctx, repo, 'Undoing…', () => repo.reset(oldHead, mode), { failTitle: 'Undo failed' });
    if (r.ok) {
      status('Undone');
    }

    return undefined;
  }

  return choice;
}

/**
 * A rewrite went through, but the local changes that were stashed for it could not be brought back (that has
 * been told). Undo would reset over the half-restored files, so it is not offered: the message says where the
 * branch was, which is what is needed to get there.
 */
export function rewrittenWithoutUndo(repo: Repository, before: string, oldHead: string): void {
  if (repo.head.hash === oldHead) {
    return;
  }

  void vscode.window.showInformationMessage(
    `${repo.head.branch ?? 'HEAD'} was at ${shortHash(oldHead)} before ${before}: reset to that commit to take this back, once the local changes are sorted out.`,
    'Copy Hash').then(c => {
      if (c) {
        void vscode.env.clipboard.writeText(oldHead);
      }
    });
}

/** Whether HEAD is still `head`: a message was edited for the history as it was then. */
async function headUnchanged(repo: Repository, head: string): Promise<boolean> {
  await repo.refresh({ status: true });
  if (repo.head.hash === head && repo.head.operation === 'none') {
    return true;
  }

  void vscode.window.showWarningMessage('Nothing was changed: the repository has changed in the meantime');
  return false;
}

export async function reword(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  if (!(await checkEditable(repo, [commit], 'reword', commit.hash === repo.head.hash))) {
    return;
  }

  const old = await repo.commitMessage(commit.hash);
  const oldHead = repo.head.hash!;
  const msg = await editMessage(repo, 'Edit Commit Message', `Edit message for commit ${shortHash(commit.hash)} by ${commit.author}`, old);
  if (!msg || msg === old.trim() || !(await headUnchanged(repo, oldHead))) {
    return;
  }

  let ok: boolean;
  if (commit.hash === oldHead) {
    ok = (await run(
      ctx,
      repo,
      'Rewording…',
      () => repo.commit({ message: msg, changes: [], amend: true, noVerify: true }),
      { failTitle: "Could not reword commit" },
    )).ok;
  } else {
    const done = await rewrite(ctx, repo, commit, 'Rewording', entries => {
      const e = entries.find(x => x.hash === commit.hash)!;
      e.action = 'reword';
      e.message = msg;
    });
    ok = done.ok && done.restored;
  }

  if (ok) {
    void undoable(ctx, repo, 'Commit message changed', oldHead);
  }
}

export async function dropCommits(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  if (!(await checkEditable(repo, commits, 'rebase'))) {
    return;
  }

  const branch = repo.head.branch;
  const question = `Drop ${plural(commits.length, 'commit')} from ${branch ? `the '${branch}' branch` : 'the detached HEAD'}?`;
  const ok = await vscode.window.showWarningMessage(
    commits.length === 1 ? 'Drop Commit' : 'Drop Commits',
    { modal: true, detail: question },
    'Drop',
  );
  if (!ok) {
    return;
  }

  const oldHead = repo.head.hash!;
  const set = new Set(commits.map(c => c.hash));
  const oldest = commits[commits.length - 1];

  const done = await rewrite(ctx, repo, oldest, 'Dropping commits', entries => {
    for (const e of entries) {
      if (set.has(e.hash)) {
        e.action = 'drop';
      }
    }
  });

  if (done.ok && done.restored) {
    void undoable(ctx, repo, `Dropped ${plural(commits.length, 'commit')}`, oldHead);
  } else if (done.ok && oldHead) {
    rewrittenWithoutUndo(repo, commits.length === 1 ? 'the commit was dropped' : 'the commits were dropped', oldHead);
  }
}

export async function squashCommits(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  if (commits.length < 2 || !(await checkEditable(repo, commits, 'rebase'))) {
    return;
  }

  const ordered = commits.slice().reverse(); // oldest first
  const messages: string[] = [];
  for (const c of ordered) {
    const m = await repo.commitMessage(c.hash);
    if (!messages.includes(m) && !/^(fixup|squash)! /.test(m)) {
      messages.push(m);
    }
  }

  const oldHead = repo.head.hash!;
  const msg = await editMessage(
    repo,
    'Squashed Commit Message',
    'Edit message for squashed commit',
    messages.join('\n\n\n') || ordered[0].subject,
    { title: 'Squash Commits', question: `Squash ${plural(commits.length, 'commit')} into one with this message?`, button: 'Squash' },
  );
  if (!msg || !(await headUnchanged(repo, oldHead))) {
    return;
  }

  const set = new Set(commits.map(c => c.hash));
  const done = await rewrite(ctx, repo, ordered[0], 'Squashing', entries => {
    // Move all selected commits right after the oldest selected one and fold them into it.
    const selected = entries.filter(e => set.has(e.hash));
    const rest = entries.filter(e => !set.has(e.hash));
    const firstIdx = entries.findIndex(e => set.has(e.hash));
    const before = entries.slice(0, firstIdx).filter(e => !set.has(e.hash));
    const after = rest.filter(e => !before.includes(e));

    selected.forEach((e, i) => { e.action = i === 0 ? 'pick' : 'squash'; });
    selected[selected.length - 1].message = msg;
    if (selected.length === 1) {
      selected[0].action = 'reword';
    }

    entries.length = 0;
    entries.push(...before, ...selected, ...after);
  });

  if (done.ok && done.restored) {
    void undoable(ctx, repo, 'Commits squashed', oldHead);
  } else if (done.ok && oldHead) {
    rewrittenWithoutUndo(repo, 'the commits were squashed', oldHead);
  }
}

/** "Fixup…": turns the Commit view into a fixup of the commit; "Fixup Commit" there folds the checked changes into it. */
export async function startFixup(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  if (!repo.changes.some(c => c.status !== 'untracked')) {
    void vscode.window.showWarningMessage('There are no local changes to fold into the commit');
    return;
  }
  if (!(await checkEditable(repo, [commit], 'fixup', commit.hash === repo.head.hash))) {
    return;
  }

  ctx.startFixup(repo, commit);
  ctx.focusCommit();
}

/**
 * Folds the given local changes into `commit`: the last commit is amended; for an older one the changes are
 * committed and that commit is moved behind its target as a fixup. Returns whether the changes were taken.
 */
export async function fixupCommit(
  ctx: Ctx, repo: Repository, commit: Commit, changes: Change[],
  opts: { excludedHunks?: Map<string, string[]>; noVerify?: boolean } = {},
): Promise<boolean> {
  const isHead = commit.hash === repo.head.hash;
  if (!(await checkEditable(repo, [commit], 'fixup', isHead))) {
    return false;
  }

  const oldHead = repo.head.hash!;
  const title = `Fixing up ${shortHash(commit.hash)}`;

  if (isHead) {
    const message = await repo.commitMessage('HEAD');
    const r = await run(
      ctx,
      repo,
      `${title}…`,
      () => repo.commit({ message, changes, amend: true, noVerify: opts.noVerify, excludedHunks: opts.excludedHunks }),
      { failTitle: 'Fixup failed' },
    );
    if (!r.ok) {
      return false;
    }
  } else {
    if ((await repo.commitsSince(commit.hash)).some(c => c.parents.length > 1)) {
      void vscode.window.showWarningMessage(`${title}: there are merge commits between the selected commit and HEAD, which cannot be rewritten`);
      return false;
    }

    const r = await run(
      ctx,
      repo,
      `${title}…`,
      () => repo.commit({ message: `fixup! ${commit.subject}`, changes, noVerify: opts.noVerify, excludedHunks: opts.excludedHunks }),
      { failTitle: 'Fixup failed' },
    );
    if (!r.ok) {
      return false;
    }

    const fixHash = repo.head.hash!;
    const done = await rewrite(ctx, repo, commit, title, entries => {
      const fix = entries.pop()!;
      fix.action = 'fixup';
      entries.splice(entries.findIndex(e => e.hash === commit.hash) + 1, 0, fix);
    });

    if (!done.ok) {
      // stopped on conflicts: the rebase goes on from there. Otherwise the changes become local ones again.
      if (repo.head.operation === 'none') {
        await repo.reset(oldHead, 'mixed').catch(() => undefined);
        await repo.refresh();
        return false;
      }

      restoreWhenAborted(repo, oldHead, fixHash);
      return true;
    }

    // the other local changes could not be brought back: no Undo on top of what the failed unstash left
    if (!done.restored) {
      return true;
    }
  }

  void undoable(
    ctx,
    repo,
    `${plural(changes.length, 'file')} folded into ${shortHash(commit.hash)}: ${commit.subject}`,
    oldHead,
    [],
    'mixed',
  );

  return true;
}

/**
 * A fixup stopped on conflicts. If the rebase is aborted (HEAD is the temporary fixup commit again) that commit
 * becomes local changes again, once the other local changes that were stashed for the rebase are back: they
 * apply to the tree of the fixup commit, files of both included.
 */
function restoreWhenAborted(repo: Repository, oldHead: string, fixHash: string): void {
  const others = savedChangesSettled(repo);
  let busy = false;

  const sub = repo.onDidChange(async () => {
    if (busy || repo.detectOperation() !== 'none') {
      return;
    }

    busy = true;
    sub.dispose();

    try {
      await others;
      await repo.refresh({ status: true });
      if (repo.head.hash === fixHash && !repo.changes.some(c => c.status === 'conflict')) {
        await repo.reset(oldHead, 'mixed');
        status('Fixup aborted: the changes are local changes again');
      }
    } catch { /* the fixup commit stays */ }

    await repo.refresh();
  });
}

export async function interactiveRebase(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  if (!(await checkEditable(repo, [commit], 'rebase'))) {
    return;
  }

  if (commit.parents.length === 0) {
    const ok = await vscode.window.showWarningMessage(
      'Editing Initial Commit',
      { modal: true, detail: 'Edit the initial commit?' },
      'Edit',
    );
    if (!ok) {
      return;
    }
  }

  ctx.showRebaseDialog(repo, commit.parents[0]);
}

/**
 * Asks for a commit by name, for the commands of the palette that the Log has in the menu of a commit:
 * a branch, a tag, a hash or an expression, as Reset HEAD… takes it.
 */
async function askCommit(repo: Repository, title: string, what: string): Promise<Commit | undefined> {
  if (!repo.head.hash) {
    void vscode.window.showWarningMessage('The repository has no commits yet');
    return undefined;
  }

  const value = await vscode.window.showInputBox({
    title,
    prompt: `Commit to ${what}: a branch, tag, hash or an expression like HEAD~1`,
    validateInput: async v => (!v.trim() || (await repo.resolve(v.trim())) ? undefined : 'There is no such commit'),
  });
  const hash = value?.trim() && await repo.resolve(value.trim());
  if (!hash) {
    return undefined;
  }

  return (await repo.log({ range: hash }, 0, 1))[0];
}

export async function cherryPickCommit(ctx: Ctx, repo: Repository): Promise<void> {
  const c = await askCommit(repo, 'Cherry-Pick Commit', 'cherry-pick');
  if (c) {
    await cherryPick(ctx, repo, [c]);
  }
}

export async function revertCommit(ctx: Ctx, repo: Repository): Promise<void> {
  const c = await askCommit(repo, 'Revert Commit', 'revert');
  if (c) {
    await revertCommits(ctx, repo, [c]);
  }
}

export async function interactiveRebaseFrom(ctx: Ctx, repo: Repository): Promise<void> {
  const c = await askCommit(repo, 'Interactively Rebase from Commit', 'rebase from, with the commits after it');
  if (c) {
    await interactiveRebase(ctx, repo, c);
  }
}

export async function createPatch(_ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  const ordered = commits.slice().reverse();
  const patch = await repo.formatPatch(ordered.map(c => c.hash));
  await savePatch(repo, patch, ordered.length === 1 ? ordered[0].subject : 'commits');
}

export async function savePatch(repo: Repository, patch: string, nameHint: string): Promise<void> {
  if (!patch.trim()) {
    void vscode.window.showInformationMessage('There are no changes to create a patch from');
    return;
  }

  const choice = await vscode.window.showQuickPick(
    [{ label: 'Save Patch to File…', id: 'file' }, { label: 'Copy as Patch to Clipboard', id: 'clip' }],
    { title: 'Create Patch' });
  if (!choice) {
    return;
  }

  if (choice.id === 'clip') {
    await vscode.env.clipboard.writeText(patch);
    status('Patch copied to clipboard');
    return;
  }

  const safe = nameHint.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'changes';
  const uri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(repo.root, `${safe}.patch`)),
    filters: { Patch: ['patch', 'diff'] },
  });
  if (!uri) {
    return;
  }

  await vscode.workspace.fs.writeFile(uri, Buffer.from(patch, 'utf8'));
  void vscode.window.showInformationMessage(`Patch created: ${path.basename(uri.fsPath)}`, 'Open').then(open => {
    if (open) {
      vscode.window.showTextDocument(uri)
        .then(undefined, () => void vscode.window.showWarningMessage(`${path.basename(uri.fsPath)} is not there any more`));
    }
  });
}

export async function compareWithLocal(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  await ctx.showChanges(repo, `${shortHash(commit.hash)} ↔ Local`, commit.hash);
}

export async function compareVersions(ctx: Ctx, repo: Repository, a: Commit, b: Commit): Promise<void> {
  // older on the left
  const [from, to] = a.commitDate <= b.commitDate ? [a, b] : [b, a];
  await ctx.showChanges(repo, `${shortHash(from.hash)} ↔ ${shortHash(to.hash)}`, from.hash, to.hash);
}
