// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the description of the operation that has conflicts and its sides.
//   plugins/git4idea/backend/src/merge/GitDefaultMergeDialogCustomizer.kt
//   plugins/git4idea/backend/src/merge/GitMergeUtil.java
// Rewritten in TypeScript and modified for Idem Git.

// Resolving the conflicts of a file: which editor merges it, and what follows when all are resolved.
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Ctx } from '../ctx';
import { conflictCount, sameOperation, showError } from '../run';
import { Repository } from '../git/repository';
import { shortHash, cfg } from '../util';
import { ConflictSide } from '../common/protocol';
import { revUri } from '../content';
import { continueOperation } from '../actions/remote';

/** What a side of a conflict did to the file, by the two letters of its status. */
export function sideStatus(xy: string | undefined, stage: 2 | 3): ConflictSide {
  // XY: first char = ours (stage 2), second = theirs (stage 3)
  const code = xy ?? 'UU';
  const ch = code[stage === 2 ? 0 : 1];

  if (ch === 'D') {
    return 'Deleted';
  }
  if (ch === 'A') {
    return 'Added';
  }

  // "added by us / them" (AU, UA: the two names of a file both sides renamed): the other side has no such file,
  // and accepting it deletes the file
  return code === 'AU' || code === 'UA' ? 'Deleted' : 'Modified';
}

/** Why a file in conflict cannot be merged by hand, if so. */
async function notMergeable(repo: Repository, relPath: string): Promise<string | undefined> {
  const c = repo.changes.find(x => x.status === 'conflict' && x.path === relPath);
  if (!c) {
    return `${relPath} is not in conflict any more.`;
  }

  if ([2, 3].some(stage => sideStatus(c.xy, stage as 2 | 3) === 'Deleted')) {
    return `${relPath} exists on one side only: there is nothing to merge. Use Accept Yours or Accept Theirs to keep or delete the file.`;
  }

  for (const stage of [':2', ':3']) {
    try {
      if ((await repo.show(stage, relPath)).subarray(0, 8000).includes(0)) {
        return `${relPath} is a binary file: it cannot be merged by hand. Use Accept Yours or Accept Theirs to take one of the versions.`;
      }
    } catch { /* no such stage */ }
  }

  return undefined;
}

/** What the conflicts come from, by the operation in progress, and the names of the two sides. */
export async function describeMerge(repo: Repository): Promise<{ description: string; yours: string; theirs: string }> {
  const cur = repo.head.branch;

  const read = async (f: string) => {
    try {
      return (await fs.promises.readFile(path.join(repo.gitDir, f), 'utf8')).trim();
    } catch {
      return undefined;
    }
  };

  const nameOf = async (hash?: string) => {
    if (!hash) {
      return undefined;
    }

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
      try {
        who = (await repo.run(['show', '-s', '--format=%an', h ?? 'HEAD'], { silent: true })).stdout.trim();
      } catch { /* ignore */ }

      return {
        description: `Conflicts during cherry-picking commit ${shortHash(h ?? '')}${who ? ` made by ${who}` : ''}`,
        yours: cur ?? '',
        theirs: shortHash(h ?? ''),
      };
    }
    case 'revert': {
      const h = await read('REVERT_HEAD');
      return { description: `Conflicts during reverting commit ${shortHash(h ?? '')}`, yours: cur ?? '', theirs: shortHash(h ?? '') };
    }
    default:
      return { description: 'The following files have conflicts:', yours: cur ?? '', theirs: '' };
  }
}

