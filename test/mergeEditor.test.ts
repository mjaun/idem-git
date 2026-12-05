// The three-pane merge editor (idemGit.merge.editor = threePane, the default): Yours | Result | Theirs as regular
// editors. The tests act like the user: CodeLens actions, the title bar commands, typing, undo, closing tabs.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withHarness, ui, stub, Harness, Fixture, settle } from './harness';
import { stopped } from './commands.util';

const lines = (...l: string[]) => l.join('\n') + '\n';
const BASE = lines('one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten');
// main changes "two" and "nine", topic changes "five", adds a line after "seven" and changes "nine" too
const MAIN = lines('one', 'two main', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine main', 'ten');
const TOPIC = lines('one', 'two', 'three', 'four', 'five topic', 'six', 'seven', 'seven and a half', 'eight', 'nine topic', 'ten');

const threeWay: Fixture = {
  setup: ({ git, write }) => {
    write('m.txt', BASE); git('add', '.'); git('commit', '-q', '-m', 'add m');
    git('checkout', '-q', '-b', 'topic'); write('m.txt', TOPIC); git('commit', '-q', '-am', 'topic m');
    git('checkout', '-q', 'main'); write('m.txt', MAIN); git('commit', '-q', '-am', 'main m');
  },
};

interface Merge {
  left: stub.StubEditor; result: stub.StubEditor; right: stub.StubEditor;
  /** CodeLens actions of a pane as "line: title | title". */
  lenses(pane: 'left' | 'result' | 'right'): Promise<string[]>;
  /** Clicks a CodeLens action. */
  click(pane: 'left' | 'result' | 'right', line: number, title: string): Promise<void>;
  /** Runs a title bar / palette command of the merge editor. */
  run(command: string): Promise<void>;
  text(): string;
  status(): string;
}

/** Stops a merge (or rebase) of topic on conflicts and opens m.txt from the Conflicts dialog. */
async function openMerge(h: Harness, op: 'merge' | 'rebase' = 'merge', newWindow = false): Promise<Merge> {
  stub.control.setConfig('idemGit.merge.newWindow', newWindow);
  await stopped(h, op, 'topic');
  await h.run('idemGit.resolveConflicts', h.root);
  const page = h.panel('idemGit.conflicts');
  await page.send({ type: 'ready' });
  await page.send({ type: 'merge', path: 'm.txt' });
  const editor = (scheme: string) => {
    const e = stub.window.visibleTextEditors.find(x => x.document.uri.scheme === scheme);
    assert.ok(e, `no ${scheme} editor; open: ${stub.window.visibleTextEditors.map(x => x.document.uri.scheme)}`);
    return e;
  };
  const m: Merge = {
    left: editor('idem-git-merge-left'), result: editor('file'), right: editor('idem-git-merge-right'),
    async lenses(pane) {
      const byLine = new Map<number, string[]>();
      for (const l of await stub.control.codeLenses(m[pane].document)) byLine.set(l.line, [...byLine.get(l.line) ?? [], l.title]);
      return [...byLine].map(([line, titles]) => `${line}: ${titles.join(' | ')}`);
    },
    async click(pane, line, title) {
      const lens = (await stub.control.codeLenses(m[pane].document)).find(l => l.line === line && l.title === title);
      assert.ok(lens, `no "${title}" at line ${line} of ${pane}; there: ${await m.lenses(pane)}`);
      await lens.run();
      await settle();
    },
    async run(command) { await h.run(`idemGit.mergeEditor.${command}`); },
    text: () => m.result.document.getText(),
    status: () => stub.state.statusBarItems.find(i => /Merge:/.test(i.text) && i.visible)?.text ?? '',
  };
  return m;
}

type Mark = 'pending' | 'done' | 'inner' | 'arrow';
/** The decorations of an editor of one sort, in the order of their lines. */
function marks(e: stub.StubEditor, mark: Mark): { range: stub.Range; hoverMessage?: stub.MarkdownString; icon?: string }[] {
  const sort = (o: Record<string, any>): Mark =>
    o.gutterIconPath ? 'arrow' : o.borderStyle === 'dotted' ? 'done' : o.isWholeLine ? 'pending' : 'inner';
  const icon = (o: Record<string, any>) => o.gutterIconPath ? Buffer.from((o.gutterIconPath as stub.Uri).path.split('base64,')[1], 'base64').toString() : undefined;
  return [...e.decorations].filter(([key]) => sort(stub.decorationTypes.get(key)!) === mark)
    .flatMap(([key, list]) => (list as { range: stub.Range; hoverMessage?: stub.MarkdownString }[]).map(d => ({ ...d, icon: icon(stub.decorationTypes.get(key)!) })))
    .sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
/** The lines of the changes a pane highlights (those that are not done). */
const decorated = (e: stub.StubEditor) => marks(e, 'pending').map(d => d.range.start.line);
/** The lines with the dotted outline of a change that is done. */
const outlined = (e: stub.StubEditor) => [...new Set(marks(e, 'done').map(d => d.range.start.line))];
/** The highlighted words of a pane as "line: word". */
const words = (e: stub.StubEditor) => marks(e, 'inner').map(d => `${d.range.start.line}: ${e.document.lineAt(d.range.start.line).text.slice(d.range.start.character, d.range.end.character)}`);
/** The links of the hover of the change at a line: title -> click. */
function hoverLinks(e: stub.StubEditor, line: number): Map<string, () => Promise<unknown>> {
  const d = marks(e, 'pending').find(x => x.range.start.line <= line && line <= x.range.end.line);
  const out = new Map<string, () => Promise<unknown>>();
  for (const m of (d?.hoverMessage?.value ?? '').matchAll(/\[([^\]]+)\]\(command:([\w.]+)\?(\S+) "[^"]*"\)/g)) {
    out.set(m[1], () => stub.commands.executeCommand(m[2], ...JSON.parse(decodeURIComponent(m[3]))));
  }
  return out;
}
const open = () => stub.window.visibleTextEditors.map(e => e.document.uri.scheme).sort();

test('Merge… opens Yours | Result | Theirs; the result starts as the common ancestor', () => withHarness(async h => {
  const m = await openMerge(h);
  assert.deepEqual(stub.control.executed('_open.mergeEditor'), []);
  assert.deepEqual(stub.control.executed('vscode.setEditorLayout')[0], [{ orientation: 0, groups: [{}, {}, {}] }]);
  assert.deepEqual([m.left.viewColumn, m.result.viewColumn, m.right.viewColumn], [1, 2, 3]);
  assert.equal(stub.window.activeTextEditor, m.result);
  assert.deepEqual([m.left.document.getText(), m.text(), m.right.document.getText()], [MAIN, BASE, TOPIC]);
  assert.deepEqual([m.left.document.uri.path, m.right.document.uri.path], ['/Yours (main) · m.txt', '/Theirs (topic) · m.txt']);
  assert.equal(m.result.document.uri.fsPath, h.abs('m.txt'));
  assert.equal(m.status(), '$(git-merge) Merge: 3 changes, 1 conflict');
  // every pane marks the changes of its side; the result marks all of them
  assert.deepEqual([decorated(m.left), decorated(m.result), decorated(m.right)], [[1, 8], [1, 4, 7, 8], [4, 7, 9]]);
  assert.deepEqual(await m.lenses('left'), ['1: Accept » | Ignore', '8: Accept » | Ignore']);
  assert.deepEqual(await m.lenses('right'), ['4: « Accept | Ignore', '7: « Accept | Ignore', '9: « Accept | Ignore']);
  assert.deepEqual(await m.lenses('result'), ['1: Accept Yours | Ignore', '4: Accept Theirs | Ignore', '7: Accept Theirs | Ignore', '8: Accept Yours | Accept Theirs | Ignore']);
  // the caret is on the first change
  assert.equal(m.result.selection.active.line, 1);
}, threeWay));

test('Merge… twice shows the open merge instead of starting over', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.click('left', 1, 'Accept »');
  await h.panel('idemGit.conflicts').send({ type: 'merge', path: 'm.txt' });
  assert.deepEqual(open(), ['file', 'idem-git-merge-left', 'idem-git-merge-right']);
  assert.equal(stub.window.activeTextEditor!.document.getText().split('\n')[1], 'two main');
}, threeWay));

