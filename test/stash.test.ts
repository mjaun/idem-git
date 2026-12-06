// Stash Changes… / Unstash Changes… and the Stash tree.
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
  await h.run('idemGit.stash', h.root);

  assert.equal(ui.log[0].title, 'Stash');
  assert.deepEqual(items('Stash'), ['Keep index', 'Include untracked']);
  assert.deepEqual(stashes(h), ['stash@{0} On main: my work']);
  assert.equal(h.status(), '');
  assert.deepEqual(stub.state.statusMessages, ['Changes stashed']);
}));

test('Stash Changes… of untracked files only: the stash lists them, in the tree and in View', () => withHarness(async h => {
  h.write('new.txt', 'new\n');
  await h.refresh();

  ui.answer('untracked', ['Include untracked']);
  await h.run('idemGit.stash', h.root);

  assert.deepEqual(stashes(h), ['stash@{0} On main: untracked']);
  const [node] = await h.tree('idemGit.stash');
  const [file] = await h.tree('idemGit.stash', node);
  assert.deepEqual([file.change.path, file.change.status], ['new.txt', 'untracked']);

  const stashHash = h.rev('stash@{0}');
  await h.run('idemGit.stash.showFileDiff', file);
  assert.equal(JSON.parse(h.diffs()[0].right.query).rev, `${stashHash}^3`);

  ui.answer({ itemButton: ['stash@{0}: untracked', 0] });
  await h.run('idemGit.unstash', h.root);
  const shown = await h.compared();
  assert.deepEqual(shown.files, ['new.txt']);
}));

test('Stash Changes… of untracked files that are not included reports that nothing was stashed', () => withHarness(async h => {
  h.write('new.txt', 'new\n');
  await h.refresh();

  ui.answer('untracked', []);
  await h.run('idemGit.stash', h.root);

  assert.deepEqual(stashes(h), []);
  assert.deepEqual(stub.state.statusMessages, []);
  assert.deepEqual(ui.messages(), ['Nothing was stashed: the untracked files were not included']);
}));

test('Stash Changes… with an empty message uses the default stash name', () => withHarness(async h => {
  h.write('a.txt', EDITED);
  await h.refresh();
  ui.answer('', []);
  await h.run('idemGit.stash', h.root);
  assert.match(stashes(h)[0], /^stash@\{0\} WIP on main: [0-9a-f]+ change a$/);
}));

test('Stash Changes… with "Keep index" leaves the staged changes in place', () => withHarness(async h => {
  h.write('a.txt', EDITED);
  h.git('add', 'a.txt');
  h.write('b.txt', 'unstaged\n');
  await h.refresh();

  ui.answer('keep', ['Keep index']);
  await h.run('idemGit.stash', h.root);

  assert.equal(h.status(), 'M  a.txt');
  assert.equal(h.git('show', 'stash@{0}:b.txt'), 'unstaged');
}));

test('Stash Changes… with "Include untracked" also stashes new files', () => withHarness(async h => {
  h.write('new.txt', 'new\n');
  h.write('a.txt', EDITED);
  await h.refresh();

  ui.answer('without', []);
  await h.run('idemGit.stash', h.root);
  assert.equal(h.status(), '?? new.txt');

  h.write('a.txt', EDITED);
  await h.refresh();
  ui.answer('with', ['Include untracked']);
  await h.run('idemGit.stash', h.root);

  assert.equal(h.status(), '');
  assert.equal(h.git('show', 'stash@{0}^3:new.txt'), 'new');
}));

test('Stash Changes… can be cancelled at the message or at the options', () => withHarness(async h => {
  h.write('a.txt', EDITED);
  await h.refresh();

  await h.run('idemGit.stash', h.root);
  ui.answer('message', undefined);
  await h.run('idemGit.stash', h.root);

  assert.deepEqual(stashes(h), []);
  assert.equal(h.status(), ' M a.txt');
}));

test('Stash Changes… without local changes', () => withHarness(async h => {
  await h.run('idemGit.stash', h.root);
  assert.deepEqual(ui.messages(), ['There are no local changes to stash']);
}));

// ------------------------------------------------------------------ Unstash Changes…

test('Unstash Changes… → Apply Stash restores the changes and keeps the stash', () => withHarness(async h => {
  await stash(h, 'first');
  await stash(h, 'second', 'b.txt', 'second\n');

  ui.answer('stash@{1}: first', 'Apply Stash');
  await h.run('idemGit.unstash', h.root);

  assert.deepEqual(items('Unstash Changes'), ['stash@{0}: second', 'stash@{1}: first']);
  assert.deepEqual(items('Unstash stash@{1}'), ['Apply Stash', 'Pop Stash', 'Apply Stash and Reinstate Index', 'As New Branch…']);
  assert.equal(h.read('a.txt'), EDITED);
  assert.equal(h.status(), ' M a.txt');
  assert.equal(stashes(h).length, 2);
  assert.deepEqual(stub.state.statusMessages, ['Stash applied']);
}));

