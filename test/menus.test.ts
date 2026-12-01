// Context menu entries that cannot be used in the current state are disabled: the rules of the Log's
// own menus, and the context keys the `enablement` of the commands in package.json refers to.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withHarness, stub, ui } from './harness';
import { conflicting, pause } from './commands.util';
import { commitMenuState, commitMenuWhy, fileMenuState, refMenuState } from '../webview/log/menuState';
import { kb } from '../webview/shared/format';

test('Shortcut hints of the pages are written as the platform writes them', () => {
  assert.equal(kb('Ctrl+Alt+Z', false), 'Ctrl+Alt+Z');
  assert.deepEqual(['Ctrl+Alt+Z', 'Ctrl+D', 'Ctrl+Enter', 'Del', 'F4', 'Ctrl+Shift+K'].map(s => kb(s, true)), ['⌥⌘Z', '⌘D', '⌘↩', '⌦', 'F4', '⇧⌘K']);
});
import type { LogRepoInfo } from '../src/protocol';
import type { Commit, HeadInfo, Ref } from '../src/git/types';

const context = (key: string) => stub.control.executed('setContext').filter(a => a[0] === key).map(a => a[1]).pop();
/** Names of the entries that are enabled. */
const enabled = (state: Record<string, boolean>) => Object.keys(state).filter(k => state[k]).sort();

const commit = (hash: string, ...parents: string[]): Commit =>
  ({ hash, parents, author: 'A', email: 'a@x', authorDate: 0, committer: 'A', committerEmail: 'a@x', commitDate: 0, subject: hash });
const info = (head: Partial<HeadInfo>, extra: Partial<LogRepoInfo> = {}): LogRepoInfo => ({
  root: '/r', name: 'r', color: '#808080', refs: [], remotes: ['origin'], favorites: [], hasChanges: true, ...extra,
  head: { branch: 'main', hash: 'c3', ahead: 0, behind: 0, operation: 'none', ...head },
});
const local = (name: string, extra: Partial<Ref> = {}): Ref => ({ name, fullName: `refs/heads/${name}`, type: 'local', hash: 'b1', ...extra });

// ------------------------------------------------------------------ the Log's commit menu

test('Log menu › a commit of the current branch offers everything but to merge it or rebase onto it', () => {
  const state = commitMenuState(info({}), { commits: [commit('c2', 'c1')], allInHead: true, rewritable: true });
  assert.deepEqual(enabled(state), ['checkoutRevision', 'cherryPick', 'compareWithHead', 'compareWithLocal', 'drop', 'fixup', 'interactiveRebase', 'newBranch', 'newTag',
    'pushUpTo', 'reset', 'revert', 'reword', 'squash']);
});

test('Log menu › a commit of another branch is merged into the current branch, which is rebased onto it', () => {
  const other = { commits: [commit('x1', 'c1')], allInHead: false, rewritable: false };
  const state = commitMenuState(info({}), other);
  assert.deepEqual([state.mergeCommit, state.rebaseOnto], [true, true]);
  const two = commitMenuState(info({}), { ...other, commits: [commit('x2', 'x1'), commit('x1', 'c1')] });
  assert.deepEqual([two.mergeCommit, two.rebaseOnto], [false, false]);
});

test('Log menu › commits behind a merge commit or of another branch cannot be rewritten', () => {
  for (const sel of [{ allInHead: true, rewritable: false }, { allInHead: false, rewritable: false }]) {
    const state = commitMenuState(info({}), { commits: [commit('x', 'w')], ...sel });
    assert.deepEqual([state.reword, state.fixup, state.drop, state.squash, state.interactiveRebase], [false, false, false, false, false]);
    assert.equal(state.pushUpTo, sel.allInHead);
    assert.equal(state.cherryPick, true);
  }
  // the last commit is amended, so its message can be edited although it is a merge commit
  const merge = commitMenuState(info({}), { commits: [commit('c3', 'c2', 'x')], allInHead: true, rewritable: false });
  assert.deepEqual([merge.reword, merge.revert], [true, false]);
});