test('Apply All Non-Conflicting Changes takes the changes of both sides and leaves the conflict', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.run('applyNonConflicting');
  assert.equal(m.text(), lines('one', 'two main', 'three', 'four', 'five topic', 'six', 'seven', 'seven and a half', 'eight', 'nine', 'ten'));
  assert.equal(m.status(), '$(git-merge) Merge: No changes, 1 conflict');
  assert.deepEqual(await m.lenses('result'), ['9: Accept Yours | Accept Theirs | Ignore']);
  assert.deepEqual([decorated(m.left), decorated(m.result), decorated(m.right)], [[8], [9], [9]]);
  assert.equal(m.result.document.isDirty, true);
}, threeWay));

test('Apply Non-Conflicting Changes from one side only', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.run('applyNonConflictingRight');
  assert.equal(m.text(), lines('one', 'two', 'three', 'four', 'five topic', 'six', 'seven', 'seven and a half', 'eight', 'nine', 'ten'));
  assert.equal(m.status(), '$(git-merge) Merge: 1 change, 1 conflict');
  await m.run('applyNonConflictingLeft');
  assert.equal(m.status(), '$(git-merge) Merge: No changes, 1 conflict');
}, threeWay));

test('A conflict: the first accepted side replaces the lines, the second one is appended', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.click('result', 8, 'Accept Theirs');
  assert.equal(m.text().split('\n')[8], 'nine topic');
  assert.deepEqual((await m.lenses('result')).pop(), '8: Append Yours | Ignore');
  assert.deepEqual((await m.lenses('left')).pop(), '8: Append » | Ignore');
  assert.equal((await m.lenses('right')).length, 2, 'the right pane is done with the conflict');
  await m.click('left', 8, 'Append »');
  assert.deepEqual(m.text().split('\n').slice(8, 11), ['nine topic', 'nine main', 'ten']);
  assert.equal(m.status(), '$(git-merge) Merge: 3 changes, No conflicts');
}, threeWay));

