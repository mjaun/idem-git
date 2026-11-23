// Stash Changes… / Unstash Changes… and the Stash and Shelf trees.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { withHarness, ui, stub, Harness } from './harness';
import { A, buttons, items } from './commands.util';

const EDITED = 'a1 stashed\n' + A;
const COMMITTED = 'a1 changed\n' + A;

/** Stashes an edit of a.txt (and optionally more) behind the extension's back. */
async function stash(h: Harness, message = 'wip', file = 'a.txt', content = EDITED): Promise<void> {
  h.write(file, content);
  h.git('stash', 'push', '-q', '-m', message);
  await h.refresh();
}
const stashes = (h: Harness) => h.git('stash', 'list', '--format=%gd %gs').split('\n').filter(Boolean);
const treeItem = (id: string, node: unknown) => stub.state.treeProviders.get(id).getTreeItem(node);

// ------------------------------------------------------------------ Stash Changes…

test('Stash Changes… stashes the local changes with the message', () => withHarness(async h => {
  h.write('a.txt', EDITED);
  await h.refresh();
  ui.answer('my work', []);
  await h.run('ideaGit.stash', h.root);
  assert.equal(ui.log[0].title, 'Stash');
  assert.deepEqual(items('Stash'), ['Keep index', 'Include untracked']);
  assert.deepEqual(stashes(h), ['stash@{0} On main: my work']);
  assert.equal(h.status(), '');
  assert.deepEqual(stub.state.statusMessages, ['Changes stashed successfully']);
}));

test('Stash Changes… of untracked files only: the stash lists them, in the tree and in View', () => withHarness(async h => {
  h.write('new.txt', 'new\n');
  await h.refresh();
  ui.answer('untracked', ['Include untracked']);
  await h.run('ideaGit.stash', h.root);
  assert.deepEqual(stashes(h), ['stash@{0} On main: untracked']);
  const [node] = await h.tree('ideaGit.stash');
  const [file] = await h.tree('ideaGit.stash', node);
  assert.deepEqual([file.change.path, file.change.status], ['new.txt', 'untracked']);
  const stashHash = h.rev('stash@{0}');
  await h.run('ideaGit.stash.showFileDiff', file);
  assert.equal(JSON.parse(h.diffs()[0].right.query).rev, `${stashHash}^3`);
  ui.answer({ itemButton: ['stash@{0}: untracked', 0] });
  await h.run('ideaGit.unstash', h.root);
  const shown = await h.compared();
  assert.deepEqual(shown.files, ['new.txt']);
}));

test('Stash Changes… of untracked files that are not included reports that nothing was stashed', () => withHarness(async h => {
  h.write('new.txt', 'new\n');
  await h.refresh();
  ui.answer('untracked', []);
  await h.run('ideaGit.stash', h.root);
  assert.deepEqual(stashes(h), []);
  assert.deepEqual(stub.state.statusMessages, []);
  assert.deepEqual(ui.messages(), ['Nothing was stashed: the untracked files were not included.']);
}));

test('Stash Changes… with an empty message uses the default stash name', () => withHarness(async h => {
  h.write('a.txt', EDITED);
  await h.refresh();
  ui.answer('', []);
  await h.run('ideaGit.stash', h.root);
  assert.match(stashes(h)[0], /^stash@\{0\} WIP on main: [0-9a-f]+ change a$/);
}));

test('Stash Changes… with "Keep index" leaves the staged changes in place', () => withHarness(async h => {
  h.write('a.txt', EDITED); h.git('add', 'a.txt');
  h.write('b.txt', 'unstaged\n');
  await h.refresh();
  ui.answer('keep', ['Keep index']);
  await h.run('ideaGit.stash', h.root);
  assert.equal(h.status(), 'M  a.txt');
  assert.equal(h.git('show', 'stash@{0}:b.txt'), 'unstaged');
}));

test('Stash Changes… with "Include untracked" also stashes new files', () => withHarness(async h => {
  h.write('new.txt', 'new\n');
  h.write('a.txt', EDITED);
  await h.refresh();
  ui.answer('without', []);
  await h.run('ideaGit.stash', h.root);
  assert.equal(h.status(), '?? new.txt');
  h.write('a.txt', EDITED);
  await h.refresh();
  ui.answer('with', ['Include untracked']);
  await h.run('ideaGit.stash', h.root);
  assert.equal(h.status(), '');
  assert.equal(h.git('show', 'stash@{0}^3:new.txt'), 'new');
}));

