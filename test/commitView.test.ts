// The Commit view: every message the page sends when the user acts in it (see webview/commit/main.ts).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withHarness, ui, stub, Harness, Fixture, settle } from './harness';

const A = 'a1 changed\na2\na3\na4\na5\na6\na7\na8\n';

const ref = (h: Harness, p: string) => ({ repo: h.root, path: p });
/** A context-menu action of the Commit view on the given files. */
const act = (h: Harness, id: string, paths: string[] = [], extra: Record<string, unknown> = {}) =>
  h.commit.send({ type: 'action', id, files: paths.map(p => ref(h, p)), ...extra });
/** The Commit button with the given files checked. */
const commit = (h: Harness, message: string, paths: string[], extra: Record<string, unknown> = {}) =>
  h.commit.send({ type: 'commit', message, files: paths.map(p => ref(h, p)), amend: false, push: false, signOff: false, noVerify: false, author: '', ...extra });
const state = (h: Harness) => h.commit.last('state').state;
const lists = (h: Harness): { id: string; name: string; comment?: string; active: boolean }[] => state(h).changelists;
const listId = (h: Harness, name: string) => lists(h).find(l => l.name === name)!.id;
/** Name of the changelist a changed file is shown in. */
const listOf = (h: Harness, p: string) => {
  const id = state(h).repos[0].changes.find((c: any) => c.path === p)?.changelist;
  return lists(h).find(l => l.id === id)?.name;
};
/** Changes files behind the extension's back and lets it notice. */
async function edit(h: Harness, files: Record<string, string | null>): Promise<void> {
  for (const [p, text] of Object.entries(files)) { if (text === null) fs.rmSync(h.abs(p)); else h.write(p, text); }
  await h.refresh();
}
/** Creates a changelist through the view. */
async function newList(h: Harness, name: string, paths: string[] = [], active = false): Promise<void> {
  // "Set active" is the toggle button of the input box
  ui.answer(active ? { value: name, buttons: [0] } : name);
  await act(h, 'newChangelist', paths);
}
const diffOptions = () => stub.control.executed('vscode.diff').map(a => a[3]);

/** main and `other` both changed the first line of a.txt; the merge of `other` stopped with a conflict. */
const conflict: Fixture = {
  setup: ({ git, write }) => {
    git('checkout', '-q', '-b', 'other', 'v1');
    write('a.txt', A.replace('a1 changed', 'a1 other'));
    git('commit', '-q', '-am', 'other change');
    git('checkout', '-q', 'main');
    try { git('merge', 'other'); } catch { /* conflict expected */ }
  },
};

// ------------------------------------------------------------------ toolbar, tree

test('Commit view shows the local changes with their changelist', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'new.txt': 'n\n', 'b.txt': null });
  assert.deepEqual(h.changes(), ['deleted b.txt', 'modified a.txt', 'untracked new.txt']);
  assert.deepEqual(lists(h).map(l => [l.name, l.active]), [['Changes', true]]);
  assert.equal(listOf(h, 'a.txt'), 'Changes');
  assert.equal(state(h).repos[0].head.branch, 'main');
}));

test('The badge counts the changed and the untracked files, not the ignored ones', () => withHarness(async h => {
  assert.equal(h.commitView.badge, undefined);
  await edit(h, { 'a.txt': 'x\n', 'new.txt': 'n\n', 'other.txt': 'n\n', 'b.txt': null, '.git/info/exclude': 'ignored.txt\n', 'ignored.txt': 'i\n' });
  assert.deepEqual(h.commitView.badge, { value: 4, tooltip: '2 changed files, 2 untracked files' });
  await edit(h, { 'a.txt': A.replace(' changed', ''), 'other.txt': null });
  h.git('checkout', '--', 'a.txt', 'b.txt');
  await h.refresh();
  assert.deepEqual(h.commitView.badge, { value: 1, tooltip: '1 untracked file' });
}));

test('The badge is there before the view is shown for the first time: another view of the container has it until then', () => withHarness(async h => {
  const shelf = stub.state.treeViews.get('ideaGit.shelf');
  assert.equal(shelf.badge, undefined);
  for (const [p, text] of Object.entries({ 'a.txt': 'x\n', 'new.txt': 'n\n' })) h.write(p, text);
  await h.refresh();
  await settle(100);
  assert.deepEqual(shelf.badge, { value: 2, tooltip: '1 changed file, 1 untracked file' });
  // shown: the view has its badge itself, once
  await h.showViews();
  assert.deepEqual(h.commitView.badge, { value: 2, tooltip: '1 changed file, 1 untracked file' });
  assert.equal(shelf.badge, undefined);
  // hidden for good (its webview is gone): the count stays on the icon
  h.commitView.disposeEmitter.fire();
  assert.deepEqual(shelf.badge, { value: 2, tooltip: '1 changed file, 1 untracked file' });
}, { closedViews: true }));

test('Refresh re-reads the changes', () => withHarness(async h => {
  h.write('a.txt', 'x\n');
  assert.deepEqual(h.changes(), []);
  await h.commit.send({ type: 'refresh' });
  assert.deepEqual(h.changes(), ['modified a.txt']);
}));

test('Selecting a file previews its diff against HEAD', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await h.commit.send({ type: 'diff', file: ref(h, 'a.txt'), preview: true });
  const [d] = h.diffs();
  assert.equal(d.title, 'a.txt (HEAD ↔ Local)');
  assert.equal(d.left.scheme, 'idea-git');
  assert.deepEqual(JSON.parse(d.left.query), { repo: h.root, rev: 'HEAD', path: 'a.txt' });
  assert.equal(d.right.fsPath, h.abs('a.txt'));
  assert.deepEqual(diffOptions(), [{ preview: true, preserveFocus: true }]);
}));

