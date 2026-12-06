// The Changes view: the file list of a comparison (Compare with Local of a commit, a branch or a tag, Compare Versions).
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withHarness, stub, ui, Harness } from './harness';
import { buildTree, ChangesNode } from '../src/views/changesView';

const VIEW = 'idemGit.changes';
const context = (key: string) => stub.control.executed('setContext').filter(a => a[0] === key).map(a => a[1]).pop();
const item = (node: unknown) => stub.state.treeProviders.get(VIEW).getTreeItem(node);

/** Compares the commit with the subject with the working tree, as the Log's context menu does. */
async function compareWithLocal(h: Harness, subject: string): Promise<string> {
  const hash = h.git('log', '--all', '--format=%H', '--fixed-strings', `--grep=${subject}`).split('\n')[0];
  await h.log.send({ type: 'action', id: 'compareWithLocal', repo: h.root, commits: [{ hash, parents: [], subject }] });
  return hash;
}

/** The tree as indented labels. */
function outline(nodes: ChangesNode[], indent = ''): string[] {
  return nodes.flatMap(n => n.kind === 'dir'
    ? [`${indent}${n.label}/ (${n.files})`, ...outline(n.children, indent + '  ')]
    : [`${indent}${n.change.path.split('/').pop()}`]);
}

test('Changes view › the files are grouped by directory, single-child directories are merged', () => {
  const paths = [
    'z.txt',
    'src/main/java/app/A.java',
    'src/main/java/app/util/B.java',
    'src/main/resources/x.xml',
    'docs/guide/intro.md',
    'a.txt',
  ];
  assert.deepEqual(outline(buildTree(paths.map(path => ({ path, status: 'modified' })))), [
    'docs/guide/ (1)',
    '  intro.md',
    'src/main/ (3)',
    '  java/app/ (2)',
    '    util/ (1)',
    '      B.java',
    '    A.java',
    '  resources/ (1)',
    '    x.xml',
    'a.txt',
    'z.txt',
  ]);
});

test('Changes view › appears with the comparison and goes away with Close', () => withHarness(async h => {
  assert.equal(context('idemGit.changes.active'), undefined);

  const hash = await compareWithLocal(h, 'initial');
  assert.equal(context('idemGit.changes.active'), true);
  assert.equal(stub.control.executed(`${VIEW}.focus`).length, 1);

  // the comparison is a line above the files: VS Code capitalises the words of a title, hashes and branch names too
  assert.equal(stub.state.treeViews.get(VIEW).title, 'Changes');
  assert.equal(stub.state.treeViews.get(VIEW).message, `${hash.slice(0, 8)} ↔ Local`);

  const top = await h.tree(VIEW);
  assert.deepEqual(outline(top), ['src/ (1)', '  c.ts', 'a.txt']);
  const dir = item(top[0]);
  assert.deepEqual([dir.label, dir.description, dir.collapsibleState], ['src', '1 file', stub.TreeItemCollapsibleState.Expanded]);

  await h.run('idemGit.changes.close');
  assert.equal(context('idemGit.changes.active'), false);
  assert.deepEqual(await h.tree(VIEW), []);
  assert.equal(stub.state.treeViews.get(VIEW).title, 'Changes');
  assert.equal(stub.state.treeViews.get(VIEW).message, undefined);
}));

test('Changes view › a file shows its status and opens its diff when clicked', () => withHarness(async h => {
  h.git('mv', 'b.txt', 'renamed.txt');
  h.git('rm', '-q', 'src/c.ts');
  const hash = await compareWithLocal(h, 'add c');

  const shown = await h.compared();
  assert.deepEqual(shown.files, ['a.txt', 'renamed.txt', 'src/c.ts']);

  const decoration = (rel: string) => {
    const d = stub.state.decorationProviders[0].provideFileDecoration(item(shown.node(rel)).resourceUri) as any;
    return [d.badge, d.color.id];
  };

  assert.deepEqual(decoration('a.txt'), ['M', 'idemGit.modifiedFileForeground']);
  assert.deepEqual(decoration('renamed.txt'), ['R', 'idemGit.renamedFileForeground']);
  assert.deepEqual(decoration('src/c.ts'), ['D', 'gitDecoration.deletedResourceForeground']);

  const renamed = item(shown.node('renamed.txt'));
  assert.deepEqual([renamed.label, renamed.description, renamed.contextValue], ['renamed.txt', '← b.txt', 'change']);

  // clicking runs the item's command
  await h.run(renamed.command.command, ...renamed.command.arguments);
  const [d] = h.diffs();
  assert.equal(d.title, `renamed.txt (${hash.slice(0, 8)} ↔ Local)`);
  assert.deepEqual(JSON.parse(d.left.query), { repo: h.root, rev: hash, path: 'b.txt' });
  assert.equal(d.right.fsPath, h.abs('renamed.txt'));
}));

