// Work is not lost or changed unasked: what a continued merge commits, the editor for commit messages, tags,
// partial commits whose blocks are edited, changelists across a stash, unsaved editors, the push target.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { withHarness, settle, ui, stub, Harness, Fixture } from './harness';
import { A, conflicting, localCommit, pause } from './commands.util';
import { failureText, GitError } from '../src/git/exec';
import { carryOver } from '../src/partial';
import { editedMessage } from '../src/actions/history';
import { ChangelistManager } from '../src/changelists';
import { revUri } from '../src/content';
import { commitMenuWhy } from '../webview/log/menuState';
import type { Hunk } from '../src/git/types';

let req = 0;
async function logCommit(h: Harness, subject: string): Promise<any> {
  const id = ++req;
  await h.log.send({ type: 'load', tab: 'main', req: id, append: false, parts: [{ repo: h.root, filter: {}, skip: 0, count: 100 }] });
  const c = h.log.posted('commits').find(m => m.req === id).commits.find((x: any) => x.subject === subject);
  assert.ok(c, `no commit "${subject}" in the log`);
  return c;
}
const logAct = async (h: Harness, id: string, subject: string) => h.log.send({ type: 'action', id, repo: h.root, commits: [await logCommit(h, subject)] });
const messageOf = (h: Harness, rev = 'HEAD') => h.git('log', '-1', '--format=%B', rev).trim();
const ref = (h: Harness, p: string) => ({ repo: h.root, path: p });

// ------------------------------------------------------------------ continue

test('Commit Merge leaves local changes of other files uncommitted and takes a resolved file as it is now', () => withHarness(async h => {
  h.write('b.txt', 'b1\nmy own work\n'); // the merge does not touch b.txt
  await pause(h, 'merge');
  h.write('a.txt', 'a1 merged\n' + A); h.git('add', 'a.txt');
  h.write('a.txt', 'a1 merged, and polished\n' + A); // edited again after it was resolved
  await h.refresh();
  await h.run('ideaGit.continueOperation', h.root);
  assert.deepEqual(ui.messages(), ['Merge successful']);
  assert.equal(h.git('show', 'HEAD:a.txt'), 'a1 merged, and polished\n' + A.trimEnd());
  assert.equal(h.git('show', 'HEAD:b.txt'), 'b1');
  assert.equal(h.status(), ' M b.txt');
}, conflicting));

// ------------------------------------------------------------------ commit messages

test('The message of the editor tab ends at the scissors line; a # line above it is part of the message', () => {
  const cut = '# ------------------------ >8 ------------------------';
  assert.equal(editedMessage(`Fix crash\n\n#123 reported by QA\n\n${cut}\n# help\n`), 'Fix crash\n\n#123 reported by QA');
  assert.equal(editedMessage(`\n${cut}\n# help\n`), '');
  assert.equal(editedMessage('no scissors\r\n# kept\r\n'), 'no scissors\n# kept');
});

const hashLine: Fixture = { setup: ({ git, write }) => { write('b.txt', 'b1\nlong\n'); git('commit', '-qam', 'Fix crash\n\n#123 reported by QA'); } };