test('The pages follow workbench.list.openMode: a click opens, or only a double click', () => withHarness(async h => {
  const mode = (page: { webview: stub.StubWebview }) => /window\.__openMode = "(\w+)"/.exec(page.webview.html)?.[1];
  assert.equal(mode(h.commit), 'singleClick'); // VS Code's default
  assert.equal(mode(h.log), 'singleClick');
  // the page is loaded again with the new mode when the setting changes
  stub.control.setConfig('workbench.list.openMode', 'doubleClick');
  assert.equal(mode(h.commit), 'doubleClick');
  assert.equal(mode(h.log), 'doubleClick');
  stub.control.setConfig('workbench.list.openMode', 'singleClick');
  assert.equal(mode(h.commit), 'singleClick');
}));

test('Show Diff (double click, Ctrl+D) opens a permanent diff', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await h.commit.send({ type: 'diff', file: ref(h, 'a.txt'), preview: false });
  assert.equal(h.diffs()[0].title, 'a.txt (HEAD ↔ Local)');
  assert.deepEqual(diffOptions(), [{ preview: false, preserveFocus: false }]);
}));

test('Show Diff of an unversioned and of a deleted file compares with an empty side', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n', 'b.txt': null });
  await h.commit.send({ type: 'diff', file: ref(h, 'new.txt'), preview: false });
  await h.commit.send({ type: 'diff', file: ref(h, 'b.txt'), preview: false });
  const [added, deleted] = h.diffs();
  assert.equal(added.title, 'new.txt (added ↔ Local)');
  assert.equal(JSON.parse(added.left.query).rev, 'empty');
  assert.equal(deleted.title, 'b.txt (HEAD ↔ deleted)');
  assert.equal(JSON.parse(deleted.right.query).rev, 'empty');
}));

test('Show Diff (double click, Enter) of a conflicting file opens the merge of that file; a preview shows nothing', () => withHarness(async h => {
  assert.deepEqual(h.changes(), ['conflict a.txt']);
  await h.commit.send({ type: 'diff', file: ref(h, 'a.txt'), preview: true });
  assert.equal(stub.control.executed('_open.mergeEditor').length, 0);
  await h.commit.send({ type: 'diff', file: ref(h, 'a.txt'), preview: false });
  assert.deepEqual(h.diffs(), []);
  const [[merge]] = stub.control.executed('_open.mergeEditor') as any[][];
  assert.equal(merge.output.fsPath, h.abs('a.txt'));
  assert.equal(stub.state.panels.some((p: any) => p.viewType === 'ideaGit.conflicts'), false);
}, conflict));

test('Jump to Source (F4) opens the file', () => withHarness(async h => {
  await edit(h, { 'src/c.ts': 'export const c = 2;\n' });
  await h.commit.send({ type: 'open', file: ref(h, 'src/c.ts') });
  assert.equal(stub.window.activeTextEditor?.document.uri.fsPath, h.abs('src/c.ts'));
}));

test('Group By > Directory toggles the setting', () => withHarness(async h => {
  assert.equal(state(h).groupBy, 'directory');
  await h.commit.send({ type: 'setGroupBy', value: 'none' });
  assert.equal(state(h).groupBy, 'none');
  assert.equal(stub.state.config.get('ideaGit.commit.groupBy'), 'none');
}));

test('Group By > Repository toggles the setting', () => withHarness(async h => {
  assert.equal(state(h).groupByRepository, true);
  await h.commit.send({ type: 'setGroupByRepository', value: false });
  assert.equal(state(h).groupByRepository, false);
  assert.equal(stub.state.config.get('ideaGit.commit.groupByRepository'), false);
}));

// ------------------------------------------------------------------ commit

test('Commit commits only the checked files', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  await commit(h, 'update a\n\nbody', ['a.txt']);
  assert.equal(h.subjects()[0], 'update a');
  assert.equal(h.git('show', '--format=', '--name-only', 'HEAD'), 'a.txt');
  assert.equal(h.status(), ' M b.txt');
  assert.deepEqual(h.changes(), ['modified b.txt']);
  assert.ok(h.commit.last('committed'));
  assert.deepEqual(h.commit.last('state').history, ['update a\n\nbody']);
  assert.deepEqual(ui.messages(), ['1 file committed: update a']);
}));

test('A second Commit while one is running is ignored; the page is told that it is busy', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  const before = h.rev();
  h.commit.clear();
  const click = (p: string) => h.commit.webview.received.fireAsync({ type: 'commit', message: `update ${p}`, files: [ref(h, p)], amend: false, push: false, signOff: false, noVerify: false, author: '' });
  await Promise.all([click('a.txt'), click('b.txt')]);
  await settle();
  assert.equal(h.rev('HEAD~1'), before);
  assert.deepEqual(h.subjects('HEAD', 1), ['update a.txt']);
  assert.deepEqual(h.changes(), ['modified b.txt']);
  assert.deepEqual(h.commit.posted('busy'), [{ type: 'busy', busy: true }, { type: 'busy', busy: false }]);
}));

test('Commit ignores what is staged for files that are not checked', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  h.git('add', 'b.txt');
  await commit(h, 'only a', ['a.txt']);
  assert.equal(h.git('show', '--format=', '--name-only', 'HEAD'), 'a.txt');
  assert.equal(h.status(), 'M  b.txt');
}));

test('Commit with a checked untracked file adds it', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n', 'other.txt': 'o\n' });
  await commit(h, 'add new', ['new.txt']);
  assert.equal(h.git('show', '--format=', '--name-status', 'HEAD'), 'A\tnew.txt');
  assert.equal(h.status(), '?? other.txt');
}));