test('Log menu › Fixup needs local changes, Push All up to Here a remote', () => {
  const sel = { commits: [commit('c2', 'c1')], allInHead: true, rewritable: true };
  assert.equal(commitMenuState(info({}, { hasChanges: false }), sel).fixup, false);
  assert.equal(commitMenuState(info({}, { remotes: [] }), sel).pushUpTo, false);
});

test('Log menu › Push All up to Here is disabled for a commit the upstream branch has already', () => {
  const sel = { commits: [commit('c2', 'c1')], allInHead: true, rewritable: true };
  assert.equal(commitMenuState(info({}), sel).pushUpTo, true);
  assert.equal(commitMenuState(info({}), { ...sel, pushed: true }).pushUpTo, false);
  assert.equal(commitMenuWhy(info({ upstream: 'origin/main' }), { ...sel, pushed: true }).pushUpTo, 'Nothing to push: origin/main has the commit already');
});

test('Log menu › nothing is rewritten, merged or rebased while an operation is in progress', () => {
  const sel = { commits: [commit('c3', 'c2')], allInHead: true, rewritable: true };
  for (const operation of ['merge', 'cherry-pick', 'revert', 'rebase'] as const) {
    const state = commitMenuState(info({ operation }), sel);
    const other = commitMenuState(info({ operation }), { ...sel, allInHead: false, rewritable: false });
    assert.deepEqual([state.reword, state.fixup, state.drop, state.interactiveRebase, other.rebaseOnto, other.mergeCommit],
      [false, false, false, false, false, false], operation);
    // commits can be applied while a rebase is stopped
    assert.deepEqual([state.cherryPick, state.revert], [operation === 'rebase', operation === 'rebase'], operation);
    assert.equal(state.reset, true);
  }
});

test('Log menu › a detached HEAD has no branch to rebase and is not checked out again', () => {
  const state = commitMenuState(info({ branch: undefined }), { commits: [commit('c3', 'c2')], allInHead: true, rewritable: true });
  assert.deepEqual([state.rebaseOnto, state.checkoutRevision], [false, false]);
  const other = commitMenuState(info({ branch: undefined }), { commits: [commit('x1', 'c1')], allInHead: false, rewritable: false });
  assert.deepEqual([other.rebaseOnto, other.mergeCommit], [false, true]); // a merge needs no branch
  assert.equal(commitMenuState(info({ branch: undefined }), { commits: [commit('c2', 'c1')], allInHead: true, rewritable: true }).checkoutRevision, true);
});

test('Log menu › several commits: no single-commit actions, no revert of a merge commit', () => {
  const state = commitMenuState(info({}), { commits: [commit('c3', 'c2'), commit('c2', 'c1')], allInHead: true, rewritable: true });
  assert.deepEqual([state.reset, state.reword, state.newBranch, state.newTag], [false, false, false, false]);
  // they stay in the menu, disabled
  assert.deepEqual([state.checkoutRevision, state.compareWithLocal, state.fixup, state.interactiveRebase, state.pushUpTo], [false, false, false, false, false]);
  assert.deepEqual([state.squash, state.drop, state.revert], [true, true, true]);
  assert.equal(commitMenuState(info({}), { commits: [commit('c3', 'c2'), commit('m', 'a', 'b')], allInHead: true, rewritable: false }).revert, false);
});

// ------------------------------------------------------------------ the Log's branch menu

test('Log menu › a branch: what needs a tracked branch, a current branch or an idle repository', () => {
  const tracked = local('feature', { upstream: 'origin/feature' });
  assert.deepEqual(enabled(refMenuState(info({}), tracked)), ['checkout', 'fetch', 'merge', 'pull', 'rebaseOnto', 'unsetUpstream', 'update']);
  // no tracked branch, or it is gone
  for (const ref of [local('feature'), local('feature', { upstream: 'origin/feature', upstreamGone: true })]) {
    const state = refMenuState(info({}), ref);
    assert.deepEqual([state.update, state.merge], [false, true]);
  }
  // detached HEAD
  const detached = refMenuState(info({ branch: undefined }), tracked);
  assert.deepEqual([detached.rebaseOnto, detached.pull, detached.merge, detached.checkout], [false, false, true, true]);
  // a merge is in progress: another branch can still be checked out or updated by a fetch
  const merging = refMenuState(info({ operation: 'merge' }), tracked);
  assert.deepEqual(enabled(merging), ['checkout', 'fetch', 'unsetUpstream', 'update']);
});

