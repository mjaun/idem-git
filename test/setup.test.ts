// First run: no repository in the workspace, no Git on the machine, and the ways out of both
// (Create Git Repository…, Clone Repository…), plus what the Command Palette lists meanwhile.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Harness, withHarness, stub, stored, ui, settle } from './harness';
import { GIT_MISSING, cloneDirectoryName } from '../src/actions/setup';

const context = (key: string) => stub.control.executed('setContext').filter(a => a[0] === key).map(a => a[1]).pop();
const registered = () => stored('idemGit.registeredRepositories') as string[] | undefined;
const setup = (h: Harness) => h.commit.last('state').state.setup;

/** Replaces the workspace by an empty folder. */
async function emptyWorkspace(h: Harness): Promise<string> {
  const dir = path.join(h.base, 'empty');
  fs.mkdirSync(dir);
  stub.control.setFolders([dir]);
  await settle();
  return dir;
}

test('Without a repository the views get what their empty state needs', () => withHarness(async h => {
  assert.deepEqual(setup(h), { gitMissing: false, hasFolder: true });
  await emptyWorkspace(h);
  assert.deepEqual([h.commit.last('state').state.repos, setup(h)], [[], { gitMissing: false, hasFolder: true }]);
  stub.control.setFolders([]);
  await settle();
  assert.deepEqual(setup(h), { gitMissing: false, hasFolder: false });
}));

test('Create Git Repository… initialises the selected folder and registers it', () => withHarness(async h => {
  const dir = await emptyWorkspace(h);
  assert.equal(context('idemGit.hasRepository'), false);
  // the link of the Commit view's empty state
  ui.answer(dir);
  await h.commit.send({ type: 'setup', id: 'init' });
  assert.equal(ui.last('openDialog')!.title, 'Create Git Repository');
  assert.ok(fs.existsSync(path.join(dir, '.git', 'HEAD')));
  assert.deepEqual(registered(), ['.']);
  assert.equal(context('idemGit.hasRepository'), true);
  assert.deepEqual(h.commit.last('state').state.repos.map((r: any) => r.root), [dir]);
  assert.deepEqual(stub.state.statusMessages, [`Git repository created in ${dir}`]);
  // a second time there is nothing to create
  ui.answer(dir);
  await h.run('idemGit.init');
  await settle();
  assert.deepEqual(stub.state.statusMessages.at(-1), `${dir} is already a Git repository`);
}));

test('Create Git Repository… inside a repository asks first', () => withHarness(async h => {
  fs.mkdirSync(h.abs('sub'));
  ui.answer(h.abs('sub'), undefined);
  await h.run('idemGit.init');
  assert.deepEqual([ui.last('message')!.title, ui.last('message')!.modal], [`The selected directory ${h.abs('sub')} is already under Git.`, true]);
  assert.equal(h.exists('sub/.git'), false);
  ui.answer(h.abs('sub'), 'Create');
  await h.run('idemGit.init');
  await settle();
  assert.equal(h.exists('sub/.git'), true);
  assert.deepEqual(registered(), ['.', 'sub']);
}));

test('Create Git Repository… outside the workspace offers to open the folder', () => withHarness(async h => {
  const dir = path.join(h.base, 'elsewhere');
  fs.mkdirSync(dir);
  ui.answer(dir, 'Open in New Window');
  await h.run('idemGit.init');
  assert.equal(ui.last('message')!.title, `Git repository created in ${dir}. Open the folder to work with it?`);
  const [uri, opts] = stub.control.executed('vscode.openFolder').at(-1)!;
  assert.deepEqual([uri.fsPath, opts], [dir, { forceNewWindow: true }]);
  assert.deepEqual(registered(), ['.']);
}));

test('Clone Repository… clones into a directory of the workspace and registers it', () => withHarness(async h => {
  ui.answer(h.origin, h.root, { value: 'copy' });
  await h.run('idemGit.clone');
  await settle();
  assert.deepEqual(ui.log.filter(l => l.kind !== 'message').map(l => [l.kind, l.title, l.value]), [
    ['input', 'Clone Repository', undefined],
    ['openDialog', 'Clone Repository: Parent Directory', undefined],
    ['input', 'Clone Repository', 'origin'],
  ]);
  assert.equal(h.git({ cwd: h.abs('copy') }, 'log', '-1', '--format=%s'), 'change a');
  assert.deepEqual(registered(), ['.', 'copy']);
  assert.deepEqual(stub.state.statusMessages, [`Cloned ${h.origin} into ${h.abs('copy')}`]);
}));

test('Clone Repository… outside the workspace offers to open the clone; a directory in use is refused', () => withHarness(async h => {
  // `work` is the working copy: not empty
  ui.answer(h.origin, h.base, { value: 'work' });
  await h.run('idemGit.clone');
  assert.equal(ui.last('input')!.detail, `invalid: The directory ${h.root} already exists and is not empty`);
  ui.answer(h.origin, h.base, { value: 'second' }, 'Open');
  await h.run('idemGit.clone');
  const dir = path.join(h.base, 'second');
  assert.equal(ui.last('message')!.title, `Cloned ${h.origin} into ${dir}. Open the folder to work with it?`);
  const [uri, opts] = stub.control.executed('vscode.openFolder').at(-1)!;
  assert.deepEqual([uri.fsPath, opts], [dir, { forceNewWindow: false }]);
}));

test('Clone Repository… reports a failed clone', () => withHarness(async h => {
  ui.answer(path.join(h.base, 'nothing.git'), h.base, { value: 'x' });
  await h.run('idemGit.clone');
  await settle();
  assert.match(ui.last('message')!.title, /^Clone failed: /);
}));