test('Commit of a deleted file removes it from the repository', () => withHarness(async h => {
  await edit(h, { 'b.txt': null });
  await commit(h, 'drop b', ['b.txt']);
  assert.equal(h.git('show', '--format=', '--name-status', 'HEAD'), 'D\tb.txt');
  assert.equal(h.status(), '');
}));

test('Commit remembers the messages, newest first and without duplicates', () => withHarness(async h => {
  for (const [i, m] of ['one', 'two', 'one'].entries()) {
    await edit(h, { 'b.txt': `${i}\n` });
    await commit(h, m, ['b.txt']);
  }
  assert.deepEqual(h.commit.last('state').history, ['one', 'two']);
}));

test('Amend: ticking the box loads the message of the last commit', () => withHarness(async h => {
  await h.commit.send({ type: 'amendMessage', repo: h.root });
  // with the commit it belongs to: the view names the commit that Amend rewrites
  assert.deepEqual(h.commit.last('amendMessage'), { type: 'amendMessage', repo: h.root, hash: h.rev(), subject: 'change a', message: 'change a' });
  // the repository Amend is about while no file is checked
  assert.equal(state(h).activeRepo, h.root);
}));

test('Shelve Changes… (Shelf view title) shelves the checked files; Unshelve… brings them back', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  await h.commit.send({ type: 'inclusion', files: [ref(h, 'a.txt')] });
  ui.answer('Later');
  await h.run('ideaGit.shelveChanges');
  assert.equal(ui.last('input')!.prompt, 'Name of the shelved changes (1 file)');
  assert.equal(h.status(), ' M b.txt');
  const [node] = await h.tree('ideaGit.shelf');
  assert.deepEqual([node.entry.name, node.entry.changes.map((c: any) => c.path)], ['Later', ['a.txt']]);

  ui.answer('Later', 'Unshelve and Remove from the Shelf');
  await h.run('ideaGit.unshelve');
  assert.equal(h.status(), ' M a.txt\n M b.txt');
  assert.deepEqual(await h.tree('ideaGit.shelf'), []);
  await h.run('ideaGit.unshelve');
  assert.equal(ui.messages().at(-1), 'There are no shelved changes');
}));

test('The Stash and Shelf views have their main actions as title buttons', () => {
  const { menus, commands } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).contributes;
  const buttons = (view: string) => menus['view/title'].filter((m: any) => String(m.when).includes(`view == ${view}`) && /^navigation/.test(m.group))
    .sort((a: any, b: any) => a.group.localeCompare(b.group)).map((m: any) => m.command);
  assert.deepEqual(buttons('ideaGit.stash'), ['ideaGit.stash', 'ideaGit.unstash', 'ideaGit.stash.refresh']);
  assert.deepEqual(buttons('ideaGit.shelf'), ['ideaGit.shelveChanges', 'ideaGit.unshelve']);
  // a title button needs an icon
  for (const id of [...buttons('ideaGit.stash'), ...buttons('ideaGit.shelf')]) assert.ok(commands.find((c: any) => c.command === id).icon, id);
});

test('Amend Commit adds the checked files to the last commit', () => withHarness(async h => {
  const before = h.subjects();
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'change a and b', ['b.txt'], { amend: true });
  assert.deepEqual(h.subjects(), ['change a and b', ...before.slice(1)]);
  assert.equal(h.git('show', '--format=', '--name-only', 'HEAD'), 'a.txt\nb.txt');
  assert.equal(h.status(), '');
}));

test('Amend Commit without files only rewords the last commit', () => withHarness(async h => {
  const before = h.subjects();
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'reworded', [], { amend: true });
  assert.deepEqual(h.subjects(), ['reworded', ...before.slice(1)]);
  assert.equal(h.status(), ' M b.txt');
  assert.deepEqual(ui.messages(), ['Commit amended: reworded']);
}));

test('Commit without checked files does nothing', () => withHarness(async h => {
  const head = h.rev();
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'nothing', []);
  assert.equal(h.rev(), head);
  assert.deepEqual(ui.messages(), []);
}));

test('Commit with Sign-off adds the Signed-off-by line', () => withHarness(async h => {
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'signed', ['b.txt'], { signOff: true });
  assert.match(h.git('log', '-1', '--format=%B'), /^signed\n\nSigned-off-by: Tester <tester@example.com>/);
}));

test('Commit with an Author uses that author', () => withHarness(async h => {
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'by jane', ['b.txt'], { author: 'Jane Doe <jane@example.com>' });
  assert.equal(h.git('log', '-1', '--format=%an <%ae> / %cn'), 'Jane Doe <jane@example.com> / Tester');
}));

test('Commit runs the Git hooks unless "Run Git hooks" is off', () => withHarness(async h => {
  fs.writeFileSync(path.join(h.root, '.git/hooks/pre-commit'), '#!/bin/sh\necho "hook says no" >&2\nexit 1\n', { mode: 0o755 });
  const head = h.rev();
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'hooked', ['b.txt']);
  assert.equal(h.rev(), head);
  assert.match(ui.messages()[0], /^Commit failed: [\s\S]*hook says no/);
  assert.equal(h.commit.last('committed'), undefined);
  assert.deepEqual(h.changes(), ['modified b.txt']);

  await commit(h, 'hooked', ['b.txt'], { noVerify: true });
  assert.equal(h.subjects()[0], 'hooked');
}));

test('Commit and Push… commits and opens the Push dialog with the new commit', () => withHarness(async h => {
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'to be pushed', ['b.txt'], { push: true });
  assert.equal(h.subjects()[0], 'to be pushed');
  assert.deepEqual(ui.messages(), []);
  assert.deepEqual(stub.state.statusMessages, ['1 file committed: to be pushed']);
  const push = h.panel('ideaGit.push');
  await push.send({ type: 'ready' });
  const s = push.last('state');
  assert.deepEqual([s.source, s.remote, s.target], ['main', 'origin', 'main']);
  assert.deepEqual(s.commits.map((c: any) => c.subject), ['to be pushed']);
  assert.equal(h.git('rev-parse', 'origin/main'), h.rev('HEAD~1'), 'nothing is pushed before the dialog is confirmed');
}));