test('Log menu › Set as Upstream needs a current branch that does not track the remote branch yet; Unset Upstream a configured upstream', () => {
  const origin: Ref = { name: 'origin/feature', fullName: 'refs/remotes/origin/feature', type: 'remote', remote: 'origin', hash: 'b1' };
  assert.equal(refMenuState(info({}), origin).setAsUpstream, true);
  assert.equal(refMenuState(info({ upstream: 'origin/main' }), origin).setAsUpstream, true);
  assert.equal(refMenuState(info({ upstream: 'origin/feature' }), origin).setAsUpstream, false);
  assert.equal(refMenuState(info({ branch: undefined }), origin).setAsUpstream, false);
  // it does not touch the working tree: possible during a merge
  assert.equal(refMenuState(info({ operation: 'merge' }), origin).setAsUpstream, true);
  assert.equal(refMenuState(info({}), origin).unsetUpstream, false);
  assert.equal(refMenuState(info({}), local('feature')).unsetUpstream, false);
  assert.equal(refMenuState(info({}), local('feature')).setAsUpstream, false);
  // a gone upstream is still configured
  assert.equal(refMenuState(info({}), local('feature', { upstream: 'origin/feature', upstreamGone: true })).unsetUpstream, true);
});

test('Log menu › the current branch is updated by a pull, which needs an idle repository', () => {
  const main = local('main', { upstream: 'origin/main' });
  assert.equal(refMenuState(info({}), main).update, true);
  assert.equal(refMenuState(info({ operation: 'rebase' }), main).update, false);
  assert.deepEqual([refMenuState(info({}), main).merge, refMenuState(info({}), main).checkout], [false, false]);
});

test('Log menu › a tag the detached HEAD is at is not checked out again; Fetch needs a remote', () => {
  const tag: Ref = { name: 'v1', fullName: 'refs/tags/v1', type: 'tag', hash: 'c3' };
  assert.equal(refMenuState(info({ branch: undefined }), tag).checkout, false);
  assert.equal(refMenuState(info({}), tag).checkout, true);
  assert.equal(refMenuState(info({ branch: undefined, hash: 'c1' }), tag).checkout, true);
  assert.equal(refMenuState(info({}, { remotes: [] }), tag).fetch, false);
});

test('Log menu › Pull of a branch needs a remote', () => {
  const tracked = local('feature', { upstream: 'origin/feature' });
  assert.equal(refMenuState(info({}, { remotes: [] }), tracked).update, false);
});

// ------------------------------------------------------------------ the Log's changed files menu

test('Log menu › a changed file: Edit Source needs the file, Compare Before an earlier version', () => {
  const c = commit('c2', 'c1');
  const here = new Set(['a.txt']);
  assert.deepEqual(enabled(fileMenuState(c, [{ path: 'a.txt', status: 'modified' }], here)), ['annotate', 'compareBeforeWithLocal', 'editSource', 'fileHistory']);
  assert.deepEqual(enabled(fileMenuState(c, [{ path: 'gone.txt', status: 'deleted' }], here)), ['compareBeforeWithLocal', 'fileHistory']);
  assert.deepEqual(enabled(fileMenuState(c, [{ path: 'a.txt', status: 'added' }], here)), ['annotate', 'editSource', 'fileHistory']);
  assert.deepEqual(enabled(fileMenuState(commit('c1'), [{ path: 'a.txt', status: 'modified' }], new Set())), ['annotate', 'fileHistory']);
  // several files: history and annotations are for one file
  assert.deepEqual(enabled(fileMenuState(c, [{ path: 'a.txt', status: 'modified' }, { path: 'b.txt', status: 'added' }], here)), ['compareBeforeWithLocal', 'editSource']);
});

test('Log › tells its page which files exist in the working tree and whether there are local changes', () => withHarness(async h => {
  assert.equal((h.log.last('repos') ?? h.log.last('init')).repos[0].hasChanges, false);
  await h.log.send({ type: 'localFiles', req: 7, repo: h.root, paths: ['a.txt', 'src/c.ts', 'f.txt', 'nowhere/x.txt'] });
  assert.deepEqual(h.log.last('localFiles'), { type: 'localFiles', req: 7, existing: ['a.txt', 'src/c.ts'] });

  h.write('new.txt', 'new\n');
  await h.refresh();
  assert.equal(h.log.last('repos').repos[0].hasChanges, false, 'a file Git does not know is not a change to fix up');
  h.write('a.txt', 'edited\n');
  await h.refresh();
  assert.equal(h.log.last('repos').repos[0].hasChanges, true);
}));