test('The directory name of a clone comes from the URL', () => {
  assert.deepEqual(['https://example.com/team/project.git', 'git@example.com:team/project.git', 'git@example.com:project', '/srv/git/project.git/', 'C:\\repos\\project']
    .map(cloneDirectoryName), Array(5).fill('project'));
});

test('Without Git the views and the commands say that Git is not installed, until it is found again', () => withHarness(async h => {
  try {
    stub.control.setConfig('git.path', path.join(h.base, 'no-such-git'));
    await settle();
    assert.equal(context('idemGit.gitMissing'), true);
    assert.equal(context('idemGit.hasRepository'), false);
    assert.deepEqual([h.commit.last('state').state.repos, setup(h)], [[], { gitMissing: true, hasFolder: true }]);
    // not "registered, but no Git repository was found there"
    assert.deepEqual(ui.messages(), []);
    for (const c of ['fetch', 'init', 'clone']) await h.run(`idemGit.${c}`);
    assert.deepEqual(ui.messages(), Array(3).fill(GIT_MISSING));
    assert.deepEqual(ui.last('message')!.items, ['Download Git', 'Open Setting']);
    const item = stub.state.statusBarItems.find(i => i.name === 'Git Repository (Idem Git)')!;
    assert.equal(item.text, '$(warning) Git Not Installed');
    // a click leads to the download and the setting, not to a list of "broken" repositories
    assert.equal(item.command, 'idemGit.gitMissing');
    // the Repositories dialog knows that it cannot tell a repository from a folder now
    await h.run('idemGit.repositories');
    const page = h.panel('idemGit.repositories');
    await page.send({ type: 'ready' });
    assert.equal(page.last('state').gitMissing, true);
    page.panel.dispose();
    ui.answer('Open Setting');
    await h.run('idemGit.branches');
    await settle();
    assert.deepEqual(stub.control.executed('workbench.action.openSettings').at(-1), ['git.path']);
  } finally {
    stub.control.setConfig('git.path', undefined);
    await settle();
  }
  assert.equal(context('idemGit.gitMissing'), false);
  assert.equal(context('idemGit.hasRepository'), true);
  assert.deepEqual(h.commit.last('state').state.repos.map((r: any) => r.root), [h.root]);
  assert.deepEqual(registered(), ['.']);
}));

test('Without a repository a command offers to create or clone one', () => withHarness(async h => {
  const dir = await emptyWorkspace(h);
  ui.answer('Create Git Repository…', dir);
  await h.run('idemGit.newBranch');
  await settle();
  assert.deepEqual(ui.last('message')!.items, ['Create Git Repository…', 'Clone Repository…', 'Repositories…']);
  assert.ok(fs.existsSync(path.join(dir, '.git')));
}));

// ------------------------------------------------------------------ Command Palette

const manifest = () => JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).contributes;

test('Palette › without a repository only the commands that need none are listed', () => {
  const { commands, menus } = manifest();
  const when = (id: string) => menus.commandPalette.find((m: any) => m.command === id)?.when as string | undefined;
  // always false without a repository: no merge editor, no blame, no second repository
  const implied = /idemGit\.(inMergeEditor|annotated|severalRepositories)/;
  const listed = commands.map((c: any) => c.command).filter((id: string) => {
    const w = when(id);
    return w !== 'false' && !(w && (implied.test(w) || w.split(' && ').includes('idemGit.hasRepository')));
  });
  // Show Git Log has a twin for the IDEA keymap: one of the two is listed
  assert.deepEqual(listed, ['idemGit.showLog', 'idemGit.keymap.showLog', 'idemGit.repositories', 'idemGit.init', 'idemGit.clone', 'idemGit.showConsole']);
  for (const id of ['idemGit.init', 'idemGit.clone']) assert.equal(commands.find((c: any) => c.command === id).enablement, '!idemGit.gitMissing');
});

test('Palette › titles tell the commands apart', () => {
  const { commands } = manifest();
  const title = (id: string) => commands.find((c: any) => c.command === id).title;
  assert.deepEqual(['idemGit.updateProject', 'idemGit.pull', 'idemGit.refresh', 'idemGit.stash.refresh', 'idemGit.stash.clear'].map(title),
    ['Pull…', 'Pull from…', 'Refresh Changes', 'Refresh Stashes', 'Clear Stashes…']);
  // Pull… asks for the method; its twin Pull is listed in its place while the method is stored
  assert.equal(title('idemGit.updateProjectNow'), 'Pull');
  const when = (id: string) => manifest().menus.commandPalette.find((m: any) => m.command === id).when.split(' && ');
  for (const k of ['', 'keymap.']) {
    assert.ok(when(`idemGit.${k}updateProject`).includes("config.idemGit.updateMethod == 'ask'"));
    assert.ok(when(`idemGit.${k}updateProjectNow`).includes("config.idemGit.updateMethod != 'ask'"));
    const { command: _a, title: _b, ...asks } = commands.find((c: any) => c.command === `idemGit.${k}updateProject`);
    const { command: _c, title: _d, ...stored } = commands.find((c: any) => c.command === `idemGit.${k}updateProjectNow`);
    assert.deepEqual(stored, asks);
  }
  // the palette shows no two commands under one title
  const hidden = new Set(manifest().menus.commandPalette.filter((m: any) => m.when === 'false').map((m: any) => m.command));
  const titles = commands.filter((c: any) => !hidden.has(c.command) && !c.command.startsWith('idemGit.keymap.')).map((c: any) => `${c.category}: ${c.title}`);
  assert.deepEqual(titles.filter((t: string, i: number) => titles.indexOf(t) !== i), []);
});
