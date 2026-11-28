import * as vscode from 'vscode';
import { Repository } from '../git/repository';
import { Ctx, cfg, conflictCount, run, showError, status } from '../ctx';
import { merge, pull, rebaseOnto } from './branches';
import { q } from '../util';
import { BACK, Back, StepPos, inputStep, pickManyStep, pickStep, runSteps } from '../steps';

/** Tells that there is no remote to fetch, pull or push with, and offers to define one. */
export function noRemotes(repo: Repository, verb: 'fetch' | 'pull' | 'push'): void {
  void vscode.window.showWarningMessage(`Cannot ${verb}: no remotes are defined`, 'Define Remote').then(c => c && vscode.commands.executeCommand('ideaGit.manageRemotes', repo.root));
}

export async function fetch(ctx: Ctx, repo: Repository): Promise<void> {
  if (!repo.remotes.length) { noRemotes(repo, 'fetch'); return; }
  const r = await run(ctx, repo, 'Fetching…', io => repo.fetch(undefined, {}, io), { failTitle: 'Fetch failed', cancellable: true });
  if (r.ok) status('Fetch successful');
}

export async function updateProject(ctx: Ctx, repo: Repository): Promise<void> {
  const h = repo.head;
  if (h.operation !== 'none') {
    void vscode.window.showErrorMessage(`Cannot pull: the ${h.operation} is not finished${conflictCount(repo) ? '. Resolve the conflicts first.' : ''}`);
    return;
  }
  if (!h.branch) { void vscode.window.showWarningMessage('Cannot pull: detached HEAD'); return; }
  if (!repo.remotes.length) { noRemotes(repo, 'pull'); return; }
  const branch = h.branch;
  let upstream = h.upstream;
  // a branch without upstream gets the one that is picked here, but only when the pull is really started
  let track: string | undefined;
  if (!upstream) {
    const candidates = repo.remoteBranches.map(b => b.name);
    if (!candidates.length) {
      void vscode.window.showWarningMessage(`Cannot pull: ${q(branch)} has no upstream branch, and no branches of a remote are known yet. Fetch, then pull again.`, 'Fetch')
        .then(c => c && fetch(ctx, repo));
      return;
    }
    // the reason is in the title: a placeholder is gone with the first letter typed
    track = await vscode.window.showQuickPick(candidates, { title: `Pull: ${q(branch)} has no upstream branch`, placeHolder: 'Select the remote branch to pull from. It becomes the upstream of the branch' });
    if (!track) return;
    upstream = track;
  }
  let method = cfg<'merge' | 'rebase' | 'ask'>('updateMethod', 'ask');
  if (method === 'ask') {
    type Item = vscode.QuickPickItem & { id?: 'merge' | 'rebase'; always?: boolean };
    const remember = 'Stores the choice as the Pull Method setting';
    const items: Item[] = [
      { label: 'Merge incoming changes into the current branch', id: 'merge' },
      { label: 'Rebase the current branch on top of incoming changes', id: 'rebase' },
      { label: 'Do not ask again', kind: vscode.QuickPickItemKind.Separator },
      { label: 'Always Merge', description: remember, id: 'merge', always: true },
      { label: 'Always Rebase', description: remember, id: 'rebase', always: true },
    ];
    const sel = await vscode.window.showQuickPick(items, { title: 'Pull', placeHolder: `Pull into ${q(branch)} from ${upstream}` });
    if (!sel?.id) return;
    method = sel.id;
    if (sel.always) await vscode.workspace.getConfiguration('ideaGit').update('updateMethod', sel.id, vscode.ConfigurationTarget.Global);
  }
  if (track) {
    const set = await run(ctx, repo, `Setting upstream of ${branch}…`, () => repo.setUpstream(branch, track), { failTitle: `Could not set ${track} as upstream of ${branch}` });
    if (!set.ok) return;
  }
  const i = upstream.indexOf('/');
  await pull(ctx, repo, upstream.slice(0, i), upstream.slice(i + 1), method);
}