test('Commit and Push… without a remote commits and says that pushing is impossible', () => withHarness(async h => {
  await edit(h, { 'b.txt': 'y\n' });
  await commit(h, 'local only', ['b.txt'], { push: true });
  assert.equal(h.subjects()[0], 'local only');
  assert.deepEqual(ui.messages(), ['Cannot push: no remotes are defined']);
  assert.deepEqual(stub.state.panels, []);
}, { noRemote: true }));

test('Commit while there are conflicts is refused and opens the Conflicts dialog', () => withHarness(async h => {
  const head = h.rev();
  await commit(h, 'merge', ['a.txt']);
  assert.equal(h.rev(), head);
  assert.deepEqual(ui.messages(), ['Cannot commit: resolve the conflicts first']);
  assert.ok(h.panel('ideaGit.conflicts'));
}, conflict));

// ------------------------------------------------------------------ file actions

test('Discard Changes… reverts the file after confirmation', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  ui.answer('Discard');
  await act(h, 'rollback', ['a.txt']);
  assert.equal(h.read('a.txt'), A);
  assert.equal(h.status(), ' M b.txt');
  assert.deepEqual(h.changes(), ['modified b.txt']);
  const prompt = ui.last('message')!;
  assert.deepEqual([prompt.title, prompt.modal, prompt.items], ['Discard Changes', true, ['Discard']]);
  assert.match(prompt.detail!, /^The changes of a\.txt will be discarded/);
  assert.deepEqual(stub.state.statusMessages, ['Discarded the changes of 1 file']);
}));

test('Discard Changes… cancelled keeps the changes', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await act(h, 'rollback', ['a.txt']);
  assert.equal(h.read('a.txt'), 'x\n');
  assert.equal(ui.last('message')!.title, 'Discard Changes');
}));

test('Discard Changes… of a deleted file restores it', () => withHarness(async h => {
  await edit(h, { 'b.txt': null });
  ui.answer('Discard');
  await act(h, 'rollback', ['b.txt']);
  assert.equal(h.read('b.txt'), 'b1\n');
  assert.equal(h.status(), '');
}));

test('Discard Changes… of an added file keeps it on disk, or deletes it on request', () => withHarness(async h => {
  h.write('one.txt', '1\n'); h.write('two.txt', '2\n');
  h.git('add', 'one.txt', 'two.txt');
  await h.refresh();
  assert.deepEqual(h.changes(), ['added one.txt', 'added two.txt']);
  ui.answer('Discard');
  await act(h, 'rollback', ['one.txt']);
  assert.deepEqual(ui.last('message')!.items, ['Discard', 'Discard and Delete Added Files']);
  assert.equal(h.status(), 'A  two.txt\n?? one.txt');
  ui.answer('Discard and Delete Added Files');
  await act(h, 'rollback', ['two.txt']);
  assert.equal(h.exists('two.txt'), false);
  assert.equal(h.status(), '?? one.txt');
  // not for good: the file went to the trash, and the question said so
  assert.deepEqual(stub.state.trashed, [h.abs('two.txt')]);
  assert.match(ui.last('message')!.detail!, /moves them to the trash/);
}));

test('Add stages an untracked file', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n' });
  await act(h, 'addToVcs', ['new.txt']);
  assert.equal(h.status(), 'A  new.txt');
  assert.deepEqual(h.changes(), ['added new.txt']);
  assert.equal(listOf(h, 'new.txt'), 'Changes');
}));

test('Add stages the changes of a tracked file', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'changed\n' });
  assert.equal(h.status(), ' M a.txt');
  await act(h, 'addToVcs', ['a.txt']);
  assert.equal(h.status(), 'M  a.txt');
}));

test('Add to .gitignore > .gitignore ignores the file', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n', 'tmp.log': 'l\n', '.gitignore': '*.bak' });
  await act(h, 'ignore', ['new.txt', 'tmp.log']);
  assert.equal(h.read('.gitignore'), '*.bak\n/new.txt\n/tmp.log\n');
  assert.deepEqual(h.changes(), ['untracked .gitignore']);
}));

test('Add to .gitignore of a file Git knows: the commit deletes it from the repository and the file stays', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'local\n', 'new.txt': 'n\n', 'b.txt': null });
  ui.answer('Stop Tracking');
  // the deleted file has nothing to keep
  await act(h, 'ignore', ['a.txt', 'new.txt', 'b.txt']);
  assert.deepEqual(ui.messages(), ['Stop Tracking "a.txt"?']);
  assert.equal(h.read('.gitignore'), '/new.txt\n/a.txt\n');
  assert.deepEqual(h.changes(), ['deleted a.txt', 'deleted b.txt', 'untracked .gitignore']);
  await commit(h, 'stop tracking a.txt', ['a.txt', '.gitignore']);
  assert.equal(h.git('show', '--format=', '--name-status', 'HEAD'), 'A\t.gitignore\nD\ta.txt');
  assert.equal(h.read('a.txt'), 'local\n');
  assert.equal(h.status(), ' D b.txt');
}));

test('Add to .gitignore of a file Git knows: not without the answer', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'local\n' });
  await act(h, 'exclude', ['a.txt']);
  assert.equal(h.status(), ' M a.txt');
}));

test('Add to .gitignore > .git/info/exclude excludes the file locally', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n' });
  await act(h, 'exclude', ['new.txt']);
  assert.match(h.read('.git/info/exclude'), /(^|\n)\/new\.txt\n$/);
  assert.equal(h.exists('.gitignore'), false);
  assert.deepEqual(h.changes(), []);
}));

