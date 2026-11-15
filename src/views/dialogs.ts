import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Ctx, PushRequest, cfg, conflictCount, isGitError, run, showError, status } from '../ctx';
import { RebaseTodoEntry, Repository } from '../git/repository';
import { Change, Commit } from '../git/types';
import { plural, shortHash } from '../util';
import { setupWebview } from '../iconTheme';
import { openChangeDiff, revUri } from '../content';
import { pull } from '../actions/branches';
import { continueOperation } from '../actions/remote';

function createPanel(ctx: Ctx, id: string, title: string, script: string, viewColumn: vscode.ViewColumn = vscode.ViewColumn.Active): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(id, title, { viewColumn }, {
    enableScripts: true, retainContextWhenHidden: true,
  });
  panel.iconPath = new vscode.ThemeIcon('git-commit') as any;
  const setup = setupWebview(panel.webview, ctx.context.extensionUri, script, title);
  panel.onDidDispose(() => setup.dispose());
  return panel;
}

/**
 * Opens an empty editor window and returns the column of its editor group: a panel created there is a
 * window of its own, which closes with the panel. Undefined when no window opened.
 */
async function newWindowColumn(): Promise<vscode.ViewColumn | undefined> {
  const groups = vscode.window.tabGroups;
  const before = new Set(groups.all);
  try {
    await vscode.commands.executeCommand('workbench.action.newEmptyEditorWindow');
  } catch {
    return undefined;
  }
  // the extension host learns about the new group a moment later
  for (let i = 0; i < 40; i++) {
    const added = groups.all.filter(g => !before.has(g));
    if (added.length === 1) return added[0].viewColumn;
    await new Promise(r => setTimeout(r, 50));
  }
  return undefined;
}

// ================================================================== Paths filter of the Git Log

let pathsPanel: vscode.WebviewPanel | undefined;

/**
 * "Select in Tree…": the tracked files of the repositories as a tree with checkboxes, in a window of its own
 * (the Git Log is often too low for a tree). Returns once the dialog is open; `onSelect` gets the ticked paths.
 */
export async function showPathsDialog(
  ctx: Ctx, repos: Repository[], selected: { repo?: string; paths: string[] },
  onSelect: (repo: string, paths: string[]) => void,
): Promise<void> {
  pathsPanel?.dispose();
  const trees = Promise.all(repos.map(async r => ({ root: r.root, name: r.name, files: await r.trackedFiles() })));
  trees.catch(() => undefined); // reported when the page asks for them
  const column = await newWindowColumn();
  pathsPanel?.dispose();
  const panel = pathsPanel = createPanel(ctx, 'ideaGit.paths', 'Select Paths to Filter by', 'paths', column);
  panel.onDidDispose(() => { if (pathsPanel === panel) pathsPanel = undefined; });
  panel.webview.onDidReceiveMessage(async m => {
    try {
      if (m.type === 'ready') {
        void panel.webview.postMessage({ type: 'state', repos: await trees, selected });
      } else if (m.type === 'select') {
        panel.dispose();
        onSelect(m.repo, m.paths);
      } else if (m.type === 'cancel') {
        panel.dispose();
      }
    } catch (e) {
      void showError(ctx, 'Failed to list the files', e);
    }
  });
}

// ================================================================== Push

