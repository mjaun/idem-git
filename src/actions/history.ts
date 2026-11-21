import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Repository, RebaseTodoEntry, ResetMode } from '../git/repository';
import { Change, Commit } from '../git/types';
import { Ctx, cfg, run, status } from '../ctx';
import { plural, shortHash } from '../util';
import { BACK, Back, StepPos, inputStep, pickStep, runSteps } from '../steps';

/**
 * Lets the user edit a (possibly multi-line) commit message. Single-line messages use an input box;
 * longer ones open a temporary file that is applied when its editor tab is closed.
 */
export async function editMessage(repo: Repository, title: string, prompt: string, initial: string): Promise<string | undefined> {
  if (!initial.includes('\n')) {
    const v = await vscode.window.showInputBox({
      title, prompt, value: initial,
      validateInput: s => (s.trim() ? undefined : 'Specify commit message'),
    });
    return v?.trim() || undefined;
  }
  const dir = path.join(repo.gitDir, 'idea-git');
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'COMMIT_EDITMSG');
  const header = `\n# ${title}: ${prompt}\n# Edit the message, save and close this tab to apply. Leave the message empty to cancel.\n# Lines starting with '#' are ignored.\n`;
  await fs.promises.writeFile(file, initial + '\n' + header);
  const uri = vscode.Uri.file(file);
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, { preview: false });
  return new Promise(resolve => {
    const sub = vscode.window.tabGroups.onDidChangeTabs(async e => {
      const closed = e.closed.some(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString());
      if (!closed) return;
      sub.dispose();
      let text = '';
      try { text = await fs.promises.readFile(file, 'utf8'); } catch { /* cancelled */ }
      const msg = text.split('\n').filter(l => !l.startsWith('#')).join('\n').trim();
      resolve(msg && msg !== initial.trim() ? msg : msg === initial.trim() ? initial.trim() : undefined);
    });
  });
}

// ------------------------------------------------------------------ simple commit operations

/**
 * Runs an operation that needs a clean index/working tree. When git refuses because of local
 * changes, they are stashed, the operation is retried and the changes are restored afterwards.
 */
async function preservingLocalChanges<T>(repo: Repository, what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/local changes|would be overwritten|index contains uncommitted|commit your changes or stash/i.test(msg)) throw e;
    await repo.stash(`Uncommitted changes before ${what}`);
    try {
      return await fn();
    } finally {
      await repo.refresh({ status: true });
      // only restore when the operation is not paused on conflicts
      if (repo.head.operation === 'none') await repo.unstash('stash@{0}', { pop: true }).catch(() => undefined);
    }
  }
}

export async function cherryPick(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  // apply oldest first, as IDEA does
  const ordered = commits.slice().reverse();
  const r = await run(ctx, repo, ordered.length === 1 ? `Cherry-Picking '${ordered[0].subject}'…` : `Cherry-Picking ${ordered.length} commits…`,
    () => preservingLocalChanges(repo, 'Cherry-Pick', () => repo.cherryPick(ordered.map(c => c.hash), { recordOrigin: cfg('cherryPick.addSuffix', false) })),
    { failTitle: 'Cherry-pick failed', operation: 'Cherry-pick' });
  if (r.ok) void vscode.window.showInformationMessage(`Cherry-pick successful: ${ordered.length === 1 ? `${shortHash(ordered[0].hash)} ${ordered[0].subject}` : plural(ordered.length, 'commit')}`);
}

export async function revertCommits(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  if (commits.some(c => c.parents.length > 1)) {
    void vscode.window.showWarningMessage('Reverting merge commits is not allowed');
    return;
  }
  const r = await run(ctx, repo, `Reverting ${plural(commits.length, 'commit')}…`, () => preservingLocalChanges(repo, 'Revert', () => repo.revert(commits.map(c => c.hash))),
    { failTitle: 'Revert failed', operation: 'Revert' });
  if (r.ok) void vscode.window.showInformationMessage(`Revert successful: ${commits.length === 1 ? `${shortHash(commits[0].hash)} ${commits[0].subject}` : plural(commits.length, 'commit')}`);
}