interface Option extends vscode.QuickPickItem { flag: string; excludes?: string[]; }

/** The step that asks for the options of a command; `chosen` are the flags ticked at first. Incompatible options are asked for again. */
async function pickOptions(pos: StepPos, title: string, options: Option[], chosen: string[] = []): Promise<string[] | Back | undefined> {
  let selected = options.filter(o => chosen.includes(o.flag));
  for (;;) {
    const sel = await pickManyStep(pos, { title, placeholder: 'Modify options (optional), then press Enter', items: options, selected });
    if (!sel || sel === BACK) return sel;
    const clash = sel.map(o => [o, sel.find(x => o.excludes?.includes(x.flag))] as const).find(([, x]) => x);
    if (!clash) return sel.map(o => o.flag);
    void vscode.window.showErrorMessage(`Options ${clash[0].flag} and ${clash[1]!.flag} are incompatible`);
    selected = sel;
  }
}

export async function pullDialog(ctx: Ctx, repo: Repository): Promise<void> {
  const cur = repo.head.branch;
  if (!repo.remotes.length) { noRemotes(repo, 'pull'); return; }
  const title = cur ? `Pull to ${cur}` : 'Pull';
  let remote = repo.head.upstream?.split('/')[0] ?? repo.remotes[0];
  let branch: string | undefined;
  let opts: string[] = [];
  const pickRemote = async (pos: StepPos) => {
    const items = repo.remotes.map(r => ({ label: r }));
    const sel = await pickStep(pos, { title, placeholder: 'Select the remote to pull from', items, active: items.find(i => i.label === remote) });
    if (!sel || sel === BACK) return sel;
    remote = sel.label;
    return true;
  };
  const pickBranch = async (pos: StepPos) => {
    const branches = repo.remoteBranches.filter(b => b.remote === remote).map(b => b.name.slice(remote.length + 1));
    const tracked = repo.head.upstream?.startsWith(remote + '/') ? repo.head.upstream.slice(remote.length + 1) : undefined;
    branches.sort((a, b) => (a === tracked ? -1 : b === tracked ? 1 : a.localeCompare(b)));
    const items = branches.map(b => ({ label: b }));
    const sel = await pickStep(pos, { title: `${title}: git pull ${remote}`, placeholder: branches.length ? 'Specify branch' : 'No branches', items, active: items.find(i => i.label === branch) });
    if (!sel || sel === BACK) return sel;
    branch = sel.label;
    return true;
  };
  const pickOpts = async (pos: StepPos) => {
    const sel = await pickOptions(pos, 'Add Pull Options', [
      { label: '--rebase', flag: '--rebase', description: 'Rebase the current branch on top of incoming changes', excludes: ['--ff-only', '--no-ff', '--squash', '--no-commit'] },
      { label: '--ff-only', flag: '--ff-only', description: 'Merge only if it can be fast-forwarded', excludes: ['--no-ff', '--squash', '--rebase'] },
      { label: '--no-ff', flag: '--no-ff', description: 'Create a merge commit even if it can be fast-forwarded', excludes: ['--ff-only', '--squash', '--rebase'] },
      { label: '--squash', flag: '--squash', description: 'Create a single commit for all pulled changes', excludes: ['--no-ff', '--ff-only', '--rebase'] },
      { label: '--no-commit', flag: '--no-commit', description: 'Merge, but do not commit the result' },
      { label: '--no-verify', flag: '--no-verify', description: 'Bypass the pre-merge and commit message hooks' },
    ], opts);
    if (!sel || sel === BACK) return sel;
    opts = sel;
    return true;
  };
  if (!(await runSteps(() => [...(repo.remotes.length > 1 ? [pickRemote] : []), pickBranch, pickOpts])) || !branch) return;
  const rebase = opts.includes('--rebase');
  await pull(ctx, repo, remote, branch, rebase ? 'rebase' : 'merge', opts.filter(o => o !== '--rebase'));
}