test('Ignore leaves the result as it is', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.click('right', 4, 'Ignore');
  await m.click('result', 8, 'Ignore');
  assert.equal(m.text(), BASE);
  assert.equal(m.status(), '$(git-merge) Merge: 2 changes, No conflicts');
  assert.deepEqual(await m.lenses('result'), ['1: Accept Yours | Ignore', '7: Accept Theirs | Ignore']);
}, threeWay));

test('Accept / Ignore commands act on the change at the caret', () => withHarness(async h => {
  const m = await openMerge(h);
  stub.control.focus(m.result, 4);
  await m.run('acceptRight');
  assert.equal(m.text().split('\n')[4], 'five topic');
  stub.control.focus(m.left, 8);
  await m.run('ignore');
  assert.deepEqual((await m.lenses('result')).pop(), '8: Accept Theirs | Ignore');
  stub.control.focus(m.result, 0);
  await m.run('acceptLeft');
  assert.ok(stub.state.statusMessages.includes('No unresolved change at the caret'));
}, threeWay));

test('Next / Previous Change move the caret between the unresolved changes', () => withHarness(async h => {
  const m = await openMerge(h);
  const at = () => m.result.selection.active.line;
  await m.run('next');
  assert.equal(at(), 4);
  await m.run('next'); await m.run('next');
  assert.equal(at(), 8);
  await m.run('next');
  assert.ok(stub.state.statusMessages.includes('No more changes below'));
  await m.run('previous');
  assert.equal(at(), 7);
  await m.click('result', 4, 'Accept Theirs');
  await m.run('previous');
  assert.equal(at(), 1, 'the resolved change is skipped');
}, threeWay));

test('Typing in the result moves the changes below; undo of an accepted change makes it pending again', () => withHarness(async h => {
  const m = await openMerge(h);
  const doc = m.result.document;
  stub.control.edit(doc, new stub.Range(0, 0, 0, 0), '// header\n// more\n');
  assert.deepEqual(await m.lenses('result'), ['3: Accept Yours | Ignore', '6: Accept Theirs | Ignore', '9: Accept Theirs | Ignore', '10: Accept Yours | Accept Theirs | Ignore']);
  assert.deepEqual(decorated(m.result), [3, 6, 9, 10]);
  const before = doc.getText();
  await m.click('result', 9, 'Accept Theirs');
  assert.equal(doc.getText().split('\n')[9], 'seven and a half');
  assert.equal(m.status(), '$(git-merge) Merge: 2 changes, 1 conflict');
  // undo, as the editor reports it
  const after = doc.getText();
  stub.control.edit(doc, new stub.Range(9, 0, 10, 0), '', stub.TextDocumentChangeReason.Undo);
  assert.equal(doc.getText(), before);
  assert.equal(m.status(), '$(git-merge) Merge: 3 changes, 1 conflict');
  assert.deepEqual((await m.lenses('result')).slice(2), ['9: Accept Theirs | Ignore', '10: Accept Yours | Accept Theirs | Ignore']);
  // redo
  stub.control.edit(doc, new stub.Range(9, 0, 9, 0), 'seven and a half\n', stub.TextDocumentChangeReason.Redo);
  assert.equal(doc.getText(), after);
  assert.equal(m.status(), '$(git-merge) Merge: 2 changes, 1 conflict');
  assert.deepEqual((await m.lenses('result')).slice(2), ['11: Accept Yours | Accept Theirs | Ignore']);
}, threeWay));

