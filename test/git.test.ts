import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Repository } from '../src/git/repository';
import { Graph, graphColor, javaHashCode } from '../webview/log/graph';

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tester',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 'Tester',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
  });
}

async function makeRepo(): Promise<Repository> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idem-git-test-'));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.name', 'Tester');
  sh(dir, 'config', 'user.email', 't@example.com');

  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'one\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'initial');

  const repo = await Repository.open(dir);
  assert.ok(repo);
  await repo.refresh();

  return repo;
}

test('status, partial commit, amend', async () => {
  const repo = await makeRepo();
  assert.equal(repo.head.branch, 'main');
  assert.equal(repo.changes.length, 0);

  fs.writeFileSync(repo.abs('a.txt'), 'two\n');
  fs.writeFileSync(repo.abs('b.txt'), 'two\n');
  fs.writeFileSync(repo.abs('new file.txt'), 'x\n');
  await repo.refresh();
  assert.deepEqual(repo.changes.map(c => [c.path, c.status]).sort(), [
    ['a.txt', 'modified'], ['b.txt', 'modified'], ['new file.txt', 'untracked'],
  ]);

  // commit only a.txt and the new file, even though b.txt is staged
  sh(repo.root, 'add', 'b.txt');
  await repo.commit({ message: 'second\n\nbody', changes: repo.changes.filter(c => c.path !== 'b.txt') });
  await repo.refresh();
  assert.deepEqual(repo.changes.map(c => c.path), ['b.txt']);

  const log = await repo.log({}, 0, 10);
  assert.deepEqual(log.map(c => c.subject), ['second', 'initial']);
  const d = await repo.commitDetails(log[0].hash);
  assert.equal(d.body, 'second\n\nbody');
  assert.deepEqual(d.changes.map(c => [c.path, c.status]).sort(), [['a.txt', 'modified'], ['new file.txt', 'added']]);

  // amend message only
  await repo.commit({ message: 'second amended', changes: [], amend: true });
  await repo.refresh();
  assert.equal((await repo.log({}, 0, 1))[0].subject, 'second amended');
  assert.deepEqual(repo.changes.map(c => c.path), ['b.txt']);
});

test('rollback, rename, delete', async () => {
  const repo = await makeRepo();
  fs.writeFileSync(repo.abs('a.txt'), 'changed\n');
  sh(repo.root, 'mv', 'b.txt', 'c.txt');
  fs.writeFileSync(repo.abs('added.txt'), 'x');
  sh(repo.root, 'add', 'added.txt');
  await repo.refresh();

  const byPath = new Map(repo.changes.map(c => [c.path, c]));
  assert.equal(byPath.get('c.txt')?.status, 'renamed');
  assert.equal(byPath.get('c.txt')?.oldPath, 'b.txt');
  assert.equal(byPath.get('added.txt')?.status, 'added');

  await repo.rollback(repo.changes);
  await repo.refresh();
  assert.deepEqual(repo.changes.map(c => [c.path, c.status]), [['added.txt', 'untracked']]);
  assert.equal(fs.readFileSync(repo.abs('a.txt'), 'utf8'), 'one\n');
  assert.ok(fs.existsSync(repo.abs('b.txt')));

  fs.rmSync(repo.abs('a.txt'));
  await repo.refresh();
  assert.equal(repo.changes.find(c => c.path === 'a.txt')?.status, 'deleted');

  await repo.commit({ message: 'delete a', changes: repo.changes.filter(c => c.path === 'a.txt') });
  assert.equal((await repo.log({}, 0, 1))[0].subject, 'delete a');
});

