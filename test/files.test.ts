// File-level commands (editor/explorer menus, palette) and partial commits (include/exclude changed blocks).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withHarness, ui, stub, Harness, Fixture, settle } from './harness';

const A = 'a1 changed\na2\na3\na4\na5\na6\na7\na8\n';
/** a.txt with two separate changed blocks: line 1 and line 8. */
const A_TWO = 'a1 top\na2\na3\na4\na5\na6\na7\na8 bottom\n';
const TOP_ONLY = 'a1 top\na2\na3\na4\na5\na6\na7\na8\n';
const BOTTOM_ONLY = 'a1 changed\na2\na3\na4\na5\na6\na7\na8 bottom\n';

const ref = (h: Harness, p: string) => ({ repo: h.root, path: p });
const state = (h: Harness) => h.commit.last('state').state;
const commit = (h: Harness, message: string, paths: string[]) =>
  h.commit.send({
    type: 'commit',
    message,
    files: paths.map(p => ref(h, p)),
    amend: false, push: false, signOff: false, noVerify: false, author: '',
  });

async function edit(h: Harness, files: Record<string, string>): Promise<void> {
  for (const [p, text] of Object.entries(files)) {
    h.write(p, text);
  }
  await h.refresh();
}

/** The hover shown over a line of a file: its text and the arguments of its Include/Exclude link. */
function hover(h: Harness, rel: string, line: number): { text: string; args: [string, string] } | undefined {
  const doc = stub.workspace.textDocuments.find(d => d.uri.fsPath === h.abs(rel))!;
  const found = stub.state.hoverProviders.map(p => p.provideHover(doc, new stub.Position(line, 0)) as any).find(Boolean);
  if (!found) {
    return undefined;
  }
  const text: string = found.contents.value;
  return { text, args: JSON.parse(decodeURIComponent(/command:idemGit\.toggleHunk\?(\S+)/.exec(text)![1])) };
}

/** Opens a modified file and waits until the editor shows its changed blocks (they are read shortly after opening). */
async function openChanged(h: Harness, rel: string, line: number, changedLine = line): Promise<stub.StubEditor> {
  const editor = await h.openDiff(rel, line);
  for (let i = 0; i < 100 && !hover(h, rel, changedLine); i++) {
    await settle(20);
  }
  assert.ok(hover(h, rel, changedLine), `no changed block shown at line ${changedLine + 1} of ${rel}`);
  return editor;
}

/** Number of [included, excluded] checkboxes in the gutter of an editor. */
const gutter = (e: stub.StubEditor) => [...e.decorations.values()].map(r => r.length);

// ------------------------------------------------------------------ rollback, add, commit

test('Discard Changes (idemGit.rollback) on a file reverts that file', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  ui.answer('Discard');
  await h.run('idemGit.rollback', h.uri('a.txt'));

  assert.equal(h.read('a.txt'), A);
  assert.equal(h.status(), ' M b.txt');
  assert.match(ui.last('message')!.detail!, /^The changes of a\.txt will be discarded/);
}));

test('Discard Changes (idemGit.rollback) on the active editor reverts its file', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  await h.open('b.txt');
  ui.answer('Discard');
  await h.run('idemGit.rollback');
  assert.equal(h.status(), ' M a.txt');
}));

test('Palette › Discard Changes of File… is about the file of the editor, Discard All Changes… about all of them whatever the editor shows', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'src/c.ts': 'z\n' });
  await h.open('b.txt');
  ui.answer('Discard');
  await h.run('idemGit.discardFileChanges');

  assert.match(ui.last('message')!.detail!, /^The changes of b\.txt will be discarded/);
  assert.equal(h.status(), ' M a.txt\n M src/c.ts');

  // b.txt has no changes any more: all the others
  ui.answer('Discard');
  await h.run('idemGit.discardAllChanges');
  assert.match(ui.last('message')!.detail!, /^The changes of 2 files will be discarded[^]*\n\na\.txt\nsrc\/c\.ts$/);
  assert.equal(h.status(), '');
}));

test('Palette › Add File to .gitignore and Add File to .git/info/exclude ignore the file of the editor', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n', 'other.txt': 'o\n' });

  await h.open('new.txt');
  await h.run('idemGit.addFileToGitignore');
  assert.equal(h.read('.gitignore'), '/new.txt\n');

  await h.open('other.txt');
  await h.run('idemGit.addFileToExclude');
  assert.match(h.read('.git/info/exclude'), /^\/other\.txt$/m);
  assert.deepEqual(h.changes(), ['untracked .gitignore']);
}));

test('Discard Changes (idemGit.rollback) on a folder reverts the changes below it', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'src/c.ts': 'changed\n', 'src/new.ts': 'new\n' });
  ui.answer('Discard');
  await h.run('idemGit.rollback', h.uri('src'));
  assert.equal(h.status(), ' M a.txt\n?? src/new.ts');
}));