// ------------------------------------------------------------------ context keys of VS Code's menus

test('Menus › every context key an enablement refers to is one the extension sets', () => withHarness(async h => {
  await h.open('a.txt');
  await h.run('ideaGit.annotate');
  const set = new Set(stub.control.executed('setContext').map(a => a[0] as string));
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
  const used = new Set<string>();
  for (const c of pkg.contributes.commands) for (const key of String(c.enablement ?? '').match(/ideaGit\.[\w.]+/g) ?? []) used.add(key);
  assert.ok(used.size > 10);
  assert.deepEqual([...used].filter(k => !set.has(k)), []);
}));

// VS Code shows the keybinding of a command in the palette and in menus whether or not the binding's `when`
// holds. A shortcut that a setting switches on therefore belongs to a command that is listed only with it.
test('Menus › a shortcut that a setting switches on is shown only while it works', () => withHarness(async h => {
  const { commands, menus, keybindings } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).contributes;
  const optional = keybindings.filter((k: any) => /^config\.[\w.]+$/.test(k.when ?? ''));
  assert.equal(optional.length, 6);
  for (const k of optional) {
    const listed = Object.values(menus).flat().filter((m: any) => m.command === k.command) as any[];
    assert.ok(menus.commandPalette.some((m: any) => m.command === k.command), `${k.command} is in the palette unconditionally`);
    for (const m of listed) assert.ok(String(m.when).split(' && ').includes(k.when), `${k.command} is listed without ${k.when}`);
    // its twin without the shortcut takes its place while the setting is off: same title, same rules
    const twin = k.command.replace('ideaGit.keymap.', 'ideaGit.');
    const { command: _a, ...shown } = commands.find((c: any) => c.command === k.command);
    const { command: _b, ...original } = commands.find((c: any) => c.command === twin);
    // …but a category of its own, so that Keyboard Shortcuts lists the two as different rows
    assert.deepEqual(shown, { ...original, category: 'IDEA Git Keymap' });
    assert.ok(!keybindings.some((o: any) => o.command === twin), `${twin} has a shortcut of its own`);
    const twins = Object.values(menus).flat().filter((m: any) => m.command === twin) as any[];
    assert.equal(twins.length, listed.length);
    for (const m of twins) assert.ok(String(m.when).split(' && ').includes(`!${k.when}`), `${twin} is listed while ${k.when}`);
    assert.ok(stub.state.commands.has(k.command), `${k.command} is not registered`);
  }
  // the twin runs the command itself
  await h.run('ideaGit.keymap.branches', h.root);
  assert.equal(ui.last('quickPick')?.title, 'Git Branches');
}));

test('Menus › a clean repository: nothing to commit, roll back, add, stash, unstash or resolve', () => withHarness(async () => {
  for (const key of ['hasChanges', 'hasTrackedChanges', 'hasConflicts', 'hasStashes', 'pathsUnknown']) assert.equal(context(`ideaGit.${key}`), false, key);
  for (const key of ['changedPaths', 'rollbackPaths', 'addablePaths', 'untrackedFiles']) assert.deepEqual(context(`ideaGit.${key}`), [], key);
  for (const key of ['hasRemotes', 'canMerge', 'canRebase', 'canUpdate']) assert.equal(context(`ideaGit.${key}`), true, key);
}));