test('Scrolling one pane scrolls the others to the corresponding lines', () => withHarness(async h => {
  const m = await openMerge(h);
  const top = (e: stub.StubEditor) => e.visibleRanges[0].start.line;
  await new Promise(r => setTimeout(r, 300)); // opening scrolled to the first change
  // VS Code reveals a line below the room it keeps for sticky scroll: the panes are at the same line all the same
  stub.control.setConfig('editor.codeLens', false);
  stub.control.scroll(m.right, 3);
  assert.deepEqual([top(m.left), top(m.result)], [3, 3]);
  await new Promise(r => setTimeout(r, 300));
  stub.control.scroll(m.right, 0);
  // rows of actions in that room take the place of lines (the stub has no such rows: it ends a line higher for each)
  stub.control.setConfig('editor.codeLens', true);
  await new Promise(r => setTimeout(r, 300));
  stub.control.scroll(m.right, 3);
  assert.deepEqual([await m.lenses('left'), top(m.left)], [['1: Accept » | Ignore', '8: Accept » | Ignore'], 2]);
  await new Promise(r => setTimeout(r, 300));
  stub.control.setConfig('editor.stickyScroll.enabled', false);
  stub.control.scroll(m.right, 9);            // "nine topic"
  assert.deepEqual([top(m.left), top(m.result)], [8, 8]);
  await new Promise(r => setTimeout(r, 300)); // another pane takes over once the first one has come to rest
  stub.control.scroll(m.left, 0);
  assert.deepEqual([top(m.result), top(m.right)], [0, 0]);
}, threeWay));

test('Moving the caret scrolls the other panes horizontally to its column', () => withHarness(async h => {
  stub.control.setConfig('editor.stickyScroll.enabled', false);
  const m = await openMerge(h);
  await new Promise(r => setTimeout(r, 300));
  const at = (e: stub.StubEditor) => e.revealed && [e.revealed.start.line, e.revealed.start.character];
  const caret = (e: stub.StubEditor, line: number, character: number) => {
    m.left.revealed = m.result.revealed = m.right.revealed = undefined;
    stub.control.select(e, new stub.Selection(new stub.Position(line, character), new stub.Position(line, character)));
  };
  stub.control.focus(m.right);
  caret(m.right, 9, 3);   // "nin|e topic": "nine main" on the left, "nine" in the result
  assert.deepEqual([at(m.left), at(m.result), at(m.right)], [[8, 3], [8, 3], undefined]);
  // a line that is too short for the column: the longest line on screen stands in
  caret(m.right, 7, 14);  // "seven and a ha|lf": "nine main" on the left; nothing longer than "eight" in the result
  assert.deepEqual([at(m.left), at(m.result)], [[8, 9], [7, 5]]);
  caret(m.right, 9, 0);   // back to the start of the line
  assert.deepEqual([at(m.left), at(m.result)], [[8, 0], [8, 0]]);
  // only the pane with the focus leads
  caret(m.left, 0, 3);
  assert.deepEqual([at(m.left), at(m.result), at(m.right)], [undefined, undefined, undefined]);
  // panes that follow vertically stay at the column (revealing their first line alone would scroll them to its start)
  caret(m.right, 9, 3);
  m.left.revealed = m.result.revealed = undefined;
  stub.control.scroll(m.right, 2);
  assert.deepEqual([m.left.visibleRanges[0].start.line, at(m.left), at(m.result)], [2, [8, 3], [8, 3]]);
}, threeWay));