test('Unstash Changes… → Pop Stash restores the changes and drops the stash', () => withHarness(async h => {
  await stash(h);
  ui.answer('stash@{0}: wip', 'Pop Stash');
  await h.run('idemGit.unstash', h.root);

  assert.equal(h.read('a.txt'), EDITED);
  assert.deepEqual(stashes(h), []);
  assert.deepEqual(stub.state.statusMessages, ['Stash popped']);
}));

test('Unstash Changes… → Apply Stash and Reinstate Index restores what was staged', () => withHarness(async h => {
  h.write('a.txt', EDITED);
  h.git('add', 'a.txt');
  h.write('b.txt', 'unstaged\n');
  h.git('stash', 'push', '-q', '-m', 'staged and unstaged');
  await h.refresh();

  ui.answer(/staged and unstaged/, 'Apply Stash and Reinstate Index');
  await h.run('idemGit.unstash', h.root);
  assert.equal(h.status(), 'M  a.txt\n M b.txt');
}));

test('Unstash Changes… → As New Branch… creates a branch with the stashed changes', () => withHarness(async h => {
  await stash(h);
  ui.answer('stash@{0}: wip', 'As New Branch…', 'from-stash');
  await h.run('idemGit.unstash', h.root);

  assert.equal(h.branch(), 'from-stash');
  assert.equal(h.read('a.txt'), EDITED);
  assert.deepEqual(stashes(h), []);
}));

test('Unstash Changes… → View (eye button) lists the files of the stash in the Changes view', () => withHarness(async h => {
  await stash(h);
  ui.answer({ itemButton: ['stash@{0}: wip', 0] });
  await h.run('idemGit.unstash', h.root);

  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['Paths Affected by stash@{0}', ['a.txt']]);

  await h.run('idemGit.changes.showDiff', shown.node('a.txt'));
  const [d] = h.diffs();
  const stashHash = h.rev('stash@{0}');
  assert.deepEqual([JSON.parse(d.left.query).rev, JSON.parse(d.right.query).rev], [`${stashHash}^1`, stashHash]);
}));

test('Unstash Changes… → Drop (trash button) removes the stash after confirmation', () => withHarness(async h => {
  await stash(h, 'first');
  await stash(h, 'second');
  ui.answer({ itemButton: ['stash@{1}: first', 1] }, 'Drop');
  await h.run('idemGit.unstash', h.root);

  assert.equal(ui.last('message')!.detail, '"first"\n\nThe stashed changes are deleted. This cannot be undone.');
  assert.deepEqual(stashes(h), ['stash@{0} On main: second']);
}));

test('Unstash Changes… → Clear removes all stashes after confirmation', () => withHarness(async h => {
  await stash(h, 'first');
  await stash(h, 'second');

  ui.answer({ buttons: [0] });           // confirmation not given
  await h.run('idemGit.unstash', h.root);
  assert.equal(ui.last('message')!.title, 'Clear Stashes?');
  assert.equal(stashes(h).length, 2);

  ui.answer({ buttons: [0] }, 'Clear');
  await h.run('idemGit.unstash', h.root);
  assert.deepEqual(stashes(h), []);
}));

test('Unstash Changes… without stashes', () => withHarness(async h => {
  await h.run('idemGit.unstash', h.root);
  assert.deepEqual(ui.messages(), ['There are no stashes']);
}));

test('Unstash with conflicts opens the Conflicts dialog', () => withHarness(async h => {
  await stash(h);
  h.write('a.txt', 'a1 other\n' + A);
  h.git('commit', '-qam', 'other');
  await h.refresh();

  ui.answer('stash@{0}: wip', 'Apply Stash');
  await h.run('idemGit.unstash', h.root);

  // the dialog is the announcement: no notification offers it a second time
  assert.deepEqual(ui.messages(), []);
  assert.ok(stub.state.statusMessages.includes('Unstash: there are conflicts to resolve'));

  const page = h.panel('idemGit.conflicts');
  await page.send({ type: 'ready' });
  assert.deepEqual(page.last('state'), {
    type: 'state',
    description: 'Conflicts while unstashing stash@{0}: wip',
    yours: 'main',
    theirs: 'stash@{0}',
    files: [{ path: 'a.txt', yours: 'Modified', theirs: 'Modified' }],
  });

  await page.send({ type: 'accept', side: 'theirs', paths: ['a.txt'] });
  assert.equal(h.read('a.txt'), EDITED);
}));

// ------------------------------------------------------------------ Stash tree

