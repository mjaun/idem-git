import * as vscode from 'vscode';
import { Repository } from '../git/repository';
import { Ctx, cfg, conflictCount, run, showError, status } from '../ctx';
import { merge, pull, rebaseOnto } from './branches';
import { q } from '../util';

export async function fetch(ctx: Ctx, repo: Repository): Promise<void> {
  if (!repo.remotes.length) { void vscode.window.showWarningMessage('Fetch failed: no remotes are configured'); return; }
  const r = await run(ctx, repo, 'Fetching…', () => repo.fetch(), { failTitle: 'Fetch failed' });
  if (r.ok) status('Fetch successful');
}

export async function updateProject(ctx: Ctx, repo: Repository): Promise<void> {
  const h = repo.head;
  if (h.operation !== 'none') {
    void vscode.window.showErrorMessage(`Cannot pull: you have unfinished ${h.operation}. ${conflictCount(repo) ? 'These conflicts must be resolved before pull.' : ''}`);
    return;
  }
  if (!h.branch) { void vscode.window.showWarningMessage('Cannot pull: detached HEAD'); return; }
  if (!repo.remotes.length) { void vscode.window.showWarningMessage('Cannot pull: no remotes are configured'); return; }
  let upstream = h.upstream;
  if (!upstream) {
    const candidates = repo.remoteBranches.map(b => b.name);
    const pickd = await vscode.window.showQuickPick(candidates, { title: 'Pull', placeHolder: `No tracked branch configured for branch ${h.branch}. Specify branch to set as tracked branch` });
    if (!pickd) return;
    await repo.setUpstream(h.branch, pickd);
    upstream = pickd;
  }
  let method = cfg<'merge' | 'rebase' | 'ask'>('updateMethod', 'ask');
  if (method === 'ask') {
    const items = [
      { label: 'Merge incoming changes into the current branch', id: 'merge' as const },
      { label: 'Rebase the current branch on top of incoming changes', id: 'rebase' as const },
    ];
    const sel = await vscode.window.showQuickPick(items, { title: 'Pull from Tracked Branch', placeHolder: `Pull into ${q(h.branch)} from ${upstream}` });
    if (!sel) return;
    method = sel.id;
    void vscode.window.showInformationMessage(`Pull method: ${sel.id}.`, "Don't Show Again").then(c => {
      if (c) void vscode.workspace.getConfiguration('ideaGit').update('updateMethod', sel.id, vscode.ConfigurationTarget.Global);
    });
  }
  const i = upstream.indexOf('/');
  await pull(ctx, repo, upstream.slice(0, i), upstream.slice(i + 1), method);
}

interface Option extends vscode.QuickPickItem { flag: string; excludes?: string[]; }

async function pickOptions(title: string, options: Option[]): Promise<string[] | undefined> {
  const sel = await vscode.window.showQuickPick(options, { title, canPickMany: true, placeHolder: 'Modify options (optional), then press Enter' });
  if (!sel) return undefined;
  for (const o of sel) {
    const clash = sel.find(x => o.excludes?.includes(x.flag));
    if (clash) {
      void vscode.window.showErrorMessage(`Options ${o.flag} and ${clash.flag} are incompatible`);
      return undefined;
    }
  }
  return sel.map(o => o.flag);
}

export async function pullDialog(ctx: Ctx, repo: Repository): Promise<void> {
  const cur = repo.head.branch;
  if (!repo.remotes.length) { void vscode.window.showWarningMessage('No remotes'); return; }
  const title = cur ? `Pull to ${cur}` : 'Pull';
  let remote = repo.head.upstream?.split('/')[0] ?? repo.remotes[0];
  if (repo.remotes.length > 1) {
    const sel = await vscode.window.showQuickPick(repo.remotes.map(r => ({ label: r, picked: r === remote })), { title, placeHolder: 'Select the remote to pull from' });
    if (!sel) return;
    remote = sel.label;
  }
  const branches = repo.remoteBranches.filter(b => b.remote === remote).map(b => b.name.slice(remote.length + 1));
  const tracked = repo.head.upstream?.startsWith(remote + '/') ? repo.head.upstream.slice(remote.length + 1) : undefined;
  branches.sort((a, b) => (a === tracked ? -1 : b === tracked ? 1 : a.localeCompare(b)));
  const branch = await vscode.window.showQuickPick(branches, { title: `${title}: git pull ${remote}`, placeHolder: branches.length ? 'Specify branch' : 'No branches' });
  if (!branch) return;
  const opts = await pickOptions('Add Pull Options', [
    { label: '--rebase', flag: '--rebase', description: 'Rebase the current branch on top of incoming changes', excludes: ['--ff-only', '--no-ff', '--squash', '--no-commit'] },
    { label: '--ff-only', flag: '--ff-only', description: 'Merge only if it can be fast-forwarded', excludes: ['--no-ff', '--squash', '--rebase'] },
    { label: '--no-ff', flag: '--no-ff', description: 'Create a merge commit even if it can be fast-forwarded', excludes: ['--ff-only', '--squash', '--rebase'] },
    { label: '--squash', flag: '--squash', description: 'Create a single commit for all pulled changes', excludes: ['--no-ff', '--ff-only', '--rebase'] },
    { label: '--no-commit', flag: '--no-commit', description: 'Merge, but do not commit the result' },
    { label: '--no-verify', flag: '--no-verify', description: 'Bypass the pre-merge and commit message hooks' },
  ]);
  if (!opts) return;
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
  const sel = await vscode.window.showQuickPick(branchPickItems(repo), { title: cur ? `Merge into ${cur}` : 'Merge Changes', placeHolder: 'Specify branch' });
  if (!sel) return;
  const opts = await pickOptions('Add Merge Options', [
    { label: '--no-ff', flag: '--no-ff', description: 'Create a merge commit even if it can be fast-forwarded', excludes: ['--ff-only', '--squash'] },
    { label: '--ff-only', flag: '--ff-only', description: 'Merge only if it can be fast-forwarded', excludes: ['--no-ff', '--squash', '-m'] },
    { label: '--squash', flag: '--squash', description: 'Create a single commit for all merged changes', excludes: ['--no-ff', '--ff-only', '-m'] },
    { label: '-m', flag: '-m', description: 'Specify a message for the merge commit', excludes: ['--ff-only', '--squash', '--no-commit'] },
    { label: '--no-commit', flag: '--no-commit', description: 'Do not commit the merge result' },
    { label: '--no-verify', flag: '--no-verify', description: 'Bypass the pre-merge and commit message hooks' },
    { label: '--allow-unrelated-histories', flag: '--allow-unrelated-histories', description: 'Allow merging histories that do not share a common ancestor.' },
  ]);
  if (!opts) return;
  const args: string[] = [];
  for (const o of opts) {
    if (o === '-m') {
      const msg = await vscode.window.showInputBox({ title: 'Merge', prompt: 'Commit message:', value: `Merge branch '${sel.label}'${cur ? ` into ${cur}` : ''}` });
      if (!msg) return;
      args.push('-m', msg);
    } else args.push(o);
  }
  await merge(ctx, repo, sel.label, args);
}