function branchPickItems(repo: Repository): vscode.QuickPickItem[] {
  const cur = repo.head.branch;
  return [
    ...repo.localBranches.filter(b => b.name !== cur).map(b => ({ label: b.name, description: 'local' })),
    ...repo.remoteBranches.map(b => ({ label: b.name, description: 'remote' })),
    ...repo.tags.map(b => ({ label: b.name, description: 'tag' })),
  ];
}

export async function mergeDialog(ctx: Ctx, repo: Repository): Promise<void> {
  const cur = repo.head.branch;
  const items = branchPickItems(repo);
  let branch: string | undefined;
  let opts: string[] = [];
  let message: string | undefined;
  const pickBranch = async (pos: StepPos) => {
    const sel = await pickStep(pos, { title: cur ? `Merge into ${cur}` : 'Merge Changes', placeholder: 'Specify branch', items, active: items.find(i => i.label === branch) });
    if (!sel || sel === BACK) return sel;
    if (sel.label !== branch) message = undefined;
    branch = sel.label;
    return true;
  };
  const pickOpts = async (pos: StepPos) => {
    const sel = await pickOptions(pos, 'Add Merge Options', [
      { label: '--no-ff', flag: '--no-ff', description: 'Create a merge commit even if it can be fast-forwarded', excludes: ['--ff-only', '--squash'] },
      { label: '--ff-only', flag: '--ff-only', description: 'Merge only if it can be fast-forwarded', excludes: ['--no-ff', '--squash', '-m'] },
      { label: '--squash', flag: '--squash', description: 'Create a single commit for all merged changes', excludes: ['--no-ff', '--ff-only', '-m'] },
      { label: '-m', flag: '-m', description: 'Specify a message for the merge commit', excludes: ['--ff-only', '--squash', '--no-commit'] },
      { label: '--no-commit', flag: '--no-commit', description: 'Do not commit the merge result' },
      { label: '--no-verify', flag: '--no-verify', description: 'Bypass the pre-merge and commit message hooks' },
      { label: '--allow-unrelated-histories', flag: '--allow-unrelated-histories', description: 'Allow merging histories that do not share a common ancestor' },
    ], opts);
    if (!sel || sel === BACK) return sel;
    opts = sel;
    return true;
  };
  const askMessage = async (pos: StepPos) => {
    const msg = await inputStep(pos, { title: 'Merge', prompt: 'Commit message', value: message ?? `Merge branch '${branch}'${cur ? ` into ${cur}` : ''}` });
    if (!msg || msg === BACK) return msg === BACK ? msg : undefined;
    message = msg;
    return true;
  };
  if (!(await runSteps(() => [pickBranch, pickOpts, ...(opts.includes('-m') ? [askMessage] : [])])) || !branch) return;
  await merge(ctx, repo, branch, opts.flatMap(o => (o === '-m' ? ['-m', message!] : [o])));
}