test('The line that shows the column is away from the edges of a pane, which scrolls vertically for a line there', () => withHarness(async h => {
  const m = await openMerge(h);
  await new Promise(r => setTimeout(r, 300));
  const top = (e: stub.StubEditor) => e.visibleRanges[0].start.line;
  stub.control.scroll(m.right, 0);            // 31 lines high
  stub.control.focus(m.right);
  // five lines are kept free above a revealed line (sticky scroll): the seventh line is the first safe one
  stub.control.select(m.right, new stub.Selection(new stub.Position(1, 2), new stub.Position(1, 2)));
  assert.deepEqual([top(m.left), m.left.revealed?.start.line, top(m.result), m.result.revealed?.start.line], [0, 6, 0, 6]);
}, threeWay));

test('Resolving everything offers Apply: the result is saved and staged, the panes close, the merge can be committed', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.run('applyNonConflicting');
  ui.answer('Apply', 'Commit Merge');
  await m.click('result', 9, 'Accept Yours');
  await m.click('result', 9, 'Ignore');
  await settle();
  const merged = lines('one', 'two main', 'three', 'four', 'five topic', 'six', 'seven', 'seven and a half', 'eight', 'nine main', 'ten');
  assert.ok(ui.messages().includes('All changes have been processed. Save the result and mark the file as resolved?'));
  assert.equal(h.read('m.txt'), merged);
  assert.deepEqual(open(), []);
  assert.equal(h.exists('.git/MERGE_HEAD'), false);
  assert.equal(h.git('show', 'HEAD:m.txt') + '\n', merged);
  assert.equal(h.git('log', '-1', '--format=%P').split(' ').length, 2);
}, threeWay));

test('Apply with changes left asks first', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.click('left', 1, 'Accept »');
  ui.answer(undefined);
  await m.run('apply');
  const asked = ui.last('message')!;
  assert.deepEqual([asked.title, asked.detail, asked.modal, asked.items], ['There are 2 unprocessed changes and 1 unresolved conflict left.', 'Apply the result as it is and mark the file as resolved?', true, ['Apply']]);
  assert.equal(h.status(), 'UU m.txt');
  assert.deepEqual(open().length, 3);
  ui.answer('Apply');
  await m.run('apply');
  assert.equal(h.read('m.txt'), lines('one', 'two main', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'));
  assert.equal(h.status(), 'M  m.txt');
  assert.deepEqual(open(), []);
}, threeWay));

test('Cancel Merge of This File restores the file with the conflict markers and closes the panes', () => withHarness(async h => {
  const m = await openMerge(h);
  const conflicted = h.read('m.txt');
  assert.match(conflicted, /^<<<<<<< HEAD$/m);
  await m.run('applyNonConflicting');
  await m.result.document.save();
  assert.doesNotMatch(h.read('m.txt'), /<<<<<<</);
  ui.answer(undefined);
  await m.run('cancel');
  assert.deepEqual(open().length, 3, 'not confirmed: the merge goes on');
  ui.answer('Cancel Merge');
  await m.run('cancel');
  assert.equal(h.read('m.txt'), conflicted);
  assert.deepEqual(open(), []);
  assert.equal(h.status(), 'UU m.txt');
}, threeWay));

test('Closing the result pane ends the merge of the file: the side panes close, the file stays in conflict', () => withHarness(async h => {
  const m = await openMerge(h);
  stub.control.closeTab(m.result.document.uri);
  await settle();
  assert.deepEqual(open(), []);
  assert.equal(h.status(), 'UU m.txt');
  assert.deepEqual(await stub.control.codeLenses(m.result.document), []);
  assert.equal(m.status(), '');
}, threeWay));

test('When the merge is aborted behind its back the panes close and the status bar item goes away', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.run('applyNonConflicting');
  assert.notEqual(m.status(), '');
  h.git('merge', '--abort');
  await h.refresh();
  assert.deepEqual(open(), []);
  assert.equal(m.status(), '');
  assert.equal(h.read('m.txt'), MAIN);
  assert.equal(h.status(), '');
  assert.deepEqual(await stub.control.codeLenses(m.result.document), []);
  assert.match(stub.state.statusMessages.at(-1)!, /^The merge of m\.txt was closed/);
}, threeWay));

test('When the conflict is resolved outside of the merge the panes close; the file is left as it is', () => withHarness(async h => {
  await openMerge(h);
  h.write('m.txt', TOPIC);
  h.git('add', 'm.txt');
  await h.refresh();
  assert.deepEqual(open(), []);
  assert.equal(h.read('m.txt'), TOPIC);
  assert.equal(h.status(), 'M  m.txt');
}, threeWay));