test('Discard Changes (idemGit.rollback) from the palette reverts all changes of the repository', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'new.txt': 'n\n' });
  ui.answer('Discard');
  await h.run('idemGit.rollback');

  assert.match(ui.last('message')!.detail!, /^The changes of 2 files will be discarded/);
  assert.equal(h.status(), '?? new.txt');
  assert.deepEqual(h.changes(), ['untracked new.txt']);
}));

/** A second repository `lib` nested in the working copy, with a committed file.txt. */
const withLib: Fixture = {
  setup: ({ git, root, write }) => {
    const dir = path.join(root, 'lib');
    fs.mkdirSync(dir);
    git('-C', dir, 'init', '-q', '-b', 'dev');
    write('lib/file.txt', 'one\n');
    git('-C', dir, 'add', '.');
    git('-C', dir, 'commit', '-q', '-m', 'first');
  },
};

const prompts = () => ui.messages().filter(t => t === 'Discard Changes').length;

test('Discard Changes… of files of several repositories asks once', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'lib/file.txt': 'two\n' });
  ui.answer('Discard');
  await h.commit.send({ type: 'action', id: 'rollback', files: [ref(h, 'a.txt'), { repo: h.abs('lib'), path: 'file.txt' }] });

  assert.equal(prompts(), 1);
  assert.match(ui.last('message')!.detail!, /^The changes of 2 files in 2 repositories will be discarded/);
  assert.deepEqual([h.read('a.txt'), h.read('lib/file.txt'), h.read('b.txt')], [A, 'one\n', 'y\n']);
  assert.deepEqual(stub.state.statusMessages, ['Discarded the changes of 2 files']);
}, withLib));

test('Discard Changes… of files of several repositories reverts nothing when cancelled', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'lib/file.txt': 'two\n' });
  await h.commit.send({ type: 'action', id: 'rollback', files: [ref(h, 'a.txt'), { repo: h.abs('lib'), path: 'file.txt' }] });
  assert.equal(prompts(), 1);
  assert.deepEqual([h.read('a.txt'), h.read('lib/file.txt')], ['x\n', 'two\n']);
}, withLib));

test('Discard Changes (idemGit.rollback) on several files selected in the Explorer reverts them all and asks once', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'src/c.ts': 'changed\n', 'lib/file.txt': 'two\n' });
  ui.answer('Discard');
  await h.run('idemGit.rollback', h.uri('a.txt'), [h.uri('a.txt'), h.uri('src'), h.uri('lib/file.txt')]);

  assert.equal(prompts(), 1);
  assert.match(ui.last('message')!.detail!, /^The changes of 3 files in 2 repositories will be discarded/);
  // the outer repository sees the nested one as an unversioned folder
  assert.equal(h.status(), ' M b.txt\n?? lib/');
  assert.equal(h.read('lib/file.txt'), 'one\n');
}, withLib));

test('Discard Changes (idemGit.rollback) on a folder reverts the changes of the repositories nested in it', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'lib/file.txt': 'two\n' });
  ui.answer('Discard');
  await h.run('idemGit.rollback', stub.Uri.file(h.root));
  assert.equal(prompts(), 1);
  assert.deepEqual([h.read('a.txt'), h.read('lib/file.txt')], [A, 'one\n']);
}, withLib));

test('Discard Changes (idemGit.rollback) without changes says there is nothing to discard', () => withHarness(async h => {
  await h.run('idemGit.rollback', h.uri('a.txt'));
  assert.deepEqual(ui.messages(), ['There are no changes to discard']);
}));

test('Add (idemGit.add) stages the file', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n', 'other.txt': 'o\n' });
  await h.run('idemGit.add', h.uri('new.txt'));
  assert.equal(h.status(), 'A  new.txt\n?? other.txt');
  assert.deepEqual(h.changes(), ['added new.txt', 'untracked other.txt']);
}));

test('Add (idemGit.add) on the active editor stages its file', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n' });
  await h.open('new.txt');
  await h.run('idemGit.add');
  assert.equal(h.status(), 'A  new.txt');
}));

test('Add (idemGit.add) on a folder stages everything below it', () => withHarness(async h => {
  await edit(h, { 'src/x.ts': 'x\n', 'src/deep/y.ts': 'y\n', 'top.txt': 't\n' });
  await h.run('idemGit.add', h.uri('src'));
  assert.equal(h.status(), 'A  src/deep/y.ts\nA  src/x.ts\n?? top.txt');
}));

test('Add (idemGit.add) outside a repository warns', () => withHarness(async h => {
  const outside = path.join(h.base, 'outside.txt');
  fs.writeFileSync(outside, 'x\n');
  await h.run('idemGit.add', stub.Uri.file(outside));
  assert.deepEqual(ui.messages(), ['The file is not under Git version control']);
}));