test('Edit Commit Message…: closing the tab untouched changes nothing, also for a message with a # line', () => withHarness(async h => {
  const old = h.rev();
  await logAct(h, 'reword', 'Fix crash');
  const doc = stub.window.activeTextEditor!.document;
  assert.match(doc.getText(), /^Fix crash\n\n#123 reported by QA\n\n# -+ >8 -+\n/);
  stub.control.closeTab(doc.uri);
  await settle();
  assert.equal(h.rev(), old);
  assert.deepEqual(ui.messages(), []);
}, hashLine));

test('Edit Commit Message…: two edits that are open at the same time have a file each', () => withHarness(async h => {
  await logAct(h, 'reword', 'Fix crash');
  const first = stub.window.activeTextEditor!.document;
  await logAct(h, 'reword', 'Fix crash');
  const second = stub.window.activeTextEditor!.document;
  assert.notEqual(first.uri.fsPath, second.uri.fsPath);
  // the first one is applied with its own text, the second one is closed untouched
  fs.writeFileSync(first.uri.fsPath, first.getText().replace('Fix crash', 'Fix the crash'));
  stub.control.closeTab(first.uri);
  await settle();
  assert.equal(messageOf(h), 'Fix the crash\n\n#123 reported by QA');
  const now = h.rev();
  stub.control.closeTab(second.uri);
  await settle();
  assert.equal(h.rev(), now);
}, hashLine));

test('Edit Commit Message… of a one-line message: the button of the input box opens the editor, for a description', () => withHarness(async h => {
  ui.answer({ buttons: [0] });
  await logAct(h, 'reword', 'change a');
  assert.match(ui.last('input')!.title, /^Edit Commit Message/);
  const doc = stub.window.activeTextEditor!.document;
  assert.match(doc.getText(), /^change a\n\n\n\n# -+ >8 -+\n/);
  fs.writeFileSync(doc.uri.fsPath, doc.getText().replace('change a\n\n', 'change a\n\nWhy it was changed.\n'));
  stub.control.closeTab(doc.uri);
  await settle();
  assert.equal(messageOf(h), 'change a\n\nWhy it was changed.');
}));

test('Soft Reset to Parent Commit › Undo brings the commit back', () => withHarness(async h => {
  const old = h.rev();
  ui.answer('Undo');
  await logAct(h, 'undoCommit', 'change a');
  assert.equal(h.rev(), old);
  assert.equal(h.status(), '');
}));

// ------------------------------------------------------------------ tags

test('Delete (tag) › Restore brings an annotated tag back as it was, with its message', () => withHarness(async h => {
  const object = h.rev('release');
  assert.equal(h.git('cat-file', '-t', object), 'tag');
  ui.answer('Delete', 'Restore');
  await h.log.send({ type: 'action', id: 'delete', repo: h.root, ref: 'refs/tags/release' });
  assert.equal(ui.log.find(s => s.title === 'Delete Tag release?')!.detail, 'The annotated tag is deleted in this repository, not on the remote.');
  assert.equal(h.rev('release'), object);
  assert.equal(h.git('tag', '-l', '--format=%(contents:subject)', 'release'), 'The first release');
  assert.ok(stub.state.output.some(l => l === `Deleted tag release (was ${object.slice(0, 8)})`));
}, { setup: ({ git }) => git('tag', '-a', '-m', 'The first release', 'release', 'v1') }));

// ------------------------------------------------------------------ partial commits

const hunk = (key: string, oldStart: number, oldLines: number, newStart: number, newLines: number): Hunk => ({ key, oldStart, oldLines, newStart, newLines, splittable: newLines > 1 });

test('Partial commit: a block that is edited stays left out of the commit', () => {
  // the block that replaces line 5 of HEAD is edited: it has another content, so another key
  const ex = new Set(['old']);
  assert.equal(carryOver(ex, [hunk('keep', 1, 1, 1, 1), hunk('old', 5, 1, 5, 2)], [hunk('keep', 1, 1, 1, 1), hunk('new', 5, 1, 5, 3)]), true);
  assert.deepEqual([...ex], ['new']);

  // an edit beside it joins it with the line above: the joined block is left out as a whole
  const joined = new Set(['old']);
  carryOver(joined, [hunk('old', 5, 1, 5, 1)], [hunk('wide', 4, 2, 4, 2)]);
  assert.deepEqual([...joined], ['wide']);

  // excluded lines keep their place while the block has as many lines; otherwise the whole block is left out
  const lines = new Set(['old#1']);
  carryOver(lines, [hunk('old', 5, 0, 6, 3)], [hunk('new', 5, 0, 6, 3)]);
  assert.deepEqual([...lines], ['new#1']);
  const grown = new Set(['old#1']);
  carryOver(grown, [hunk('old', 5, 0, 6, 3)], [hunk('new', 5, 0, 6, 4)]);
  assert.deepEqual([...grown], ['new']);

  // a block that is gone (reverted by hand) takes its exclusion with it; nothing changes when all are there
  const gone = new Set(['old']);
  carryOver(gone, [hunk('old', 5, 1, 5, 1)], [hunk('far', 40, 1, 40, 1)]);
  assert.deepEqual([...gone], []);
  const same = new Set(['keep']);
  assert.equal(carryOver(same, [hunk('keep', 1, 1, 1, 1)], [hunk('keep', 1, 1, 1, 1)]), false);
});

// ------------------------------------------------------------------ changelists

function memento(): any {
  const data = new Map<string, unknown>();
  return { get: (k: string, d?: unknown) => (data.has(k) ? data.get(k) : d), update: async (k: string, v: unknown) => { data.set(k, JSON.parse(JSON.stringify(v))); } };
}

test('Changelists: a file whose changes were stashed is back in its list; one that was committed is not', () => {
  const cl = new ChangelistManager(memento());
  const later = cl.create('Later');
  cl.listOf('/r', 'a.txt');
  cl.move([{ repo: '/r', path: 'a.txt' }, { repo: '/r', path: 'b.txt' }], later.id);
  // stashed: the files are not changed any more, then they are again
  cl.prune('/r', new Set());
  assert.equal(cl.listOf('/r', 'a.txt'), later.id);
  // committed (or discarded) here: the next change of the file is a new one, of the active list
  cl.forget('/r', ['a.txt']);
  cl.prune('/r', new Set(['b.txt']));
  assert.equal(cl.listOf('/r', 'a.txt'), cl.active.id);
  assert.equal(cl.listOf('/r', 'b.txt'), later.id);
  // a list that is deleted takes what it remembered with it
  cl.prune('/r', new Set(['a.txt']));
  cl.remove(later.id);
  assert.equal(cl.listOf('/r', 'b.txt'), cl.active.id);
});

// ------------------------------------------------------------------ commit

test('Commit saves the unsaved editors of the repository first', () => withHarness(async h => {
  const ed = await h.open('b.txt');
  ed.document.setText('b1\nnot saved yet\n');
  ed.document.isDirty = true;
  h.write('a.txt', 'changed on disk\n' + A);
  await h.refresh();
  await h.commit.send({ type: 'commit', message: 'both', files: [ref(h, 'a.txt')], amend: false, push: false, signOff: false, noVerify: false, author: '' });
  await settle();
  assert.equal(ed.document.isDirty, false);
  assert.equal(h.read('b.txt'), 'b1\nnot saved yet\n');
  // what was checked is committed; the saved file shows up as a change
  assert.equal(messageOf(h), 'both');
  assert.equal(h.status(), ' M b.txt');
}));

test('A merge that waits to be committed puts its prepared message into the Commit view, once', () => withHarness(async h => {
  h.git('merge', '--no-commit', '--no-ff', 'feature');
  await h.refresh();
  const offered = h.commit.posted('setMessage');
  assert.deepEqual(offered.map(m => [m.message, m.keepDraft]), [["Merge branch 'feature'", true]]);
  await h.refresh();
  assert.equal(h.commit.posted('setMessage').length, 1);
}));

// ------------------------------------------------------------------ push

test('Push All up to Here… is not offered on a detached HEAD, and refused', () => withHarness(async h => {
  await localCommit(h);
  h.git('checkout', '-q', '--detach');
  await h.refresh();
  await logAct(h, 'pushUpTo', 'local change');
  assert.deepEqual(ui.messages(), ['Cannot push: detached HEAD. Check out a branch first.']);
  const info = { root: h.root, name: 'work', head: { ahead: 0, behind: 0, operation: 'none' }, refs: [], remotes: ['origin'], favorites: [] } as any;
  assert.equal(commitMenuWhy(info, { commits: [{ hash: 'c', parents: ['p'] } as any], allInHead: true, rewritable: true }).pushUpTo, 'Check out a branch to push: the HEAD is detached');
}));

test('Push to another branch name leaves the upstream of the branch as it is', () => withHarness(async h => {
  await localCommit(h);
  await h.run('ideaGit.push', h.root);
  const page = h.panel('ideaGit.push');
  await page.send({ type: 'ready' });
  await page.send({ type: 'setTarget', target: 'main-backup' });
  assert.deepEqual([page.last('state').isNew, page.last('state').setUpstream], [true, false]);
  await page.send({ type: 'push', force: false, tags: undefined, noVerify: false });
  await settle();
  assert.equal(h.git({ cwd: h.origin } as any, 'rev-parse', 'refs/heads/main-backup'), h.rev());
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'main@{upstream}'), 'origin/main');
}));