export function showPushDialog(ctx: Ctx, repo: Repository, req: PushRequest = {}): void {
  const branch = req.branch ?? repo.head.branch;
  if (!branch && !req.upTo) { void vscode.window.showWarningMessage('Cannot push: detached HEAD. Check out a branch first.'); return; }
  if (!repo.remotes.length) {
    void vscode.window.showWarningMessage('Cannot push: no remotes are defined', 'Define Remote').then(c => c && vscode.commands.executeCommand('ideaGit.manageRemotes', repo.root));
    return;
  }
  const local = branch ? repo.findRef(branch) : undefined;
  const source = req.upTo ?? branch!;
  const sourceLabel = branch ?? shortHash(source);
  let remote = local?.upstream && !local.upstreamGone ? local.upstream.slice(0, local.upstream.indexOf('/')) : repo.remotes.includes('origin') ? 'origin' : repo.remotes[0];
  let target = local?.upstream && !local.upstreamGone ? local.upstream.slice(remote.length + 1) : branch ?? 'main';
  const panel = createPanel(ctx, 'ideaGit.push', ctx.repos.repositories.length > 1 ? `Push Commits to ${repo.name}` : 'Push Commits', 'push');
  let commits: Commit[] = [];

  const sendState = async () => {
    await repo.refresh({ refs: true });
    const targetRef = repo.findRef(`${remote}/${target}`);
    commits = await repo.outgoing(source, targetRef?.name);
    let behind = 0;
    if (targetRef) {
      const r = await repo.run(['rev-list', '--count', `${source}..${targetRef.name}`], { silent: true, okCodes: [128] });
      behind = Number(r.stdout.trim()) || 0;
    }
    void panel.webview.postMessage({
      type: 'state', repo: repo.name, root: repo.root, source: sourceLabel, remote, target, remotes: repo.remotes,
      remoteBranches: repo.remoteBranches.filter(b => b.remote === remote).map(b => b.name.slice(remote.length + 1)),
      isNew: !targetRef, setUpstream: !!branch && !(local?.upstream && !local.upstreamGone), commits, behind,
    });
  };

  const doPush = async (o: { force: boolean; tags?: 'all' | 'follow'; noVerify?: boolean }) => {
    if (o.force) {
      const ok = await vscode.window.showWarningMessage('Force Push', {
        modal: true, detail: `You're going to force push to ${remote}/${target}. It may overwrite commits at the remote. Are you sure you want to proceed?`,
      }, 'Force Push');
      if (!ok) return;
    }
    const isNew = !repo.findRef(`${remote}/${target}`);
    const setUpstream = !!branch && !req.upTo && (!(local?.upstream && !local.upstreamGone) || isNew);
    const n = commits.length;
    const r = await run(ctx, repo, 'Pushing…', () => repo.push({ remote, branch: source, target, force: o.force, setUpstream, tags: o.tags, noVerify: o.noVerify }), { quietError: true });
    if (r.ok) {
      panel.dispose();
      const where = `${remote}/${target}`;
      const msg = o.force ? `Force pushed ${sourceLabel} to ${where}`
        : isNew ? `Pushed ${sourceLabel} to new branch ${where}`
        : n === 0 ? 'Everything is up to date'
        : `Pushed ${plural(n, 'commit')} to ${where}`;
      void vscode.window.showInformationMessage(msg);
      return;
    }
    const err = isGitError(r.error) ? r.error.stdout + r.error.stderr : String(r.error);
    if (/\[rejected\]|non-fast-forward|fetch first/.test(err)) {
      const choice = await vscode.window.showWarningMessage('Push Rejected', {
        modal: true,
        detail: `Push of the current branch "${sourceLabel}" was rejected.\nRemote changes need to be merged before pushing. Merge or rebase to keep them, then push again.`,
      }, 'Merge', 'Rebase', 'Force Push');
      if (choice === 'Force Push') return doPush({ ...o, force: true });
      if (choice === 'Merge' || choice === 'Rebase') {
        if (branch !== repo.head.branch) { void vscode.window.showWarningMessage(`Check out ${branch} to update it before pushing.`); return; }
        const ok = await pull(ctx, repo, remote, target, choice === 'Merge' ? 'merge' : 'rebase');
        if (ok) { await sendState(); return doPush({ ...o, force: false }); }
        panel.dispose();
      }
      return;
    }
    void showError(ctx, 'Push failed', r.error);
  };

  panel.webview.onDidReceiveMessage(async (m: any) => {
    try {
      switch (m.type) {
        case 'ready': await sendState(); break;
        case 'setTarget': {
          if (m.remote) remote = m.remote;
          if (m.target) target = m.target;
          await sendState();
          break;
        }
        case 'editTarget': {
          const branches = repo.remoteBranches.filter(b => b.remote === remote).map(b => b.name.slice(remote.length + 1));
          const qp = vscode.window.createQuickPick();
          qp.title = `Push ${sourceLabel} → ${remote}`;
          qp.placeholder = 'Remote branch name (type a new name to create a branch)';
          qp.value = target;
          const update = () => {
            const v = qp.value.trim();
            qp.items = [...(v && !branches.includes(v) ? [{ label: v, description: 'New' }] : []), ...branches.map(b => ({ label: b }))];
          };
          update();
          qp.onDidChangeValue(update);
          qp.onDidAccept(async () => { const v = qp.selectedItems[0]?.label ?? qp.value.trim(); qp.hide(); if (v) { target = v; await sendState(); } });
          qp.onDidHide(() => qp.dispose());
          qp.show();
          break;
        }
        case 'editRemote': {
          const sel = await vscode.window.showQuickPick(repo.remotes, { title: 'Select Remote' });
          if (sel) { remote = sel; await sendState(); }
          break;
        }
        case 'details': {
          const d = await repo.commitDetails(m.hash);
          void panel.webview.postMessage({ type: 'details', details: d });
          break;
        }
        case 'diff': {
          const c = commits.find(x => x.hash === m.hash);
          if (c) await openChangeDiff(repo, m.change as Change, c.parents[0], c.hash, { preview: true, preserveFocus: false });
          break;
        }
        case 'fetch':
          await run(ctx, repo, 'Fetching…', () => repo.fetch(remote), { failTitle: 'Fetch failed' });
          await sendState();
          break;
        case 'push': await doPush(m); break;
        case 'cancel': panel.dispose(); break;
      }
    } catch (e) {
      void showError(ctx, 'Push failed', e);
    }
  });
}