/** Asks for the reset mode and resets. As a step of a longer prompt (`pos`), answers BACK when its Back button is pressed. */
export async function resetTo(ctx: Ctx, repo: Repository, target: string, subject?: string, author?: string, pos?: StepPos): Promise<Back | void> {
  const cur = repo.head.branch ?? `HEAD (${shortHash(repo.head.hash ?? '')})`;
  const last = ctx.context.workspaceState.get<ResetMode>('ideaGit.resetMode', 'mixed');
  const modes: (vscode.QuickPickItem & { mode: ResetMode })[] = [
    { label: 'Soft', mode: 'soft', detail: "Files won't change, differences will be staged for commit." },
    { label: 'Mixed', mode: 'mixed', detail: "Files won't change, differences won't be staged." },
    { label: 'Hard', mode: 'hard', detail: 'Files will be reverted to the state of the selected commit. Warning: any local changes will be lost.' },
    { label: 'Keep', mode: 'keep', detail: 'Files will be reverted to the state of the selected commit, but local changes will be kept intact.' },
  ];
  const label = /^[0-9a-f]{40}$/.test(target) ? shortHash(target) : target;
  const sel = await pickStep(pos, {
    title: `Git Reset: ${cur} → ${label}${subject ? ` "${subject.length > 40 ? subject.slice(0, 40) + '…' : subject}"` : ''}${author ? ` by ${author}` : ''}`,
    placeholder: 'This will reset the current branch head to the selected commit, and update the working tree and the index according to the selected mode',
    items: modes,
    // Hard is never proposed: Enter alone must not discard local changes
    active: modes.find(m => m.mode === (last === 'hard' ? 'mixed' : last)),
  });
  if (sel === BACK) return BACK;
  if (!sel) return;
  if (sel.mode === 'hard') {
    await repo.refresh({ status: true });
    const lost = repo.changes.filter(c => c.status !== 'untracked');
    if (lost.length) {
      const ok = await vscode.window.showWarningMessage('Hard Reset', {
        modal: true,
        detail: `The uncommitted changes of ${lost.length === 1 ? lost[0].path : plural(lost.length, 'file')} will be lost. This cannot be undone.`,
      }, 'Reset');
      if (!ok) return;
    }
  }
  await ctx.context.workspaceState.update('ideaGit.resetMode', sel.mode);
  const r = await run(ctx, repo, 'Git Reset…', () => repo.reset(target, sel.mode), { failTitle: 'Reset failed' });
  if (r.ok) status(`Reset successful: ${cur} → ${label}`);
}

export async function resetHead(ctx: Ctx, repo: Repository): Promise<void> {
  let target = 'HEAD';
  const askTarget = async (pos: StepPos) => {
    const v = await inputStep(pos, {
      title: 'Reset HEAD', prompt: 'To commit (branch, tag, hash or expression like HEAD~1):', value: target,
      validate: async v => ((await repo.resolve(v.trim())) ? undefined : 'There is no such commit'),
    });
    if (!v || v === BACK) return v === BACK ? v : undefined;
    target = v.trim();
    return true;
  };
  // the mode is the last step: it resets, unless Back is pressed
  const reset = async (pos: StepPos) => (await resetTo(ctx, repo, target, undefined, undefined, pos)) === BACK ? BACK : true;
  await runSteps(() => [askTarget, reset]);
}

async function checkEditable(repo: Repository, commits: Commit[], what: string, allowMerge = false): Promise<boolean> {
  const fail = (m: string) => { void vscode.window.showWarningMessage(m); return false; };
  if (!repo.head.hash) return fail('Could not find HEAD branch in repository which contains selected commit(s)');
  if (repo.head.operation !== 'none') return fail(`Cannot ${what} during ${repo.head.operation}`);
  for (const c of commits) {
    if (!allowMerge && c.parents.length > 1) return fail(`Selected commit has ${c.parents.length} parents`);
    if (!(await repo.isAncestor(c.hash, 'HEAD'))) return fail('The commit is not in the current branch');
  }
  return true;
}

