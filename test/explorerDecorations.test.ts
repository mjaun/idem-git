// The status of the files in the Explorer: the extension decorates changed files (and the folders they are
// in) while the built-in Git extension is off.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withHarness, ui, stub, Harness, Fixture } from './harness';

/** The provider of the Explorer is the one that fires changes for files (the Changes view has a scheme of its own). */
const provider = (): any => stub.state.decorationProviders.find(p => p.constructor.name === 'ExplorerDecorations');
const decoration = (h: Harness, rel: string): any => provider().provideFileDecoration(h.uri(rel));

const shown = (h: Harness, rel: string) => {
  const d = decoration(h, rel);
  return d && [d.badge, d.color.id, d.propagate];
};

const builtin: Fixture = { setup: () => {
  stub.extensions.all = [{ id: 'vscode.git' }];
  ui.answer("Don't Ask Again");
} };

test('Explorer: changed files have the badge and colour of their status', () => withHarness(async h => {
  h.write('.gitignore', 'out/\n*.log\n');
  h.git('add', '.gitignore');
  h.git('commit', '-q', '-m', 'ignore');

  h.write('a.txt', 'changed\n');
  h.write('new.txt', 'n\n');
  h.write('added.txt', 'n\n');
  h.git('add', 'added.txt');
  h.git('mv', 'src/c.ts', 'src/renamed.ts');
  h.git('rm', '-q', 'b.txt');
  h.write('out/x.txt', 'x\n');
  h.write('src/debug.log', 'l\n');
  await h.refresh();

  assert.deepEqual(shown(h, 'a.txt'), ['M', 'idemGit.modifiedFileForeground', true]);
  assert.deepEqual(shown(h, 'new.txt'), ['U', 'idemGit.untrackedFileForeground', true]);
  assert.deepEqual(shown(h, 'added.txt'), ['A', 'idemGit.addedFileForeground', true]);
  assert.deepEqual(shown(h, 'src/renamed.ts'), ['R', 'idemGit.renamedFileForeground', true]);
  assert.deepEqual(shown(h, 'b.txt'), ['D', 'gitDecoration.deletedResourceForeground', true]);

  // ignored: the colour only, and not for the folders above
  assert.deepEqual(shown(h, 'out'), [undefined, 'gitDecoration.ignoredResourceForeground', false]);
  assert.deepEqual(shown(h, 'out/x.txt'), [undefined, 'gitDecoration.ignoredResourceForeground', false]);
  assert.deepEqual(shown(h, 'src/debug.log'), [undefined, 'gitDecoration.ignoredResourceForeground', false]);
  assert.equal(decoration(h, 'a.txt').tooltip, 'Modified');

  // nothing for what is unchanged, for folders (VS Code colours them itself), .git and files elsewhere
  for (const rel of ['.gitignore', 'src', '', '.git', '.git/config']) {
    assert.equal(shown(h, rel), undefined, rel);
  }

  assert.equal(provider().provideFileDecoration(stub.Uri.file('/elsewhere/a.txt')), undefined);
}));

test('Explorer: a conflict is marked', () => withHarness(async h => {
  h.git('checkout', '-q', '-b', 'other');
  h.write('a.txt', 'theirs\n');
  h.git('commit', '-qam', 'theirs');
  h.git('checkout', '-q', '-');
  h.write('a.txt', 'ours\n');
  h.git('commit', '-qam', 'ours');

  try {
    h.git('merge', 'other');
  } catch { /* stops with the conflict */ }

  await h.refresh();
  assert.deepEqual(shown(h, 'a.txt'), ['!', 'gitDecoration.conflictingResourceForeground', true]);
}));

test('Explorer: VS Code is told which files have another status now', () => withHarness(async h => {
  const fired: (string[] | undefined)[] = [];
  provider().onDidChangeFileDecorations((uris: stub.Uri[] | undefined) => fired.push(uris?.map(u => u.fsPath).sort()));

  h.write('a.txt', 'changed\n');
  h.write('new.txt', 'n\n');
  await h.refresh();
  assert.deepEqual(fired, [[h.abs('a.txt'), h.abs('new.txt')]]);

  // the same status still: nothing to draw again
  h.write('a.txt', 'changed again\n');
  h.git('add', 'new.txt');
  await h.refresh();
  assert.deepEqual(fired.splice(0).at(-1), [h.abs('new.txt')]);

  h.git('checkout', '-q', 'a.txt');
  await h.refresh();
  assert.deepEqual(fired.splice(0), [[h.abs('a.txt')]]);
  assert.equal(shown(h, 'a.txt'), undefined);

  // what is ignored is not known file by file: everything is asked again
  h.write('.git/info/exclude', '*.tmp\n');
  h.write('x.tmp', 't\n');
  await h.refresh();
  // (and the changed files are named again: VS Code forgot them, and asks for those it is told of only)
  assert.deepEqual(fired.splice(0), [undefined, [h.abs('new.txt')]]);
}));

test('Explorer: nothing while the built-in Git extension decorates the files', () => withHarness(async h => {
  h.write('a.txt', 'changed\n');
  await h.refresh();
  assert.equal(shown(h, 'a.txt'), undefined);

  // switched off: this takes over, and VS Code asks for every file again
  const fired: unknown[] = [];
  provider().onDidChangeFileDecorations((uris: stub.Uri[] | undefined) => fired.push(uris?.map(u => u.fsPath)));
  stub.control.setConfig('git.enabled', false);
  assert.deepEqual(fired, [undefined, [h.abs('a.txt')]], 'all anew, and the changed files by name: a closed folder is coloured too');
  assert.deepEqual(shown(h, 'a.txt'), ['M', 'idemGit.modifiedFileForeground', true]);

  stub.control.setConfig('git.enabled', true);
  assert.deepEqual(fired.slice(2), [undefined]);
  assert.equal(shown(h, 'a.txt'), undefined);
}, builtin));