export async function rebaseDialog(ctx: Ctx, repo: Repository): Promise<void> {
  if (repo.head.operation === 'rebase') { void vscode.window.showWarningMessage('A rebase is already in progress in this repository'); return; }
  const items = branchPickItems(repo);
  let sel: vscode.QuickPickItem | undefined;
  let opts: string[] = [];
  const pickUpstream = async (pos: StepPos) => {
    // as in IDEA, the upstream is any revision: a commit hash, HEAD~2, …
    const custom = async (text: string): Promise<vscode.QuickPickItem | undefined> => {
      const hash = await repo.resolve(text);
      return hash ? { label: text, description: hash.startsWith(text) ? 'commit' : `commit ${hash.slice(0, 8)}`, alwaysShow: true } : undefined;
    };
    const r = await pickStep(pos, { title: 'Rebase', placeholder: 'Select an upstream (branch or hash)', items, active: sel, custom });
    if (!r || r === BACK) return r;
    sel = r;
    return true;
  };
  const pickOpts = async (pos: StepPos) => {
    const r = await pickOptions(pos, 'Add Rebase Options', [
      { label: '--interactive', flag: '--interactive', description: 'Edit commits before rebasing' },
      { label: '--rebase-merges', flag: '--rebase-merges', description: 'Recreate commits topology', excludes: ['--interactive'] },
      { label: '--keep-empty', flag: '--keep-empty', description: 'Do not remove empty commits during rebase' },
      { label: '--update-refs', flag: '--update-refs', description: 'Auto-update branches pointing to rebased commits' },
      { label: '--autosquash', flag: '--autosquash', description: 'Auto-squash commits marked for fixup or squash', excludes: ['--no-autosquash'] },
      { label: '--no-autosquash', flag: '--no-autosquash', description: 'Override the Git config setting to disable automatic squashing' },
    ], opts);
    if (!r || r === BACK) return r;
    opts = r;
    return true;
  };
  if (!(await runSteps(() => [pickUpstream, pickOpts])) || !sel) return;
  const upstream = sel.label;
  if (opts.includes('--interactive')) {
    // The dialog plans the rebase onto the upstream; nothing is rebased before Start Rebasing.
    if (!repo.head.branch) { void vscode.window.showErrorMessage('Rebase is not possible in the detached HEAD state'); return; }
    const rest = opts.filter(o => o !== '--interactive');
    const base = await repo.resolve(upstream);
    if (base && (await repo.commitsSince(base)).length) {
      // the todo list is written by the dialog: of the options only --update-refs has a say then
      ctx.showRebaseDialog(repo, base, { name: upstream, options: rest.filter(o => o === '--update-refs') });
      return;
    }
    // no commits of its own: there is nothing to edit, the branch is only moved
    await rebaseOnto(ctx, repo, upstream, rest);
    return;
  }
  await rebaseOnto(ctx, repo, upstream, opts);
}

// ------------------------------------------------------------------ ongoing operations

const OP_NAMES = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-Pick', revert: 'Revert', none: '' } as const;

export async function continueOperation(ctx: Ctx, repo: Repository): Promise<void> {
  const op = repo.head.operation;
  if (op === 'none') return;
  if (conflictCount(repo)) {
    ctx.showConflicts(repo);
    // the dialog that just opened is where they are resolved: the message only tells why nothing was continued
    void vscode.window.showWarningMessage(`Cannot continue the ${op}: resolve the conflicts first`);
    return;
  }
  const r = await run(ctx, repo, op === 'merge' ? 'Committing merge…' : `Continuing ${op}…`, async () => {
    // A file of the operation that was edited again after it was resolved is taken as it is now. Local changes
    // of other files are not part of the operation: they stay uncommitted.
    const names = async (...args: string[]) => (await repo.run(['diff', '--name-only', '-z', ...args], { silent: true })).stdout.split('\0').filter(Boolean);
    const staged = new Set(await names('--cached'));
    const edited = (await names()).filter(p => staged.has(p));
    if (edited.length) await repo.run(['add', '--', ...edited]);
    return repo.continueOperation();
  }, { failTitle: `Continue ${op} failed`, operation: OP_NAMES[op] });
  if (r.ok && repo.head.operation === 'none') void vscode.window.showInformationMessage(`${OP_NAMES[op]} successful`);
}

export async function abortOperation(ctx: Ctx, repo: Repository): Promise<void> {
  const op = repo.head.operation;
  if (op === 'none') return;
  const ok = await vscode.window.showWarningMessage(`Abort ${OP_NAMES[op]}`, { modal: true, detail: `Abort ${op} in ${repo.name}?` }, 'Abort');
  if (!ok) return;
  const r = await run(ctx, repo, `Aborting ${op}…`, () => repo.abortOperation(), { failTitle: `Abort ${op} failed` });
  if (r.ok) status(`${OP_NAMES[op]} aborted`);
}