test('A file that was open before the merge stays open afterwards', () => withHarness(async h => {
  await h.open('m.txt');
  const m = await openMerge(h);
  ui.answer('Apply');
  await m.run('apply');
  assert.deepEqual(open(), ['file']);
  assert.equal(h.status(), 'M  m.txt');
}, threeWay));

test('During a rebase Yours is the commit being rebased', () => withHarness(async h => {
  const m = await openMerge(h, 'rebase');
  assert.deepEqual([m.left.document.getText(), m.text(), m.right.document.getText()], [MAIN, BASE, TOPIC]);
  assert.deepEqual([m.left.document.uri.path, m.right.document.uri.path], ['/Yours (main) · m.txt', '/Theirs (topic) · m.txt']);
}, threeWay));

test('A window of its own is used only when it can be: otherwise the panes open in the current window', () => withHarness(async h => {
  // the stub has no other windows
  const m = await openMerge(h, 'merge', true);
  assert.equal(stub.control.executed('workbench.action.newEmptyEditorWindow').length, 1);
  assert.deepEqual([m.left.viewColumn, m.result.viewColumn, m.right.viewColumn], [1, 2, 3]);
  assert.equal(m.status(), '$(git-merge) Merge: 3 changes, 1 conflict');
}, threeWay));

test('With the built-in merge editor configured the three panes are not used', () => withHarness(async h => {
  stub.control.setConfig('idemGit.merge.editor', 'builtin');
  await stopped(h, 'merge', 'topic');
  await h.run('idemGit.resolveConflicts', h.root);
  const page = h.panel('idemGit.conflicts');
  await page.send({ type: 'ready' });
  await page.send({ type: 'merge', path: 'm.txt' });
  assert.equal(stub.control.executed('_open.mergeEditor').length, 1);
  assert.deepEqual(open(), []);
}, threeWay));

// ------------------------------------------------------------------ closer to IDEA's merge window

// main changes a word of "alpha" and of "gamma", topic another word of "gamma" and rewrites "delta"
const WORDS_BASE = lines('alpha(one, two)', 'beta', 'gamma(one, two)', 'beta', 'delta');
const WORDS_MAIN = lines('alpha(one, 2)', 'beta', 'gamma(1, two)', 'beta', 'delta');
const WORDS_TOPIC = lines('alpha(one, two)', 'beta', 'gamma(one, 2)', 'beta', 'something else entirely');
const wordChanges: Fixture = {
  setup: ({ git, write }) => {
    write('m.txt', WORDS_BASE); git('add', '.'); git('commit', '-q', '-m', 'add m');
    git('checkout', '-q', '-b', 'topic'); write('m.txt', WORDS_TOPIC); git('commit', '-q', '-am', 'topic m');
    git('checkout', '-q', 'main'); write('m.txt', WORDS_MAIN); git('commit', '-q', '-am', 'main m');
  },
};

test('The changed words are highlighted within the lines of a change', () => withHarness(async h => {
  const m = await openMerge(h);
  // a side shows its words, the result the words of the common ancestor either side changes
  assert.deepEqual([words(m.left), words(m.right)], [['0: 2', '2: 1'], ['2: 2']]);
  assert.deepEqual(words(m.result), ['0: two', '2: one', '2: two']);
  // a line rewritten as a whole has no words to point at
  assert.deepEqual(decorated(m.right), [2, 4]);
  // typing in the lines of a change: the result does not have the ancestor's words there any more
  stub.control.edit(m.result.document, new stub.Range(0, 0, 0, 0), 'x');
  assert.deepEqual(words(m.result), ['2: one', '2: two']);
  // an accepted side is in the result: nothing left to compare with
  await m.click('result', 2, 'Accept Yours');
  assert.deepEqual(words(m.result), []);
  assert.deepEqual([words(m.left), words(m.right)], [['0: 2'], ['2: 2']]);
}, wordChanges));