test('Changes view › View as List shows the files without directories, Group by Directory brings them back', () => withHarness(async h => {
  await compareWithLocal(h, 'initial');
  assert.equal(context('idemGit.changes.grouped'), true);

  await h.run('idemGit.changes.viewAsList');
  assert.equal(context('idemGit.changes.grouped'), false);
  const flat = await h.tree(VIEW);
  assert.deepEqual(flat.map(n => [item(n).label, item(n).description]), [['a.txt', undefined], ['c.ts', 'src']]);

  await h.run('idemGit.changes.groupByDirectory');
  assert.deepEqual(outline(await h.tree(VIEW)), ['src/ (1)', '  c.ts', 'a.txt']);
}));

test('Changes view › a comparison with the working tree follows the local changes', () => withHarness(async h => {
  await compareWithLocal(h, 'add c');
  assert.deepEqual((await h.compared()).files, ['a.txt']);

  h.write('b.txt', 'edited\n');
  await h.refresh();
  assert.deepEqual((await h.compared()).files, ['a.txt', 'b.txt']);

  // nothing differs any more: the view says so
  h.git('checkout', '-q', 'v1', '--', '.');
  await h.refresh();
  assert.deepEqual((await h.compared()).files, []);
  assert.match(stub.state.treeViews.get(VIEW).message, /^[0-9a-f]{8} ↔ Local: there are no differences$/);
}));

test('Changes view › Jump to Source opens the file of the working tree', () => withHarness(async h => {
  h.git('rm', '-q', 'src/c.ts');
  await compareWithLocal(h, 'add c');
  const shown = await h.compared();
  await h.run('idemGit.changes.jumpToSource', shown.node('a.txt'));
  assert.equal(stub.window.activeTextEditor!.document.uri.fsPath, h.abs('a.txt'));
}));

test('Changes view › Restore from Commit makes the local files what they are in the compared revision', () => withHarness(async h => {
  h.write('b.txt', 'edited\n');
  h.git('mv', 'a.txt', 'moved.txt');
  h.write('new.txt', 'new\n');
  h.git('add', 'new.txt');
  h.git('rm', '-q', 'src/c.ts');

  await compareWithLocal(h, 'add c');
  let shown = await h.compared();
  assert.deepEqual(
    shown.files.map(f => `${shown.node(f).change.status} ${f}`),
    ['modified b.txt', 'renamed moved.txt', 'added new.txt', 'deleted src/c.ts'],
  );

  // one file: the modified one gets the content of the revision, once that is confirmed
  await h.run('idemGit.changes.getFromRevision', shown.node('b.txt'));
  assert.equal(
    ui.last('message')!.detail,
    `b.txt will be overwritten with the content from ${h.rev('v1').slice(0, 8)}; uncommitted changes will be lost.`,
  );
  assert.equal(h.read('b.txt'), 'edited\n');

  ui.answer('Restore');
  await h.run('idemGit.changes.getFromRevision', shown.node('b.txt'));
  assert.equal(h.read('b.txt'), 'b1\n');
  assert.deepEqual(stub.state.statusMessages.slice(-1), [`Restored 1 file from ${h.rev('v1').slice(0, 8)}`]);

  shown = await h.compared();
  assert.deepEqual(shown.files, ['moved.txt', 'new.txt', 'src/c.ts']); // the view followed

  // several selected: the missing file comes back, the renamed one returns to its old path, the new one goes
  ui.answer('Restore');
  await h.run('idemGit.changes.getFromRevision', shown.node('new.txt'), shown.files.map(shown.node));

  assert.equal(ui.last('message')!.detail, `2 files do not exist in ${h.rev('v1').slice(0, 8)} and will be moved to the trash.`);
  assert.equal(h.read('src/c.ts'), 'export const c = 1;\n');
  assert.equal(h.read('a.txt'), h.git('show', 'v1:a.txt') + '\n');
  assert.deepEqual([h.exists('moved.txt'), h.exists('new.txt')], [false, false]);
  assert.equal(h.git('diff', '--stat', 'v1'), '');
}));

