// Registration of repositories: scanning, the workspace settings, and the Repositories dialog.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Harness, Fixture, withHarness, stub, stored, settingsWritten, ui, settle, packageJson } from './harness';
import { detectRepositories, isGitRoot } from '../src/repos/repoScan';
import { defaultRepoColor } from '../src/common/repoColor';

const REGISTERED = 'idemGit.registeredRepositories';
const AUTO = 'idemGit.autoRegisterRepositories';
const COLORS = 'idemGit.repositoryColors';
const registered = () => stored(REGISTERED) as string[] | undefined;

function makeRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });

  g('init', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(dir, 'file.txt'), 'one\n');
  g('add', '.');
  g('commit', '-q', '-m', 'first');

  return dir;
}

const withRepos = (...rels: string[]): Fixture => ({ setup: ({ root }) => rels.forEach(rel => makeRepo(path.join(root, rel))) });

/** Opens the Repositories dialog; `rows()` are its rows as "+ path" (registered), "- path" (unregistered), "! path" (invalid). */
async function dialog(h: Harness) {
  await h.run('idemGit.repositories');
  const page = h.panel('idemGit.repositories');
  await page.send({ type: 'ready' });
  const entries = (): any[] => page.last('state').entries;

  return Object.assign(page, {
    entries,
    rows: () => entries().map(e => `${!e.registered ? '-' : e.valid ? '+' : '!'} ${e.path}${e.ignored ? ' (ignored)' : ''}`),
    root: (p: string) => entries().find(e => e.path === p).root as string,
  });
}

/** Names of the repositories the extension works with. */
async function repositories(h: Harness): Promise<string[]> {
  const nodes = await h.tree('idemGit.stash');
  return nodes.some(n => n.kind === 'repo') ? nodes.map(n => n.repo.name) : ['(single)'];
}

// ------------------------------------------------------------------ scanning

