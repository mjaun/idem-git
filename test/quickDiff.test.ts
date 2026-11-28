// The change markers in the gutter of the editor: the extension names the original of a file (VS Code's
// quick diff) while the built-in Git extension is off, and adds a button to the view of a change.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withHarness, ui, stub, Harness, Fixture, settle } from './harness';

const A_TWO = 'a1 top\na2\na3\na4\na5\na6\na7\na8 bottom\n';
const BOTTOM_ONLY = 'a1 changed\na2\na3\na4\na5\na6\na7\na8 bottom\n';

const controls = () => stub.state.sourceControls.filter(c => !c.disposed);
const original = async (h: Harness, rel: string): Promise<stub.Uri | undefined> =>
  await controls()[0].quickDiffProvider!.provideOriginalResource(h.uri(rel)) as stub.Uri | undefined;
const content = (uri: stub.Uri) => stub.state.contentProviders.get('idea-git')!.provideTextDocumentContent(uri) as Promise<string>;
const state = (h: Harness) => h.commit.last('state').state;
const commit = (h: Harness, message: string, paths: string[]) =>
  h.commit.send({ type: 'commit', message, files: paths.map(p => ({ repo: h.root, path: p })), amend: false, push: false, signOff: false, noVerify: false, author: '' });
/** A change as the gutter knows it: the lines `from`..`to` (1-based) of the editor; `to` 0 for deleted lines after `from`. */
const lines = (from: number, to = from) => ({ originalStartLineNumber: from, originalEndLineNumber: to, modifiedStartLineNumber: from, modifiedEndLineNumber: to });
const gutter = (e: stub.StubEditor) => [...e.decorations.values()].map(r => r.length);
const builtin: Fixture = { setup: () => { stub.extensions.all = [{ id: 'vscode.git' }]; ui.answer("Don't Ask Again"); } };

test('Gutter markers: a source control per repository names the file in HEAD as the original', () => withHarness(async h => {
  assert.equal(controls().length, 1);
  const [control] = controls();
  assert.equal(control.rootUri!.fsPath, h.root);
  assert.equal(control.inputBox.visible, false, 'the Source Control view shows no message box for it');
  const uri = await original(h, 'a.txt');
  assert.equal(uri!.scheme, 'idea-git');
  assert.deepEqual(JSON.parse(uri!.query), { repo: h.root, rev: 'HEAD', path: 'a.txt' });
  assert.equal(await content(uri!), h.git('show', 'HEAD:a.txt') + '\n');
}));

test('Gutter markers: no original for new, ignored and foreign files', () => withHarness(async h => {
  h.write('.gitignore', 'out/\n'); h.git('add', '.gitignore'); h.git('commit', '-q', '-m', 'ignore');
  h.write('new.txt', 'n\n'); h.write('added.txt', 'n\n'); h.git('add', 'added.txt'); h.write('out/x.txt', 'x\n');
  await h.refresh();
  assert.equal(await original(h, 'new.txt'), undefined, 'untracked');
  assert.equal(await original(h, 'added.txt'), undefined, 'added');
  assert.equal(await original(h, 'out/x.txt'), undefined, 'ignored');
  assert.equal(await original(h, '.git/config'), undefined);
  assert.equal(await controls()[0].quickDiffProvider!.provideOriginalResource(stub.Uri.file('/elsewhere/a.txt')), undefined);
  // a file that appeared a moment ago and the status does not list yet
  h.write('fresh.txt', 'f\n');
  assert.equal(await original(h, 'fresh.txt'), undefined);
  assert.ok(await original(h, 'b.txt'));
}));

test('Gutter markers: a renamed file is compared with the file it was', () => withHarness(async h => {
  h.git('mv', 'a.txt', 'renamed.txt');
  await h.refresh();
  assert.equal(JSON.parse((await original(h, 'renamed.txt'))!.query).path, 'a.txt');
}));

test('Gutter markers: the original is read again when HEAD moves', () => withHarness(async h => {
  const provider = stub.state.contentProviders.get('idea-git') as any;
  const changed: string[] = [];
  provider.onDidChange((u: stub.Uri) => changed.push(u.toString()));
  h.write('a.txt', A_TWO); h.write('new.txt', 'n\n');
  await h.refresh();
  const uri = (await original(h, 'a.txt'))!;
  assert.equal(await original(h, 'new.txt'), undefined);
  assert.deepEqual(changed, [], 'a change of the working tree leaves the original alone');
  await commit(h, 'both', ['a.txt', 'new.txt']);
  assert.deepEqual(changed, [uri.toString()]);
  assert.equal(await content(uri), A_TWO);
  // the file that was new is in HEAD now
  assert.ok(await original(h, 'new.txt'));
}));