export async function skipCommit(ctx: Ctx, repo: Repository): Promise<void> {
  if (repo.head.operation !== 'rebase') return;
  // the commit the rebase stopped at: skipping drops it, and what was resolved for it, from the rebased branch
  const stopped = (await repo.run(['log', '-1', '--format=%h %s', 'REBASE_HEAD'], { silent: true }).then(o => o.stdout.trim(), () => '')) || undefined;
  const ok = await vscode.window.showWarningMessage('Skip Commit', {
    modal: true,
    detail: `${stopped ? `Skip commit ${stopped}?` : 'Skip the commit the rebase stopped at?'}\n\nIts changes are left out of the rebased branch, with everything resolved or changed since the rebase stopped.`,
  }, 'Skip Commit');
  if (!ok) return;
  const r = await run(ctx, repo, 'Skipping commit…', () => repo.skipRebaseCommit(), { failTitle: 'Skip commit failed', operation: 'Rebase' });
  if (!r.ok) return;
  if (repo.detectOperation() === 'none') void vscode.window.showInformationMessage(`Rebase successful${stopped ? `; skipped commit ${stopped}` : ''}`);
  else status(`Skipped commit${stopped ? ` ${stopped}` : ''}`);
}

// ------------------------------------------------------------------ remotes

export async function manageRemotes(ctx: Ctx, repo: Repository): Promise<void> {
  type Item = vscode.QuickPickItem & { remote?: string; add?: boolean };
  const remotes = await repo.remoteUrls();
  const edit: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Edit' };
  const remove: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Remove' };
  const items: Item[] = [
    ...remotes.map(r => ({ label: r.name, description: r.fetchUrl, remote: r.name, buttons: [edit, remove] })),
    { label: '$(plus) Add Remote…', add: true },
  ];
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = 'Git Remotes';
  qp.items = items;
  const addRemote = async () => {
    const name = await vscode.window.showInputBox({ title: 'Define Remote', prompt: 'Name', value: remotes.length ? '' : 'origin', validateInput: v => (/^[\w.-]+$/.test(v) ? undefined : 'Invalid remote name') });
    if (!name) return;
    const url = await vscode.window.showInputBox({ title: 'Define Remote', prompt: 'URL' });
    if (!url) return;
    const r = await run(ctx, repo, 'Adding remote…', () => repo.run(['remote', 'add', name, url]), { failTitle: 'Could not add remote' });
    if (r.ok) status(`Added remote ${name}`);
  };
  const editRemote = async (name: string) => {
    const cur = remotes.find(r => r.name === name);
    const newName = await vscode.window.showInputBox({ title: 'Edit Remote', prompt: 'Name', value: name });
    if (!newName) return;
    const url = await vscode.window.showInputBox({ title: 'Edit Remote', prompt: 'URL', value: cur?.fetchUrl });
    if (!url) return;
    await run(ctx, repo, 'Changing remote…', async () => {
      if (newName !== name) await repo.run(['remote', 'rename', name, newName]);
      if (url !== cur?.fetchUrl) await repo.run(['remote', 'set-url', newName, url]);
    }, { failTitle: 'Could not change remote' });
  };
  qp.onDidTriggerItemButton(async e => {
    qp.hide();
    const name = e.item.remote!;
    if (e.button === edit) await editRemote(name);
    else {
      const ok = await vscode.window.showWarningMessage('Remove Remote', { modal: true, detail: `Remove remote ${name}?` }, 'Remove');
      if (ok) await run(ctx, repo, 'Removing remote…', () => repo.run(['remote', 'remove', name]), { failTitle: 'Could not remove remote' });
    }
  });
  qp.onDidAccept(async () => {
    const it = qp.selectedItems[0];
    qp.hide();
    if (it?.add) await addRemote();
    else if (it?.remote) await editRemote(it.remote);
  });
  qp.onDidHide(() => qp.dispose());
  qp.show();
}

export { showError };