test('Menus › the entries of a file follow its changes: Commit File, Discard Changes, Add', () => withHarness(async h => {
  h.write('src/c.ts', 'export const c = 2;\n');
  h.write('docs/new.md', 'new\n');
  await h.refresh();
  const has = (key: string, rel: string) => (context(`ideaGit.${key}`) as string[]).includes(h.abs(rel));
  // a changed file and the folders it is in, up to those above the repository
  assert.deepEqual(['src/c.ts', 'src', '', 'docs/new.md', 'docs', 'a.txt'].map(p => has('changedPaths', p)), [true, true, true, true, true, false]);
  assert.ok((context('ideaGit.changedPaths') as string[]).includes(path.dirname(h.root)));
  // only what Git knows can be rolled back; what it does not know and what is not staged can be added
  assert.deepEqual(['src/c.ts', 'src', 'docs/new.md', 'docs', ''].map(p => has('rollbackPaths', p)), [true, true, false, false, true]);
  assert.deepEqual(['src/c.ts', 'src', 'docs/new.md', 'docs', ''].map(p => has('addablePaths', p)), [true, true, true, true, true]);
  // once staged there is nothing left to add, until the file is changed again
  h.git('add', '--', 'src/c.ts');
  await h.refresh();
  assert.deepEqual(['src/c.ts', 'src', 'docs'].map(p => has('addablePaths', p)), [false, false, true]);
  assert.ok(has('rollbackPaths', 'src/c.ts'));
  h.write('src/c.ts', 'export const c = 3;\n');
  await h.refresh();
  assert.ok(has('addablePaths', 'src/c.ts'));
  // a file Git does not know has no history, nothing to compare with and no annotations
  assert.deepEqual(context('ideaGit.untrackedFiles'), [h.abs('docs/new.md')]);
  assert.deepEqual([context('ideaGit.hasChanges'), context('ideaGit.hasTrackedChanges')], [true, true]);

  h.git('checkout', '-q', 'HEAD', '--', 'src/c.ts');
  await h.refresh();
  assert.deepEqual([context('ideaGit.hasChanges'), context('ideaGit.hasTrackedChanges')], [true, false]);
  assert.deepEqual(context('ideaGit.rollbackPaths'), []);
}));

test('Menus › no Git entries for what Git ignores and for what is in no repository', () => withHarness(async h => {
  h.write('.gitignore', 'node_modules/\n*.log\n');
  h.write('node_modules/pkg/index.js', '');
  h.write('src/debug.log', '');
  h.write('src/new.ts', '');
  h.write('kept.log', '');
  h.git('add', '-f', 'kept.log');
  const outside = path.join(h.base, 'notes.txt');
  fs.writeFileSync(outside, '');
  // VS Code asks for the decoration of every file and folder it shows, and gets none
  const shown = ['node_modules', 'node_modules/pkg', 'node_modules/pkg/index.js', 'src/debug.log', '.git', '.git/config', 'src', 'src/new.ts', 'src/c.ts', 'kept.log', '']
    .map(h.abs).concat(outside, h.base);
  for (const p of shown) for (const d of stub.state.decorationProviders) assert.equal(d.provideFileDecoration(stub.Uri.file(p)), undefined);
  await h.refresh();
  await new Promise(r => setTimeout(r, 60));
  // not the untracked file, not the tracked one an ignore rule matches, not the folder the repository is in
  assert.deepEqual(context('ideaGit.unversionedPaths'), [...['node_modules', 'node_modules/pkg', 'node_modules/pkg/index.js', 'src/debug.log', '.git', '.git/config'].map(h.abs), outside]);

  // a file that is opened without having been shown; a rule that is gone
  h.write('other.log', '');
  h.write('.gitignore', 'node_modules/\n');
  await h.open('other.log');
  await h.open('node_modules/pkg/index.js');
  await h.refresh();
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(context('ideaGit.unversionedPaths'), [...['node_modules', 'node_modules/pkg', 'node_modules/pkg/index.js', '.git', '.git/config'].map(h.abs), outside]);

  // each place the Git submenu is in, and Blame in the gutter menu, look the file up
  const menus = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).contributes.menus;
  const entries = ['editor/context', 'explorer/context', 'editor/title/context'].map(m => menus[m].find((e: any) => e.submenu === 'ideaGit.menu'))
    .concat(menus['editor/lineNumber/context'].find((e: any) => e.command === 'ideaGit.annotate'));
  for (const e of entries) assert.match(e.when, /!\(resourcePath in ideaGit\.unversionedPaths\)/);
}));