/** Builds a todo for all commits after the parent of the oldest selected commit, with `edit` applied to it. */
async function rewrite(ctx: Ctx, repo: Repository, oldest: Commit, title: string, edit: (entries: RebaseTodoEntry[], commits: Commit[]) => void | Promise<void>): Promise<boolean> {
  const base = oldest.parents[0];
  const commits = await repo.commitsSince(base);
  if (commits.some(c => c.parents.length > 1)) {
    void vscode.window.showWarningMessage(`${title}: there are merge commits between the selected commit and HEAD, which cannot be rewritten.`);
    return false;
  }
  const entries: RebaseTodoEntry[] = commits.map(c => ({ action: 'pick', hash: c.hash }));
  await edit(entries, commits);
  const dirty = repo.changes.some(c => c.status !== 'untracked');
  const r = await run(ctx, repo, `${title}…`, async () => {
    if (dirty) await repo.stash(`Uncommitted changes before ${title}`);
    try {
      await repo.rebaseWithTodo(base, entries);
    } finally {
      if (dirty && repo.head.operation === 'none') await repo.unstash('stash@{0}', { pop: true }).catch(() => undefined);
    }
  }, { failTitle: `${title} failed`, operation: 'Rebase' });
  return r.ok;
}

async function undoable(ctx: Ctx, repo: Repository, message: string, oldHead: string, extra: string[] = []): Promise<string | undefined> {
  const choice = await vscode.window.showInformationMessage(message, 'Undo', ...extra);
  if (choice === 'Undo') {
    const r = await run(ctx, repo, 'Undoing…', () => repo.reset(oldHead, 'keep'), { failTitle: 'Undo failed' });
    if (r.ok) status('Undone');
    return undefined;
  }
  return choice;
}

export async function reword(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  if (!(await checkEditable(repo, [commit], 'reword', commit.hash === repo.head.hash))) return;
  const old = await repo.commitMessage(commit.hash);
  const msg = await editMessage(repo, 'Edit Commit Message', `Edit message for commit ${shortHash(commit.hash)} by ${commit.author}`, old);
  if (!msg || msg === old) return;
  const oldHead = repo.head.hash!;
  let ok: boolean;
  if (commit.hash === oldHead) {
    ok = (await run(ctx, repo, 'Rewording…', () => repo.commit({ message: msg, changes: [], amend: true, noVerify: true }), { failTitle: "Couldn't reword commit" })).ok;
  } else {
    ok = await rewrite(ctx, repo, commit, 'Rewording', entries => {
      const e = entries.find(x => x.hash === commit.hash)!;
      e.action = 'reword';
      e.message = msg;
    });
  }
  if (ok) void undoable(ctx, repo, 'Commit message changed', oldHead);
}

export async function undoCommit(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  if (commit.hash !== repo.head.hash) {
    void vscode.window.showWarningMessage('The selected commit is not the last in the current branch');
    return;
  }
  if (commit.parents.length !== 1) {
    void vscode.window.showWarningMessage(commit.parents.length ? `Selected commit has ${commit.parents.length} parents` : 'The initial commit has no parent to reset to');
    return;
  }
  const message = await repo.commitMessage(commit.hash);
  const r = await run(ctx, repo, 'Resetting to Parent Commit…', () => repo.reset(commit.parents[0], 'soft'), { failTitle: 'Soft reset failed' });
  if (r.ok) {
    ctx.setCommitMessage(message);
    status('Soft reset successful');
  }
}

