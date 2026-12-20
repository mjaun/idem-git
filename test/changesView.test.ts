// The Changes view: the file lists of comparisons (Compare with Local of a commit, a branch or a tag, Compare
// Versions) and of the files that commits changed, with a selector for the one that is shown.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withHarness, stub, ui, Harness, packageJson } from './harness';

const VIEW = 'idemGit.changes';
const context = (key: string) => stub.control.executed('setContext').filter(a => a[0] === key).map(a => a[1]).pop();
const hashOf = (h: Harness, subject: string) => h.git('log', '--all', '--format=%H', '--fixed-strings', `--grep=${subject}`).split('\n')[0];
const focused = () => stub.control.executed(`${VIEW}.focus`).length;

/** Compares the commit with the subject with the working tree, as the Log's context menu does. */
async function compareWithLocal(h: Harness, subject: string): Promise<string> {
  const hash = hashOf(h, subject);
  await h.log.send({ type: 'action', id: 'compareWithLocal', repo: h.root, commits: [{ hash, parents: [], subject }] });
  return hash;
}

test('Changes view › appears with the comparison and goes away when it is closed', () => withHarness(async h => {
  assert.equal(context('idemGit.changes.active'), undefined);

  const hash = await compareWithLocal(h, 'initial');
  assert.equal(context('idemGit.changes.active'), true);
  assert.equal(focused(), 1);

  const m = (await h.changesView()).last('state');
  assert.equal(m.active, m.comparisons[0].id);
  assert.deepEqual(m.comparisons.map((c: any) => [c.title, c.kind, c.repo, c.count]), [[`${hash.slice(0, 8)} ↔ Local`, 'compare', undefined, 2]]);
  assert.deepEqual(m.changes.map((c: any) => `${c.status} ${c.path}`).sort(), ['added src/c.ts', 'modified a.txt']);

  await (await h.compared()).close();
  assert.equal(context('idemGit.changes.active'), false);
  assert.deepEqual((await h.compared()).all, []);
}));

test('Changes view › is a webview view of the Changes activity, with no commands of its own', () => {
  const c = packageJson().contributes;
  assert.deepEqual(c.viewsContainers.activitybar.map((v: any) => v.id), ['idemGitCommit', 'idemGitChanges']);
  assert.deepEqual(c.views.idemGitChanges, [{
    id: VIEW, name: 'Changes', contextualTitle: 'Changes', when: 'idemGit.changes.active', type: 'webview',
  }]);
  assert.deepEqual(c.commands.filter((x: any) => x.command.startsWith('idemGit.changes.')), []);
});

test('Changes view › keeps every comparison, newest first; the same one shown again is the same entry', () => withHarness(async h => {
  const initial = await compareWithLocal(h, 'initial');
  const first = (await h.compared()).id;
  const added = await compareWithLocal(h, 'add c');

  let shown = await h.compared();
  assert.deepEqual(shown.all, [`${added.slice(0, 8)} ↔ Local`, `${initial.slice(0, 8)} ↔ Local`]);
  assert.deepEqual([shown.title, shown.files], [`${added.slice(0, 8)} ↔ Local`, ['a.txt']]);

  // the first one again: no third entry; it is the one that is listed, and first in the selector
  await compareWithLocal(h, 'initial');
  shown = await h.compared();
  assert.deepEqual(shown.all, [`${initial.slice(0, 8)} ↔ Local`, `${added.slice(0, 8)} ↔ Local`]);
  assert.deepEqual([shown.id, shown.files], [first, ['a.txt', 'src/c.ts']]);
  assert.equal(focused(), 3);

  // closing it lists the other one, and the view stays
  await shown.close();
  shown = await h.compared();
  assert.deepEqual([shown.all, shown.title], [[`${added.slice(0, 8)} ↔ Local`], `${added.slice(0, 8)} ↔ Local`]);
  assert.equal(context('idemGit.changes.active'), true);
}));