test('Stash Changes… can be cancelled at the message or at the options', () => withHarness(async h => {
  h.write('a.txt', EDITED);
  await h.refresh();
  await h.run('ideaGit.stash', h.root);
  ui.answer('message', undefined);
  await h.run('ideaGit.stash', h.root);
  assert.deepEqual(stashes(h), []);
  assert.equal(h.status(), ' M a.txt');
}));

test('Stash Changes… without local changes', () => withHarness(async h => {
  await h.run('ideaGit.stash', h.root);
  assert.deepEqual(ui.messages(), ['There are no local changes to stash']);
}));

// ------------------------------------------------------------------ Unstash Changes…

test('Unstash Changes… → Apply Stash restores the changes and keeps the stash', () => withHarness(async h => {
  await stash(h, 'first'); await stash(h, 'second', 'b.txt', 'second\n');
  ui.answer('stash@{1}: first', 'Apply Stash');
  await h.run('ideaGit.unstash', h.root);
  assert.deepEqual(items('Unstash Changes'), ['stash@{0}: second', 'stash@{1}: first']);
  assert.deepEqual(items('Unstash stash@{1}'), ['Apply Stash', 'Pop Stash', 'Apply Stash and Reinstate Index', 'As New Branch…']);
  assert.equal(h.read('a.txt'), EDITED);
  assert.equal(h.status(), ' M a.txt');
  assert.equal(stashes(h).length, 2);
  assert.deepEqual(stub.state.statusMessages, ['Applied stash successfully']);
}));

test('Unstash Changes… → Pop Stash restores the changes and drops the stash', () => withHarness(async h => {
  await stash(h);
  ui.answer('stash@{0}: wip', 'Pop Stash');
  await h.run('ideaGit.unstash', h.root);
  assert.equal(h.read('a.txt'), EDITED);
  assert.deepEqual(stashes(h), []);
  assert.deepEqual(stub.state.statusMessages, ['Popped stash successfully']);
}));

test('Unstash Changes… → Apply Stash and Reinstate Index restores what was staged', () => withHarness(async h => {
  h.write('a.txt', EDITED); h.git('add', 'a.txt'); h.write('b.txt', 'unstaged\n');
  h.git('stash', 'push', '-q', '-m', 'staged and unstaged');
  await h.refresh();
  ui.answer(/staged and unstaged/, 'Apply Stash and Reinstate Index');
  await h.run('ideaGit.unstash', h.root);
  assert.equal(h.status(), 'M  a.txt\n M b.txt');
}));

test('Unstash Changes… → As New Branch… creates a branch with the stashed changes', () => withHarness(async h => {
  await stash(h);
  ui.answer('stash@{0}: wip', 'As New Branch…', 'from-stash');
  await h.run('ideaGit.unstash', h.root);
  assert.equal(h.branch(), 'from-stash');
  assert.equal(h.read('a.txt'), EDITED);
  assert.deepEqual(stashes(h), []);
}));

test('Unstash Changes… → View (eye button) lists the files of the stash in the Changes view', () => withHarness(async h => {
  await stash(h);
  ui.answer({ itemButton: ['stash@{0}: wip', 0] });
  await h.run('ideaGit.unstash', h.root);
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['Paths Affected by stash@{0}', ['a.txt']]);
  await h.run('ideaGit.changes.showDiff', shown.node('a.txt'));
  const [d] = h.diffs();
  const stashHash = h.rev('stash@{0}');
  assert.deepEqual([JSON.parse(d.left.query).rev, JSON.parse(d.right.query).rev], [`${stashHash}^1`, stashHash]);
}));

test('Unstash Changes… → Drop (trash button) removes the stash after confirmation', () => withHarness(async h => {
  await stash(h, 'first'); await stash(h, 'second');
  ui.answer({ itemButton: ['stash@{1}: first', 1] }, 'Drop');
  await h.run('ideaGit.unstash', h.root);
  assert.equal(ui.last('message')!.detail, '"first"\n\nThe stashed changes are deleted. This cannot be undone.');
  assert.deepEqual(stashes(h), ['stash@{0} On main: second']);
}));