export async function rebaseDialog(ctx: Ctx, repo: Repository): Promise<void> {
  if (repo.head.operation === 'rebase') { void vscode.window.showWarningMessage('Interactive rebase is already in progress for this Git root'); return; }
  const sel = await vscode.window.showQuickPick(branchPickItems(repo), { title: 'Rebase', placeHolder: 'Select an upstream (branch or hash)' });
  if (!sel) return;
  const opts = await pickOptions('Add Rebase Options', [
    { label: '--interactive', flag: '--interactive', description: 'Edit commits before rebasing' },
    { label: '--rebase-merges', flag: '--rebase-merges', description: 'Recreate commits topology', excludes: ['--interactive'] },
    { label: '--keep-empty', flag: '--keep-empty', description: 'Do not remove empty commits during rebase' },
    { label: '--update-refs', flag: '--update-refs', description: 'Auto-update branches pointing to rebased commits' },
    { label: '--autosquash', flag: '--autosquash', description: 'Auto-squash commits marked for fixup or squash', excludes: ['--no-autosquash'] },
    { label: '--no-autosquash', flag: '--no-autosquash', description: 'Override the Git config setting to disable automatic squashing' },
  ]);
  if (!opts) return;
  if (opts.includes('--interactive')) {
    // Rebase first, then open the editor for the commits that are not in the upstream.
    const ok = await rebaseOnto(ctx, repo, sel.label, opts.filter(o => o !== '--interactive'));
    if (ok) {
      const base = await repo.resolve(sel.label);
      ctx.showRebaseDialog(repo, base);
    }
    return;
  }
  await rebaseOnto(ctx, repo, sel.label, opts);
}

// ------------------------------------------------------------------ ongoing operations

const OP_NAMES = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-Pick', revert: 'Revert', none: '' } as const;

export async function continueOperation(ctx: Ctx, repo: Repository): Promise<void> {
  const op = repo.head.operation;
  if (op === 'none') return;
  if (conflictCount(repo)) {
    ctx.showConflicts(repo);
    void vscode.window.showWarningMessage('Cannot proceed due to merge conflicts', 'Resolve…').then(c => c && ctx.showConflicts(repo));
    return;
  }
  const r = await run(ctx, repo, op === 'merge' ? 'Committing merge…' : `Continuing ${op}…`, async () => {
    // stage everything that was resolved in the working tree
    await repo.run(['add', '-u']);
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
  await run(ctx, repo, 'Skipping commit…', () => repo.skipRebaseCommit(), { failTitle: 'Skip commit failed', operation: 'Rebase' });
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
    const name = await vscode.window.showInputBox({ title: 'Define Remote', prompt: 'Name:', value: remotes.length ? '' : 'origin', validateInput: v => (/^[\w.-]+$/.test(v) ? undefined : 'Invalid remote name') });
    if (!name) return;
    const url = await vscode.window.showInputBox({ title: 'Define Remote', prompt: 'URL:' });
    if (!url) return;
    const r = await run(ctx, repo, 'Adding Remote…', () => repo.run(['remote', 'add', name, url]), { failTitle: 'Could not add remote' });
    if (r.ok) status(`Added remote ${name}`);
  };
  const editRemote = async (name: string) => {
    const cur = remotes.find(r => r.name === name);
    const newName = await vscode.window.showInputBox({ title: 'Edit Remote', prompt: 'Name:', value: name });
    if (!newName) return;
    const url = await vscode.window.showInputBox({ title: 'Edit Remote', prompt: 'URL:', value: cur?.fetchUrl });
    if (!url) return;
    await run(ctx, repo, 'Changing Remote…', async () => {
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
      if (ok) await run(ctx, repo, 'Removing Remote…', () => repo.run(['remote', 'remove', name]), { failTitle: 'Could not remove remote' });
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