test('Add to .gitignore (idemGit.addToGitignore) ignores the file', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n', 'other.txt': 'o\n', '.gitignore': '*.bak' });
  await h.run('idemGit.addToGitignore', h.uri('new.txt'));
  assert.equal(h.read('.gitignore'), '*.bak\n/new.txt\n');
  assert.deepEqual(h.changes(), ['untracked .gitignore', 'untracked other.txt']);
}));

test('Add to .gitignore > .git/info/exclude (idemGit.addToExclude) excludes the file of the active editor locally', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n' });
  await h.open('new.txt');
  await h.run('idemGit.addToExclude');

  assert.match(h.read('.git/info/exclude'), /(^|\n)\/new\.txt\n$/);
  assert.equal(h.exists('.gitignore'), false);
  assert.deepEqual(h.changes(), []);
}));

test('Add to .gitignore on a folder ignores it as a whole, or its unversioned files while Git knows others in it', () => withHarness(async h => {
  await edit(h, { 'build/out.js': 'x\n', 'build/deep/map.js': 'y\n', 'src/new.ts': 'n\n', 'src/deep/gen.ts': 'g\n', 'top.txt': 't\n' });

  await h.run('idemGit.addToGitignore', h.uri('build'));
  assert.equal(h.read('.gitignore'), '/build/\n');

  // src has tracked files, which an ignored folder would hide the new files of
  await h.run('idemGit.addToGitignore', h.uri('src'));
  assert.equal(h.read('.gitignore'), '/build/\n/src/deep/gen.ts\n/src/new.ts\n');
  assert.deepEqual(h.changes(), ['untracked .gitignore', 'untracked top.txt']);
}));

test('Add to .gitignore on a file Git knows takes it out of the repository and keeps it on disk', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'local\n' });

  // asked first, and not done without the answer
  await h.run('idemGit.addToGitignore', h.uri('a.txt'));
  assert.deepEqual(ui.messages(), ['Stop Tracking "a.txt"?']);
  assert.match(ui.last('message')!.detail!, /^a\.txt\n\nThe file stays on disk and is added to \.gitignore\. The next commit deletes it from the repository\.$/);
  assert.equal(h.status(), ' M a.txt');
  assert.equal(h.exists('.gitignore'), false);

  ui.answer('Stop Tracking');
  await h.run('idemGit.addToGitignore', h.uri('a.txt'));

  assert.equal(h.status(), 'D  a.txt\n?? .gitignore');
  assert.equal(h.read('.gitignore'), '/a.txt\n');
  assert.equal(h.read('a.txt'), 'local\n');
}));

test('Add to .gitignore on a folder Git knows the files of ignores the folder as a whole', () => withHarness(async h => {
  ui.answer('Stop Tracking');
  await h.run('idemGit.addToExclude', h.uri('src'));

  assert.equal(ui.messages()[0], 'Stop Tracking the 1 File in "src"?');
  assert.match(ui.last('message')!.detail!, /^src\/c\.ts\n\nThe file stays on disk and is added to \.git\/info\/exclude\./);
  assert.equal(h.status(), 'D  src/c.ts');
  assert.match(h.read('.git/info/exclude'), /(^|\n)\/src\/\n$/);
  assert.equal(h.exists('src/c.ts'), true);
}));

test('Add to .gitignore on a file that was only added asks nothing: it is in no commit', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n' });
  h.git('add', 'new.txt');
  await h.refresh();
  await h.run('idemGit.addToGitignore', h.uri('new.txt'));

  assert.deepEqual(ui.messages(), []);
  assert.equal(h.status(), '?? .gitignore');
  assert.equal(h.read('new.txt'), 'n\n');
}));

test('Add to .gitignore on the repository without unversioned files says that there is nothing to ignore', () => withHarness(async h => {
  await h.run('idemGit.addToGitignore', stub.Uri.file(h.root));
  assert.deepEqual(ui.messages(), ['There are no files to ignore']);
  assert.equal(h.status(), '');
}));

test('Discard Changes of a file that was taken out of the repository tracks it again and leaves it as it is', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'local\n' });
  ui.answer('Stop Tracking');
  await h.run('idemGit.addToExclude', h.uri('a.txt'));
  assert.equal(h.status(), 'D  a.txt');

  ui.answer('Discard');
  await h.run('idemGit.rollback', h.uri('a.txt'));
  assert.equal(h.read('a.txt'), 'local\n');
  assert.equal(h.status(), ' M a.txt');
}));

test('Commit… (idemGit.commit) shows the Commit view and focuses the message', () => withHarness(async h => {
  await h.run('idemGit.commit');
  assert.equal(stub.control.executed('idemGit.commit.focus').length, 1);
  assert.ok(h.commit.last('focusMessage'));
}));

test('Commit File… (idemGit.commitFile) shows the Commit view', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await h.run('idemGit.commitFile', h.uri('a.txt'));
  assert.equal(stub.control.executed('idemGit.commit.focus').length, 1);
  assert.ok(h.commit.last('focusMessage'));
}));