test('Unstash Changes… → Clear removes all stashes after confirmation', () => withHarness(async h => {
  await stash(h, 'first'); await stash(h, 'second');
  ui.answer({ buttons: [0] });           // confirmation not given
  await h.run('ideaGit.unstash', h.root);
  assert.equal(ui.last('message')!.title, 'Clear Stashes?');
  assert.equal(stashes(h).length, 2);
  ui.answer({ buttons: [0] }, 'Clear');
  await h.run('ideaGit.unstash', h.root);
  assert.deepEqual(stashes(h), []);
}));

test('Unstash Changes… without stashes', () => withHarness(async h => {
  await h.run('ideaGit.unstash', h.root);
  assert.deepEqual(ui.messages(), ['There are no stashes.']);
}));

test('Unstash with conflicts opens the Conflicts dialog', () => withHarness(async h => {
  await stash(h);
  h.write('a.txt', 'a1 other\n' + A); h.git('commit', '-qam', 'other');
  await h.refresh();
  ui.answer('stash@{0}: wip', 'Apply Stash');
  await h.run('ideaGit.unstash', h.root);
  // the dialog is the announcement: no notification offers it a second time
  assert.deepEqual(ui.messages(), []);
  assert.ok(stub.state.statusMessages.includes('Unstash: there are conflicts to resolve'));
  const page = h.panel('ideaGit.conflicts');
  await page.send({ type: 'ready' });
  assert.deepEqual(page.last('state'), { type: 'state', description: 'The following files have conflicts:', yours: 'main', theirs: '', files: [{ path: 'a.txt', yours: 'Modified', theirs: 'Modified' }] });
  await page.send({ type: 'accept', side: 'theirs', paths: ['a.txt'] });
  assert.equal(h.read('a.txt'), EDITED);
}));

// ------------------------------------------------------------------ Stash tree

test('Stash tree lists the stashes and their files', () => withHarness(async h => {
  await stash(h, 'first'); await stash(h, 'second', 'src/c.ts', 'export const c = 2;\n');
  const nodes = await h.tree('ideaGit.stash');
  const rows = nodes.map(n => treeItem('ideaGit.stash', n));
  assert.deepEqual(rows.map(r => [r.label, r.description, r.contextValue]), [['second', 'stash@{0} on main', 'stash'], ['first', 'stash@{1} on main', 'stash']]);
  const [file] = await h.tree('ideaGit.stash', nodes[0]);
  const row = treeItem('ideaGit.stash', file);
  assert.deepEqual([row.label.fsPath, row.description, row.contextValue, row.command.command], [h.abs('src/c.ts'), 'src', 'stashFile', 'ideaGit.stash.showFileDiff']);
}));

test('Stash tree → Refresh', () => withHarness(async h => {
  let fired = 0;
  stub.state.treeProviders.get('ideaGit.stash').onDidChangeTreeData(() => fired++);
  h.write('a.txt', EDITED); h.git('stash', 'push', '-q', '-m', 'behind the back');
  await h.run('ideaGit.stash.refresh');
  assert.ok(fired >= 1);
  assert.equal((await h.tree('ideaGit.stash')).length, 1);
}));

test('Stash tree → Apply', () => withHarness(async h => {
  await stash(h);
  const [node] = await h.tree('ideaGit.stash');
  await h.run('ideaGit.stash.apply', node);
  assert.equal(h.read('a.txt'), EDITED);
  assert.equal(stashes(h).length, 1);
}));

test('Stash tree → Pop', () => withHarness(async h => {
  await stash(h, 'first'); await stash(h, 'second', 'b.txt', 'second\n');
  const nodes = await h.tree('ideaGit.stash');
  await h.run('ideaGit.stash.pop', nodes[1]);
  assert.equal(h.read('a.txt'), EDITED);
  assert.deepEqual(stashes(h), ['stash@{0} On main: second']);
  assert.equal((await h.tree('ideaGit.stash')).length, 1);
}));