test('A change that is done stays visible as an outline', () => withHarness(async h => {
  const m = await openMerge(h);
  assert.deepEqual([outlined(m.left), outlined(m.result), outlined(m.right)], [[], [], []]);
  await m.run('applyNonConflicting');
  assert.deepEqual([decorated(m.left), decorated(m.result), decorated(m.right)], [[8], [9], [9]]);
  assert.deepEqual([outlined(m.left), outlined(m.result), outlined(m.right)], [[1], [1, 4, 7], [4, 7]]);
  // one side of the conflict is done, the result is not
  await m.click('result', 9, 'Accept Yours');
  assert.deepEqual([outlined(m.left), outlined(m.result), outlined(m.right)], [[1, 8], [1, 4, 7], [4, 7]]);
  await m.click('right', 9, 'Ignore');
  assert.deepEqual([outlined(m.left), outlined(m.result), outlined(m.right)], [[1, 8], [1, 4, 7, 9], [4, 7, 9]]);
}, threeWay));

test('The actions of a change are in its hover too, and an arrow in the gutter of the side panes says so', () => withHarness(async h => {
  const m = await openMerge(h);
  assert.deepEqual([...hoverLinks(m.left, 1).keys()], ['Accept »', 'Ignore']);
  assert.deepEqual([...hoverLinks(m.right, 4).keys()], ['« Accept', 'Ignore']);
  assert.deepEqual([...hoverLinks(m.result, 8).keys()], ['Accept Yours', 'Accept Theirs', 'Ignore']);
  assert.deepEqual([...hoverLinks(m.result, 0).keys()], [], 'no change at this line');
  const trusted = marks(m.left, 'pending')[0].hoverMessage!.isTrusted;
  assert.deepEqual(trusted, { enabledCommands: ['idemGit.mergeEditor.chunk'] });
  const arrows = (e: stub.StubEditor) => marks(e, 'arrow').map(d => `${d.range.start.line}: ${/M3 4l4 4/.test(d.icon!) ? '»' : /M13 4L9 8/.test(d.icon!) ? '«' : '↓'}`);
  assert.deepEqual([arrows(m.left), arrows(m.result), arrows(m.right)], [['1: »', '8: »'], [], ['4: «', '7: «', '9: «']]);
  // the links do what the CodeLens actions do
  await hoverLinks(m.right, 4).get('« Accept')!();
  await settle();
  assert.equal(m.text().split('\n')[4], 'five topic');
  await hoverLinks(m.result, 8).get('Accept Theirs')!();
  await settle();
  assert.deepEqual([...hoverLinks(m.result, 8).keys()], ['Append Yours', 'Ignore']);
  assert.deepEqual(arrows(m.left), ['1: »', '8: ↓'], 'the other side of the conflict would be appended');
  await hoverLinks(m.left, 8).get('Ignore')!();
  await settle();
  assert.deepEqual([...hoverLinks(m.left, 8).keys()], []);
}, threeWay));

test('Accept and Ignore at the caret have keys', () => {
  const pkg = JSON.parse(require('node:fs').readFileSync('package.json', 'utf8'));
  const keys = Object.fromEntries(pkg.contributes.keybindings.filter((k: any) => /mergeEditor/.test(k.command)).map((k: any) => [k.command.split('.').pop(), `${k.key} @ ${k.when}`]));
  const when = 'idemGit.inMergeEditor && editorTextFocus';
  assert.deepEqual(keys, {
    acceptLeft: `ctrl+alt+r @ ${when}`, acceptRight: `ctrl+alt+a @ ${when}`, ignore: `ctrl+alt+x @ ${when}`,
    next: `f7 @ ${when}`, previous: `shift+f7 @ ${when}`,
  });
});

test('Undo does not go back behind the start of the merge', () => withHarness(async h => {
  const m = await openMerge(h);
  const conflicted = h.read('m.txt');
  assert.match(conflicted, /^<<<<<<< HEAD$/m);
  const doc = m.result.document;
  await m.click('left', 1, 'Accept »');
  // undo of the accepted change, then of the edit that put the common ancestor into the result
  stub.control.edit(doc, new stub.Range(1, 0, 1, 8), 'two', stub.TextDocumentChangeReason.Undo);
  assert.equal(m.status(), '$(git-merge) Merge: 3 changes, 1 conflict');
  stub.control.edit(doc, new stub.Range(0, 0, doc.lineCount - 1, 0), conflicted, stub.TextDocumentChangeReason.Undo);
  await settle();
  assert.equal(stub.control.executed('redo').length, 1);
  assert.equal(m.text(), BASE, 'the result is the common ancestor again');
  assert.ok(stub.state.statusMessages.includes('The merge starts here: there is nothing more to undo'));
  assert.equal(m.status(), '$(git-merge) Merge: 3 changes, 1 conflict');
  assert.deepEqual(decorated(m.result), [1, 4, 7, 8]);
  // and the merge goes on
  await m.click('left', 1, 'Accept »');
  assert.equal(m.text().split('\n')[1], 'two main');
}, threeWay));