test('Commit File… (idemGit.commitFile) checks only that file in the Commit view', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'src/c.ts': 'z\n', 'src/new.ts': 'n\n' });
  const only = () => h.commit.last('checkOnly')?.files.map((f: any) => f.path).sort();

  // the file the menu was opened on, not the one of the active editor
  await h.open('b.txt');
  await h.run('idemGit.commitFile', h.uri('a.txt'));
  assert.deepEqual(only(), ['a.txt']);
  assert.equal(h.commit.last('checkOnly').files[0].repo, h.root);

  // the state with the file reaches the view before the files to check
  const types = h.commit.webview.posted.map((m: any) => m?.type);
  assert.ok(types.lastIndexOf('checkOnly') > types.indexOf('state'));

  // without a resource: the file of the editor
  await h.run('idemGit.commitFile');
  assert.deepEqual(only(), ['b.txt']);

  // a folder: the changed files inside; the Explorer's selection: all of it
  await h.run('idemGit.commitFile', h.uri('src'));
  assert.deepEqual(only(), ['src/c.ts', 'src/new.ts']);
  await h.run('idemGit.commitFile', h.uri('a.txt'), [h.uri('a.txt'), h.uri('src/c.ts')]);
  assert.deepEqual(only(), ['a.txt', 'src/c.ts']);
}));

test('Commit File… (idemGit.commitFile) on a file without changes leaves the checked files alone', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await h.run('idemGit.commitFile', h.uri('b.txt'));
  assert.equal(h.commit.last('checkOnly'), undefined);
  assert.ok(h.commit.last('focusMessage'));
}));

test('Commit File… (idemGit.commitFile) without a file under Git warns', () => withHarness(async h => {
  await h.run('idemGit.commitFile');
  assert.deepEqual(ui.messages(), ['The file is not under Git version control']);
  assert.equal(stub.control.executed('idemGit.commit.focus').length, 0);
}));

// ------------------------------------------------------------------ patches, compare, refresh

test('Create Patch… (idemGit.createPatch) saves all local changes to a patch file', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'new.txt': 'n\n' });
  const target = path.join(h.base, 'all.patch');
  ui.answer('Save Patch to File…', target);
  await h.run('idemGit.createPatch', h.root);

  const patch = fs.readFileSync(target, 'utf8');
  assert.match(patch, /diff --git a\/a\.txt b\/a\.txt/);
  assert.match(patch, /diff --git a\/new\.txt b\/new\.txt/);
  assert.equal(h.status(), ' M a.txt\n?? new.txt');
  assert.deepEqual(ui.messages(), ['Patch created: all.patch']);
}));

test('Create Patch… (idemGit.createPatch) > Open shows the saved patch', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  const target = path.join(h.base, 'all.patch');
  ui.answer('Save Patch to File…', target, 'Open');
  await h.run('idemGit.createPatch');
  assert.equal(stub.window.activeTextEditor?.document.uri.fsPath, target);
}));

test('Create Patch… (idemGit.createPatch) without changes says so', () => withHarness(async h => {
  await h.run('idemGit.createPatch');
  assert.deepEqual(ui.messages(), ['There are no changes to create a patch from']);
  assert.equal(ui.last('quickPick'), undefined);
}));

test('Apply Patch… (idemGit.applyPatch) applies a patch file to the working tree', () => withHarness(async h => {
  h.write('a.txt', 'x\n');
  h.write('new.txt', 'n\n');
  h.git('add', '-N', 'new.txt');

  const file = path.join(h.base, 'saved.patch');
  fs.writeFileSync(file, h.git('diff', '--binary', 'HEAD') + '\n');
  h.git('reset', '-q', '--hard');
  fs.rmSync(h.abs('new.txt'), { force: true });
  assert.equal(h.status(), '');

  ui.answer(file);
  await h.run('idemGit.applyPatch');

  assert.equal(ui.last('openDialog')!.title, 'Apply Patch');
  assert.equal(h.read('a.txt'), 'x\n');
  assert.equal(h.read('new.txt'), 'n\n');
  assert.equal(h.status(), ' M a.txt\n?? new.txt', 'applied changes are not staged');
  assert.deepEqual(h.changes(), ['modified a.txt', 'untracked new.txt']);
  assert.deepEqual(ui.messages(), ['Patch applied']);
}));