test('Changes view › Restore from Commit on a directory takes all its files', () => withHarness(async h => {
  h.write('src/c.ts', 'changed\n');
  h.write('src/d.ts', 'd\n');
  h.git('add', 'src/d.ts');

  await compareWithLocal(h, 'change a');
  const [src] = await h.tree(VIEW);
  assert.equal(src.kind, 'dir');

  ui.answer('Restore');
  await h.run('idemGit.changes.getFromRevision', src);

  assert.equal(h.read('src/c.ts'), 'export const c = 1;\n');
  assert.equal(h.exists('src/d.ts'), false);
}));

test('Changes view › Restore from Commit between two revisions takes the newer version', () => withHarness(async h => {
  h.git('checkout', '-q', 'feature');
  await h.refresh();

  const hashOf = (s: string) => h.git('log', '--all', '--format=%H', '--fixed-strings', `--grep=${s}`).split('\n')[0];
  const commits = ['initial', 'change a'].map(subject => ({
    hash: hashOf(subject),
    parents: [],
    subject,
    commitDate: subject === 'initial' ? 1 : 2,
  }));
  await h.log.send({ type: 'action', id: 'compareVersions', repo: h.root, commits });

  const shown = await h.compared();
  ui.answer('Restore');
  await h.run('idemGit.changes.getFromRevision', shown.node('a.txt'));

  assert.equal(h.read('a.txt'), h.git('show', 'main:a.txt') + '\n');
}));

/** Shows the changes of the commits with the subjects as the button of the Log's changes pane does: newest commit first. */
async function showInChanges(h: Harness, ...subjects: string[]): Promise<string[]> {
  const commits = subjects.map(subject => {
    const [hash, ...parents] = h.git('log', '--all', '--format=%H %P', '--fixed-strings', `--grep=${subject}`)
      .split('\n')[0].split(' ').filter(Boolean);
    return { hash, parents, subject, repo: h.root };
  });

  const files: unknown[] = [], seen = new Set<string>();
  for (const commit of commits) {
    for (const line of h.git('diff-tree', '--no-commit-id', '--root', '--name-status', '-r', commit.hash).split('\n')) {
      const [st, path] = line.split('\t');
      if (seen.has(path)) {
        continue;
      }

      seen.add(path);
      files.push({ change: { path, status: st === 'A' ? 'added' : st === 'D' ? 'deleted' : 'modified' }, commit });
    }
  }

  await h.log.send({ type: 'action', id: 'showInChanges', repo: h.root, commits, files });
  return commits.map(c => c.hash);
}

test('Changes view › Show in Changes View lists the files of a commit with the diff of that commit', () => withHarness(async h => {
  const [hash] = await showInChanges(h, 'add c');
  assert.equal(context('idemGit.changes.active'), true);

  const shown = await h.compared();
  assert.equal(shown.title, `Commit ${hash.slice(0, 8)}`);
  assert.deepEqual(shown.files, ['src/c.ts']);

  const file = item(shown.node('src/c.ts'));
  await h.run(file.command.command, ...file.command.arguments);
  const [d] = h.diffs();
  assert.equal(d.title, `c.ts (added ↔ ${hash.slice(0, 8)})`);
  assert.deepEqual(JSON.parse(d.right.query), { repo: h.root, rev: hash, path: 'src/c.ts' });

  // the list is that of the commit: local changes do not alter it
  h.write('b.txt', 'edited\n');
  await h.refresh();
  await h.run('idemGit.changes.refresh');
  assert.deepEqual((await h.compared()).files, ['src/c.ts']);
}));

test('Changes view › Show in Changes View of several commits compares each file with the parent of its commit', () => withHarness(async h => {
  const [change, add] = await showInChanges(h, 'change a', 'add c');

  const shown = await h.compared();
  assert.equal(shown.title, '2 Commits');
  assert.deepEqual(shown.files, ['a.txt', 'src/c.ts']);

  await h.run('idemGit.changes.showDiff', shown.node('a.txt'));
  const [d] = h.diffs();
  assert.deepEqual([JSON.parse(d.left.query).rev, JSON.parse(d.right.query).rev], [h.rev(`${change}^`), change]);

  // Restore from Commit takes each file from its own commit
  h.write('a.txt', 'local\n');
  h.git('rm', '-q', 'src/c.ts');
  ui.answer('Restore');
  await h.run('idemGit.changes.getFromRevision', shown.node('a.txt'), shown.files.map(shown.node));

  assert.equal(h.read('a.txt'), h.git('show', `${change}:a.txt`) + '\n');
  assert.equal(h.read('src/c.ts'), h.git('show', `${add}:src/c.ts`) + '\n');
  assert.deepEqual(stub.state.statusMessages.slice(-1), ['Restored 2 files from 2 commits']);
}));