export async function dropCommits(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  if (!(await checkEditable(repo, commits, 'rebase'))) return;
  const branch = repo.head.branch;
  const question = `Do you want to drop ${plural(commits.length, 'commit')} from ${branch ? `the '${branch}' branch` : 'the detached HEAD'}?`;
  const ok = await vscode.window.showWarningMessage(commits.length === 1 ? 'Drop Commit' : 'Drop Commits', { modal: true, detail: question }, 'Drop');
  if (!ok) return;
  const oldHead = repo.head.hash!;
  const set = new Set(commits.map(c => c.hash));
  const oldest = commits[commits.length - 1];
  const done = await rewrite(ctx, repo, oldest, 'Dropping commits', entries => {
    for (const e of entries) if (set.has(e.hash)) e.action = 'drop';
  });
  if (done) void undoable(ctx, repo, `Dropped ${plural(commits.length, 'commit')}`, oldHead);
}

export async function squashCommits(ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  if (commits.length < 2 || !(await checkEditable(repo, commits, 'rebase'))) return;
  const ordered = commits.slice().reverse(); // oldest first
  const messages: string[] = [];
  for (const c of ordered) {
    const m = await repo.commitMessage(c.hash);
    if (!messages.includes(m) && !/^(fixup|squash)! /.test(m)) messages.push(m);
  }
  const msg = await editMessage(repo, 'Squashed Commit Message', 'Edit message for squashed commit', messages.join('\n\n\n') || ordered[0].subject);
  if (!msg) return;
  const oldHead = repo.head.hash!;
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
    if (selected.length === 1) selected[0].action = 'reword';
    entries.length = 0;
    entries.push(...before, ...selected, ...after);
  });
  if (done) void undoable(ctx, repo, 'Commits Squashed', oldHead);
}

/** "Fixup…": turns the Commit view into a fixup of the commit; "Fixup Commit" there folds the checked changes into it. */
export async function startFixup(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  if (!repo.changes.some(c => c.status !== 'untracked')) {
    void vscode.window.showWarningMessage('Nothing to commit');
    return;
  }
  if (!(await checkEditable(repo, [commit], 'fixup', commit.hash === repo.head.hash))) return;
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
  if (!(await checkEditable(repo, [commit], 'fixup', isHead))) return false;
  const oldHead = repo.head.hash!;
  const title = `Fixing up ${shortHash(commit.hash)}`;
  const undo = async () => {
    const r = await run(ctx, repo, 'Undoing…', () => repo.reset(oldHead, 'mixed'), { failTitle: 'Undo failed' });
    if (r.ok) status('Undone');
  };
  if (isHead) {
    const message = await repo.commitMessage('HEAD');
    const r = await run(ctx, repo, `${title}…`, () => repo.commit({ message, changes, amend: true, noVerify: opts.noVerify, excludedHunks: opts.excludedHunks }), { failTitle: 'Fixup failed' });
    if (!r.ok) return false;
  } else {
    if ((await repo.commitsSince(commit.hash)).some(c => c.parents.length > 1)) {
      void vscode.window.showWarningMessage(`${title}: there are merge commits between the selected commit and HEAD, which cannot be rewritten.`);
      return false;
    }
    const r = await run(ctx, repo, `${title}…`, () => repo.commit({ message: `fixup! ${commit.subject}`, changes, noVerify: opts.noVerify, excludedHunks: opts.excludedHunks }), { failTitle: 'Fixup failed' });
    if (!r.ok) return false;
    const fixHash = repo.head.hash!;
    const stashed = repo.changes.some(c => c.status !== 'untracked');
    const done = await rewrite(ctx, repo, commit, title, entries => {
      const fix = entries.pop()!;
      fix.action = 'fixup';
      entries.splice(entries.findIndex(e => e.hash === commit.hash) + 1, 0, fix);
    });
    if (!done) {
      // stopped on conflicts: the rebase goes on from there. Otherwise the changes become local ones again.
      if (repo.head.operation === 'none') {
        await repo.reset(oldHead, 'mixed').catch(() => undefined);
        await repo.refresh();
        return false;
      }
      restoreWhenAborted(repo, oldHead, fixHash, stashed ? `Uncommitted changes before ${title}` : undefined);
      return true;
    }
  }
  void vscode.window.showInformationMessage(`${plural(changes.length, 'file')} folded into ${shortHash(commit.hash)}: ${commit.subject}`, 'Undo').then(c => c && undo());
  return true;
}