// ------------------------------------------------------------------ errors

test('The message of a failed pull is its failure, not the progress of the transfer', () => {
  const stderr = [
    'remote: Enumerating objects: 5, done.',
    'remote: Counting objects:  20% (1/5)\rremote: Counting objects: 100% (5/5), done.',
    'remote: Compressing objects: 100% (2/2), done.',
    'remote: Total 3 (delta 0), reused 0 (delta 0), pack-reused 0',
    'Unpacking objects: 100% (3/3), 250 bytes | 250.00 KiB/s, done.',
    'From /tmp/origin',
    '   1a2b3c4..5d6e7f8  main       -> origin/main',
    ' * [new branch]      topic      -> origin/topic',
    'hint: Diverging branches can\'t be fast-forwarded',
    'fatal: Not possible to fast-forward, aborting.',
  ].join('\n');
  assert.equal(new GitError(['pull'], 128, '', stderr).message, 'Not possible to fast-forward, aborting.');
  // what a push was refused for stays, with the message of the server
  const rejected = 'remote: error: GH006: Protected branch update failed\nTo /tmp/origin\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to \'/tmp/origin\'';
  assert.equal(failureText(rejected), rejected);
  // nothing but progress: the output is not swallowed
  assert.equal(new GitError(['fetch'], 1, '', 'Receiving objects: 100% (3/3), done.').message, 'Receiving objects: 100% (3/3), done.');
});

// ------------------------------------------------------------------ editor

test('The Git menu on a file at a revision is about that file', () => withHarness(async h => {
  const repo = { root: h.root } as any;
  await h.run('ideaGit.showHistory', revUri(repo, 'HEAD~1', 'a.txt'));
  assert.deepEqual(ui.messages(), []);
  assert.equal(h.log.last('openTab').tab.kind, 'history');
}));

test('Close Blame closes the blame of the file the menu was opened on, in every editor', () => withHarness(async h => {
  const paths = () => stub.control.executed('setContext').filter(a => a[0] === 'ideaGit.annotatedPaths').at(-1)![1];
  const a = await h.open('a.txt');
  await h.run('ideaGit.annotate');
  assert.deepEqual(paths(), [h.abs('a.txt')]);
  // another file is in the editor now; Close Blame comes from the Explorer, for a.txt
  await h.open('b.txt');
  await h.run('ideaGit.closeAnnotations', h.uri('a.txt'));
  assert.deepEqual(paths(), []);
  assert.deepEqual([...a.decorations.values()].flat(), []);
}));