test('Gutter markers: left to the built-in Git extension while it is on', () => withHarness(async () => {
  await settle();
  assert.equal(controls().length, 0);
  // switched off (the startup notification, or the setting): the markers are ours without a reload
  stub.control.setConfig('git.enabled', false);
  await settle();
  assert.equal(controls().length, 1);
  stub.control.setConfig('git.enabled', true);
  await settle();
  assert.equal(controls().length, 0);
  assert.equal(stub.state.sourceControls.length, 1);
}, builtin));

test('Gutter markers: the view of a change excludes it from the commit and includes it again (ideaGit.change.toggle)', () => withHarness(async h => {
  h.write('a.txt', A_TWO);
  await h.refresh();
  const editor = await h.open('a.txt');
  assert.deepEqual(gutter(editor), [], 'no checkboxes in the editor of a file that is committed as a whole');
  const changes = [lines(1), lines(8)];
  await h.run('ideaGit.change.toggle', h.uri('a.txt'), changes, 0);
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);
  assert.equal(stub.state.statusMessages.at(-1), 'Changes excluded from the commit');
  // the editor shows what is left out
  assert.deepEqual(gutter(editor), [1, 1]);

  await h.run('ideaGit.change.toggle', h.uri('a.txt'), changes, 0);
  assert.deepEqual(state(h).partial, []);
  assert.equal(stub.state.statusMessages.at(-1), 'Changes included in the commit');
  assert.deepEqual(gutter(editor), [0, 0]);

  await h.run('ideaGit.change.toggle', h.uri('a.txt'), changes, 0);
  await commit(h, 'bottom only', ['a.txt']);
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', BOTTOM_ONLY);
  assert.equal(h.read('a.txt'), A_TWO);
}));

test('Gutter markers: excluding the only change of a file unchecks the file', () => withHarness(async h => {
  h.write('b.txt', 'b1\nb2\n');
  await h.refresh();
  await h.run('ideaGit.change.toggle', h.uri('b.txt'), [lines(2)], 0);
  assert.deepEqual(h.commit.last('check'), { type: 'check', files: [{ repo: h.root, path: 'b.txt' }], value: false });
  assert.deepEqual(state(h).partial, []);
}));

test('Gutter markers: deleted lines are a change of their own (ideaGit.change.toggle)', () => withHarness(async h => {
  // a2 deleted, a8 changed
  h.write('a.txt', 'a1 changed\na3\na4\na5\na6\na7\na8 bottom\n');
  await h.refresh();
  await h.run('ideaGit.change.toggle', h.uri('a.txt'), [{ originalStartLineNumber: 2, originalEndLineNumber: 2, modifiedStartLineNumber: 1, modifiedEndLineNumber: 0 }, lines(7)], 0);
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);
  await commit(h, 'bottom only', ['a.txt']);
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', BOTTOM_ONLY);
}));

test('Gutter markers: an unsaved file is to be saved before its changes are excluded', () => withHarness(async h => {
  h.write('a.txt', A_TWO);
  await h.refresh();
  const editor = await h.open('a.txt');
  editor.document.isDirty = true;
  await h.run('ideaGit.change.toggle', h.uri('a.txt'), [lines(1)], 0);
  assert.equal(ui.log.at(-1)!.title, 'Save the file to include or exclude its changes');
  assert.deepEqual(state(h).partial, []);
}));

test('Gutter markers: Revert Change of the view of a change puts the lines of HEAD back (ideaGit.change.revert)', () => withHarness(async h => {
  const head = h.git('show', 'HEAD:a.txt') + '\n';
  const l = head.split('\n');
  // line 1 modified, two lines added after line 3, line 6 deleted
  const edited = ['changed', l[1], l[2], 'new 1', 'new 2', l[3], l[4], ...l.slice(6)].join('\n');
  h.write('a.txt', edited);
  await h.refresh();
  await h.open('a.txt');
  const uri = h.uri('a.txt');
  const change = (o1: number, o2: number, m1: number, m2: number) => ({ originalStartLineNumber: o1, originalEndLineNumber: o2, modifiedStartLineNumber: m1, modifiedEndLineNumber: m2 });
  // from the bottom, so that the lines of the changes above stay where they are
  await h.run('ideaGit.change.revert', uri, [change(6, 6, 7, 0)], 0);
  await h.run('ideaGit.change.revert', uri, [change(3, 0, 4, 5)], 0);
  await h.run('ideaGit.change.revert', uri, [change(1, 1, 1, 1)], 0);
  assert.deepEqual(ui.messages(), []);
  assert.equal((await stub.workspace.openTextDocument(uri)).getText(), head);
}));