test('Delete removes the files after confirmation', () => withHarness(async h => {
  await edit(h, { 'new.txt': 'n\n', 'a.txt': 'x\n' });
  await act(h, 'delete', ['new.txt']);
  assert.equal(h.exists('new.txt'), true, 'cancelled');
  assert.equal(ui.last('message')!.title, 'Delete "new.txt" from Disk?');
  assert.equal(ui.last('message')!.detail, 'new.txt\n\nThe file is moved to the trash.');
  ui.answer('Delete');
  await act(h, 'delete', ['new.txt', 'a.txt']);
  assert.equal(ui.last('message')!.title, 'Delete 2 Files from Disk?');
  assert.equal(ui.last('message')!.detail, 'new.txt\na.txt\n\nThe files are moved to the trash.');
  assert.equal(h.exists('new.txt'), false);
  assert.deepEqual(h.changes(), ['deleted a.txt']);
}));

test('Create Patch from Local Changes… copies the patch of the selected files to the clipboard', () => withHarness(async h => {
  await edit(h, { 'a.txt': A + 'a9\n', 'b.txt': 'y\n', 'new.txt': 'n\n' });
  ui.answer('Copy as Patch to Clipboard');
  await act(h, 'createPatch', ['a.txt', 'new.txt']);
  assert.deepEqual(ui.last('quickPick')!.items, ['Save Patch to File…', 'Copy as Patch to Clipboard']);
  const patch = stub.state.clipboard;
  assert.match(patch, /diff --git a\/a\.txt b\/a\.txt[\s\S]*\n\+a9\n/);
  assert.match(patch, /diff --git a\/new\.txt b\/new\.txt[\s\S]*\n\+n\n/);
  assert.doesNotMatch(patch, /b\.txt/);
  assert.equal(h.status(), ' M a.txt\n M b.txt\n?? new.txt', 'the untracked file stays unversioned');
  assert.deepEqual(stub.state.statusMessages, ['Patch copied to clipboard']);
}));

test('Create Patch from Local Changes… saves the patch to a file', () => withHarness(async h => {
  await edit(h, { 'b.txt': 'y\n' });
  const target = path.join(h.base, 'my.patch');
  ui.answer('Save Patch to File…', target);
  await act(h, 'createPatch', ['b.txt']);
  assert.equal(ui.last('saveDialog')!.value, h.abs('local_changes.patch'));
  assert.match(fs.readFileSync(target, 'utf8'), /\n-b1\n\+y\n/);
  assert.deepEqual(ui.messages(), ['Patch created: my.patch']);
}));

test('Show History opens a history tab for the file in the Log', () => withHarness(async h => {
  await edit(h, { 'src/c.ts': 'export const c = 2;\n' });
  await act(h, 'history', ['src/c.ts']);
  const { tab } = h.log.last('openTab');
  assert.deepEqual([tab.title, tab.kind, tab.repo, tab.closable], ['History: c.ts', 'history', h.root, true]);
  assert.deepEqual(tab.filter, { paths: ['src/c.ts'], follow: true });
}));

test('Copy Path puts the absolute paths on the clipboard', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'src/c.ts': 'export const c = 2;\n' });
  await act(h, 'copyPath', ['a.txt', 'src/c.ts']);
  assert.equal(stub.state.clipboard, `${h.abs('a.txt')}\n${h.abs('src/c.ts')}`);
}));

test('Reveal in Explorer reveals the file', () => withHarness(async h => {
  await edit(h, { 'src/c.ts': 'export const c = 2;\n' });
  await act(h, 'reveal', ['src/c.ts']);
  assert.deepEqual(stub.control.executed('revealInExplorer').map(a => a[0].fsPath), [h.abs('src/c.ts')]);
}));

// ------------------------------------------------------------------ shelf

test('Shelve Changes… asks for a name, stores the changes in the Shelf and removes them', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'new.txt': 'n\n' });
  ui.answer('work in progress');
  await act(h, 'shelve', ['a.txt', 'new.txt'], { changelist: 'default' });
  const prompt = ui.last('input')!;
  assert.deepEqual([prompt.title, prompt.value], ['Shelve Changes', 'Changes']);
  assert.equal(ui.log.filter(l => l.kind === 'input').length, 1);
  assert.equal(prompt.prompt, 'Name of the shelved changes (2 files)');
  assert.equal(h.read('a.txt'), A);
  assert.equal(h.exists('new.txt'), false);
  assert.equal(h.status(), ' M b.txt');
  assert.deepEqual(h.changes(), ['modified b.txt']);
  const [node] = await h.tree('ideaGit.shelf');
  assert.equal(node.entry.name, 'work in progress');
  assert.deepEqual(node.entry.changes.map((c: any) => `${c.status} ${c.path}`).sort(), ['added new.txt', 'modified a.txt']);
  const patch = fs.readFileSync(path.join(h.root, '.git/idea-git/shelf', node.entry.id + '.patch'), 'utf8');
  assert.match(patch, /\n\+x\n/);
  assert.match(patch, /\n\+n\n/);
  assert.deepEqual(stub.state.statusMessages, ['Changes shelved']);
}));

test('Shelve Changes… cancelled keeps the changes', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await act(h, 'shelve', ['a.txt']);
  assert.equal(h.read('a.txt'), 'x\n');
  assert.deepEqual(await h.tree('ideaGit.shelf'), []);
}));

// ------------------------------------------------------------------ stash the checked files

const stashList = (h: Harness) => h.git('stash', 'list', '--format=%gd %gs').split('\n').filter(Boolean);