test('Menus › Include/Exclude Changes in Commit of the line numbers: where the checkboxes are, enabled on the lines of a change', () => {
  const { commands, menus } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).contributes;
  const entry = menus['editor/lineNumber/context'].find((e: any) => e.command === 'ideaGit.toggleHunk.atLine');
  // not on the HEAD side of the diff, which has the line numbers of HEAD: it is the read-only one
  // (isInDiffLeftEditor is only set once that side has the focus, after the menu was built)
  assert.match(entry.when, /ideaGit\.editorHasChanges && !editorReadonly/);
  const command = commands.find((c: any) => c.command === entry.command);
  assert.equal(command.title, commands.find((c: any) => c.command === 'ideaGit.toggleHunk').title);
  assert.equal(command.enablement, 'editorLineNumber in ideaGit.changeLines');
  // it needs the line of the menu: the palette has ideaGit.toggleHunk, which takes the caret
  assert.equal(menus.commandPalette.find((m: any) => m.command === entry.command).when, 'false');
});

test('Menus › Add to .gitignore is a submenu of the Git submenu, with the two files Git reads', () => {
  const { commands, menus, submenus } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).contributes;
  const git = menus['ideaGit.menu'].map((e: any) => e.command ?? e.submenu);
  assert.equal(git[git.indexOf('ideaGit.add') + 1], 'ideaGit.ignoreMenu');
  assert.equal(submenus.find((m: any) => m.id === 'ideaGit.ignoreMenu').label, 'Add to .gitignore');
  const entries = menus['ideaGit.ignoreMenu'].map((e: any) => commands.find((c: any) => c.command === e.command));
  assert.deepEqual(entries.map((c: any) => c.title), ['.gitignore', '.git/info/exclude']);
  for (const c of entries) {
    // for every file: one Git knows is taken out of the repository
    assert.equal(c.enablement, undefined);
    // the titles say nothing without the submenu around them
    assert.equal(menus.commandPalette.find((m: any) => m.command === c.command).when, 'false');
  }
});

test('Menus › Unstash and Clear need a stash', () => withHarness(async h => {
  h.write('a.txt', 'stash me\n');
  h.git('stash', '-q');
  await h.refresh();
  assert.equal(context('ideaGit.hasStashes'), true);
  h.git('stash', 'drop', '-q');
  await h.refresh();
  assert.equal(context('ideaGit.hasStashes'), false);
}));

test('Menus › Pull…, Fetch and Pull need a remote', () => withHarness(async () => {
  assert.deepEqual([context('ideaGit.hasRemotes'), context('ideaGit.canUpdate'), context('ideaGit.canMerge')], [false, false, true]);
}, { noRemote: true }));

test('Menus › while a merge is stopped on conflicts: Resolve Conflicts, but no Merge, Rebase or Pull', () => withHarness(async h => {
  await pause(h, 'merge');
  assert.deepEqual(['hasConflicts', 'canMerge', 'canRebase', 'canUpdate'].map(k => context(`ideaGit.${k}`)), [true, false, false, false]);
  h.git('merge', '--abort');
  await h.refresh();
  assert.deepEqual(['hasConflicts', 'canMerge', 'canRebase', 'canUpdate'].map(k => context(`ideaGit.${k}`)), [false, true, true, true]);
}, conflicting));

test('Menus › Continue, Abort and Skip Commit need an operation in progress', () => withHarness(async h => {
  assert.deepEqual([context('ideaGit.operationInProgress'), context('ideaGit.rebaseInProgress')], [false, false]);
  await pause(h, 'merge');
  assert.deepEqual([context('ideaGit.operationInProgress'), context('ideaGit.rebaseInProgress')], [true, false]);
  h.git('merge', '--abort');
  await h.refresh();
  await pause(h, 'rebase');
  assert.deepEqual([context('ideaGit.operationInProgress'), context('ideaGit.rebaseInProgress')], [true, true]);
}, conflicting));