// ================================================================== Interactive rebase

export async function showRebaseDialog(ctx: Ctx, repo: Repository, base: string | undefined): Promise<void> {
  const commits = await repo.commitsSince(base);
  if (!commits.length) { void vscode.window.showInformationMessage('There are no commits to rebase'); return; }
  if (commits.some(c => c.parents.length > 1)) {
    void vscode.window.showWarningMessage('Interactive rebase is not available: the selected range contains merge commits.');
    return;
  }
  const messages: Record<string, string> = {};
  for (const c of commits) messages[c.hash] = await repo.commitMessage(c.hash);
  const panel = createPanel(ctx, 'ideaGit.rebase', 'Rebasing Commits', 'rebase');
  panel.webview.onDidReceiveMessage(async (m: any) => {
    switch (m.type) {
      case 'ready':
        void panel.webview.postMessage({ type: 'state', branch: repo.head.branch ?? 'HEAD', commits, messages });
        break;
      case 'details': {
        const d = await repo.commitDetails(m.hash);
        void panel.webview.postMessage({ type: 'details', details: d });
        break;
      }
      case 'diff': {
        const c = commits.find(x => x.hash === m.hash);
        if (c) await openChangeDiff(repo, m.change as Change, c.parents[0], c.hash, { preview: true });
        break;
      }
      case 'cancel':
        if (m.dirty) {
          const choice = await vscode.window.showWarningMessage('Cancel Rebase', { modal: true, detail: 'Discard changes and cancel rebase?' }, 'Discard');
          if (!choice) return;
        }
        panel.dispose();
        break;
      case 'start': {
        const entries = m.entries as RebaseTodoEntry[];
        panel.dispose();
        const oldHead = repo.head.hash;
        const dirty = repo.changes.some(c => c.status !== 'untracked');
        const r = await run(ctx, repo, 'Rebasing…', async () => {
          if (dirty) await repo.stash('Uncommitted changes before rebase');
          try {
            await repo.rebaseWithTodo(base, entries);
          } finally {
            if (dirty && !fs.existsSync(path.join(repo.gitDir, 'rebase-merge'))) await repo.unstash('stash@{0}', { pop: true }).catch(() => undefined);
          }
        }, { failTitle: 'Rebase failed', operation: 'Rebase' });
        if (r.ok && repo.head.operation === 'rebase') {
          void vscode.window.showInformationMessage('Rebase stopped for editing', 'Continue', 'Abort').then(c => {
            if (c === 'Continue') void vscode.commands.executeCommand('ideaGit.continueOperation', repo.root);
            if (c === 'Abort') void vscode.commands.executeCommand('ideaGit.abortOperation', repo.root);
          });
        } else if (r.ok) {
          const c = await vscode.window.showInformationMessage('Rebase successful', 'Undo');
          if (c && oldHead) await run(ctx, repo, 'Undoing rebase…', () => repo.reset(oldHead, 'keep'));
        }
        break;
      }
    }
  });
}