test('Stash (toolbar) stashes the checked files only, untracked ones included', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'new.txt': 'n\n', 'other.txt': 'o\n' });
  ui.answer('half of it');
  await act(h, 'stash', ['a.txt', 'new.txt']);
  const prompt = ui.last('input')!;
  assert.deepEqual([prompt.title, prompt.prompt], ['Stash Changes', 'Stash message (2 files)']);
  assert.deepEqual(stashList(h), ['stash@{0} On main: half of it']);
  assert.equal(h.read('a.txt'), A);
  assert.equal(h.exists('new.txt'), false);
  assert.equal(h.status(), ' M b.txt\n?? other.txt');
  assert.deepEqual(h.changes(), ['modified b.txt', 'untracked other.txt']);
  assert.deepEqual(stub.state.statusMessages, ['2 files stashed']);
  // the stash has both files and nothing else
  assert.equal(h.git('stash', 'show', '--include-untracked', '--name-only', 'stash@{0}').split('\n').filter(Boolean).sort().join(' '), 'a.txt new.txt');
  h.git('stash', 'pop', '-q');
  assert.equal(h.status(), ' M a.txt\n M b.txt\n?? new.txt\n?? other.txt');
}));

test('Stash (toolbar) of tracked files leaves the untracked files alone; an empty message is Git\'s own', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'new.txt': 'n\n' });
  ui.answer('');
  await act(h, 'stash', ['a.txt']);
  assert.match(stashList(h)[0], /^stash@\{0\} WIP on main: /);
  assert.equal(h.status(), '?? new.txt');
}));

test('Stash (toolbar) takes a staged change, a deletion and both paths of a rename', () => withHarness(async h => {
  h.git('mv', 'a.txt', 'renamed.txt');
  fs.rmSync(h.abs('b.txt'));
  await h.refresh();
  assert.deepEqual(h.changes(), ['deleted b.txt', 'renamed renamed.txt']);
  ui.answer('moved');
  await act(h, 'stash', ['b.txt', 'renamed.txt']);
  assert.equal(h.status(), '');
  assert.equal(h.exists('a.txt'), true);
  assert.equal(h.exists('b.txt'), true);
  assert.equal(h.exists('renamed.txt'), false);
  assert.equal(stashList(h).length, 1);
  h.git('stash', 'pop', '-q');
  assert.equal(h.status(), ' D a.txt\n D b.txt\nA  renamed.txt');
}));

test('Stash (toolbar) cancelled keeps the changes', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await act(h, 'stash', ['a.txt']);
  assert.equal(h.read('a.txt'), 'x\n');
  assert.deepEqual(stashList(h), []);
}));

// ------------------------------------------------------------------ changelists

test('New Changelist… creates a list and moves the selected files into it', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  await newList(h, ' Feature X ', ['a.txt']);
  assert.deepEqual([ui.log[0].title, ui.log[0].value], ['New Changelist', 'New changelist']);
  assert.deepEqual(lists(h).map(l => [l.name, l.active]), [['Changes', true], ['Feature X', false]]);
  assert.equal(listOf(h, 'a.txt'), 'Feature X');
  assert.equal(listOf(h, 'b.txt'), 'Changes');
}));

test('New Changelist… with "Set active" makes the list active: new changes land in it', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await newList(h, 'Feature X', [], true);
  assert.deepEqual(lists(h).map(l => [l.name, l.active]), [['Changes', false], ['Feature X', true]]);
  await edit(h, { 'b.txt': 'y\n' });
  assert.equal(listOf(h, 'a.txt'), 'Changes');
  assert.equal(listOf(h, 'b.txt'), 'Feature X');
}));

test('New Changelist… suggests a free name and rejects an empty or existing one', () => withHarness(async h => {
  await newList(h, 'New changelist');
  ui.answer('Changes');
  await act(h, 'newChangelist');
  assert.equal(ui.last('input')!.value, 'New changelist (1)');
  assert.equal(ui.last('input')!.detail, 'invalid: A changelist with that name already exists');
  ui.answer('  ');
  await act(h, 'newChangelist');
  assert.equal(ui.last('input')!.detail, 'invalid: Cannot create new changelist with empty name');
  assert.deepEqual(lists(h).map(l => l.name), ['Changes', 'New changelist']);
}));

test('Edit Changelist… renames the list and sets its comment', () => withHarness(async h => {
  await newList(h, 'Feature X');
  ui.answer('Feature Y', 'the why');
  await act(h, 'editChangelist', [], { changelist: listId(h, 'Feature X') });
  assert.deepEqual(ui.log.slice(-2).map(l => [l.title, l.value]), [['Edit Changelist', 'Feature X'], ['Edit Changelist', '']]);
  assert.deepEqual(lists(h).map(l => [l.name, l.comment]), [['Changes', undefined], ['Feature Y', 'the why']]);

  ui.answer('Changes');
  await act(h, 'editChangelist', [], { changelist: listId(h, 'Feature Y') });
  assert.equal(ui.last('input')!.detail, "invalid: A changelist named 'Changes' already exists");
  assert.deepEqual(lists(h).map(l => l.name), ['Changes', 'Feature Y']);
}));

test('Edit Changelist…: Escape at the comment cancels the edit, an emptied comment removes it', () => withHarness(async h => {
  await newList(h, 'Feature X');
  const id = listId(h, 'Feature X');
  ui.answer('Feature Y', 'the why');
  await act(h, 'editChangelist', [], { changelist: id });
  ui.answer('Feature Z', undefined);
  await act(h, 'editChangelist', [], { changelist: id });
  assert.deepEqual(lists(h).map(l => [l.name, l.comment]), [['Changes', undefined], ['Feature Y', 'the why']]);
  ui.answer('Feature Y', '');
  await act(h, 'editChangelist', [], { changelist: id });
  assert.deepEqual(lists(h).map(l => [l.name, l.comment]), [['Changes', undefined], ['Feature Y', undefined]]);
}));