test('Scan › finds repositories at any depth, also inside one another, but not in hidden, vendor and node_modules folders', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'idem-git-scan-')));
  try {
    const ws = makeRepo(path.join(base, 'ws'));
    for (const rel of ['a/b/c/d/deep', 'a/b/c/d/deep/inside', '.hidden/x', 'vendor/y', 'node_modules/z']) {
      makeRepo(path.join(ws, rel));
    }

    const roots = async (depth: number) => (await detectRepositories([ws], depth)).map(r => path.relative(ws, r.root) || '.');
    assert.deepEqual(await roots(-1), ['.', 'a/b/c/d/deep', 'a/b/c/d/deep/inside']);
    assert.deepEqual(await roots(5), ['.', 'a/b/c/d/deep']);
    assert.deepEqual(await roots(4), ['.']);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Scan › finds the repository around a workspace folder unless it ignores the folder, and marks ignored nested repositories', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'idem-git-scan-')));
  try {
    const outer = makeRepo(path.join(base, 'outer'));
    fs.mkdirSync(path.join(outer, 'app/src'), { recursive: true });
    fs.mkdirSync(path.join(outer, 'build/out'), { recursive: true });
    fs.writeFileSync(path.join(outer, '.gitignore'), 'build/\nscratch/\n');
    makeRepo(path.join(outer, 'scratch/clone'));
    makeRepo(path.join(outer, 'scratch/clone/sub'));
    makeRepo(path.join(outer, 'libs/kept'));

    assert.deepEqual(await detectRepositories([path.join(outer, 'app/src')], -1), [{ root: outer, ignored: false }]);
    assert.deepEqual(await detectRepositories([path.join(outer, 'build/out')], -1), []);
    assert.deepEqual(
      (await detectRepositories([outer], -1)).map(r => `${path.relative(outer, r.root) || '.'}${r.ignored ? ' (ignored)' : ''}`),
      ['.', 'libs/kept', 'scratch/clone (ignored)', 'scratch/clone/sub (ignored)'],
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Scan › finds submodules and linked working trees, also where the scan does not look', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'idem-git-scan-')));
  try {
    const lib = makeRepo(path.join(base, 'lib'));
    const ws = makeRepo(path.join(base, 'ws'));
    const g = (...a: string[]) => execFileSync('git', a, { cwd: ws, stdio: 'pipe' });
    g('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, '.deps/lib');
    g('worktree', 'add', '-q', 'linked');

    assert.equal(await isGitRoot(path.join(ws, 'linked')), true);
    assert.equal(await isGitRoot(path.join(ws, '.deps')), false);
    assert.deepEqual((await detectRepositories([ws], -1)).map(r => path.relative(ws, r.root) || '.'), ['.', 'linked', '.deps/lib']);

    // the submodules of a registered repository that the scan itself does not reach
    assert.deepEqual(
      (await detectRepositories([path.join(ws, 'linked')], -1, [ws])).map(r => path.relative(ws, r.root)),
      ['linked', '.deps/lib'],
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ registration

test('Repositories found when the workspace is opened are registered in the workspace state, not in the settings', () => withHarness(async h => {
  assert.deepEqual(registered(), ['.', 'libs/inner', 'x/y/z/deep']);
  assert.deepEqual([stub.state.config.get(REGISTERED), settingsWritten()], [undefined, []]);
  assert.deepEqual(await repositories(h), ['work', 'inner', 'deep']);

  const page = await dialog(h);
  assert.deepEqual([page.last('state').auto, page.last('state').scanning], [true, false]);
  assert.deepEqual(page.rows(), ['+ .', '+ libs/inner', '+ x/y/z/deep']);
  assert.deepEqual(page.entries().map(e => e.branch), ['main', 'dev', 'dev']);
}, withRepos('libs/inner', 'x/y/z/deep')));

test('A workspace opened again starts with its registered repositories and scans in the background', () => withHarness(async h => {
  for (let i = 0; i < 200 && registered()!.length < 2; i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  await settle();

  assert.deepEqual(registered(), ['.', 'libs/inner']);
  assert.deepEqual(await repositories(h), ['work', 'inner']);
}, { setup: f => makeRepo(path.join(f.root, 'libs/inner')), workspaceState: () => ({ [REGISTERED]: ['.'] }) }));

test('Settings of an earlier version are not read', () => withHarness(async h => {
  assert.deepEqual((await dialog(h)).rows(), ['+ .', '+ a']);
  assert.deepEqual([registered(), settingsWritten()], [['.', 'a'], []]);
}, { setup: f => {
  makeRepo(path.join(f.root, 'a'));
  stub.control.setConfig(REGISTERED, ['a']);
  stub.control.setConfig(AUTO, false);
} }));

test('A repository created later is registered by the next scan; the repository around the workspace folder too', () => withHarness(async h => {
  makeRepo(h.abs('new/repo'));
  await h.refresh();
  assert.deepEqual(registered(), ['.', 'new/repo']);

  // the workspace folder becomes a folder inside the repository
  stub.control.setFolders([h.abs('src')]);
  await settle();
  assert.deepEqual(registered(), ['..']);
  assert.deepEqual(await repositories(h), ['(single)']);
  assert.equal(stub.state.statusBarItems[0].text, '$(git-branch) main');
}));

test('An ignored repository is not registered automatically: the dialog lists it as unregistered, where it can be registered', () => withHarness(async h => {
  assert.deepEqual(registered(), ['.']);

  const page = await dialog(h);
  assert.deepEqual(page.rows(), ['+ .', '- scratch/clone (ignored)']);

  await page.send({ type: 'register', roots: [page.root('scratch/clone')] });
  assert.deepEqual(page.rows(), ['+ .', '+ scratch/clone']);
  assert.deepEqual(registered(), ['.', 'scratch/clone']);
  assert.deepEqual(await repositories(h), ['work', 'clone']);
}, { setup: f => {
  f.write('.gitignore', 'scratch/\n');
  makeRepo(path.join(f.root, 'scratch/clone'));
} }));

test('A repository inside another one is not an unversioned directory of the outer one, registered or not', () => withHarness(async h => {
  fs.writeFileSync(h.abs('new.txt'), 'new\n');
  await h.refresh();
  const outer = () => h.changes();
  assert.deepEqual(outer(), ['untracked new.txt']);

  const page = await dialog(h);
  await page.send({ type: 'setAuto', value: false });
  await page.send({ type: 'unregister', roots: [page.root('libs/inner')] });
  await h.refresh();
  assert.deepEqual(outer(), ['untracked new.txt']);
}, withRepos('libs/inner')));

test('With automatic registration a repository that scanning finds cannot be unregistered', () => withHarness(async h => {
  const page = await dialog(h);
  await page.send({ type: 'unregister', roots: [page.root('libs/inner')] });
  assert.deepEqual(page.rows(), ['+ .', '+ libs/inner']);
  assert.deepEqual(registered(), ['.', 'libs/inner']);
}, withRepos('libs/inner')));

test('With automatic registration a repository that scanning does not find can be unregistered', () => withHarness(async h => {
  const other = makeRepo(path.join(h.base, 'elsewhere'));
  const page = await dialog(h);

  ui.answer(other);
  await page.send({ type: 'add' });
  await page.send({ type: 'register', roots: [page.root('scratch/clone')] });
  assert.deepEqual(page.rows(), ['+ .', `+ ${other}`, '+ scratch/clone']);

  // the dialog knows which of them the scan registers again
  assert.deepEqual(page.entries().map(e => e.scanned), [true, false, false]);

  await page.send({ type: 'unregister', roots: [h.root, other, page.root('scratch/clone')] });
  assert.deepEqual(registered(), ['.']);
  assert.deepEqual(page.rows(), ['+ .', '- scratch/clone (ignored)', `- ${other}`]);

  // and a scan leaves them unregistered
  await page.send({ type: 'rescan' });
  assert.deepEqual(registered(), ['.']);
  assert.deepEqual(page.rows(), ['+ .', '- scratch/clone (ignored)']);
  assert.deepEqual(await repositories(h), ['(single)']);
}, { setup: f => {
  f.write('.gitignore', 'scratch/\n');
  makeRepo(path.join(f.root, 'scratch/clone'));
} }));

test('Without automatic registration repositories move between registered and unregistered, and only the dialog scans', () => withHarness(async h => {
  const page = await dialog(h);
  await page.send({ type: 'setAuto', value: false });
  assert.deepEqual([stored(AUTO), settingsWritten()], [false, []]);
  assert.equal(page.last('state').auto, false);

  await page.send({ type: 'unregister', roots: [page.root('libs/inner')] });
  assert.deepEqual(page.rows(), ['+ .', '- libs/inner']);
  assert.deepEqual(registered(), ['.']);
  assert.deepEqual(await repositories(h), ['(single)']);

  // nothing is looked for outside the dialog
  makeRepo(h.abs('later'));
  await h.refresh();
  assert.deepEqual(registered(), ['.']);
  assert.deepEqual(page.rows(), ['+ .', '- libs/inner']);

  await page.send({ type: 'close' });
  const again = await dialog(h);
  assert.deepEqual(again.rows(), ['+ .', '- later', '- libs/inner']);
  assert.deepEqual(registered(), ['.']);

  await again.send({ type: 'register', roots: [again.root('later')] });
  assert.deepEqual(again.rows(), ['+ .', '+ later', '- libs/inner']);
  assert.deepEqual(await repositories(h), ['work', 'later']);

  // switching it on again registers what is found
  await again.send({ type: 'setAuto', value: true });
  assert.deepEqual(again.rows(), ['+ .', '+ later', '+ libs/inner']);
  assert.deepEqual(registered(), ['.', 'later', 'libs/inner']);
}, withRepos('libs/inner')));

test('A repository that is registered is listed at once and read in the background', () => withHarness(async h => {
  const page = await dialog(h);
  await page.send({ type: 'setAuto', value: false });
  await page.send({ type: 'unregister', roots: [page.root('libs/inner')] });
  const root = page.root('libs/inner');
  page.clear();

  await page.send({ type: 'register', roots: [root] });

  const inner = page.posted('state').map(m => m.entries.find((e: any) => e.path === 'libs/inner'));
  assert.deepEqual(
    inner.map(e => [e.registered, !!e.loading, e.branch]),
    [[true, true, undefined], [true, false, 'dev']],
    'first as a repository that is being read, then with its branch',
  );
  assert.deepEqual(await repositories(h), ['work', 'inner']);
}, withRepos('libs/inner')));

test('Switching automatic registration is shown before repositories are looked for, and switching it off looks for none', () => withHarness(async h => {
  const page = await dialog(h);
  makeRepo(h.abs('later'));
  page.clear();

  await page.send({ type: 'setAuto', value: false });
  assert.deepEqual(page.posted('state').map(m => [m.auto, m.scanning]), [[false, false], [false, false]]);
  assert.deepEqual(page.rows(), ['+ .'], 'nothing was looked for');
  page.clear();

  await page.send({ type: 'setAuto', value: true });
  const states = page.posted('state');
  assert.deepEqual([states[0].auto, states[0].scanning, states[0].entries.length], [true, true, 1]);
  assert.deepEqual(page.rows(), ['+ .', '+ later']);
  assert.equal(page.last('state').scanning, false);
}));

test('Add… registers a repository picked in the folder dialog, also from a folder inside it', () => withHarness(async h => {
  const other = makeRepo(path.join(h.base, 'elsewhere'));
  fs.mkdirSync(path.join(other, 'docs'));
  const page = await dialog(h);

  ui.answer(path.join(other, 'docs'));
  await page.send({ type: 'add' });
  assert.equal(ui.last('openDialog')!.title, 'Add Repository');
  assert.deepEqual(registered(), ['.', other]);
  assert.deepEqual(page.rows(), ['+ .', `+ ${other}`]);
  assert.equal(page.last('select').root, other);

  // not a repository
  ui.answer(os.tmpdir());
  await page.send({ type: 'add' });
  assert.deepEqual(ui.messages().at(-1), `No Git repository was found in ${os.tmpdir()}`);

  // dismissed
  await page.send({ type: 'add' });
  assert.deepEqual(registered(), ['.', other]);
}));

test('A registered root without a repository is reported, shown as invalid and can be removed', () => withHarness(async h => {
  await settle();
  assert.deepEqual(ui.messages(), [`The directory ${h.abs('gone')} is registered as a Git repository, but no Git repository was found there.`]);
  assert.deepEqual(await repositories(h), ['(single)']);

  const page = await dialog(h);
  assert.deepEqual(page.rows(), ['+ .', '! gone']);
  await page.send({ type: 'unregister', roots: [h.abs('gone')] });
  assert.deepEqual(page.rows(), ['+ .']);
  assert.deepEqual(registered(), ['.']);
  assert.equal(ui.messages().length, 1);
}, { workspaceState: () => ({ [REGISTERED]: ['.', 'gone'] }) }));

test('The repositories of a folder removed from the workspace are unregistered with it', () => withHarness(async h => {
  const second = makeRepo(path.join(h.base, 'second'));
  makeRepo(path.join(second, 'nested'));
  stub.control.setFolders([h.root, second]);
  await settle();
  assert.deepEqual(registered(), ['.', second, path.join(second, 'nested')]);

  stub.control.setFolders([h.root]);
  await settle();
  assert.deepEqual(registered(), ['.']);
}));

// ------------------------------------------------------------------ order and colours

const logRepos = (h: Harness): any[] => (h.log.last('repos') ?? h.log.last('init')).repos;

test('The dialog orders the repositories: the order is that of every list of repositories', () => withHarness(async h => {
  const page = await dialog(h);
  assert.deepEqual(page.rows(), ['+ .', '+ a', '+ b']);
  const [work, a, b] = ['.', 'a', 'b'].map(p => page.root(p));

  await page.send({ type: 'reorder', roots: [b, work, a] });
  assert.deepEqual(registered(), ['b', '.', 'a']);
  assert.deepEqual(page.rows(), ['+ b', '+ .', '+ a']);
  assert.deepEqual(await repositories(h), ['b', 'work', 'a']);
  await settle();
  assert.deepEqual(logRepos(h).map(r => r.name), ['b', 'work', 'a']);

  // a scan keeps the order, and a repository it finds comes last
  makeRepo(h.abs('0-first'));
  await page.send({ type: 'rescan' });
  assert.deepEqual(registered(), ['b', '.', 'a', '0-first']);

  // roots that are not named stay behind the others; unknown ones are not registered
  await page.send({ type: 'reorder', roots: [a, '/nowhere', a] });
  assert.deepEqual(registered(), ['a', 'b', '.', '0-first']);
}, withRepos('a', 'b')));

test('A repository has the colour of its position until one is assigned; the Log marks its commits with it', () => withHarness(async h => {
  const page = await dialog(h);
  const colors = () => page.entries().map(e => [e.path, e.color, e.customColor]);
  const defaults = [defaultRepoColor(0), defaultRepoColor(1), defaultRepoColor(2)];
  assert.deepEqual(defaults, ['#428cd7', '#d74262', '#42d74c']);
  assert.deepEqual(colors(), [['.', defaults[0], false], ['a', defaults[1], false], ['b', defaults[2], false]]);

  await page.send({ type: 'setColor', roots: [page.root('a')], color: '#FA0' });
  assert.deepEqual([stored(COLORS), settingsWritten()], [{ a: '#ffaa00' }, []]);
  assert.deepEqual(colors(), [['.', defaults[0], false], ['a', '#ffaa00', true], ['b', defaults[2], false]]);
  await settle();
  assert.deepEqual(logRepos(h).map(r => r.color), [defaults[0], '#ffaa00', defaults[2]]);

  // the assigned colour moves with the repository, the others are those of the positions
  await page.send({ type: 'reorder', roots: [page.root('a'), page.root('b')] });
  assert.deepEqual(colors(), [['a', '#ffaa00', true], ['b', defaults[1], false], ['.', defaults[2], false]]);

  // several at once, and back to the default
  await page.send({ type: 'setColor', roots: [page.root('.'), page.root('b')], color: '#112233' });
  assert.deepEqual(stored(COLORS), { a: '#ffaa00', '.': '#112233', b: '#112233' });
  await page.send({ type: 'setColor', roots: [page.root('a'), page.root('b')], color: null });
  assert.deepEqual(stored(COLORS), { '.': '#112233' });
  assert.deepEqual(colors(), [['a', defaults[0], false], ['b', defaults[1], false], ['.', '#112233', true]]);
  await page.send({ type: 'setColor', roots: [page.root('.')], color: null });
  assert.equal(stored(COLORS), undefined);
  assert.deepEqual(page.entries().map(e => e.customColor), [false, false, false]);
}, withRepos('a', 'b')));

test('Stored colours: however their paths are written they reach the views; what is not a colour is ignored and cannot be set', () => withHarness(async h => {
  const page = await dialog(h);
  await settle();
  assert.deepEqual(
    page.entries().map(e => [e.color, e.customColor]),
    [[defaultRepoColor(0), false], ['#aabbcc', true], ['#00ff00', true]],
  );
  assert.deepEqual(logRepos(h).map(r => r.color), [defaultRepoColor(0), '#aabbcc', '#00ff00']);

  await page.send({ type: 'setColor', roots: [page.root('a')], color: 'red' });
  assert.match(String(ui.messages().at(-1)), /Could not change the repositories/);

  // setting it again replaces the entry, however its path was written
  await page.send({ type: 'setColor', roots: [page.root('a'), page.root('b')], color: '#000000' });
  assert.deepEqual(stored(COLORS), { '.': 'red; background: url(x)', c: 7, a: '#000000', b: '#000000' });
}, {
  ...withRepos('a', 'b'),
  workspaceState: root => ({ [COLORS]: { './a/': '#abc', '.': 'red; background: url(x)', [path.join(root, 'b')]: '#00FF00', c: 7 } }),
}));

test('Select Repository… offers the Repositories dialog', () => withHarness(async h => {
  ui.answer('Repositories…');
  await h.run('idemGit.selectRepository');
  assert.equal(h.panel('idemGit.repositories').panel.title, 'Repositories');
}));

test('The Git Log has Repositories… and Show Git Console in its … menu', () => {
  const pkg = packageJson();
  const more = pkg.contributes.menus['view/title'].filter((m: any) => m.when === 'view == idemGit.log');
  assert.deepEqual(more.map((m: any) => m.command), ['idemGit.repositories', 'idemGit.showConsole']);
  // not in the navigation group: that would make them toolbar buttons
  assert.equal(more.some((m: any) => /^navigation/.test(m.group)), false);
});