test('Stash tree lists the stashes and their files', () => withHarness(async h => {
  await stash(h, 'first');
  await stash(h, 'second', 'src/c.ts', 'export const c = 2;\n');

  const nodes = await h.tree('idemGit.stash');
  const rows = nodes.map(n => treeItem('idemGit.stash', n));
  assert.deepEqual(
    rows.map(r => [r.label, r.description, r.contextValue]),
    [['second', 'stash@{0} on main', 'stash'], ['first', 'stash@{1} on main', 'stash']],
  );

  const [file] = await h.tree('idemGit.stash', nodes[0]);
  const row = treeItem('idemGit.stash', file);
  assert.deepEqual(
    [row.label, row.description, row.contextValue, row.command.command],
    ['c.ts', 'src', 'stashFile', 'idemGit.stash.showFileDiff'],
  );

  // the letter of what the stash did to the file, whatever the file is in the working tree
  assert.deepEqual(
    [row.resourceUri.scheme, row.resourceUri.path, row.resourceUri.query],
    ['idem-git-change', '/src/c.ts', 'modified'],
  );
}));

test('Stash tree → Refresh', () => withHarness(async h => {
  let fired = 0;
  stub.state.treeProviders.get('idemGit.stash').onDidChangeTreeData(() => fired++);

  h.write('a.txt', EDITED);
  h.git('stash', 'push', '-q', '-m', 'behind the back');
  await h.run('idemGit.stash.refresh');

  assert.ok(fired >= 1);
  assert.equal((await h.tree('idemGit.stash')).length, 1);
}));

test('Stash tree → Apply', () => withHarness(async h => {
  await stash(h);
  const [node] = await h.tree('idemGit.stash');
  await h.run('idemGit.stash.apply', node);
  assert.equal(h.read('a.txt'), EDITED);
  assert.equal(stashes(h).length, 1);
}));

test('Stash tree → Pop', () => withHarness(async h => {
  await stash(h, 'first');
  await stash(h, 'second', 'b.txt', 'second\n');

  const nodes = await h.tree('idemGit.stash');
  await h.run('idemGit.stash.pop', nodes[1]);

  assert.equal(h.read('a.txt'), EDITED);
  assert.deepEqual(stashes(h), ['stash@{0} On main: second']);
  assert.equal((await h.tree('idemGit.stash')).length, 1);
}));

test('Stash tree → Drop asks for confirmation', () => withHarness(async h => {
  await stash(h);
  const [node] = await h.tree('idemGit.stash');

  await h.run('idemGit.stash.drop', node);
  assert.equal(ui.last('message')!.title, 'Drop Stash stash@{0}?');
  assert.equal(stashes(h).length, 1);

  ui.answer('Drop');
  await h.run('idemGit.stash.drop', node);
  assert.deepEqual(stashes(h), []);
  assert.equal(h.read('a.txt'), COMMITTED);
}));

test('Stash tree → Clear', () => withHarness(async h => {
  await stash(h, 'first');
  await stash(h, 'second');

  ui.answer('Clear');
  await h.run('idemGit.stash.clear');

  assert.deepEqual(stashes(h), []);
  assert.deepEqual(await h.tree('idemGit.stash'), []);
}));

test('Stash tree → Show Diff of a stashed file', () => withHarness(async h => {
  await stash(h);
  const [node] = await h.tree('idemGit.stash');
  const [file] = await h.tree('idemGit.stash', node);

  await h.run('idemGit.stash.showFileDiff', file);
  const [d] = h.diffs();
  const hash = h.rev('stash@{0}');

  assert.equal(d.title, 'a.txt (stash@{0})');
  assert.deepEqual([JSON.parse(d.left.query).rev, JSON.parse(d.right.query).rev], [`${hash}^1`, hash]);
  assert.equal((await stub.workspace.openTextDocument(d.right)).getText(), EDITED);
}));

test('Stash the Checked Files… leaves files that are staged but not checked out of the stash, and staged as they were', () => withHarness(async h => {
  h.write('c.txt', 'c\n');
  h.git('add', 'c.txt');
  h.git('commit', '-q', '-m', 'c');
  h.git('rm', '-q', '--cached', 'c.txt');

  h.write('added.txt', 'new\n');
  h.git('add', 'added.txt');

  h.write('b.txt', 'b staged\n');
  h.git('add', 'b.txt');
  h.write('b.txt', 'b staged\nand more\n');

  h.write('a.txt', EDITED);
  await h.refresh();

  const before = h.status();
  ui.answer('only a');
  await h.commit.send({ type: 'action', id: 'stash', files: [{ repo: h.root, path: 'a.txt' }] });

  assert.equal(h.git('stash', 'show', '--name-only', '--include-untracked', 'stash@{0}'), 'a.txt');
  assert.equal(h.git('diff', '--name-only', 'stash@{0}^1', 'stash@{0}^2'), '', 'nothing of the index is in the stash');
  assert.equal(h.status(), before.split('\n').filter(l => !l.endsWith('a.txt')).join('\n'));
  assert.equal(h.git('show', ':b.txt'), 'b staged');
}));