test('Changes view › the selector chooses the comparison that is listed, and Close All empties the view', () => withHarness(async h => {
  await compareWithLocal(h, 'initial');
  const first = (await h.compared()).id;
  await compareWithLocal(h, 'add c');
  const page = await h.changesView();

  // what the page is told afterwards names the chosen one
  await page.send({ type: 'select', id: first });
  h.write('b.txt', 'edited\n');
  await h.refresh();
  const shown = await h.compared();
  assert.deepEqual([shown.id, shown.files], [first, ['a.txt', 'b.txt', 'src/c.ts']]);
  assert.equal(focused(), 2); // choosing does not bring the view up again

  await page.send({ type: 'close' });
  assert.deepEqual((await h.compared()).all, []);
  assert.equal(context('idemGit.changes.active'), false);
}));

test('Changes view › only the listed comparison follows the local changes; another one catches up when it is chosen', () => withHarness(async h => {
  await compareWithLocal(h, 'initial');
  const first = (await h.compared()).id;
  await compareWithLocal(h, 'add c');
  const page = await h.changesView();
  const counts = () => page.last('state').comparisons.map((c: any) => c.count);
  assert.deepEqual(counts(), [1, 2]);

  // a file changes: the listed comparison has it, the other one is not read (its number of files is not known)
  h.write('b.txt', 'edited\n');
  await h.refresh();
  assert.deepEqual((await h.compared()).files, ['a.txt', 'b.txt']);
  assert.deepEqual(counts(), [2, undefined]);

  await page.send({ type: 'select', id: first });
  assert.deepEqual((await h.compared()).files, ['a.txt', 'b.txt', 'src/c.ts']);
  assert.deepEqual(counts(), [2, 3]);
}));

test('Changes view › keeps ten comparisons: one more closes the one that was shown longest ago', () => withHarness(async h => {
  for (let i = 0; i < 11; i++) {
    h.write(`n${i}.txt`, 'x\n');
    h.git('add', '.');
    h.git('commit', '-q', '-m', `extra ${i};`);
  }
  await h.refresh();

  const hashes: string[] = [];
  for (let i = 0; i < 10; i++) {
    hashes.push(await compareWithLocal(h, `extra ${i};`));
  }
  assert.equal((await h.compared()).all.length, 10);

  // the first one is shown again: the second is the oldest then
  await compareWithLocal(h, 'extra 0;');
  await compareWithLocal(h, 'initial');
  const shown = await h.compared();
  assert.equal(shown.all.length, 10);
  assert.equal(shown.all.includes(`${hashes[0].slice(0, 8)} ↔ Local`), true);
  assert.equal(shown.all.includes(`${hashes[1].slice(0, 8)} ↔ Local`), false);
}));

test('Changes view › a page that is loaded anew gets the comparisons again', () => withHarness(async h => {
  await compareWithLocal(h, 'initial');
  const page = await h.changesView();
  const before = page.last('state');

  page.clear();
  await page.send({ type: 'ready' });
  assert.deepEqual(page.last('state'), before);
}));

test('Changes view › View as List and Group by Directory are remembered', () => withHarness(async h => {
  await compareWithLocal(h, 'initial');
  const page = await h.changesView();
  assert.equal((await h.compared()).grouped, true);

  await page.send({ type: 'setGrouped', value: false });
  assert.equal((await h.compared()).grouped, false);
  assert.equal(h.context.workspaceState.get('idemGit.changes.groupByDirectory'), false);

  await page.send({ type: 'setGrouped', value: true });
  assert.equal((await h.compared()).grouped, true);
}));