test('Apply Patch… (idemGit.applyPatch) reports a patch that does not apply', () => withHarness(async h => {
  const file = path.join(h.base, 'bad.patch');
  fs.writeFileSync(file, 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n-no such line\n+x\n a2\n');

  ui.answer(file);
  await h.run('idemGit.applyPatch');

  assert.match(ui.messages()[0], /^Could not apply the patch/);
  assert.equal(h.status(), '');
}));

test('Apply Patch… (idemGit.applyPatch) cancelled does nothing', () => withHarness(async h => {
  await h.run('idemGit.applyPatch');
  assert.equal(ui.last('openDialog')!.title, 'Apply Patch');
  assert.deepEqual(ui.messages(), []);
}));

test('Show Diff (idemGit.compareWithSame) diffs HEAD with the file', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await h.run('idemGit.compareWithSame', h.uri('a.txt'));
  await h.open('b.txt');
  await h.run('idemGit.compareWithSame');

  const [a, b] = h.diffs();
  assert.equal(a.title, 'a.txt (HEAD ↔ Local)');
  assert.deepEqual(JSON.parse(a.left.query), { repo: h.root, rev: 'HEAD', path: 'a.txt' });
  assert.equal(a.right.fsPath, h.abs('a.txt'));
  assert.equal(b.title, 'b.txt (HEAD ↔ Local)');
  assert.deepEqual(stub.control.executed('vscode.diff').map(x => x[3].preview), [false, false]);

  const left = await stub.workspace.openTextDocument(a.left);
  assert.equal(left.getText(), A, 'the left side shows the committed content');
}));

test('Refresh (idemGit.refresh) picks up changes made outside the editor', () => withHarness(async h => {
  h.write('a.txt', 'x\n');
  h.write('new.txt', 'n\n');
  h.git('commit', '-q', '-m', 'outside', '--allow-empty');
  assert.deepEqual(h.changes(), []);

  await h.run('idemGit.refresh');
  assert.deepEqual(h.changes(), ['modified a.txt', 'untracked new.txt']);
  assert.equal(state(h).repos[0].head.hash, h.rev());
}));

// ------------------------------------------------------------------ partial commits

test('Include/Exclude Changes (idemGit.toggleHunk) at the caret excludes the block; the commit leaves it out', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  const editor = await h.openDiff('a.txt', 0);
  await h.run('idemGit.toggleHunk');

  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);
  assert.deepEqual(gutter(editor), [1, 1]);

  // kept for a reload of the window: a partial commit does not become a whole one
  assert.deepEqual(Object.keys(h.context.workspaceState.get('idemGit.partialCommit')), [`${h.root}\na.txt`]);

  await commit(h, 'bottom only', ['a.txt']);

  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', BOTTOM_ONLY);
  assert.equal(h.read('a.txt'), A_TWO, 'the working tree keeps the excluded block');
  assert.equal(h.status(), ' M a.txt');
  assert.equal(h.git('diff', '-U0', 'HEAD').split('\n').filter(l => /^[-+][^-+]/.test(l)).join('|'), '-a1 changed|+a1 top');
  assert.deepEqual(h.changes(), ['modified a.txt']);
}));

test('Include/Exclude Changes (idemGit.toggleHunk) twice includes the block again', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  const editor = await h.openDiff('a.txt', 7);
  await h.run('idemGit.toggleHunk');
  assert.equal(state(h).partial[0].included, 1);

  await h.run('idemGit.toggleHunk');
  assert.deepEqual(state(h).partial, []);
  assert.deepEqual(gutter(editor), [2, 0]);

  await commit(h, 'everything', ['a.txt']);
  assert.equal(h.status(), '');
}));

test('Include/Exclude Changes from the gutter menu (idemGit.toggleHunk.atLine {uri, lineNumber}) toggles the block of that line', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO, 'b.txt': 'y\n' });
  await h.openDiff('a.txt', 0);

  // the caret is in the first block: the entry acts on the line the menu was opened on
  await h.run('idemGit.toggleHunk.atLine', { uri: h.uri('a.txt'), lineNumber: 8 });
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);

  // it is enabled on the lines of a change, included or not
  const lines = stub.control.executed('setContext').filter(a => a[0] === 'idemGit.changeLines').pop()?.[1] as number[];
  assert.ok(lines.includes(1) && lines.includes(8) && !lines.includes(4), `lines of changes: ${lines}`);

  await commit(h, 'top and b', ['a.txt', 'b.txt']);
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', TOP_ONLY);
  assert.equal(h.git('show', 'HEAD:b.txt'), 'y');
  assert.equal(h.status(), ' M a.txt');
}));

test('Hover over a changed block offers Exclude/Include (idemGit.toggleHunk uri, hunk key)', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  await openChanged(h, 'a.txt', 0);
  assert.equal(hover(h, 'a.txt', 3), undefined, 'no hover on unchanged lines');

  const before = hover(h, 'a.txt', 7)!;
  assert.match(before.text, /Included in commit — \[Exclude\]\(command:idemGit\.toggleHunk\?/);
  assert.equal(before.args[0], h.uri('a.txt').toString());

  await h.run('idemGit.toggleHunk', ...before.args);
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);

  // the hover that was clicked is shown again where it was, to tell the new state
  assert.deepEqual(
    stub.state.executed.map(x => x.command).filter(c => /Hover$/.test(c)),
    ['editor.action.hideHover', 'editor.action.showHover'],
  );
  assert.equal(stub.window.activeTextEditor!.selection.active.line, 7);

  const after = hover(h, 'a.txt', 7)!;
  assert.match(after.text, /Not included in commit — \[Include\]/);
  assert.match(hover(h, 'a.txt', 0)!.text, /Included in commit — \[Exclude\]/);

  await h.run('idemGit.toggleHunk', ...after.args);
  assert.deepEqual(state(h).partial, []);
}));