/** Opens the merge of a conflicting file in the editor of the `idemGit.merge.editor` setting. */
export async function openMergeEditor(
  ctx: Ctx,
  repo: Repository,
  relPath: string,
  labels: { yours: string; theirs: string },
): Promise<void> {
  const why = await notMergeable(repo, relPath);
  if (why) {
    void vscode.window.showWarningMessage(why);
    return;
  }

  const output = vscode.Uri.file(repo.abs(relPath));
  const rebase = repo.head.operation === 'rebase';

  // During a rebase stage 2 is the new base and stage 3 holds your commit, so swap the panes.
  const yoursStage = rebase ? ':3' : ':2';
  const theirsStage = rebase ? ':2' : ':3';

  if (cfg<string>('merge.editor', 'threePane') === 'threePane') {
    const text = async (stage: string) => {
      try {
        return (await repo.show(stage, relPath)).toString('utf8');
      } catch {
        return '';
      }
    };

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

  const input = (stage: string, title: string, detail: string) =>
    ({ uri: revUri(repo, stage, relPath), title, description: detail, detail: undefined });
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
  // The Apply button in the title bar of the merge editor (idemGit.builtinMerge.apply) saves and closes it.
  builtinMerges.add(output.toString());
  void vscode.commands.executeCommand('setContext', 'idemGit.builtinMergeOpen', true);

  const sub = vscode.window.tabGroups.onDidChangeTabs(async e => {
    const closed = e.closed.some(t => tabResult(t) === output.toString());
    if (!closed) {
      return;
    }

    sub.dispose();
    builtinMerges.delete(output.toString());
    void vscode.commands.executeCommand('setContext', 'idemGit.builtinMergeOpen', builtinMerges.size > 0);

    try {
      // not when the conflict is gone in the meantime (the operation was aborted, the file resolved elsewhere)
      if (!repo.changes.some(c => c.status === 'conflict' && c.path === relPath)) {
        return;
      }

      const text = await fs.promises.readFile(output.fsPath, 'utf8');
      if (!/^(<{7} |={7}$|>{7} )/m.test(text)) {
        await repo.add([relPath]);
        await repo.refresh();
        await afterResolved(ctx, repo);
      }
    } catch { /* file deleted */ }
  });
}

/** Results of the merges that are open in VS Code's own merge editor. */
const builtinMerges = new Set<string>();

function tabResult(t: vscode.Tab): string | undefined {
  const i: any = t.input;
  return i?.result?.toString?.() ?? i?.uri?.toString?.();
}

/**
 * Apply of VS Code's merge editor: saves the result and closes the editor, which marks the file as resolved.
 * (The editor's own "Complete Merge" button belongs to the built-in Git extension and is not there without it.)
 */
export async function applyBuiltinMerge(): Promise<void> {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const result = tab ? tabResult(tab) : undefined;
  if (!tab || !result || !builtinMerges.has(result)) {
    return;
  }

  const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === result);
  if (doc?.isDirty && !await doc.save()) {
    void vscode.window.showErrorMessage(`The merge was not applied: ${path.basename(doc.uri.fsPath)} could not be saved`);
    return;
  }

  if (/^(<{7} |={7}$|>{7} )/m.test(doc?.getText() ?? '')) {
    void vscode.window.showWarningMessage(`${path.basename(doc!.uri.fsPath)} still has conflict markers: resolve them, then apply.`);
    return;
  }

  await vscode.window.tabGroups.close(tab);
}

const resolvedListeners = new Set<(repo: Repository) => void>();

/** Calls `listener` when the last conflict of an operation in progress is resolved. */
export function onDidResolveAll(listener: (repo: Repository) => void): vscode.Disposable {
  resolvedListeners.add(listener);
  return { dispose: () => resolvedListeners.delete(listener) };
}

/** All conflicts of the operation in progress are resolved: tells who listens, and offers to continue it. */
export async function afterResolved(ctx: Ctx, repo: Repository): Promise<void> {
  if (conflictCount(repo) > 0 || repo.head.operation === 'none') {
    return;
  }

  for (const listener of resolvedListeners) {
    listener(repo);
  }

  const op = repo.head.operation;
  const label = op === 'merge' ? 'Commit Merge'
    : op === 'rebase' ? 'Continue Rebase'
    : op === 'cherry-pick' ? 'Continue Cherry-Pick'
    : 'Continue Revert';
  const still = sameOperation(repo);
  const c = await vscode.window.showInformationMessage(
    `All conflicts are resolved. ${op === 'merge' ? 'Commit the merge' : 'Continue the ' + op}?`,
    label,
  );
  if (c && still()) {
    await continueOperation(ctx, repo);
  }
}

/** Opens the merge editor for one conflicting file, as the Merge… button of the Conflicts dialog does. */
export async function mergeConflict(ctx: Ctx, repo: Repository, relPath: string): Promise<void> {
  try {
    await openMergeEditor(ctx, repo, relPath, await describeMerge(repo));
  } catch (e) {
    void showError(ctx, 'Could not resolve the conflicts', e);
  }
}