// ================================================================== Conflicts

const panels = new Map<string, vscode.WebviewPanel>();

function sideStatus(xy: string | undefined, stage: 2 | 3): 'Modified' | 'Deleted' {
  // XY: first char = ours (stage 2), second = theirs (stage 3)
  const ch = (xy ?? 'UU')[stage === 2 ? 0 : 1];
  return ch === 'D' ? 'Deleted' : 'Modified';
}

async function describeMerge(repo: Repository): Promise<{ description: string; yours: string; theirs: string }> {
  const cur = repo.head.branch;
  const read = async (f: string) => { try { return (await fs.promises.readFile(path.join(repo.gitDir, f), 'utf8')).trim(); } catch { return undefined; } };
  const nameOf = async (hash?: string) => {
    if (!hash) return undefined;
    const ref = repo.refs.find(r => r.hash === hash && r.type !== 'tag');
    return ref?.name ?? shortHash(hash);
  };
  switch (repo.head.operation) {
    case 'merge': {
      const theirs = await nameOf((await read('MERGE_HEAD'))?.split('\n')[0]);
      return { description: `Merging branch ${theirs} into branch ${cur ?? 'HEAD'}`, yours: cur ?? '', theirs: theirs ?? '' };
    }
    case 'rebase': {
      const headName = ((await read('rebase-merge/head-name')) ?? (await read('rebase-apply/head-name')) ?? '').replace('refs/heads/', '');
      const onto = await nameOf((await read('rebase-merge/onto')) ?? (await read('rebase-apply/onto')));
      return { description: `Rebasing branch ${headName} onto branch ${onto}`, yours: headName, theirs: onto ?? '' };
    }
    case 'cherry-pick': {
      const h = await read('CHERRY_PICK_HEAD');
      let who = '';
      try { who = (await repo.run(['show', '-s', '--format=%an', h ?? 'HEAD'], { silent: true })).stdout.trim(); } catch { /* ignore */ }
      return { description: `Conflicts during cherry-picking commit ${shortHash(h ?? '')}${who ? ` made by ${who}` : ''}`, yours: cur ?? '', theirs: shortHash(h ?? '') };
    }
    case 'revert': {
      const h = await read('REVERT_HEAD');
      return { description: `Conflicts during reverting commit ${shortHash(h ?? '')}`, yours: cur ?? '', theirs: shortHash(h ?? '') };
    }
    default:
      return { description: 'The following files have conflicts:', yours: cur ?? '', theirs: '' };
  }
}