/**
 * A fixup stopped on conflicts. Once the rebase is over the other local changes that were stashed for it come
 * back, and if it was aborted (HEAD is the temporary fixup commit again) that commit becomes local changes too.
 */
function restoreWhenAborted(repo: Repository, oldHead: string, fixHash: string, stashMessage: string | undefined): void {
  let busy = false;
  const sub = repo.onDidChange(async () => {
    if (busy || repo.head.operation !== 'none') return;
    busy = true;
    sub.dispose();
    try {
      const aborted = repo.head.hash === fixHash;
      // the stash goes first: it applies to the tree of the fixup commit, files of both included
      const stash = stashMessage ? (await repo.stashList())[0] : undefined;
      if (stash?.message.endsWith(stashMessage!)) await repo.unstash('stash@{0}', { pop: true });
      if (aborted) await repo.reset(oldHead, 'mixed');
      if (aborted) status('Fixup aborted: the changes are local changes again');
    } catch { /* the stash stays for the user to apply */ }
    await repo.refresh();
  });
}

export async function interactiveRebase(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  if (!(await checkEditable(repo, [commit], 'rebase'))) return;
  if (commit.parents.length === 0) {
    const ok = await vscode.window.showWarningMessage('Editing Initial Commit', { modal: true, detail: 'Are you sure you want to edit the initial commit?' }, 'Edit');
    if (!ok) return;
  }
  ctx.showRebaseDialog(repo, commit.parents[0]);
}

export async function createPatch(_ctx: Ctx, repo: Repository, commits: Commit[]): Promise<void> {
  const ordered = commits.slice().reverse();
  const patch = await repo.formatPatch(ordered.map(c => c.hash));
  await savePatch(repo, patch, ordered.length === 1 ? ordered[0].subject : 'commits');
}

export async function savePatch(repo: Repository, patch: string, nameHint: string): Promise<void> {
  if (!patch.trim()) { void vscode.window.showInformationMessage('There are no changes to create a patch from.'); return; }
  const choice = await vscode.window.showQuickPick(
    [{ label: 'Save Patch to File…', id: 'file' }, { label: 'Copy as Patch to Clipboard', id: 'clip' }],
    { title: 'Create Patch' });
  if (!choice) return;
  if (choice.id === 'clip') {
    await vscode.env.clipboard.writeText(patch);
    status('Patch copied to clipboard');
    return;
  }
  const safe = nameHint.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'changes';
  const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(repo.root, `${safe}.patch`)), filters: { Patch: ['patch', 'diff'] } });
  if (!uri) return;
  await vscode.workspace.fs.writeFile(uri, Buffer.from(patch, 'utf8'));
  const open = await vscode.window.showInformationMessage(`Patch successfully created: ${path.basename(uri.fsPath)}`, 'Open');
  if (open) await vscode.window.showTextDocument(uri);
}

export async function compareWithLocal(ctx: Ctx, repo: Repository, commit: Commit): Promise<void> {
  await ctx.showChanges(repo, `${shortHash(commit.hash)} ↔ Local`, commit.hash);
}

export async function compareVersions(ctx: Ctx, repo: Repository, a: Commit, b: Commit): Promise<void> {
  // older on the left
  const [from, to] = a.commitDate <= b.commitDate ? [a, b] : [b, a];
  await ctx.showChanges(repo, `${shortHash(from.hash)} ↔ ${shortHash(to.hash)}`, from.hash, to.hash);
}