test('Menus › Show History for Selection is for the file whose editor has the selection', () => withHarness(async h => {
  await h.open('b.txt');
  const ed = await h.open('a.txt');
  assert.deepEqual(context('ideaGit.selectionFiles'), []);
  stub.control.select(ed, new stub.Selection(new stub.Position(1, 0), new stub.Position(3, 0)));
  assert.deepEqual(context('ideaGit.selectionFiles'), [h.abs('a.txt')]);
  // invoked for another file, the selection of the editor says nothing
  await h.run('ideaGit.showHistoryForSelection', h.uri('b.txt'));
  assert.deepEqual(h.log.posted('openTab'), []);
  await h.run('ideaGit.showHistoryForSelection', h.uri('a.txt'));
  assert.equal(h.log.last('openTab').tab.title, 'History: a.txt (2–3)');
  stub.control.caret(ed, 1);
  assert.deepEqual(context('ideaGit.selectionFiles'), []);
}));

test('Menus › a detached HEAD cannot be rebased or updated', () => withHarness(async h => {
  h.git('checkout', '-q', '--detach');
  await h.refresh();
  assert.deepEqual(['canMerge', 'canRebase', 'canUpdate'].map(k => context(`ideaGit.${k}`)), [true, false, false]);
}));

test('Menus › the gutter menu of annotations knows the lines without a commit or an earlier revision', () => withHarness(async h => {
  // a.txt: line 1 is of "change a" (after "initial"), the others are of "initial"; line 3 is edited and not committed
  h.write('a.txt', h.read('a.txt').replace('a3', 'a3 edited'));
  await h.open('a.txt');
  await h.run('ideaGit.annotate');
  assert.deepEqual(context('ideaGit.annotate.uncommittedLines'), [3]);
  assert.deepEqual(context('ideaGit.annotate.firstRevisionLines'), [2, 3, 4, 5, 6, 7, 8]);
  await h.run('ideaGit.closeAnnotations');
  assert.deepEqual(context('ideaGit.annotate.uncommittedLines'), []);
}));

test('Menus › Blame from the Explorer annotates the file the menu was opened on', () => withHarness(async h => {
  await h.open('a.txt');
  await h.run('ideaGit.annotate', h.uri('b.txt'));
  assert.equal(stub.window.activeTextEditor?.document.uri.fsPath, h.abs('b.txt'));
  assert.equal(context('ideaGit.annotated'), true);
}));

test('Changes view › Jump to Source is for files that exist in the working tree', () => withHarness(async h => {
  const item = (node: unknown) => stub.state.treeProviders.get('ideaGit.changes').getTreeItem(node);
  // "feature work" added f.txt, which main does not have
  await h.log.send({ type: 'action', id: 'showFilesDiff', repo: h.root, a: 'main', b: 'feature' });
  const shown = await h.compared();
  assert.deepEqual(shown.files, ['a.txt', 'f.txt']);
  assert.deepEqual([item(shown.node('a.txt')).contextValue, item(shown.node('f.txt')).contextValue], ['change', 'changeMissing']);
  h.write('f.txt', 'now here\n');
  assert.equal(item(shown.node('f.txt')).contextValue, 'change');
}));

test('Menus › Stash and Unstash are in the title of the Stash view, not in the Git submenu', () => {
  const menus = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).contributes.menus;
  const ids = ['ideaGit.stash', 'ideaGit.unstash'];
  assert.deepEqual(menus['ideaGit.menu'].filter((m: any) => ids.includes(m.command)), []);
  assert.deepEqual(menus['view/title'].filter((m: any) => ids.includes(m.command)).map((m: any) => m.when),
    ['view == ideaGit.stash && ideaGit.hasRepository', 'view == ideaGit.stash && ideaGit.hasRepository']);
});

test('Menus › the Git submenu has only what is about the file', () => {
  const menus = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).contributes.menus;
  const git: any[] = menus['ideaGit.menu'];
  assert.deepEqual(git.filter(m => /^ideaGit\.(keymap\.)?(branches|newBranch|newTag|resetHead)$/.test(m.command)), []);
  assert.deepEqual(git.filter(m => m.group.startsWith('6_branches')), []);
  // not a greyed-out row in every menu
  assert.equal(git.find(m => m.command === 'ideaGit.resolveConflicts').when, 'ideaGit.hasConflicts');
  // the editor has Close Blame in its Blame submenu, the tab and the Explorer have it here
  assert.equal(menus['ideaGit.blameMenu'][0].command, 'ideaGit.closeAnnotations');
  assert.match(git.find(m => m.command === 'ideaGit.closeAnnotations').when, /!ideaGit\.annotated \|\| !editorTextFocus/);
});