async function openMergeEditor(ctx: Ctx, repo: Repository, relPath: string, labels: { yours: string; theirs: string }): Promise<void> {
  const output = vscode.Uri.file(repo.abs(relPath));
  const rebase = repo.head.operation === 'rebase';
  // During a rebase stage 2 is the new base and stage 3 holds your commit, so swap the panes.
  const yoursStage = rebase ? ':3' : ':2';
  const theirsStage = rebase ? ':2' : ':3';
  if (cfg<string>('merge.editor', 'builtin') === 'threePane') {
    const text = async (stage: string) => { try { return (await repo.show(stage, relPath)).toString('utf8'); } catch { return ''; } };
    const [base, left, right] = await Promise.all([text(':1'), text(yoursStage), text(theirsStage)]);
    await ctx.openMerge({
      result: output, base, left, right,
      leftTitle: labels.yours ? `Yours (${labels.yours})` : 'Yours',
      rightTitle: labels.theirs ? `Theirs (${labels.theirs})` : 'Theirs',
      newWindow: cfg('merge.newWindow', true),
      onApply: async () => {
        await repo.add([relPath]);
        await repo.refresh();
        await afterResolved(ctx, repo);
      },
    });
    return;
  }
  const input = (stage: string, title: string, detail: string) => ({ uri: revUri(repo, stage, relPath), title, description: detail, detail: undefined });
  try {
    await vscode.commands.executeCommand('_open.mergeEditor', {
      base: revUri(repo, ':1', relPath),
      input1: input(yoursStage, 'Yours', labels.yours ? `Your version, branch ${labels.yours}` : 'Your version'),
      input2: input(theirsStage, 'Theirs', labels.theirs ? `Changes from ${labels.theirs}` : 'Changes from server'),
      output,
    });
  } catch {
    await vscode.window.showTextDocument(output, { preview: false });
  }
  // When the merge editor (or file) is closed and no conflict markers remain, mark the file as resolved.
  const sub = vscode.window.tabGroups.onDidChangeTabs(async e => {
    const closed = e.closed.some(t => {
      const i: any = t.input;
      return (i?.result?.toString?.() ?? i?.uri?.toString?.()) === output.toString();
    });
    if (!closed) return;
    sub.dispose();
    try {
      const text = await fs.promises.readFile(output.fsPath, 'utf8');
      if (!/^(<{7} |={7}$|>{7} )/m.test(text)) {
        await repo.add([relPath]);
        await repo.refresh();
        await afterResolved(ctx, repo);
      }
    } catch { /* file deleted */ }
  });
}

async function afterResolved(ctx: Ctx, repo: Repository): Promise<void> {
  if (conflictCount(repo) > 0 || repo.head.operation === 'none') return;
  panels.get(repo.root)?.dispose();
  const op = repo.head.operation;
  const label = op === 'merge' ? 'Commit Merge' : op === 'rebase' ? 'Continue Rebase' : op === 'cherry-pick' ? 'Continue Cherry-Pick' : 'Continue Revert';
  const c = await vscode.window.showInformationMessage(`All conflicts have been resolved. Do you want to ${op === 'merge' ? 'commit the merge' : 'continue ' + op}?`, label);
  if (c) await continueOperation(ctx, repo);
}

export async function showConflictsDialog(ctx: Ctx, repo: Repository): Promise<void> {
  const existing = panels.get(repo.root);
  if (existing) { existing.reveal(); return; }
  if (!conflictCount(repo)) { void vscode.window.showInformationMessage('There are no conflicts'); return; }
  const panel = createPanel(ctx, 'ideaGit.conflicts', 'Conflicts', 'conflicts');
  panels.set(repo.root, panel);
  const labels = await describeMerge(repo);
  const rebase = repo.head.operation === 'rebase';
  const send = () => {
    const filesList = repo.changes.filter(c => c.status === 'conflict').map(c => ({
      path: c.path,
      yours: sideStatus(c.xy, rebase ? 3 : 2),
      theirs: sideStatus(c.xy, rebase ? 2 : 3),
    }));
    void panel.webview.postMessage({ type: 'state', ...labels, files: filesList });
    if (!filesList.length) panel.dispose();
  };
  const sub = repo.onDidChange(() => send());
  panel.onDidDispose(() => { sub.dispose(); panels.delete(repo.root); });
  panel.webview.onDidReceiveMessage(async (m: any) => {
    try {
      switch (m.type) {
        case 'ready': send(); break;
        case 'accept': {
          const side = (m.side === 'yours') !== rebase ? 'ours' : 'theirs';
          await repo.acceptConflict(m.paths, side);
          await repo.refresh();
          status(`Accepted ${m.side} for ${plural(m.paths.length, 'file')}`);
          await afterResolved(ctx, repo);
          break;
        }
        case 'merge': await openMergeEditor(ctx, repo, m.path, labels); break;
        case 'close': panel.dispose(); break;
      }
    } catch (e) {
      void showError(ctx, 'Failed to resolve conflicts', e);
    }
  });
}