test('Set Active Changelist makes the list active', () => withHarness(async h => {
  await newList(h, 'Feature X');
  await act(h, 'setActiveChangelist', [], { changelist: listId(h, 'Feature X') });
  assert.deepEqual(lists(h).map(l => [l.name, l.active]), [['Changes', false], ['Feature X', true]]);
}));

test('Move to Another Changelist… moves the files to the chosen list', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  await newList(h, 'Feature X');
  ui.answer('Feature X');
  await act(h, 'moveToChangelist', ['b.txt']);
  assert.deepEqual(ui.last('quickPick')!.items, ['Changes', 'Feature X', 'New Changelist…']);
  assert.equal(listOf(h, 'b.txt'), 'Feature X');
  assert.equal(listOf(h, 'a.txt'), 'Changes');
}));

test('Move to Another Changelist… > New Changelist… creates the list and moves the files', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  ui.answer('New Changelist…', 'Fresh');
  await act(h, 'moveToChangelist', ['a.txt']);
  assert.equal(listOf(h, 'a.txt'), 'Fresh');
}));

test('Delete Changelist removes an empty list without asking', () => withHarness(async h => {
  await newList(h, 'Feature X');
  await act(h, 'deleteChangelist', [], { changelist: listId(h, 'Feature X') });
  assert.deepEqual(lists(h).map(l => l.name), ['Changes']);
  assert.deepEqual(ui.messages(), []);
}));

test('Delete Changelist with changes asks and moves them to the active list', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await newList(h, 'Feature X', ['a.txt']);
  const id = listId(h, 'Feature X');
  await act(h, 'deleteChangelist', [], { changelist: id });
  assert.deepEqual(lists(h).map(l => l.name), ['Changes', 'Feature X'], 'not confirmed');
  const prompt = ui.last('message')!;
  assert.deepEqual([prompt.title, prompt.modal, prompt.items], ['Delete Changelist', true, ['Delete']]);
  ui.answer('Delete');
  await act(h, 'deleteChangelist', [], { changelist: id });
  assert.deepEqual(lists(h).map(l => l.name), ['Changes']);
  assert.equal(listOf(h, 'a.txt'), 'Changes');
}));

test('Delete Changelist of the active list asks which list becomes active', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await newList(h, 'One');
  await newList(h, 'Two');
  ui.answer('Delete', 'Two');
  await act(h, 'deleteChangelist', [], { changelist: 'default' });
  const pick = ui.last('quickPick')!;
  assert.deepEqual([pick.title, pick.items], ['Delete Active Changelist', ['One', 'Two']]);
  assert.match(ui.last('message')!.detail!, /All changes will be moved to the changelist you select next, which becomes the active one\.$/);
  assert.deepEqual(lists(h).map(l => [l.name, l.active]), [['One', false], ['Two', true]]);
  assert.equal(listOf(h, 'a.txt'), 'Two');
}));

test('Delete Changelist is not possible for the only list', () => withHarness(async h => {
  await act(h, 'deleteChangelist', [], { changelist: 'default' });
  assert.deepEqual(lists(h).map(l => l.name), ['Changes']);
}));

test('Commit of all files of a non-active changelist removes the list', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n' });
  await newList(h, 'Feature X', ['a.txt', 'b.txt']);
  await commit(h, 'part', ['a.txt']);
  assert.deepEqual(lists(h).map(l => l.name), ['Changes', 'Feature X']);
  await commit(h, 'rest', ['b.txt']);
  assert.deepEqual(lists(h).map(l => l.name), ['Changes']);
}));

// ------------------------------------------------------------------ conflicts and operations in progress

test('Merge… (Resolve) opens the Conflicts dialog with the conflicting files', () => withHarness(async h => {
  assert.equal(state(h).repos[0].head.operation, 'merge');
  await act(h, 'resolve', ['a.txt']);
  const dialog = h.panel('ideaGit.conflicts');
  await dialog.send({ type: 'ready' });
  assert.match(JSON.stringify(dialog.webview.posted), /"path":"a\.txt"/);
}, conflict));

test('Resolve link of the repository opens the Conflicts dialog', () => withHarness(async h => {
  await act(h, 'resolve', [], { repo: h.root });
  assert.ok(h.panel('ideaGit.conflicts'));
}, conflict));

test('Accept Yours resolves the conflict with the local version', () => withHarness(async h => {
  await act(h, 'acceptYours', ['a.txt']);
  assert.equal(h.read('a.txt'), A);
  assert.equal(h.git('ls-files', '-u'), '');
  assert.deepEqual(h.changes().filter(c => c.startsWith('conflict')), []);
}, conflict));

test('Accept Theirs resolves the conflict with the incoming version', () => withHarness(async h => {
  await act(h, 'acceptTheirs', ['a.txt']);
  assert.equal(h.read('a.txt'), A.replace('a1 changed', 'a1 other'));
  assert.equal(h.git('ls-files', '-u'), '');
  assert.deepEqual(h.changes(), ['modified a.txt']);
}, conflict));

test('Continue is refused while there are conflicts', () => withHarness(async h => {
  const head = h.rev();
  await act(h, 'continue', [], { repo: h.root });
  assert.equal(h.rev(), head);
  assert.deepEqual(ui.messages(), ['Cannot continue the merge: resolve the conflicts first']);
  assert.ok(h.panel('ideaGit.conflicts'));
}, conflict));