test('branches, merge conflict, refs', async () => {
  const repo = await makeRepo();

  await repo.createBranch('feature/x', undefined, { checkout: true });
  fs.writeFileSync(repo.abs('a.txt'), 'feature\n');
  await repo.refresh();
  await repo.commit({ message: 'feature change', changes: repo.changes });

  await repo.checkout('main');
  fs.writeFileSync(repo.abs('a.txt'), 'main\n');
  await repo.refresh();
  await repo.commit({ message: 'main change', changes: repo.changes });

  await assert.rejects(repo.merge('feature/x'));
  await repo.refresh();
  assert.equal(repo.head.operation, 'merge');
  assert.deepEqual(repo.changes.map(c => [c.path, c.status]), [['a.txt', 'conflict']]);
  assert.equal((await repo.show(':2', 'a.txt')).toString(), 'main\n');
  assert.equal((await repo.show(':3', 'a.txt')).toString(), 'feature\n');

  await repo.acceptConflict(['a.txt'], 'theirs');
  await repo.refresh();
  await repo.commit({ message: 'merged', changes: repo.changes });
  await repo.refresh();

  assert.equal(repo.head.operation, 'none');
  assert.deepEqual(repo.localBranches.map(b => b.name).sort(), ['feature/x', 'main']);
  assert.equal(repo.currentBranch?.name, 'main');

  const log = await repo.log({}, 0, 10);
  assert.equal(log[0].parents.length, 2);
  assert.deepEqual(await repo.recentBranches(), ['feature/x']);

  const g = new Graph(log, new Map([[log[0].hash, [{ name: 'main', type: 'local' as const }]]]));
  const rows = log.map((_, i) => g.row(i));
  assert.equal(rows[0].nodePos, 0);
  // the two branch commits sit side by side with one in column 1
  assert.ok(rows.some(r => r.nodePos === 1));
  assert.equal(rows[0].nodeColorId, javaHashCode('main'));
});

test('rebase with todo: reword, squash, drop', async () => {
  const repo = await makeRepo();

  for (const n of ['c1', 'c2', 'c3', 'c4']) {
    fs.writeFileSync(repo.abs(n + '.txt'), n);
    await repo.refresh();
    await repo.commit({ message: n, changes: repo.changes });
  }

  const base = (await repo.log({}, 0, 10)).at(-1)!.hash;
  const commits = await repo.commitsSince(base);
  assert.deepEqual(commits.map(c => c.subject), ['c1', 'c2', 'c3', 'c4']);

  await repo.rebaseWithTodo(base, [
    { action: 'reword', hash: commits[0].hash, message: "c1 reworded 'quoted'" },
    { action: 'pick', hash: commits[1].hash },
    { action: 'squash', hash: commits[2].hash, message: 'c2+c3' },
    { action: 'drop', hash: commits[3].hash },
  ]);

  const after = await repo.log({}, 0, 10);
  assert.deepEqual(after.map(c => c.subject), ['c2+c3', "c1 reworded 'quoted'", 'initial']);
  assert.ok(!fs.existsSync(repo.abs('c4.txt')));
});