test('Stash tree → Drop asks for confirmation', () => withHarness(async h => {
  await stash(h);
  const [node] = await h.tree('ideaGit.stash');
  await h.run('ideaGit.stash.drop', node);
  assert.equal(ui.last('message')!.title, 'Drop Stash stash@{0}?');
  assert.equal(stashes(h).length, 1);
  ui.answer('Drop');
  await h.run('ideaGit.stash.drop', node);
  assert.deepEqual(stashes(h), []);
  assert.equal(h.read('a.txt'), COMMITTED);
}));

test('Stash tree → Clear', () => withHarness(async h => {
  await stash(h, 'first'); await stash(h, 'second');
  ui.answer('Clear');
  await h.run('ideaGit.stash.clear');
  assert.deepEqual(stashes(h), []);
  assert.deepEqual(await h.tree('ideaGit.stash'), []);
}));

test('Stash tree → Show Diff of a stashed file', () => withHarness(async h => {
  await stash(h);
  const [node] = await h.tree('ideaGit.stash');
  const [file] = await h.tree('ideaGit.stash', node);
  await h.run('ideaGit.stash.showFileDiff', file);
  const [d] = h.diffs();
  const hash = h.rev('stash@{0}');
  assert.equal(d.title, 'a.txt (stash@{0})');
  assert.deepEqual([JSON.parse(d.left.query).rev, JSON.parse(d.right.query).rev], [`${hash}^1`, hash]);
  assert.equal((await stub.workspace.openTextDocument(d.right)).getText(), EDITED);
}));

// ------------------------------------------------------------------ Shelf

/** Shelves an edit of a.txt and a new, added file through "Shelve Silently". */
async function shelve(h: Harness, content = EDITED): Promise<any> {
  h.write('a.txt', content);
  h.write('added.txt', 'added\n'); h.git('add', 'added.txt');
  await h.refresh();
  await h.run('ideaGit.shelveSilently');
  return (await h.tree('ideaGit.shelf'))[0];
}

test('Shelve Silently moves the changes to the shelf', () => withHarness(async h => {
  h.write('untracked.txt', 'stays\n');
  const node = await shelve(h);
  assert.equal(h.status(), '?? untracked.txt');
  assert.equal(h.exists('added.txt'), false);
  const row = treeItem('ideaGit.shelf', node);
  assert.deepEqual([row.label, row.contextValue], [node.entry.name, 'shelf']);
  assert.match(row.description, /^2 files /);
  const files = await h.tree('ideaGit.shelf', node);
  assert.deepEqual(files.map(f => [f.change.status, f.change.path]), [['modified', 'a.txt'], ['added', 'added.txt']]);
  assert.equal(treeItem('ideaGit.shelf', files[0]).contextValue, 'shelfFile');
  assert.deepEqual(stub.state.statusMessages, ['Changes shelved successfully']);
}));

test('Shelf → a file opens a diff of the base against the shelved version', () => withHarness(async h => {
  const before = h.read('a.txt');
  h.git('mv', 'b.txt', 'moved.txt'); h.write('moved.txt', 'moved\n' + h.read('moved.txt'));
  const node = await shelve(h);
  const index = h.git('ls-files', '-s');
  const files = await h.tree('ideaGit.shelf', node);
  const file = (p: string) => files.find((f: any) => f.change.path === p);
  const text = async (uri: any) => (await stub.workspace.openTextDocument(uri)).getText();

  await h.run('ideaGit.stash.showFileDiff', file('a.txt'));
  let d = h.diffs().at(-1)!;
  assert.equal(d.title, `a.txt (Shelved: ${node.entry.name})`);
  assert.deepEqual([await text(d.left), await text(d.right)], [before, EDITED]);

  await h.run('ideaGit.stash.showFileDiff', file('added.txt'));
  d = h.diffs().at(-1)!;
  assert.deepEqual([await text(d.left), await text(d.right)], ['', 'added\n']);

  assert.equal(file('moved.txt').change.oldPath, 'b.txt');
  await h.run('ideaGit.stash.showFileDiff', file('moved.txt'));
  d = h.diffs().at(-1)!;
  assert.equal(d.left.path, '/b.txt');
  assert.deepEqual([await text(d.left), await text(d.right)], ['b1\n', 'moved\nb1\n']);
  // neither the index nor the working tree is touched, and no temporary index is left behind
  assert.equal(h.git('ls-files', '-s'), index);
  assert.equal(h.status(), '');
  assert.deepEqual(h.git('ls-files', '-o', '--exclude-standard'), '');
}));