test('A block that is reverted in the diff is gone at once, before the file is saved; the other blocks follow the editor', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  const editor = await openChanged(h, 'a.txt', 7);

  const typed = async () => {
    for (let i = 0; i < 40; i++) {
      await settle(20);
    }
  }; // the blocks are read shortly after an edit

  await h.run('idemGit.toggleHunk');
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);
  assert.deepEqual(gutter(editor), [1, 1]);

  // the arrow of the diff editor puts the line of HEAD back
  stub.control.edit(editor.document, new stub.Range(7, 0, 7, 9), 'a8');
  await typed();
  assert.equal(h.read('a.txt'), A_TWO, 'not saved');
  assert.equal(hover(h, 'a.txt', 7), undefined);
  assert.deepEqual(gutter(editor), [1, 0]);
  assert.deepEqual(state(h).partial, [], 'what was left out is gone: the file is included as a whole');

  // a line typed above moves the block that is left
  stub.control.edit(editor.document, new stub.Range(0, 0, 0, 0), 'a0\n');
  await typed();
  assert.match(hover(h, 'a.txt', 0)!.text, /Included in commit/);
  assert.match(hover(h, 'a.txt', 1)!.text, /Included in commit/);
  await h.run('idemGit.toggleHunk', { uri: h.uri('a.txt'), lineNumber: 2 });
  assert.deepEqual(h.commit.last('check'), { type: 'check', files: [ref(h, 'a.txt')], value: false }, 'the only block is excluded');

  // the last block is reverted as well: nothing to include or exclude, though the file on disk still differs
  stub.control.edit(editor.document, new stub.Range(0, 0, 1, 6), 'a1 changed');
  await typed();
  assert.equal(editor.document.getText(), A);
  assert.deepEqual(gutter(editor), [0, 0]);
  assert.equal(hover(h, 'a.txt', 0), undefined);

  await editor.document.save();
  await typed();
  assert.deepEqual(h.changes(), []);
}));

test('Excluding every block of a file unchecks the file in the Commit view', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  await h.openDiff('a.txt', 0);
  await h.run('idemGit.toggleHunk', { uri: h.uri('a.txt'), lineNumber: 1 });
  await h.run('idemGit.toggleHunk', { uri: h.uri('a.txt'), lineNumber: 8 });

  assert.deepEqual(h.commit.last('check'), { type: 'check', files: [ref(h, 'a.txt')], value: false });
  assert.deepEqual(state(h).partial, []);
}));

test('Unchecking a file in the Commit view (inclusion) shows its blocks as not included; including one checks the file', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO, 'b.txt': 'y\n' });
  const editor = await openChanged(h, 'a.txt', 0);
  await h.commit.send({ type: 'inclusion', files: [ref(h, 'b.txt')] });
  assert.match(hover(h, 'a.txt', 0)!.text, /Not included in commit/);
  assert.deepEqual(gutter(editor), [0, 2]);

  await h.run('idemGit.toggleHunk');
  assert.deepEqual(h.commit.last('check'), { type: 'check', files: [ref(h, 'a.txt')], value: true });
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);
  assert.deepEqual(gutter(editor), [1, 1]);

  await commit(h, 'top only', ['a.txt']);
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', TOP_ONLY);
}));

test('After a reload the files that were unchecked stay unchecked in the editor, before the Commit view is shown again', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO, 'b.txt': 'y\n' });
  const editor = await openChanged(h, 'a.txt', 0);
  assert.match(hover(h, 'a.txt', 0)!.text, /Not included in commit/);
  assert.deepEqual(gutter(editor), [0, 2]);

  // including a block checks the file: the view hears of it when it is there
  await h.run('idemGit.toggleHunk');
  assert.deepEqual(gutter(editor), [1, 1]);
  assert.deepEqual(h.context.workspaceState.get('idemGit.checkedFiles').sort(), [`${h.root}\na.txt`, `${h.root}\nb.txt`]);

  await h.showViews();
  assert.deepEqual(h.commit.posted('check'), [{ type: 'check', files: [ref(h, 'a.txt')], value: true }]);
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);
  assert.ok(
    h.commit.webview.posted.findIndex((m: any) => m?.type === 'state')
      < h.commit.webview.posted.findIndex((m: any) => m?.type === 'check'),
    'the list of changes comes first',
  );
}, { closedViews: true, workspaceState: root => ({ 'idemGit.checkedFiles': [`${root}\nb.txt`] }) }));

test('What the Commit view has checked is kept for a reload of the window', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO, 'b.txt': 'y\n' });
  assert.equal(h.context.workspaceState.get('idemGit.checkedFiles'), undefined);
  await h.commit.send({ type: 'inclusion', files: [ref(h, 'b.txt')] });
  assert.deepEqual(h.context.workspaceState.get('idemGit.checkedFiles'), [`${h.root}\nb.txt`]);
}));