test('stash, blame, graph colors', async () => {
  const repo = await makeRepo();
  fs.writeFileSync(repo.abs('a.txt'), 'one\ntwo\n');
  await repo.refresh();
  await repo.stash('my stash');

  const list = await repo.stashList();
  assert.equal(list.length, 1);
  assert.equal(list[0].message, 'my stash');
  assert.deepEqual((await repo.stashChanges(list[0].ref)).map(c => c.path), ['a.txt']);

  await repo.unstash(list[0].ref, { pop: true });
  const blame = await repo.blame('a.txt', { contents: 'one\ntwo\n' });
  assert.equal(blame.length, 2);
  assert.equal(blame[0].author, 'Tester');
  assert.match(blame[1].hash, /^0+$/);

  assert.match(graphColor(5, false)!, /^rgb\(/);
  assert.equal(graphColor(0, true), undefined);
});

test('long edges are cut with arrows', () => {
  // main line of 40 commits; a side commit at row 1 whose parent is row 39
  const commits = [];
  for (let i = 0; i < 40; i++) {
    commits.push({ hash: 'm' + i, parents: i < 39 ? ['m' + (i + 1)] : [] });
  }
  commits.splice(1, 0, { hash: 'side', parents: ['m39'] });

  const g = new Graph(commits, new Map([
    ['m0', [{ name: 'main', type: 'local' as const }]],
    ['side', [{ name: 'side', type: 'local' as const }]],
  ]));
  assert.equal(g.row(1).nodePos, 1);
  const r2 = g.row(2);
  assert.ok(r2.edges.some(e => e.terminal && e.dir === 'down' && e.targetRow === 40));
  assert.equal(g.row(20).edges.filter(e => e.terminal).length, 0);
  assert.equal(g.row(20).width, 1);
  assert.ok(g.row(39).edges.some(e => e.terminal && e.dir === 'up' && e.targetRow === 1));
});

test('partial commit: only the selected hunks', async () => {
  const repo = await makeRepo();
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(repo.abs('big.txt'), lines.join('\n') + '\n');
  sh(repo.root, 'add', '.');
  sh(repo.root, 'commit', '-q', '-m', 'big');
  await repo.refresh();

  const edited = lines.slice();
  edited[1] = 'line 2 changed';            // hunk 1: modification
  edited.splice(10, 2);                    // hunk 2: deletion of lines 11-12
  edited.splice(20, 0, 'inserted a', 'inserted b'); // hunk 3: insertion
  fs.writeFileSync(repo.abs('big.txt'), edited.join('\n') + '\n');
  fs.writeFileSync(repo.abs('a.txt'), 'two\n');
  fs.writeFileSync(repo.abs('fresh.txt'), 'new\n');
  await repo.refresh();

  const hunks = await repo.hunks('big.txt');
  assert.deepEqual(hunks.map(h => [h.oldStart, h.oldLines, h.newStart, h.newLines]), [[2, 1, 2, 1], [11, 2, 10, 0], [22, 0, 21, 2]]);

  // leave out the deletion; commit the other two hunks, a new file, and nothing of a.txt
  const changes = repo.changes.filter(c => c.path !== 'a.txt');
  await repo.commit({ message: 'partial', changes, excludedHunks: new Map([['big.txt', [hunks[1].key]]]) });
  await repo.refresh();

  const committed = sh(repo.root, 'show', 'HEAD:big.txt').split('\n');
  assert.equal(committed[1], 'line 2 changed');
  assert.ok(committed.includes('line 11') && committed.includes('line 12'));
  assert.ok(committed.includes('inserted a') && committed.includes('inserted b'));
  assert.equal(sh(repo.root, 'show', 'HEAD:fresh.txt'), 'new\n');

  // working tree untouched; the remaining change is exactly the deletion, nothing is left staged
  assert.equal(fs.readFileSync(repo.abs('big.txt'), 'utf8'), edited.join('\n') + '\n');
  assert.deepEqual(repo.changes.map(c => [c.path, c.status]).sort(), [['a.txt', 'modified'], ['big.txt', 'modified']]);
  assert.equal(sh(repo.root, 'diff', '--cached', '--name-only'), '');

  const rest = await repo.hunks('big.txt');
  assert.deepEqual(rest.map(h => h.key), [hunks[1].key]);
  assert.equal(fs.readdirSync(repo.gitDir).filter(f => f.startsWith('idem-git-index')).length, 0);
});

test('partial commit: single lines of a hunk', async () => {
  const repo = await makeRepo();
  const write = (rows: string[]) => fs.writeFileSync(repo.abs('big.txt'), rows.join('\n') + '\n');
  const base = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  write(base);
  sh(repo.root, 'add', '.');
  sh(repo.root, 'commit', '-q', '-m', 'big');
  await repo.refresh();

  const edited = base.slice();
  edited.splice(1, 3, 'two', 'three');             // 3 old lines → 2 new ones
  edited.splice(5, 1, 'seven', 'seven b', 'seven c'); // 1 old line → 3 new ones
  edited.push('end a', 'end b', 'end c');          // insertion
  write(edited);
  await repo.refresh();

  const hunks = await repo.hunks('big.txt');
  assert.deepEqual(hunks.map(h => [h.oldLines, h.newLines, h.splittable]), [[3, 2, true], [1, 3, true], [0, 3, true]]);
  const [a, b, c] = hunks.map(h => h.key);

  // leave out: "three" (with the old lines 3 and 4), "seven" (with the old line 7), "end b"
  await repo.commit({ message: 'lines', changes: repo.changes, excludedHunks: new Map([['big.txt', [`${a}#1`, `${b}#0`, `${c}#1`]]]) });
  assert.deepEqual(sh(repo.root, 'show', 'HEAD:big.txt').trimEnd().split('\n'), [
    'line 1', 'two', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7', 'seven b', 'seven c',
    'line 8', 'line 9', 'line 10', 'line 11', 'line 12', 'end a', 'end c',
  ]);

  assert.equal(fs.readFileSync(repo.abs('big.txt'), 'utf8'), edited.join('\n') + '\n');
  assert.equal(sh(repo.root, 'diff', '--cached', '--name-only'), '');

  // a file without a newline at its end: the hunk touching the end stays whole
  fs.writeFileSync(repo.abs('big.txt'), edited.join('\n') + '\nlast a\nlast b');
  await repo.refresh();
  const tail = (await repo.hunks('big.txt')).pop()!;
  assert.equal(tail.splittable, false);
});

test('hunks: an insertion or deletion that can sit at several places sits where the diff editor shows it', async () => {
  const repo = await makeRepo();
  const write = (rows: string[]) => fs.writeFileSync(repo.abs('s.js'), rows.join('\n') + '\n');
  const base = ['const T = {', "  a: 'x',", '};', '', 'serve(() => {', '  run();', '});', '', 'last();'];
  write(base);
  sh(repo.root, 'add', '.');
  sh(repo.root, 'commit', '-q', '-m', 's');
  await repo.refresh();

  // typed after "};": an empty line, two lines. Git reports "blabla, tetsste, (empty)" one line further down
  const edited = [...base.slice(0, 3), '', 'blabla', 'tetsste', ...base.slice(3)];
  write(edited);
  await repo.refresh();

  let hunks = await repo.hunks('s.js');
  assert.deepEqual(hunks.map(h => [h.oldStart, h.oldLines, h.newStart, h.newLines]), [[3, 0, 4, 3]]);

  // without the middle line
  await repo.commit({ message: 'two of three', changes: repo.changes, excludedHunks: new Map([['s.js', [`${hunks[0].key}#1`]]]) });
  assert.deepEqual(sh(repo.root, 'show', 'HEAD:s.js').trimEnd().split('\n'), [...base.slice(0, 3), '', 'tetsste', ...base.slice(3)]);
  await repo.refresh();

  // the whole moved block
  await repo.commit({ message: 'rest', changes: repo.changes, excludedHunks: new Map([['other.txt', ['x']]]) });
  assert.equal(sh(repo.root, 'show', 'HEAD:s.js'), edited.join('\n') + '\n');

  // a deletion moves the same way; committing something else of the file leaves it out
  const deleted = [...edited.slice(0, 6), ...edited.slice(10), 'more();'];  // drops "", "serve(() => {", "  run();", "});"
  write(deleted);
  await repo.refresh();
  hunks = await repo.hunks('s.js');
  assert.deepEqual(hunks.map(h => [h.oldStart, h.oldLines, h.newStart, h.newLines]), [[7, 4, 6, 0], [12, 0, 9, 1]]);

  await repo.commit({ message: 'more', changes: repo.changes, excludedHunks: new Map([['s.js', [hunks[0].key]]]) });
  assert.equal(sh(repo.root, 'show', 'HEAD:s.js'), [...edited, 'more();'].join('\n') + '\n');

  await repo.refresh();
  hunks = await repo.hunks('s.js');
  await repo.commit({ message: 'deletion', changes: repo.changes, excludedHunks: new Map([['s.js', ['none#0']]]) });
  assert.equal(sh(repo.root, 'show', 'HEAD:s.js'), deleted.join('\n') + '\n');
});

test('hunks of unsaved content: the blocks the file would have were the content saved; the repository gets nothing of it', async () => {
  const repo = await makeRepo();
  const base = ['const T = {', "  a: 'x',", '};', '', 'serve(() => {', '  run();', '});', '', 'last();'];
  fs.writeFileSync(repo.abs('s.js'), base.join('\n') + '\n');
  sh(repo.root, 'add', '.');
  sh(repo.root, 'commit', '-q', '-m', 's');
  sh(repo.root, 'config', 'core.autocrlf', 'true');
  await repo.refresh();

  const objects = () => sh(repo.root, 'count-objects', '-v');
  const before = objects();
  const edited = [...base.slice(0, 3), '', 'blabla', 'tetsste', ...base.slice(3, 8), 'very last();'];

  // typed, with the line endings of a Windows checkout: only the typed lines are changes
  for (const eol of ['\n', '\r\n']) {
    const content = Buffer.from(edited.join(eol) + eol);
    assert.deepEqual(await repo.hunks('s.js', Buffer.from(base.join(eol) + eol)), []);
    const typed = await repo.hunks('s.js', content);
    assert.deepEqual(typed.map(h => [h.oldStart, h.oldLines, h.newStart, h.newLines]), [[3, 0, 4, 3], [9, 1, 12, 1]]);
    assert.deepEqual(await repo.hunks('s.js'), [], 'the file on disk is unchanged');

    // the same blocks, with the same keys, once it is saved
    fs.writeFileSync(repo.abs('s.js'), content);
    assert.deepEqual(await repo.hunks('s.js'), typed);
    fs.writeFileSync(repo.abs('s.js'), base.join('\n') + '\n');
  }

  assert.equal(objects(), before);
});

test('commit during a merge: unselected staged files and excluded hunks stay out of the merge commit', async () => {
  const repo = await makeRepo();
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(repo.abs('big.txt'), lines.join('\n') + '\n');
  sh(repo.root, 'add', '.');
  sh(repo.root, 'commit', '-q', '-m', 'big');

  // `other` changes line 2 of big.txt and adds o.txt; main changes b.txt, so that the merge is a real one
  sh(repo.root, 'checkout', '-q', '-b', 'other');
  const theirs = lines.slice();
  theirs[1] = 'line 2 theirs';
  fs.writeFileSync(repo.abs('big.txt'), theirs.join('\n') + '\n');
  fs.writeFileSync(repo.abs('o.txt'), 'other\n');
  sh(repo.root, 'add', '.');
  sh(repo.root, 'commit', '-q', '-m', 'other');

  sh(repo.root, 'checkout', '-q', 'main');
  fs.writeFileSync(repo.abs('b.txt'), 'two\n');
  sh(repo.root, 'commit', '-q', '-am', 'main');
  sh(repo.root, 'merge', '--no-commit', 'other');

  // an own edit on top of the merge result
  const edited = theirs.slice();
  edited[24] = 'line 25 mine';
  fs.writeFileSync(repo.abs('big.txt'), edited.join('\n') + '\n');

  await repo.refresh();
  assert.equal(repo.head.operation, 'merge');
  const hunks = await repo.hunks('big.txt');
  assert.equal(hunks.length, 2);

  // big.txt without the own edit; o.txt is not selected
  await repo.commit({
    message: 'merge other',
    changes: repo.changes.filter(c => c.path === 'big.txt'),
    excludedHunks: new Map([['big.txt', [hunks[1].key]]]),
  });
  await repo.refresh();

  assert.equal(repo.head.operation, 'none');
  assert.equal(sh(repo.root, 'rev-parse', 'HEAD^2').trim(), sh(repo.root, 'rev-parse', 'other').trim());
  assert.equal(sh(repo.root, 'show', 'HEAD:big.txt'), theirs.join('\n') + '\n');
  assert.throws(() => sh(repo.root, 'cat-file', '-e', 'HEAD:o.txt'));

  // what was left out is still there: o.txt staged as it was, the own edit in the working tree
  assert.equal(sh(repo.root, 'status', '--porcelain'), ' M big.txt\nA  o.txt\n');
  assert.equal(fs.readFileSync(repo.abs('big.txt'), 'utf8'), edited.join('\n') + '\n');
  assert.equal(fs.readdirSync(repo.gitDir).filter(f => f.startsWith('idem-git-index')).length, 0);
});

test('cancelling a transfer stops the helper process git started for it', { skip: process.platform === 'win32' }, async () => {
  const net = await import('node:net');
  const repo = await makeRepo();

  // a server that takes the connection and never answers
  const sockets: import('node:net').Socket[] = [];
  const server = net.createServer(s => { sockets.push(s); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;
  sh(repo.root, 'remote', 'add', 'slow', `http://127.0.0.1:${port}/r.git`);

  const helpers = () => {
    try {
      return execFileSync('pgrep', ['-f', `127.0.0.1:${port}/r.git`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };

  const abort = new AbortController();
  const fetching = repo.run(['fetch', 'slow'], { signal: abort.signal }).then(() => 'done', () => 'stopped');
  for (let i = 0; i < 100 && helpers().length < 2; i++) {
    await new Promise(r => setTimeout(r, 50));
  }

  assert.ok(helpers().length >= 2, 'git and its remote helper are running');
  abort.abort();
  assert.equal(await fetching, 'stopped');

  for (let i = 0; i < 40 && helpers().length; i++) {
    await new Promise(r => setTimeout(r, 50));
  }
  assert.deepEqual(helpers(), []);

  for (const s of sockets) {
    s.destroy();
  }
  server.close();
});