test('Continue concludes the merge once the conflicts are resolved', () => withHarness(async h => {
  await act(h, 'acceptTheirs', ['a.txt']);
  await act(h, 'continue', [], { repo: h.root });
  assert.match(h.subjects()[0], /^Merge branch 'other'/);
  assert.equal(h.git('rev-parse', 'HEAD^2'), h.rev('other'));
  assert.equal(h.status(), '');
  assert.equal(state(h).repos[0].head.operation, 'none');
  assert.deepEqual(ui.messages(), ['Merge successful']);
}, conflict));

test('Abort aborts the merge after confirmation', () => withHarness(async h => {
  await act(h, 'abort', [], { repo: h.root });
  assert.equal(h.exists('.git/MERGE_HEAD'), true, 'cancelled');
  const prompt = ui.last('message')!;
  assert.deepEqual([prompt.title, prompt.modal, prompt.items], ['Abort Merge', true, ['Abort']]);
  ui.answer('Abort');
  await act(h, 'abort', [], { repo: h.root });
  assert.equal(h.exists('.git/MERGE_HEAD'), false);
  assert.equal(h.read('a.txt'), A);
  assert.equal(h.status(), '');
  assert.deepEqual(h.changes(), []);
  assert.deepEqual(stub.state.statusMessages, ['Merge aborted']);
}, conflict));

// ------------------------------------------------------------------ the commit that concludes a merge

/** The merge of `other` brought o.txt and stopped on a.txt; the conflict is resolved with their version. */
async function resolvedMerge(h: Harness): Promise<void> {
  await act(h, 'acceptTheirs', ['a.txt']);
  assert.deepEqual(h.changes(), ['added o.txt', 'modified a.txt']);
}
const mergeWithMore: Fixture = {
  setup: ({ git, write }) => {
    git('checkout', '-q', '-b', 'other', 'v1');
    write('a.txt', A.replace('a1 changed', 'a1 other'));
    write('o.txt', 'other\n');
    git('add', '.');
    git('commit', '-q', '-m', 'other change');
    git('checkout', '-q', 'main');
    try { git('merge', 'other'); } catch { /* conflict expected */ }
  },
};

test('Commit during a merge with all changes checked concludes the merge without asking', () => withHarness(async h => {
  await resolvedMerge(h);
  await commit(h, 'merge other', ['a.txt', 'o.txt']);
  assert.equal(h.git('rev-parse', 'HEAD^2'), h.rev('other'));
  assert.equal(h.status(), '');
  assert.deepEqual(ui.messages(), ['2 files committed: merge other']);
}, mergeWithMore));

test('Commit during a merge leaves the unchecked files out, after asking', () => withHarness(async h => {
  await resolvedMerge(h);
  const head = h.rev();
  await commit(h, 'merge other', ['a.txt']);
  const ask = ui.last('message')!;
  assert.deepEqual([ask.title, ask.modal, ask.items], ['Changes Excluded from Merge Commit', true, ['Commit Anyway']]);
  assert.match(ask.detail!, /Exclude these changed files from the merge commit\?\n\no\.txt$/);
  assert.equal(h.rev(), head, 'cancelled');

  ui.answer('Commit Anyway');
  await commit(h, 'merge other', ['a.txt']);
  assert.equal(h.git('rev-parse', 'HEAD^2'), h.rev('other'));
  assert.equal(h.git('show', '--format=', '--name-only', '-m', '--first-parent', 'HEAD'), 'a.txt');
  assert.equal(h.status(), 'A  o.txt', 'what was left out is still there, staged');
  assert.deepEqual(h.changes(), ['added o.txt']);
  assert.equal(state(h).repos[0].head.operation, 'none');
}, mergeWithMore));

test('Commit on a detached HEAD warns that the commit will be on no branch', () => withHarness(async h => {
  h.git('checkout', '-q', '--detach');
  await edit(h, { 'a.txt': 'x\n' });
  const head = h.rev();
  await commit(h, 'detached work', ['a.txt']);
  const ask = ui.last('message')!;
  assert.deepEqual([ask.title, ask.modal, ask.items], ['Commit on a Detached HEAD', true, ['Commit Anyway']]);
  assert.equal(ask.detail, 'The HEAD is detached: the commit will be on no branch, and is left behind when a branch is checked out. To keep it, create a branch from it.');
  assert.equal(h.rev(), head, 'cancelled');
  assert.equal(h.status(), ' M a.txt');

  ui.answer('Commit Anyway');
  await commit(h, 'detached work', ['a.txt']);
  assert.equal(h.git('log', '-1', '--format=%s'), 'detached work');
  assert.equal(h.git('rev-parse', 'HEAD^'), head);
  assert.equal(h.rev('main'), head, 'the branch stays');
}));

test('Commit on a branch, and while a rebase is stopped, does not warn', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n' });
  await commit(h, 'on main', ['a.txt']);
  assert.deepEqual(ui.messages(), ['1 file committed: on main']);

  // a rebase stopped to edit a commit: the HEAD is detached, the commit ends up on the branch
  h.git('-c', 'sequence.editor=sed -i 1s/^pick/edit/', 'rebase', '-q', '-i', 'HEAD~1');
  await edit(h, { 'b.txt': 'y\n' });
  assert.deepEqual([state(h).repos[0].head.branch, state(h).repos[0].head.operation], [undefined, 'rebase']);
  await commit(h, 'while rebasing', ['b.txt']);
  assert.deepEqual(ui.messages().slice(1), ['1 file committed: while rebasing']);
}));

test('Shelve… of files of several kinds asks once and names the number of files', () => withHarness(async h => {
  await edit(h, { 'a.txt': 'x\n', 'b.txt': 'y\n', 'new.txt': 'n\n' });
  ui.answer('three');
  await act(h, 'shelve', ['a.txt', 'b.txt', 'new.txt']);
  assert.equal(ui.last('input')!.prompt, 'Name of the shelved changes (3 files)');
  assert.equal(h.status(), '');
}));