test('Checking a partially included file in the Commit view (clearPartial) includes all of it again', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  await h.openDiff('a.txt', 0);
  await h.run('idemGit.toggleHunk');
  assert.equal(state(h).partial.length, 1);

  await h.commit.send({ type: 'clearPartial', files: [ref(h, 'a.txt')] });
  assert.deepEqual(state(h).partial, []);

  await commit(h, 'whole file', ['a.txt']);
  assert.equal(h.status(), '');
}));

test('Include/Exclude Changes (idemGit.toggleHunk) explains itself where there is nothing to toggle', () => withHarness(async h => {
  await h.run('idemGit.toggleHunk');
  assert.match(ui.messages()[0], /^Changes can be included or excluded in the diff of a modified file against HEAD/);

  await edit(h, { 'a.txt': A_TWO, 'new.txt': 'n\n' });
  await h.openDiff('a.txt', 3);
  await h.run('idemGit.toggleHunk');
  assert.equal(ui.messages()[1], 'No changes at the caret');

  await h.open('new.txt');
  await h.run('idemGit.toggleHunk');
  assert.match(ui.messages()[2], /^Changes can be included or excluded/);
  assert.deepEqual(state(h).partial, []);
}));

test('The gutter checkboxes, the hover and Include/Exclude Changes are offered only in the diff against HEAD', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  const plain = await h.open('a.txt', 0);
  await settle(400);

  assert.deepEqual(gutter(plain), [0, 0], 'no checkboxes in the plain editor');
  assert.equal(hover(h, 'a.txt', 0), undefined, 'no hover in the plain editor');
  assert.notEqual(stub.control.executed('setContext').filter(a => a[0] === 'idemGit.editorHasChanges').pop()?.[1], true);

  await h.run('idemGit.toggleHunk');
  assert.match(ui.messages()[0], /^Changes can be included or excluded in the diff of a modified file against HEAD/);
  assert.deepEqual(state(h).partial, []);

  // a diff against another revision does not offer them either
  const other = stub.Uri.from({
    scheme: 'idem-git',
    path: '/a.txt',
    query: JSON.stringify({ repo: h.root, rev: 'HEAD~1', path: 'a.txt' }),
  });
  const branchDiff = await stub.window.showTextDocument(h.uri('a.txt'), { diffOriginal: other });
  await settle(400);
  assert.deepEqual(gutter(branchDiff), [0, 0]);
  assert.equal(hover(h, 'a.txt', 0), undefined);

  const diff = await openChanged(h, 'a.txt', 0);
  assert.deepEqual(gutter(diff), [2, 0]);
  assert.equal(stub.control.executed('setContext').filter(a => a[0] === 'idemGit.editorHasChanges').pop()?.[1], true);
}));

// ------------------------------------------------------------------ partial commits: single lines of a block

const A_BLOCK = 'a1 changed\na2\nb1\nb2\nb3\na5\na6\na7\na8\n'; // a3, a4 → b1, b2, b3

const lineLink = (h: Harness, rel: string, line: number) => {
  const doc = stub.workspace.textDocuments.find(d => d.uri.fsPath === h.abs(rel))!;
  const found = stub.state.hoverProviders.map(p => p.provideHover(doc, new stub.Position(line, 0)) as any).find(Boolean);
  const m = /\[(Exclude Line|Include Line)\]\(command:(idemGit\.\w+)\?(\S+)/.exec(found?.contents.value ?? '');
  return m ? { label: m[1], command: m[2], args: JSON.parse(decodeURIComponent(m[3])) } : undefined;
};

test('Split Hunk and Exclude Current Line from Commit (idemGit.excludeLines) leaves the line at the caret out of the commit', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_BLOCK });
  const editor = await openChanged(h, 'a.txt', 3, 2);

  await h.run('idemGit.includeLines');
  assert.deepEqual(state(h).partial, [], 'including an included line changes nothing');

  await h.run('idemGit.excludeLines');
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 2, total: 3 }]);
  assert.deepEqual(gutter(editor), [2, 1], 'the split block has a checkbox on every line');
  assert.match(hover(h, 'a.txt', 2)!.text, /Partially included in commit — \[Include\]/);

  await commit(h, 'without b2', ['a.txt']);
  // b2 stood for a4: a4 stays, a3 → b1 and the added b3 are committed
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', 'a1 changed\na2\nb1\na4\nb3\na5\na6\na7\na8\n');
  assert.equal(h.read('a.txt'), A_BLOCK);
  assert.equal(h.status(), ' M a.txt');

  // what is left is the line that was left out: the file is unchecked, the next commit does not take it
  assert.deepEqual(h.commit.last('check'), { type: 'check', files: [ref(h, 'a.txt')], value: false });
  assert.deepEqual(state(h).partial, []);
  assert.equal(h.context.workspaceState.get('idemGit.partialCommit'), undefined);
}));