test('Changes view › a file has its status and opens its diff when clicked', () => withHarness(async h => {
  h.git('mv', 'b.txt', 'renamed.txt');
  h.git('rm', '-q', 'src/c.ts');
  const hash = await compareWithLocal(h, 'add c');

  const shown = await h.compared();
  assert.deepEqual(shown.files, ['a.txt', 'renamed.txt', 'src/c.ts']);
  assert.deepEqual(
    shown.files.map(f => [shown.node(f).change.status, shown.node(f).change.oldPath]),
    [['modified', undefined], ['renamed', 'b.txt'], ['deleted', undefined]],
  );

  // a click: a preview that leaves the focus in the list
  await shown.diff('renamed.txt');
  const [d] = h.diffs();
  assert.equal(d.title, `renamed.txt (${hash.slice(0, 8)} ↔ Local)`);
  assert.deepEqual(JSON.parse(d.left.query), { repo: h.root, rev: hash, path: 'b.txt' });
  assert.equal(d.right.fsPath, h.abs('renamed.txt'));
  assert.deepEqual(stub.control.executed('vscode.diff')[0][3], { preview: true, preserveFocus: true });

  // a double click opens it for good
  await shown.diff('a.txt', false);
  assert.deepEqual(stub.control.executed('vscode.diff')[1][3], { preview: false, preserveFocus: false });
}));

test('Changes view › a comparison with the working tree follows the local changes', () => withHarness(async h => {
  await compareWithLocal(h, 'add c');
  assert.deepEqual((await h.compared()).files, ['a.txt']);

  h.write('b.txt', 'edited\n');
  await h.refresh();
  assert.deepEqual((await h.compared()).files, ['a.txt', 'b.txt']);

  // nothing differs any more: the comparison stays, with no files
  h.git('checkout', '-q', 'v1', '--', '.');
  await h.refresh();
  const shown = await h.compared();
  assert.match(shown.title!, /^[0-9a-f]{8} ↔ Local$/);
  assert.deepEqual(shown.files, []);
}));

test('Changes view › Jump to Source opens the file of the working tree', () => withHarness(async h => {
  h.git('rm', '-q', 'src/c.ts');
  await compareWithLocal(h, 'add c');
  const shown = await h.compared();
  await shown.jumpToSource('a.txt');
  assert.equal(stub.window.activeTextEditor!.document.uri.fsPath, h.abs('a.txt'));
}));

test('Changes view › Jump to Source is for files that exist in the working tree', () => withHarness(async h => {
  // "feature work" added f.txt, which main does not have
  await h.log.send({ type: 'action', id: 'showFilesDiff', repo: h.root, a: 'main', b: 'feature' });
  let shown = await h.compared();
  assert.deepEqual([shown.files, shown.missing], [['a.txt', 'f.txt'], ['f.txt']]);

  h.write('f.txt', 'now here\n');
  await h.refresh();
  shown = await h.compared();
  assert.deepEqual(shown.missing, []);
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
  await shown.restore('b.txt');
  assert.equal(
    ui.last('message')!.detail,
    `b.txt will be overwritten with the content from ${h.rev('v1').slice(0, 8)}; uncommitted changes will be lost.`,
  );
  assert.equal(h.read('b.txt'), 'edited\n');

  ui.answer('Restore');
  await shown.restore('b.txt');
  assert.equal(h.read('b.txt'), 'b1\n');
  assert.deepEqual(stub.state.statusMessages.slice(-1), [`Restored 1 file from ${h.rev('v1').slice(0, 8)}`]);

  shown = await h.compared();
  assert.deepEqual(shown.files, ['moved.txt', 'new.txt', 'src/c.ts']); // the view followed

  // several selected: the missing file comes back, the renamed one returns to its old path, the new one goes
  ui.answer('Restore');
  await shown.restore(...shown.files);

  assert.equal(ui.last('message')!.detail, `2 files do not exist in ${h.rev('v1').slice(0, 8)} and will be moved to the trash.`);
  assert.equal(h.read('src/c.ts'), 'export const c = 1;\n');
  assert.equal(h.read('a.txt'), h.git('show', 'v1:a.txt') + '\n');
  assert.deepEqual([h.exists('moved.txt'), h.exists('new.txt')], [false, false]);
  assert.equal(h.git('diff', '--stat', 'v1'), '');
}));