test('Shelf → Unshelve restores the changes and keeps the shelf', () => withHarness(async h => {
  const node = await shelve(h);
  await h.run('ideaGit.shelf.unshelve', node);
  assert.equal(h.read('a.txt'), EDITED);
  assert.equal(h.read('added.txt'), 'added\n');
  assert.equal(h.status(), ' M a.txt\n A added.txt');
  assert.equal((await h.tree('ideaGit.shelf')).length, 1);
  assert.equal(stub.state.statusMessages.at(-1), 'Changes unshelved successfully');
}));

test('Shelf → Unshelve and Remove', () => withHarness(async h => {
  const node = await shelve(h);
  await h.run('ideaGit.shelf.unshelveAndRemove', node);
  assert.equal(h.read('a.txt'), EDITED);
  assert.deepEqual(await h.tree('ideaGit.shelf'), []);
}));

test('Shelf → Unshelve Silently takes the newest shelf', () => withHarness(async h => {
  await shelve(h, 'a1 older\n' + A);
  await shelve(h, 'a1 newer\n' + A);
  await h.run('ideaGit.shelf.unshelveSilently');
  assert.equal(h.read('a.txt'), 'a1 newer\n' + A);
  assert.equal((await h.tree('ideaGit.shelf')).length, 1);
}));

test('Shelf → Unshelve Silently with an empty shelf', () => withHarness(async h => {
  await h.run('ideaGit.shelf.unshelveSilently');
  assert.deepEqual(ui.messages(), ['There are no shelved changes.']);
}));

test('Shelf → Rename…', () => withHarness(async h => {
  const node = await shelve(h);
  ui.answer('before lunch');
  await h.run('ideaGit.shelf.rename', node);
  assert.equal(ui.last('input')!.value, 'Changes');
  const [renamed] = await h.tree('ideaGit.shelf');
  assert.equal(treeItem('ideaGit.shelf', renamed).label, 'before lunch');
}));

test('Shelf → Delete asks for confirmation', () => withHarness(async h => {
  const node = await shelve(h);
  await h.run('ideaGit.shelf.delete', node);
  assert.equal(ui.last('message')!.detail, 'Delete shelved changes "Changes"?');
  assert.equal((await h.tree('ideaGit.shelf')).length, 1);
  ui.answer('Delete');
  await h.run('ideaGit.shelf.delete', node);
  assert.deepEqual(await h.tree('ideaGit.shelf'), []);
  assert.equal(h.status(), '');
}));

test('Shelf → a file whose base is no longer in the repository shows its patch', () => withHarness(async h => {
  const node = await shelve(h);
  const file = h.abs(`.git/idea-git/shelf/${node.entry.id}.patch`);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^index [0-9a-f]+\.\./gm, 'index ' + '1'.repeat(40) + '..'));
  const files = await h.tree('ideaGit.shelf', node);
  await h.run('ideaGit.stash.showFileDiff', files[0]);
  assert.deepEqual(h.diffs(), []);
  const doc = stub.window.activeTextEditor!.document;
  assert.equal(doc.languageId, 'diff');
  assert.match(doc.getText(), /^diff --git a\/a\.txt b\/a\.txt\n[^]*\n-a1 changed\n\+a1 stashed\n/);
  assert.doesNotMatch(doc.getText(), /added\.txt/);
}));

test('Unshelve with conflicts opens the Conflicts dialog', () => withHarness(async h => {
  const node = await shelve(h);
  h.write('a.txt', 'a1 other\n' + A); h.git('commit', '-qam', 'other');
  await h.refresh();
  await h.run('ideaGit.shelf.unshelve', node);
  assert.deepEqual(ui.messages(), []);
  assert.ok(stub.state.statusMessages.includes('Unshelve: there are conflicts to resolve'));
  assert.equal(h.panel('ideaGit.conflicts').panel.title, 'Conflicts');
  assert.equal((await h.tree('ideaGit.shelf')).length, 1);
}));