test('Split Hunk and Exclude / Include Current Line (idemGit.excludeLines, idemGit.includeLines) act on the selected lines', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_BLOCK });
  const editor = await openChanged(h, 'a.txt', 2);
  editor.selection = new stub.Selection(new stub.Position(3, 1), new stub.Position(4, 2));

  await h.run('idemGit.excludeLines');
  await h.run('idemGit.excludeLines');
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);
  assert.deepEqual(gutter(editor), [1, 2]);

  await h.run('idemGit.includeLines');
  assert.deepEqual(state(h).partial, []);
  assert.deepEqual(gutter(editor), [1, 0]);

  // excluding every line of the only block unchecks the file
  editor.selection = new stub.Selection(new stub.Position(2, 0), new stub.Position(4, 2));
  await h.run('idemGit.excludeLines');
  assert.deepEqual(h.commit.last('check'), { type: 'check', files: [ref(h, 'a.txt')], value: false });
  assert.deepEqual(state(h).partial, []);
}));

test('Hover over a line of a block offers Exclude Line / Include Line; the gutter menu toggles its line', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_BLOCK });
  const editor = await openChanged(h, 'a.txt', 2);

  const link = lineLink(h, 'a.txt', 4)!;
  assert.deepEqual([link.label, link.command], ['Exclude Line', 'idemGit.excludeLines']);

  await h.run(link.command, ...link.args);
  assert.deepEqual([lineLink(h, 'a.txt', 4)!.label, lineLink(h, 'a.txt', 4)!.command], ['Include Line', 'idemGit.includeLines']);
  assert.equal(lineLink(h, 'a.txt', 3)!.label, 'Exclude Line');

  await h.run('idemGit.excludeLines', { uri: h.uri('a.txt'), lineNumber: 3 });
  assert.deepEqual(gutter(editor), [1, 2]);

  await commit(h, 'b2 only', ['a.txt']);
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', 'a1 changed\na2\na3\nb2\na5\na6\na7\na8\n');

  // the whole-block toggle includes everything of a split block again
  await h.refresh();
  await openChanged(h, 'a.txt', 2);
  await h.run('idemGit.excludeLines', { uri: h.uri('a.txt'), lineNumber: 3 });
  assert.equal(state(h).partial.length, 1);
  await h.run('idemGit.toggleHunk', { uri: h.uri('a.txt'), lineNumber: 3 });
  assert.deepEqual(state(h).partial, []);
}));

test('Split Hunk and Exclude Current Line from Commit (idemGit.excludeLines) excludes a one-line block as a whole', () => withHarness(async h => {
  await edit(h, { 'a.txt': A_TWO });
  await openChanged(h, 'a.txt', 0);
  assert.equal(lineLink(h, 'a.txt', 0), undefined);

  await h.run('idemGit.excludeLines');
  assert.deepEqual(state(h).partial, [{ repo: h.root, path: 'a.txt', included: 1, total: 2 }]);

  await commit(h, 'bottom only', ['a.txt']);
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', BOTTOM_ONLY);
}));

test('Include / Exclude Current Line are enabled only where they change something (context keys)', () => withHarness(async h => {
  const ctx = (key: string) => stub.control.executed('setContext').filter(a => a[0] === key).pop()?.[1];
  const caret = (editor: stub.StubEditor, line: number) => stub.control.caret(editor, line);

  await edit(h, { 'a.txt': A_BLOCK });
  const editor = await openChanged(h, 'a.txt', 3, 2);
  assert.deepEqual([ctx('idemGit.canIncludeLines'), ctx('idemGit.canExcludeLines')], [false, true]);

  await h.run('idemGit.excludeLines');
  assert.deepEqual([ctx('idemGit.canIncludeLines'), ctx('idemGit.canExcludeLines')], [true, false]);

  caret(editor, 4);
  assert.deepEqual([ctx('idemGit.canIncludeLines'), ctx('idemGit.canExcludeLines')], [false, true]);

  caret(editor, 6);
  assert.deepEqual([ctx('idemGit.canIncludeLines'), ctx('idemGit.canExcludeLines')], [false, false], 'not on a change');
}));

test('Excluding the middle of three added lines puts a checkbox on each of the three lines', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'a1 changed\na2\na3\nn1\nn2\nn3\na4\na5\na6\na7\na8\n' });
  const editor = await openChanged(h, 'a.txt', 4, 3);
  await h.run('idemGit.excludeLines');

  const at = [...editor.decorations.values()].map(rs => (rs as stub.Range[]).map(r => r.start.line));
  assert.deepEqual(at, [[3, 5], [4]]);

  await commit(h, 'n1 and n3', ['a.txt']);
  assert.equal(h.git('show', 'HEAD:a.txt') + '\n', 'a1 changed\na2\na3\nn1\nn3\na4\na5\na6\na7\na8\n');
}));