test('Changes view › Restore from Commit is not for a comparison of two revisions', () => withHarness(async h => {
  h.git('checkout', '-q', 'feature');
  await h.refresh();

  const commits = ['initial', 'change a'].map(subject => ({
    hash: hashOf(h, subject),
    parents: [],
    subject,
    commitDate: subject === 'initial' ? 1 : 2,
  }));
  await h.log.send({ type: 'action', id: 'compareVersions', repo: h.root, commits });

  // the page is told, and leaves the menu entry and the button out
  const state = (await h.changesView()).last('state');
  assert.deepEqual(state.comparisons.map((c: any) => [c.kind, c.revisions]), [['compare', true]]);

  const shown = await h.compared();
  const before = h.read('a.txt');
  await shown.restore('a.txt');
  assert.deepEqual(ui.messages(), []);
  assert.equal(h.read('a.txt'), before);

  // a comparison with the working tree is restored from
  await compareWithLocal(h, 'add c');
  assert.equal((await h.changesView()).last('state').comparisons[0].revisions, false);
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
  assert.equal(focused(), 1);

  const shown = await h.compared();
  assert.equal(shown.title, `Commit ${hash.slice(0, 8)}`);
  assert.equal((await h.changesView()).last('state').comparisons[0].kind, 'commits');
  assert.deepEqual(shown.files, ['src/c.ts']);

  await shown.diff('src/c.ts');
  const [d] = h.diffs();
  assert.equal(d.title, `c.ts (added ↔ ${hash.slice(0, 8)})`);
  assert.deepEqual(JSON.parse(d.right.query), { repo: h.root, rev: hash, path: 'src/c.ts' });

  // the list is that of the commit: local changes do not alter it
  h.write('b.txt', 'edited\n');
  await h.refresh();
  await shown.refresh();
  assert.deepEqual((await h.compared()).files, ['src/c.ts']);
}));

test('Changes view › Show in Changes View of several commits compares each file with the parent of its commit', () => withHarness(async h => {
  const [change, add] = await showInChanges(h, 'change a', 'add c');

  const shown = await h.compared();
  assert.equal(shown.title, '2 Commits');
  assert.deepEqual(shown.files, ['a.txt', 'src/c.ts']);

  await shown.diff('a.txt');
  const [d] = h.diffs();
  assert.deepEqual([JSON.parse(d.left.query).rev, JSON.parse(d.right.query).rev], [h.rev(`${change}^`), change]);

  // Restore from Commit takes each file from its own commit
  h.write('a.txt', 'local\n');
  h.git('rm', '-q', 'src/c.ts');
  ui.answer('Restore');
  await shown.restore(...shown.files);

  assert.equal(h.read('a.txt'), h.git('show', `${change}:a.txt`) + '\n');
  assert.equal(h.read('src/c.ts'), h.git('show', `${add}:src/c.ts`) + '\n');
  assert.deepEqual(stub.state.statusMessages.slice(-1), ['Restored 2 files from 2 commits']);

  // Restore from Commit Before takes each file from before its own commit: the added one did not exist
  ui.answer('Restore');
  await shown.restoreBefore(...shown.files);

  assert.equal(ui.last('message')!.detail, [
    'a.txt will be overwritten with the content from the commits before; uncommitted changes will be lost.',
    'src/c.ts does not exist in the commits before and will be moved to the trash.',
  ].join('\n'));
  assert.equal(h.read('a.txt'), h.git('show', `${change}^:a.txt`) + '\n');
  assert.equal(h.exists('src/c.ts'), false);

  ui.answer('Restore');
  await shown.restoreBefore('a.txt');
  assert.deepEqual(stub.state.statusMessages.slice(-1), [`Restored 1 file from ${h.rev(`${change}^`).slice(0, 8)}`]);
}));

test('Changes view › Restore from Commit Before is for the files of commits, not for a comparison', () => withHarness(async h => {
  h.write('b.txt', 'edited\n');
  await compareWithLocal(h, 'add c');
  const shown = await h.compared();

  await shown.restoreBefore('b.txt');
  assert.deepEqual(ui.messages(), []);
  assert.equal(h.read('b.txt'), 'edited\n');
}));