// Closing the window of the merge: VS Code closes the side panes and moves the result, which has unsaved
// changes, into the main window.
async function closeWindow(m: Merge): Promise<void> {
  stub.control.closeTab(m.left.document.uri);
  stub.control.closeTab(m.right.document.uri);
  await new Promise(r => setTimeout(r, 400));
  await settle();
}

test('Closing the window of a merge nothing was done in cancels it: the result does not stay behind', () => withHarness(async h => {
  const m = await openMerge(h);
  const conflicted = h.read('m.txt');
  await closeWindow(m);
  assert.deepEqual(open(), []);
  assert.equal(ui.messages().some(t => /was closed/.test(t)), false, 'nothing is asked');
  assert.equal(h.read('m.txt'), conflicted);
  assert.equal(h.status(), 'UU m.txt');
  assert.equal(m.status(), '');
  assert.match(stub.state.statusMessages.at(-1)!, /^The merge of m\.txt was cancelled/);
}, threeWay));

test('Closing the window of a merge with resolved changes asks: Cancel Merge puts the file back', () => withHarness(async h => {
  const m = await openMerge(h);
  const conflicted = h.read('m.txt');
  await m.run('applyNonConflicting');
  ui.answer('Cancel Merge');
  await closeWindow(m);
  const asked = ui.last('message')!;
  assert.deepEqual([asked.title, asked.modal, asked.items], ['The merge of m.txt was closed', true, ['Apply', 'Continue Merging', 'Cancel Merge']]);
  assert.equal(asked.detail, '1 change is not resolved. Apply saves the result and marks the file as resolved; Cancel Merge puts the file back as it was, with its conflict markers.');
  assert.deepEqual(open(), []);
  assert.equal(h.read('m.txt'), conflicted);
  assert.equal(h.status(), 'UU m.txt');
}, threeWay));

test('Closing the window of a merge with resolved changes asks: Apply marks the file as resolved', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.run('applyNonConflicting');
  ui.answer('Apply');
  await closeWindow(m);
  assert.deepEqual(open(), []);
  assert.equal(h.read('m.txt'), lines('one', 'two main', 'three', 'four', 'five topic', 'six', 'seven', 'seven and a half', 'eight', 'nine', 'ten'));
  assert.equal(h.status(), 'M  m.txt');
}, threeWay));

test('Closing the window of a merge with resolved changes asks: without an answer the merge goes on in the main window', () => withHarness(async h => {
  const m = await openMerge(h);
  await m.run('applyNonConflicting');
  const text = m.text();
  for (const answer of [undefined, 'Continue Merging']) {
    ui.answer(answer);
    await closeWindow(m);
    assert.deepEqual(open(), ['file', 'idem-git-merge-left', 'idem-git-merge-right']);
    assert.equal(stub.control.executed('workbench.action.newEmptyEditorWindow').length, 0);
    assert.equal(m.text(), text);
    assert.equal(m.status(), '$(git-merge) Merge: No changes, 1 conflict');
    m.left = stub.window.visibleTextEditors.find(e => e.document.uri.scheme === 'idem-git-merge-left')!;
    m.right = stub.window.visibleTextEditors.find(e => e.document.uri.scheme === 'idem-git-merge-right')!;
    assert.deepEqual([decorated(m.left), decorated(m.right)], [[8], [9]]);
  }
  // the merge works as before
  await m.click('left', 8, 'Accept »');
  assert.equal(m.text().split('\n')[9], 'nine main');
}, threeWay));

test('Closing one side pane leaves the merge alone', () => withHarness(async h => {
  const m = await openMerge(h);
  stub.control.closeTab(m.left.document.uri);
  await new Promise(r => setTimeout(r, 400));
  assert.deepEqual(open(), ['file', 'idem-git-merge-right']);
  assert.equal(m.status(), '$(git-merge) Merge: 3 changes, 1 conflict');
}, threeWay));
