// Command-palette commands: remote operations, merge/rebase, branches and tags, reset, remotes,
// paused operations, annotations, file comparison, the status bar and repository detection.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withHarness, ui, stub, Harness, Fixture, settle, packageJson } from './harness';
import { Repository } from '../src/git/repository';
import { A, buttons, conflicting, items, localCommit, pause, remoteCommit } from './scenarios';

const parents = (h: Harness, rev = 'HEAD') => h.git('log', '-1', '--format=%P', rev).split(' ').filter(Boolean);
const upstream = (h: Harness, branch: string) => h.git('rev-parse', '--abbrev-ref', `${branch}@{upstream}`);
const keep = (o: any) => o.value;      // accepts an input box with its proposed value
const backup: Fixture = { setup: ({ git, root }) => {
  const dir = path.join(root, '..', 'backup.git');
  git('init', '-q', '--bare', dir);
  git('remote', 'add', 'backup', dir);
} };
/** The current branch is `old`, which is two commits behind main and has no tracked branch. */
const behind: Fixture = { setup: ({ git }) => { git('checkout', '-q', '-b', 'old', 'v1'); } };

// ------------------------------------------------------------------ views

test('Show Git Log focuses the Log view', () => withHarness(async h => {
  await h.run('idemGit.showLog');
  assert.equal(stub.control.executed('idemGit.log.focus').length, 1);
}));

test('Show Third-Party Notices opens the NOTICE file of the extension', () => withHarness(async h => {
  await h.run('idemGit.showNotices');
  const doc = stub.window.activeTextEditor!.document;
  assert.equal(path.basename(doc.uri.fsPath), 'NOTICE');
  assert.match(doc.getText(), /^Idem Git\n/);
  assert.match(doc.getText(), /Apache License, Version 2\.0/);
}));

test('Show Git Console shows the output channel with the executed commands', () => withHarness(async h => {
  await h.run('idemGit.fetch', h.root);
  await h.run('idemGit.showConsole');
  assert.equal(stub.control.executed('output.show').length, 1);
  assert.ok(stub.state.output.some(l => /git .*fetch/.test(l)), stub.state.output.slice(-5).join('\n'));
}));

test('Refresh Changes picks up changes made outside the editor', () => withHarness(async h => {
  h.write('b.txt', 'edited\n');
  h.git('checkout', '-q', '-b', 'elsewhere');
  await h.run('idemGit.refresh');
  assert.deepEqual(h.changes(), ['modified b.txt']);
  assert.equal(stub.state.statusBarItems[0].text, '$(git-branch) elsewhere');
}));

// ------------------------------------------------------------------ fetch / update / pull

test('Fetch updates the remote branches and prunes deleted ones', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  h.git({ cwd: h.origin }, 'branch', '-q', '-D', 'feature');

  await h.run('idemGit.fetch', h.root);

  assert.equal(h.rev('origin/main'), incoming);
  assert.equal(h.git('branch', '-r', '--list', 'origin/feature'), '');
  assert.notEqual(h.rev(), incoming);
  assert.deepEqual(stub.state.statusMessages, ['Fetch successful']);
  assert.equal(stub.state.statusBarItems[0].text, '$(git-branch) main ↙1');
}));

test('Fetch without remotes', () => withHarness(async h => {
  await h.run('idemGit.fetch', h.root);
  assert.deepEqual(ui.messages(), ['Cannot fetch: no remotes are defined']);
}, { noRemote: true }));

test('Fetch reports a failure with a link to the console', () => withHarness(async h => {
  h.git('remote', 'set-url', 'origin', path.join(h.base, 'missing.git'));
  ui.answer('Show Console');
  await h.run('idemGit.fetch', h.root);
  assert.match(ui.messages()[0], /^Fetch failed: /);
  assert.equal(stub.control.executed('output.show').length, 1);
}));

test('Fetch on startup (setting)', () => withHarness(async h => {
  await settle();
  assert.equal(h.rev('origin/main'), h.git({ cwd: path.join(h.base, 'clone') }, 'rev-parse', 'HEAD'));
}, {
  setup: ({ git, root }) => {
    const clone = path.join(root, '..', 'clone');
    git('clone', '-q', path.join(root, '..', 'origin.git'), clone);
    git('-C', clone, 'commit', '-q', '--allow-empty', '-m', 'remote change');
    git('-C', clone, 'push', '-q', 'origin', 'main');
    stub.control.setConfig('idemGit.fetchOnStartup', true);
  },
}));

test('Pull asks for the method; Merge merges the incoming commits', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  const local = await localCommit(h);

  ui.answer('Merge incoming changes into the current branch');
  await h.run('idemGit.updateProject', h.root);

  assert.deepEqual(items('Pull'), [
    'Merge incoming changes into the current branch',
    'Rebase the current branch on top of incoming changes',
    'Always Merge',
    'Always Rebase',
  ]);
  assert.deepEqual(parents(h), [local, incoming]);
  // no notification about the method next to the result, and nothing is stored unasked
  assert.equal(ui.messages().length, 1);
  assert.equal(stub.workspace.getConfiguration('idemGit').get('updateMethod'), undefined);
  assert.deepEqual(buttons(/^1 file changed in/), ['View Commits']);
}));

test('Pull reports the number of updated files and incoming commits', () => withHarness(async h => {
  remoteCommit(h);
  remoteCommit(h, 'main', 'remote2.txt', 'two\n', 'second remote change');
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await h.run('idemGit.updateProject', h.root);
  assert.deepEqual(ui.messages(), ['2 files changed in 2 commits']);
}));

test('Pull by rebase does not count the own commits it rebased as incoming', () => withHarness(async h => {
  remoteCommit(h);
  await localCommit(h);
  stub.control.setConfig('idemGit.updateMethod', 'rebase');
  await h.run('idemGit.updateProject', h.root);
  assert.deepEqual(ui.messages(), ['1 file changed in 1 commit']);
}));

test('Pull by merge does not count its own merge commit as incoming', () => withHarness(async h => {
  remoteCommit(h);
  await localCommit(h);
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await h.run('idemGit.updateProject', h.root);
  assert.deepEqual(ui.messages(), ['1 file changed in 1 commit']);
}));

test('Pull → Rebase puts the local commits on top of the incoming ones', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  await localCommit(h);

  ui.answer('Rebase the current branch on top of incoming changes');
  await h.run('idemGit.updateProject', h.root);

  assert.deepEqual(h.subjects('HEAD', 2), ['local change', 'remote change']);
  assert.deepEqual(parents(h), [incoming]);
}));

test("Pull → Always Rebase remembers the method", () => withHarness(async h => {
  remoteCommit(h);
  ui.answer('Always Rebase');
  await h.run('idemGit.updateProject', h.root);
  assert.equal(stub.workspace.getConfiguration('idemGit').get('updateMethod'), 'rebase');

  const incoming = remoteCommit(h, 'main', 'remote2.txt');
  await localCommit(h);
  await h.run('idemGit.updateProject', h.root);          // no question this time
  assert.equal(ui.log.filter(l => l.kind === 'quickPick').length, 1);
  assert.deepEqual(parents(h), [incoming]);
}));

test('Pull with the update method setting does not ask', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  const local = await localCommit(h);
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await h.run('idemGit.updateProject', h.root);

  assert.deepEqual(parents(h), [local, incoming]);
  assert.deepEqual(ui.log.map(l => l.kind), ['message']);
}));

test('Pull → View Commits opens the incoming commits in the Log', () => withHarness(async h => {
  const before = h.rev();
  const incoming = remoteCommit(h);
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  ui.answer('View Commits');
  await h.run('idemGit.updateProject', h.root);

  const t = h.log.last('openTab').tab;
  assert.deepEqual([t.title, t.kind, t.filter], ['Pull Info', 'compare', { range: `${before}..${incoming}` }]);
}));

test('Pull when nothing is incoming', () => withHarness(async h => {
  stub.control.setConfig('idemGit.updateMethod', 'rebase');
  await h.run('idemGit.updateProject', h.root);
  assert.deepEqual(ui.messages(), ['Already up to date']);
}));

test('Pull on a branch without tracked branch asks for one and sets it', () => withHarness(async h => {
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  ui.answer('origin/main');
  await h.run('idemGit.updateProject', h.root);

  assert.deepEqual(items("Pull: 'old' has no upstream branch"), ['origin/feature', 'origin/main']);
  assert.equal(upstream(h, 'old'), 'origin/main');
  assert.equal(h.rev(), h.rev('origin/main'));
}, behind));

test('Pull with conflicts stops and opens the Conflicts dialog', () => withHarness(async h => {
  remoteCommit(h, 'main', 'b.txt', 'theirs\n');
  await localCommit(h, 'b.txt', 'mine\n');
  stub.control.setConfig('idemGit.updateMethod', 'rebase');

  await h.run('idemGit.updateProject', h.root);

  assert.deepEqual(ui.messages(), ['Rebase stopped due to conflicts']);
  assert.equal(h.panel('idemGit.conflicts').panel.title, 'Conflicts');
  // the HEAD is detached meanwhile, but it is main that is rebased
  assert.equal(stub.state.statusBarItems[0].text, '$(git-branch) Rebasing main');
}));

test('Abort in a "stopped due to conflicts" notification that is clicked after the rebase is over does nothing, and says so', () => withHarness(async h => {
  remoteCommit(h, 'main', 'b.txt', 'theirs\n');
  await localCommit(h, 'b.txt', 'mine\n');
  stub.control.setConfig('idemGit.updateMethod', 'rebase');

  // the notification stays open: its button is clicked later
  let click!: (button: string) => void;
  ui.answer(() => new Promise<string>(r => { click = r; }));
  await h.run('idemGit.updateProject', h.root);

  h.git('rebase', '--abort');
  // another operation is in progress by then: the old button is not a button for it
  try {
    h.git('merge', 'origin/main');
  } catch { /* stops on the conflict */ }

  await h.refresh();
  assert.match(h.status(), /^UU b\.txt$/m);

  click('Abort');
  await settle();

  assert.ok(fs.existsSync(path.join(h.root, '.git/MERGE_HEAD')), 'the merge is not aborted');
  assert.ok(!ui.messages().includes('Abort Merge'));
  assert.equal(stub.state.statusMessages.at(-1), 'The rebase this was about is over already');
}));

test('Pull is refused in detached HEAD, without remotes and during an unfinished operation', () => withHarness(async h => {
  h.git('checkout', '-q', '--detach');
  await h.refresh();
  await h.run('idemGit.updateProject', h.root);

  h.git('checkout', '-q', 'main');
  await pause(h, 'merge');
  await h.run('idemGit.updateProject', h.root);

  h.git('merge', '--abort');
  h.git('remote', 'remove', 'origin');
  await h.refresh();
  await h.run('idemGit.updateProject', h.root);

  assert.deepEqual(ui.messages(), [
    'Cannot pull: detached HEAD',
    'Cannot pull: the merge is not finished. Resolve the conflicts first.',
    'Cannot pull: no remotes are defined',
  ]);
}, conflicting));

test('Pull… merges the chosen remote branch', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  const local = await localCommit(h);

  ui.answer('main', []);
  await h.run('idemGit.pull', h.root);

  assert.equal(ui.log[0].title, 'Pull to main: git pull origin');
  assert.deepEqual(ui.log[0].items, ['main', 'feature']);
  assert.deepEqual(items('Add Pull Options'), ['--rebase', '--ff-only', '--no-ff', '--squash', '--no-commit', '--no-verify']);
  assert.deepEqual(parents(h), [local, incoming]);
}));

test('Pull… of another branch merges it into the current one', () => withHarness(async h => {
  ui.answer('feature', []);
  await h.run('idemGit.pull', h.root);
  assert.deepEqual(parents(h), [h.rev('origin/main'), h.rev('origin/feature')]);
}));

test('Pull… with --rebase', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  await localCommit(h);
  ui.answer('main', ['--rebase']);
  await h.run('idemGit.pull', h.root);

  assert.deepEqual(parents(h), [incoming]);
  assert.equal(h.subjects('HEAD', 1)[0], 'local change');
}));

test('Pull… with --no-ff creates a merge commit even when a fast-forward is possible', () => withHarness(async h => {
  const before = h.rev();
  const incoming = remoteCommit(h);
  ui.answer('main', ['--no-ff']);
  await h.run('idemGit.pull', h.root);
  assert.deepEqual(parents(h), [before, incoming]);
}));

test('Pull… with --ff-only fails when the branches have diverged', () => withHarness(async h => {
  remoteCommit(h);
  const local = await localCommit(h);
  ui.answer('main', ['--ff-only']);
  await h.run('idemGit.pull', h.root);

  assert.equal(h.rev(), local);
  assert.match(ui.messages()[0], /^Pull failed: /);
}));

test('Pull… with --squash and --no-commit leaves the result uncommitted', () => withHarness(async h => {
  const before = h.rev();
  remoteCommit(h);

  ui.answer('main', ['--squash', '--no-commit']);
  await h.run('idemGit.pull', h.root);

  assert.equal(h.rev(), before);
  assert.equal(h.status(), 'A  remote.txt');
  // not "Already up to date": the pulled changes wait to be committed
  assert.deepEqual(ui.messages(), ['The changes of origin/main are in the working tree (1 file), but not committed. Commit them to finish the merge into main.']);
}));

test('Pull… refuses incompatible options', () => withHarness(async h => {
  const before = h.rev();
  remoteCommit(h);
  ui.answer('main', ['--rebase', '--squash']);
  await h.run('idemGit.pull', h.root);

  assert.deepEqual(ui.messages(), ['Options --rebase and --squash are incompatible']);
  assert.equal(h.rev(), before);
}));

test('Pull… with several remotes asks for the remote first', () => withHarness(async h => {
  h.git('push', '-q', 'backup', 'feature:main');
  await h.run('idemGit.fetch', h.root);
  ui.answer('backup', 'main', []);
  await h.run('idemGit.pull', h.root);

  assert.deepEqual(items('Pull to main'), ['backup', 'origin']);
  assert.deepEqual(parents(h), [h.rev('origin/main'), h.rev('feature')]);
}, backup));

test('Pull… without remotes', () => withHarness(async h => {
  await h.run('idemGit.pull', h.root);
  assert.deepEqual(ui.messages(), ['Cannot pull: no remotes are defined']);
}, { noRemote: true }));

// ------------------------------------------------------------------ merge / rebase

test('Merge… fast-forwards when possible and offers to delete the merged branch', () => withHarness(async h => {
  ui.answer('main', []);
  await h.run('idemGit.merge', h.root);

  assert.equal(ui.log[0].title, 'Merge into old');
  assert.deepEqual(ui.log[0].items, ['feature', 'main', 'origin/feature', 'origin/main', 'v1']);
  assert.deepEqual(
    items('Add Merge Options'),
    ['--no-ff', '--ff-only', '--squash', '-m', '--no-commit', '--no-verify', '--allow-unrelated-histories'],
  );
  assert.equal(h.rev('old'), h.rev('main'));
  assert.deepEqual(buttons('Merged main into old'), ['Delete Branch']);
}, behind));

test('Merge… creates a merge commit when the branches have diverged', () => withHarness(async h => {
  ui.answer('feature', []);
  await h.run('idemGit.merge', h.root);
  assert.deepEqual(parents(h), [h.rev('origin/main'), h.rev('feature')]);
  assert.equal(h.subjects('HEAD', 1)[0], "Merge branch 'feature'");
  assert.ok(h.exists('f.txt'));
}));

test('Merge… with --no-ff', () => withHarness(async h => {
  ui.answer('main', ['--no-ff']);
  await h.run('idemGit.merge', h.root);
  assert.deepEqual(parents(h), [h.rev('v1'), h.rev('main')]);
}, behind));

test('Merge… with --ff-only fails when the branches have diverged', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('feature', ['--ff-only']);
  await h.run('idemGit.merge', h.root);
  assert.equal(h.rev(), before);
  assert.match(ui.messages()[0], /^Merge of feature failed: /);
}));

test('Merge… with --squash stages the changes without committing', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('feature', ['--squash']);
  await h.run('idemGit.merge', h.root);

  assert.equal(h.rev(), before);
  assert.equal(h.status(), 'A  f.txt');
  assert.equal(h.exists('.git/MERGE_HEAD'), false);
}));

test('Merge… with -m asks for the commit message', () => withHarness(async h => {
  ui.answer('feature', ['-m'], 'Bring in the feature');
  await h.run('idemGit.merge', h.root);
  assert.equal(ui.last('input')!.value, "Merge branch 'feature' into main");
  assert.equal(h.subjects('HEAD', 1)[0], 'Bring in the feature');
  assert.equal(parents(h).length, 2);
}));

test('Merge… numbers its steps, and Back returns to the one before', () => withHarness(async h => {
  // the message is asked for, Back returns to the options, where -m is replaced
  ui.answer('feature', ['-m'], { buttons: [0] }, ['--no-ff']);
  await h.run('idemGit.merge', h.root);

  assert.deepEqual(ui.log.filter(l => l.kind !== 'message').map(l => `${l.title} ${l.step}`),
    ['Merge into main 1/2', 'Add Merge Options 2/2', 'Merge 3/3', 'Add Merge Options 2/3']);
  assert.equal(h.subjects('HEAD', 1)[0], "Merge branch 'feature'");
  assert.equal(parents(h).length, 2);
}));

test('Merge… with --no-commit leaves the merge to be committed', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('feature', ['--no-commit']);
  await h.run('idemGit.merge', h.root);

  assert.equal(h.rev(), before);
  assert.equal(h.git('rev-parse', 'MERGE_HEAD'), h.rev('feature'));
  assert.equal(stub.state.statusBarItems[0].text, '$(git-branch) Merging main');
}));

test('Merge… refuses incompatible options', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('feature', ['--no-ff', '--ff-only']);
  await h.run('idemGit.merge', h.root);
  assert.deepEqual(ui.messages(), ['Options --no-ff and --ff-only are incompatible']);
  assert.equal(h.rev(), before);
}));

test('Merge… of a branch that is already merged', () => withHarness(async h => {
  ui.answer('v1', []);
  await h.run('idemGit.merge', h.root);
  assert.deepEqual(ui.messages(), ['Already up to date']);
}));

test('Merge… with conflicts opens the Conflicts dialog', () => withHarness(async h => {
  ui.answer('feature', []);
  await h.run('idemGit.merge', h.root);

  assert.deepEqual(ui.messages(), ['Merge stopped due to conflicts']);
  const page = h.panel('idemGit.conflicts');
  await page.send({ type: 'ready' });
  assert.deepEqual(page.last('state').files, [{ path: 'a.txt', yours: 'Modified', theirs: 'Modified' }]);
  assert.match(h.status(), /^UU a\.txt$/m);
}, conflicting));

test('Rebase… puts the commits of the current branch on top of the chosen one', () => withHarness(async h => {
  ui.answer('feature', []);
  await h.run('idemGit.rebase', h.root);

  assert.equal(ui.log[0].title, 'Rebase');
  assert.deepEqual(ui.log[0].items, ['feature', 'origin/feature', 'origin/main', 'v1']);
  assert.deepEqual(
    items('Add Rebase Options'),
    ['--interactive', '--rebase-merges', '--keep-empty', '--update-refs', '--autosquash', '--no-autosquash'],
  );
  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
  assert.deepEqual(ui.messages(), ['Rebased main onto feature']);
}));

test('Rebase… takes a typed commit hash as the upstream', () => withHarness(async h => {
  const hash = h.rev('feature').slice(0, 10);
  ui.answer({ value: hash, pick: hash }, []);
  await h.run('idemGit.rebase', h.root);

  assert.deepEqual(ui.log[0].items, ['feature', 'origin/feature', 'origin/main', 'v1', hash]);
  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
  assert.deepEqual(ui.messages(), [`Rebased main onto ${hash}`]);
}));

test('Rebase… takes a typed revision when Enter comes before it is listed', () => withHarness(async h => {
  ui.answer(async (qp: any) => {
    qp.type('feature~0');
    qp.accept.fire();
  }, []);

  await h.run('idemGit.rebase', h.root);
  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
}));

test('Rebase… with --update-refs moves the branches that point into the rebased commits', () => withHarness(async h => {
  h.git('branch', 'mid');
  await localCommit(h);
  ui.answer('feature', ['--update-refs']);
  await h.run('idemGit.rebase', h.root);

  assert.equal(h.rev('mid'), h.rev('HEAD~1'));
  assert.deepEqual(h.subjects('HEAD', 3), ['local change', 'change a', 'feature work']);
}));

test('Rebase… refuses incompatible options', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('feature', ['--interactive', '--rebase-merges']);
  await h.run('idemGit.rebase', h.root);
  assert.deepEqual(ui.messages(), ['Options --rebase-merges and --interactive are incompatible']);
  assert.equal(h.rev(), before);
}));

test('Rebase… with conflicts opens the Conflicts dialog', () => withHarness(async h => {
  ui.answer('feature', []);
  await h.run('idemGit.rebase', h.root);
  assert.deepEqual(ui.messages(), ['Rebase stopped due to conflicts']);
  assert.ok(h.exists('.git/rebase-merge'));
  assert.equal(h.panel('idemGit.conflicts').panel.title, 'Conflicts');
}, conflicting));

test('Rebase… is refused while rebasing and in detached HEAD', () => withHarness(async h => {
  await pause(h, 'rebase');
  await h.run('idemGit.rebase', h.root);

  h.git('rebase', '--abort');
  h.git('checkout', '-q', '--detach');
  await h.refresh();
  ui.answer('feature', []);
  await h.run('idemGit.rebase', h.root);

  assert.deepEqual(ui.messages(), [
    'A rebase is already in progress in this repository',
    'Rebase is not possible in the detached HEAD state',
  ]);
}, conflicting));

// ------------------------------------------------------------------ branches, tags, checkout, reset

test('New Branch… creates and checks out the branch', () => withHarness(async h => {
  ui.answer('my new topic', 'Create and Checkout');
  await h.run('idemGit.newBranch', h.root);

  assert.deepEqual(ui.log.map(l => [l.kind, l.title, l.step]), [['input', 'Create New Branch', '1/2'], ['quickPick', 'Create New Branch', '2/2']]);
  assert.deepEqual(ui.log[1].items, ['Create and Checkout', 'Create Only']);
  assert.equal(h.branch(), 'my-new-topic');        // spaces become dashes
  assert.equal(h.rev(), h.rev('main'));
  assert.deepEqual(stub.state.statusMessages, ['Branch my-new-topic was created and checked out']);
}));

test('New Branch… with "Create Only" only creates the branch', () => withHarness(async h => {
  ui.answer('topic', 'Create Only');
  await h.run('idemGit.newBranch', h.root);
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev('topic'), h.rev('main'));
  assert.deepEqual(stub.state.statusMessages, ['Branch topic was created']);
}));

test('New Branch… proposes to check out the branch: Enter alone does', () => withHarness(async h => {
  let active = '';
  ui.answer('topic', (pick: any) => {
    active = pick.activeItems[0].label;
    pick.selectedItems = pick.activeItems;
    pick.accept.fire();
  });
  await h.run('idemGit.newBranch', h.root);

  assert.equal(active, 'Create and Checkout');
  assert.equal(h.branch(), 'topic');
}));

test('New Branch… goes back from the question to the name, which is kept', () => withHarness(async h => {
  ui.answer('topic', { buttons: [0] }, { value: 'topic-2' }, 'Create and Checkout');
  await h.run('idemGit.newBranch', h.root);

  assert.deepEqual(ui.log.map(l => [l.kind, l.step, l.value]), [
    ['input', '1/2', ''], ['quickPick', '2/2', undefined], ['input', '1/2', 'topic'], ['quickPick', '2/2', undefined],
  ]);
  assert.equal(h.branch(), 'topic-2');
  assert.equal(h.git('branch', '--list', 'topic'), '');
}));

test('New Branch… with the name of an existing branch warns and overwrites it', () => withHarness(async h => {
  let warning: any;
  ui.answer((input: any) => {
    input.value = 'feature';
    input.valueEmitter.fire('feature');
    warning = input.validationMessage;
    input.accept.fire();
  }, 'Create Only');
  await h.run('idemGit.newBranch', h.root);

  assert.equal(warning.message, 'Branch name feature already exists. Press Enter to overwrite the existing branch.');
  // Enter alone does not overwrite: the confirmation was not answered
  const old = h.rev('feature');
  assert.equal(ui.last('message')!.title, 'Overwrite Branch');
  assert.equal(ui.last('message')!.detail, `Branch feature already exists (at ${old.slice(0, 8)}). It will be moved to the current commit; commits that are only in feature will no longer be in any branch.`);
  assert.deepEqual([h.branch(), h.rev('feature')], ['main', old]);

  ui.answer({ value: 'feature' }, 'Create and Checkout', 'Overwrite');
  await h.run('idemGit.newBranch', h.root);
  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev('feature'), h.rev('main'));
}));

test('New Branch… with the name of the current branch does not ask whether to check it out', () => withHarness(async h => {
  h.git('checkout', '-q', '-b', 'topic', 'feature');
  await h.refresh();
  const old = h.rev();

  ui.answer('topic', 'Overwrite');
  await h.run('idemGit.newBranch', h.root);
  assert.deepEqual(ui.log.map(l => l.kind), ['input', 'message']);
  assert.deepEqual([h.branch(), h.rev()], ['topic', old]);
}));

test('New Branch… rejects an invalid name', () => withHarness(async h => {
  const seen: unknown[] = [];
  ui.answer((input: any) => {
    for (const v of ['bad..name', 'HEAD', 'ends.lock', '-dash', '@', 'a/.b', 'a.lock/b', 'origin/main', 'feature/sub', ' ']) {
      input.value = v;
      input.valueEmitter.fire(v);
      input.accept.fire();
      seen.push(input.validationMessage);
    }
    input.hide();
  });
  await h.run('idemGit.newBranch', h.root);

  assert.deepEqual(seen, [
    'Branch name bad..name is not valid',
    'HEAD is a reserved keyword',
    'Branch name ends.lock is not valid',
    'Branch name -dash is not valid',
    'Branch name @ is not valid',
    'Branch name a/.b is not valid',
    'Branch name a.lock/b is not valid',
    'Branch name origin/main clashes with the remote branch of the same name',
    'Branch name feature/sub clashes with the existing branch feature',
    'Specify name for the new branch',
  ]);
  assert.deepEqual(h.git('branch', '--format=%(refname:short)').split('\n'), ['feature', 'main']);
}));

test('New Tag… tags the current commit', () => withHarness(async h => {
  ui.answer('v2');
  await h.run('idemGit.newTag', h.root);
  assert.equal(ui.log[0].title, `Create New Tag on ${h.rev().slice(0, 8)}`);
  assert.equal(h.rev('v2'), h.rev('HEAD'));
  assert.deepEqual(stub.state.statusMessages, ['Created tag v2']);
}));

test('New Tag… rejects existing and invalid names', () => withHarness(async h => {
  for (const name of ['v1', 'with space', 'bad..name']) {
    ui.answer(name);
    await h.run('idemGit.newTag', h.root);
  }

  assert.deepEqual(ui.log.map(l => l.detail), [
    'invalid: Tag v1 already exists',
    'invalid: Tag name must not contain spaces',
    'invalid: Tag name bad..name is not valid',
  ]);
  assert.equal(h.git('tag', '--list'), 'v1');
}));

// tag.gpgSign with a program that stands in for gpg: it signs, or fails like gpg without a passphrase prompt
const signingTags = (ok: boolean): Fixture => ({
  setup: ({ git, root }) => {
    const gpg = path.join(root, '..', `fake-gpg-${path.basename(root)}.sh`);
    fs.writeFileSync(gpg, ok
      ? `#!/bin/sh\ncat >/dev/null\necho "\${GPG_TTY-no terminal}" >"${gpg}.tty"\nprintf '\\n[GNUPG:] SIG_CREATED D\\n' >&2\nprintf -- '-----BEGIN PGP SIGNATURE-----\\nfake\\n-----END PGP SIGNATURE-----\\n'\n`
      : '#!/bin/sh\ncat >/dev/null\necho "gpg: signing failed: Inappropriate ioctl for device" >&2\nexit 2\n', { mode: 0o755 });

    git('config', 'tag.gpgSign', 'true');
    git('config', 'gpg.program', gpg);

    // an editor that would never return, were it started
    git('config', 'core.editor', 'sleep 600;:');
  },
});

/** Without the GIT_EDITOR of the test environment and with a terminal for gpg, like a VS Code started from a shell. */
async function likeADesktop(fn: () => Promise<void>): Promise<void> {
  const editor = process.env.GIT_EDITOR;
  delete process.env.GIT_EDITOR;
  process.env.GPG_TTY = '/dev/pts/99';

  try {
    await fn();
  } finally {
    process.env.GIT_EDITOR = editor;
    delete process.env.GPG_TTY;
  }
}

test('New Tag… asks for the message of the tag when tag.gpgSign is set, and signs it', () => withHarness(h => likeADesktop(async () => {
  ui.answer('v2', 'Second release');
  await h.run('idemGit.newTag', h.root);

  const asked = ui.last('input')!;
  assert.deepEqual([asked.title, asked.value], ['Create Signed Tag v2', 'v2']);

  assert.equal(h.git('cat-file', '-t', 'refs/tags/v2'), 'tag');
  const body = h.git('cat-file', '-p', 'refs/tags/v2');
  assert.match(body, /\n\nSecond release\n-----BEGIN PGP SIGNATURE-----\nfake/);
  assert.equal(h.rev('v2^{commit}'), h.rev('HEAD'));
  assert.deepEqual(stub.state.statusMessages, ['Created tag v2']);

  // the signing can be stopped, and gpg has no terminal to ask for a passphrase on
  assert.deepEqual(stub.state.progress.map(p => [p.title, p.cancellable]), [['Creating tag v2…', true]]);
  assert.equal(fs.readFileSync(path.join(h.root, '..', `fake-gpg-${path.basename(h.root)}.sh.tty`), 'utf8').trim(), 'no terminal');
}), signingTags(true)));

test('New Tag… creates no tag when the message of a signed tag is not given', () => withHarness(h => likeADesktop(async () => {
  ui.answer('v2');
  await h.run('idemGit.newTag', h.root);
  assert.equal(ui.last('input')!.title, 'Create Signed Tag v2');
  assert.equal(h.git('tag', '--list'), 'v1');
  assert.deepEqual(stub.state.progress, []);
}), signingTags(true)));

test('New Tag… reports that the tag could not be signed', () => withHarness(h => likeADesktop(async () => {
  ui.answer('v2', 'Second release');
  await h.run('idemGit.newTag', h.root);
  assert.deepEqual(ui.messages(), ['Could not create tag v2: Signing failed. A passphrase cannot be asked for here: if the key needs one, unlock the key first (sign something in a terminal), then try again.']);
  assert.equal(h.git('tag', '--list'), 'v1');
}), signingTags(false)));

test('Creating a tag never waits for an editor', () => withHarness(h => likeADesktop(async () => {
  // a signed tag without a message: git would open the editor for it
  const started = Date.now();
  await assert.rejects((await Repository.open(h.root))!.createTag('v2', 'HEAD'), /no tag message/);
  assert.ok(Date.now() - started < 5000);
  assert.equal(h.git('tag', '--list'), 'v1');
}), signingTags(true)));

test('Checkout Tag or Commit… with a tag detaches HEAD', () => withHarness(async h => {
  ui.answer('v1');
  await h.run('idemGit.checkoutRevision', h.root);

  assert.equal(h.branch(), 'HEAD');
  assert.equal(h.rev(), h.rev('v1'));
  assert.deepEqual(stub.state.statusMessages, ['Checked out v1']);
  assert.equal(stub.state.statusBarItems[0].text, `$(warning) ${h.rev().slice(0, 8)}`);
}));

test('Checkout Tag or Commit… with a commit hash or an expression', () => withHarness(async h => {
  const initial = h.rev('HEAD~2');
  ui.answer(initial);
  await h.run('idemGit.checkoutRevision', h.root);
  assert.equal(h.rev(), initial);
  assert.equal(h.branch(), 'HEAD');

  ui.answer('main~1');
  await h.run('idemGit.checkoutRevision', h.root);
  assert.equal(h.rev(), h.rev('v1'));
  assert.deepEqual(stub.state.statusMessages, [`Checked out ${initial.slice(0, 8)}`, 'Checked out main~1']);
}));

test('Checkout Tag or Commit… with a branch name checks out the branch', () => withHarness(async h => {
  ui.answer('feature');
  await h.run('idemGit.checkoutRevision', h.root);
  assert.equal(h.branch(), 'feature');
}));

test('Checkout Tag or Commit… rejects an unknown reference', () => withHarness(async h => {
  ui.answer('nope');
  await h.run('idemGit.checkoutRevision', h.root);
  assert.equal(ui.log[0].detail, "invalid: Reference 'nope' not found");
  assert.equal(h.branch(), 'main');
}));

test('Reset HEAD… → Hard moves the branch and discards local changes', () => withHarness(async h => {
  h.write('b.txt', 'local edit\n');
  ui.answer('HEAD~1', 'Hard', 'Reset');
  await h.run('idemGit.resetHead', h.root);

  assert.equal(ui.log[2].title, 'Hard Reset');
  assert.equal(ui.log[2].detail, 'The uncommitted changes of b.txt will be lost. This cannot be undone.\n\n1 commit will leave main; Undo in the notification brings it back, the uncommitted changes not.');
  assert.equal(ui.log[0].value, 'HEAD');
  assert.equal(ui.log[1].title, 'Git Reset: main → HEAD~1');
  assert.deepEqual(ui.log[1].items, ['Soft', 'Mixed', 'Hard', 'Keep']);
  assert.equal(h.rev(), h.rev('v1'));
  assert.equal(h.status(), '');
  assert.deepEqual(buttons('Reset main to HEAD~1: 1 commit left the branch'), ['Undo']);
}));

test('Reset HEAD… → Undo puts the branch back where it was; the old tip is in the Git console', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('HEAD~1', 'Mixed', 'Undo');
  await h.run('idemGit.resetHead', h.root);

  assert.equal(h.rev(), before);
  assert.equal(h.status(), '');
  assert.ok(stub.state.output.some((l: string) => l === `Reset main to HEAD~1 (was ${before.slice(0, 8)})`));
  assert.deepEqual(stub.state.statusMessages, ['Undone']);
}));

test('Reset HEAD… → Undo is refused once the branch has moved on', () => withHarness(async h => {
  ui.answer('HEAD~1', 'Mixed', () => {
    h.git('commit', '-q', '--allow-empty', '-m', 'local change');
    return 'Undo';
  });
  await h.run('idemGit.resetHead', h.root);

  assert.ok(ui.messages().includes('Cannot undo: the repository has already been changed'));
  assert.deepEqual(h.subjects('HEAD', 1), ['local change']);
}));

test('Reset HEAD… → Soft keeps the differences staged', () => withHarness(async h => {
  ui.answer('HEAD~1', 'Soft');
  await h.run('idemGit.resetHead', h.root);
  assert.equal(h.rev(), h.rev('v1'));
  assert.equal(h.status(), 'M  a.txt');
}));

test('Reset HEAD… → Mixed (the default mode) keeps the differences unstaged', () => withHarness(async h => {
  ui.answer('v1', {});
  await h.run('idemGit.resetHead', h.root);
  assert.equal(h.rev(), h.rev('v1'));
  assert.equal(h.status(), ' M a.txt');
}));

test('Reset HEAD… → Keep resets the files but keeps local changes', () => withHarness(async h => {
  h.write('b.txt', 'local edit\n');
  ui.answer('HEAD~1', 'Keep');
  await h.run('idemGit.resetHead', h.root);

  assert.equal(h.rev(), h.rev('v1'));
  assert.equal(h.status(), ' M b.txt');
  assert.equal(h.read('a.txt'), 'a1\n' + A);
}));

test('Reset HEAD… proposes the mode used last', () => withHarness(async h => {
  ui.answer('HEAD~1', 'Soft');
  await h.run('idemGit.resetHead', h.root);

  ui.answer('HEAD~1', {});
  await h.run('idemGit.resetHead', h.root);

  assert.equal(h.rev(), h.rev('v1~1'));
  assert.equal(h.status(), 'M  a.txt\nA  src/c.ts');   // soft again: everything stays staged
}));

test('Reset HEAD… never proposes Hard, and Hard asks before it discards local changes', () => withHarness(async h => {
  ui.answer('HEAD', 'Hard');               // a clean working tree: nothing to confirm
  await h.run('idemGit.resetHead', h.root);
  assert.deepEqual(ui.messages(), []);

  h.write('b.txt', 'local edit\n');
  ui.answer('HEAD', {});                    // Enter on what is proposed: Mixed, not Hard
  await h.run('idemGit.resetHead', h.root);
  assert.equal(h.status(), ' M b.txt');

  ui.answer('HEAD', 'Hard');               // the confirmation is not answered
  await h.run('idemGit.resetHead', h.root);
  assert.equal(ui.last('message')!.title, 'Hard Reset');
  assert.equal(h.status(), ' M b.txt');
}));

test('Reset HEAD… numbers its steps, and Back returns to the commit', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('HEAD~1', { buttons: [0] }, 'HEAD', 'Soft');
  await h.run('idemGit.resetHead', h.root);

  assert.deepEqual(ui.log.map(l => l.step), ['1/2', '2/2', '1/2', '2/2']);
  assert.equal(ui.log[2].value, 'HEAD~1');   // what was entered before is kept
  assert.equal(h.rev(), before);
  assert.equal(h.status(), '');
}));

test('Reset HEAD… rejects an unknown commit and can be cancelled', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('nope');
  await h.run('idemGit.resetHead', h.root);
  assert.equal(ui.log[0].detail, 'invalid: There is no such commit');

  ui.answer('HEAD~1', undefined);
  await h.run('idemGit.resetHead', h.root);
  assert.equal(h.rev(), before);
}));

// ------------------------------------------------------------------ remotes

/** Opens the Git Remotes window; `rows()` are its rows as "name url". */
async function remotesWindow(h: Harness, root = h.root) {
  await h.run('idemGit.manageRemotes', root);
  const page = h.panel('idemGit.remotes');
  await page.send({ type: 'ready' });
  return Object.assign(page, { rows: () => (page.last('state').remotes as any[]).map(r => `${r.name} ${r.fetchUrl}`) });
}

test('Manage Remotes… opens a window that lists the remotes with their URLs', () => withHarness(async h => {
  h.git('remote', 'add', 'upstream', 'https://example.com/upstream.git');
  h.git('remote', 'set-url', '--push', 'upstream', 'https://example.com/push.git');
  h.git('remote', 'add', 'spaced', '/srv/my repos/mirror one.git');

  const page = await remotesWindow(h);
  assert.equal(page.panel.title, 'Git Remotes');
  // a URL with spaces in it is listed like any other
  assert.deepEqual(page.rows(), [`origin ${h.origin}`, 'spaced /srv/my repos/mirror one.git', 'upstream https://example.com/upstream.git']);
  assert.equal(page.last('state').remotes[2].pushUrl, 'https://example.com/push.git');
  assert.equal(ui.log.length, 0);

  // once more: the same window
  await h.run('idemGit.manageRemotes', h.root);
  assert.equal(stub.state.panels.filter(p => !p.disposed && p.viewType === 'idemGit.remotes').length, 1);

  await page.send({ type: 'close' });
  assert.ok(page.panel.disposed);
}));

test('Git Remotes → Add… asks for name and URL', () => withHarness(async h => {
  const page = await remotesWindow(h);
  ui.answer('upstream', 'https://example.com/upstream.git');
  await page.send({ type: 'add' });

  assert.deepEqual(ui.log.map(l => `${l.title}: ${l.prompt} [${l.value ?? ""}]`), ['Define Remote: Name []', 'Define Remote: URL []']);
  assert.equal(h.git('remote', 'get-url', 'upstream'), 'https://example.com/upstream.git');
  assert.deepEqual(page.rows(), [`origin ${h.origin}`, 'upstream https://example.com/upstream.git']);
  assert.deepEqual(page.last('select'), { type: 'select', name: 'upstream' });
  assert.deepEqual(stub.state.statusMessages, ['Added remote upstream']);
}));

test('Git Remotes → Add… validates the name and the URL', () => withHarness(async h => {
  const page = await remotesWindow(h);

  const refused = async (...answers: string[]) => {
    ui.answer(...answers);
    await page.send({ type: 'add' });
    return ui.last('input')!.detail;
  };

  assert.equal(await refused('bad name'), 'invalid: Invalid remote name');
  assert.equal(await refused('origin'), "invalid: Remote 'origin' already exists");
  assert.equal(await refused('upstream', ' '), 'invalid: Enter the URL of the remote');
  assert.equal(h.git('remote'), 'origin');
}));

test('Git Remotes of a repository without remotes asks for the first one at once, proposing "origin"', () => withHarness(async h => {
  ui.answer(keep, 'https://example.com/first.git');
  const page = await remotesWindow(h);
  assert.deepEqual(
    ui.log.map(l => `${l.title}: ${l.prompt} [${l.value ?? ""}]`),
    ['Define Remote: Name [origin]', 'Define Remote: URL []'],
  );
  assert.deepEqual(page.rows(), ['origin https://example.com/first.git']);
}, { noRemote: true }));

test('Git Remotes → Edit… changes the URL', () => withHarness(async h => {
  const page = await remotesWindow(h);
  ui.answer(keep, 'https://example.com/moved.git');
  await page.send({ type: 'edit', name: 'origin' });

  assert.deepEqual(
    ui.log.map(l => `${l.title}: ${l.prompt} [${l.value ?? ""}]`),
    ["Edit Remote 'origin': Name [origin]", `Edit Remote 'origin': URL [${h.origin}]`],
  );
  assert.equal(h.git('remote', 'get-url', 'origin'), 'https://example.com/moved.git');
  assert.deepEqual(page.rows(), ['origin https://example.com/moved.git']);
}));

test('Git Remotes → Edit… renames the remote, with the upstream of its branches', () => withHarness(async h => {
  const page = await remotesWindow(h);
  ui.answer('renamed', keep);
  await page.send({ type: 'edit', name: 'origin' });

  assert.equal(h.git('remote'), 'renamed');
  assert.equal(h.git('remote', 'get-url', 'renamed'), h.origin);
  assert.equal(upstream(h, 'main'), 'renamed/main');
  assert.deepEqual(page.rows(), [`renamed ${h.origin}`]);
  assert.deepEqual(page.last('select'), { type: 'select', name: 'renamed' });
}));

test('Git Remotes → Edit… refuses the name of another remote', () => withHarness(async h => {
  h.git('remote', 'add', 'upstream', 'https://example.com/upstream.git');
  const page = await remotesWindow(h);
  ui.answer('origin');
  await page.send({ type: 'edit', name: 'upstream' });

  assert.equal(ui.last('input')!.detail, "invalid: Remote 'origin' already exists");
  assert.equal(h.git('remote'), 'origin\nupstream');
}));

test('Git Remotes → Remove removes the remote after confirmation', () => withHarness(async h => {
  const page = await remotesWindow(h);
  await page.send({ type: 'remove', name: 'origin' });
  assert.match(ui.last('message')!.detail!, /^Remove remote origin\?/);
  assert.equal(h.git('remote'), 'origin');

  ui.answer('Remove');
  await page.send({ type: 'remove', name: 'origin' });
  assert.equal(h.git('remote'), '');
  assert.deepEqual(page.rows(), []);
  assert.deepEqual(stub.state.statusMessages, ['Removed remote origin']);
}));

test('Git Remotes follows remotes that change outside the window', () => withHarness(async h => {
  const page = await remotesWindow(h);
  h.git('remote', 'add', 'outside', 'https://example.com/outside.git');
  await h.run('idemGit.refresh');
  await settle();
  assert.deepEqual(page.rows(), [`origin ${h.origin}`, 'outside https://example.com/outside.git']);
}));

// ------------------------------------------------------------------ paused operations

test('Commit Merge (Continue) concludes a merge whose conflicts are resolved', () => withHarness(async h => {
  await pause(h, 'merge');
  h.write('a.txt', 'a1 merged\n' + A);
  h.git('add', 'a.txt');
  await h.refresh();

  await h.run('idemGit.continueOperation', h.root);

  assert.deepEqual(parents(h), [h.rev('origin/main'), h.rev('feature')]);
  assert.deepEqual(ui.messages(), ['Merge successful']);
  assert.equal(stub.state.statusBarItems[0].text, '$(git-branch) main ↗3');
}, conflicting));

test('Continue with unresolved conflicts opens the Conflicts dialog instead', () => withHarness(async h => {
  await pause(h, 'merge');
  await h.run('idemGit.continueOperation', h.root);
  assert.deepEqual(buttons('Cannot continue the merge: resolve the conflicts first'), []);
  assert.equal(h.panel('idemGit.conflicts').panel.title, 'Conflicts');
  assert.ok(h.exists('.git/MERGE_HEAD'));
}, conflicting));

test('Continue Rebase', () => withHarness(async h => {
  await pause(h, 'rebase');
  h.write('a.txt', 'a1 rebased\n' + A);
  h.git('add', 'a.txt');
  await h.refresh();

  await h.run('idemGit.continueOperation', h.root);

  assert.equal(h.branch(), 'main');
  assert.deepEqual(h.subjects('HEAD', 2), ['change a', 'feature a']);
  assert.deepEqual(ui.messages(), ['Rebase successful']);
}, conflicting));

test('Continue Cherry-Pick', () => withHarness(async h => {
  await pause(h, 'cherry-pick');
  h.write('a.txt', 'a1 picked\n' + A);
  h.git('add', 'a.txt');
  await h.refresh();

  await h.run('idemGit.continueOperation', h.root);

  assert.deepEqual(h.subjects('HEAD', 2), ['feature a', 'change a']);
  assert.deepEqual(ui.messages(), ['Cherry-Pick successful']);
}, conflicting));

test('Continue Revert', () => withHarness(async h => {
  await pause(h, 'revert');
  h.write('a.txt', 'a1 reverted\n' + A);
  h.git('add', 'a.txt');
  await h.refresh();

  await h.run('idemGit.continueOperation', h.root);

  assert.deepEqual(h.subjects('HEAD', 2), ['Revert "change a"', 'change a again']);
  assert.deepEqual(ui.messages(), ['Revert successful']);
}, conflicting));

for (const op of ['merge', 'rebase', 'cherry-pick', 'revert'] as const) {
  const name = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-Pick', revert: 'Revert' }[op];
  test(`Abort ${name} asks for confirmation and restores the state before the ${op}`, () => withHarness(async h => {
    await pause(h, op);
    const head = h.rev('main');

    await h.run('idemGit.abortOperation', h.root);          // not confirmed
    assert.deepEqual([ui.last('message')!.title, ui.last('message')!.detail], [`Abort ${name}`, `Abort ${op} in work?`]);
    assert.match(h.status(), /^UU a\.txt$/m);

    ui.answer('Abort');
    await h.run('idemGit.abortOperation', h.root);
    assert.equal(h.status(), '');
    assert.equal(h.branch(), 'main');
    assert.equal(h.rev(), head);
    assert.deepEqual(stub.state.statusMessages, [`${name} aborted`]);
    assert.equal(stub.state.statusBarItems[0].text.replace(/ ↗\d+$/, ''), '$(git-branch) main');
  }, conflicting));
}

test('Skip Commit (Rebase) drops the conflicting commit and finishes the rebase', () => withHarness(async h => {
  await pause(h, 'rebase');
  ui.answer('Skip Commit');
  await h.run('idemGit.skipCommit', h.root);

  // it names the commit that is given up, and says what became of the rebase
  assert.equal(ui.log[0].title, 'Skip Commit');
  assert.match(ui.log[0].detail!, /^Skip commit [0-9a-f]{7,} change a\?/);
  assert.equal(h.exists('.git/rebase-merge'), false);
  assert.equal(h.rev('main'), h.rev('feature'));
  assert.equal(h.status(), '');
  assert.match(ui.messages().at(-1)!, /^Rebase successful; skipped commit [0-9a-f]{7,} change a$/);
}, conflicting));

test('Skip Commit (Rebase) asks first: cancelling leaves the rebase where it stopped', () => withHarness(async h => {
  await pause(h, 'rebase');
  await h.run('idemGit.skipCommit', h.root);
  assert.equal(h.exists('.git/rebase-merge'), true);
  assert.match(h.status(), /^UU a\.txt/m);
}, conflicting));

test('Continue, Abort and Skip Commit do nothing when no operation is in progress', () => withHarness(async h => {
  const before = h.rev();
  for (const c of ['continueOperation', 'abortOperation', 'skipCommit']) {
    await h.run(`idemGit.${c}`, h.root);
  }

  assert.deepEqual(ui.log, []);
  assert.equal(h.rev(), before);
}));

// The palette cannot rename a command: each operation has a Continue and an Abort of its own, enabled (and so
// listed) while that operation is in progress.
const PALETTE_OPS = {
  merge: ['mergeInProgress', 'commitMerge', 'Commit Merge (Continue)', 'abortMerge', 'Abort Merge'],
  rebase: ['rebaseInProgress', 'continueRebase', 'Continue Rebase', 'abortRebase', 'Abort Rebase'],
  'cherry-pick': ['cherryPickInProgress', 'continueCherryPick', 'Continue Cherry-Pick', 'abortCherryPick', 'Abort Cherry-Pick'],
  revert: ['revertInProgress', 'continueRevert', 'Continue Revert', 'abortRevert', 'Abort Revert'],
} as const;

const context = (key: string) => stub.control.executed('setContext').filter(a => a[0] === key).map(a => a[1]).pop();

test('Palette › Continue and Abort are listed under the name of the operation in progress', () => {
  const { commands, menus } = packageJson().contributes;
  const when = (id: string) => menus.commandPalette.find((m: any) => m.command === id).when;

  for (const [key, cont, contTitle, abort, abortTitle] of Object.values(PALETTE_OPS)) {
    for (const [id, title] of [[cont, contTitle], [abort, abortTitle]]) {
      const { command: _c, ...rest } = commands.find((c: any) => c.command === `idemGit.${id}`);
      assert.deepEqual(rest, { title, category: 'Idem Git', enablement: `idemGit.${key}` });
      assert.equal(when(`idemGit.${id}`), 'idemGit.hasRepository');
    }
  }

  // the commands for whatever is in progress (the Branches popup, the notifications) have a title that fits none
  for (const id of ['idemGit.continueOperation', 'idemGit.abortOperation']) {
    assert.equal(when(id), 'false');
  }
});

for (const op of ['merge', 'rebase', 'cherry-pick', 'revert'] as const) {
  const [key, cont, , abort] = PALETTE_OPS[op];
  const keys = () => Object.values(PALETTE_OPS).filter(o => context(`idemGit.${o[0]}`)).map(o => o[0]);

  test(`Palette › ${PALETTE_OPS[op][4]} and ${PALETTE_OPS[op][2]} are for a ${op} only`, () => withHarness(async h => {
    assert.deepEqual(keys(), []);

    await pause(h, op);
    await settle();
    assert.deepEqual(keys(), [key]);

    // those of the other operations leave it alone, and say why
    const others = (['merge', 'rebase', 'cherry-pick', 'revert'] as const).filter(o => o !== op);
    for (const o of others) {
      for (const id of [PALETTE_OPS[o][1], PALETTE_OPS[o][3]]) {
        await h.run(`idemGit.${id}`);
      }
    }

    assert.match(h.status(), /^UU a\.txt$/m);
    assert.deepEqual(ui.messages(), others.flatMap(o => Array(2).fill(`No ${o} is in progress in work`)));

    // unresolved: Continue shows the conflicts
    await h.run(`idemGit.${cont}`);
    assert.equal(ui.messages().at(-1), `Cannot continue the ${op}: resolve the conflicts first`);

    const head = h.rev('main');
    ui.answer('Abort');
    await h.run(`idemGit.${abort}`);

    assert.equal(h.status(), '');
    assert.equal(h.rev(), head);
    await settle();
    assert.deepEqual(keys(), []);
  }, conflicting));
}

// ------------------------------------------------------------------ annotate

/** The annotation gutter of an editor, one text per line. */
function gutter(ed: stub.StubEditor): string[] {
  const all = [...ed.decorations.values()].flat() as any[];
  return all.map(d => String(d.renderOptions.before.contentText).replace(/ /g, ' ').trim());
}

const cursor = (line: number) => {
  const ed = stub.window.activeTextEditor!;
  ed.selection = new stub.Selection(new stub.Position(line, 0), new stub.Position(line, 0));
};

const hover = (ed: stub.StubEditor, line: number, character = 0): string | undefined =>
  (stub.state.hoverProviders.map(p => p.provideHover(ed.document, new stub.Position(line, character))).find(Boolean) as any)
    ?.contents.value;

const DATE = String.raw`\d[\d./\-‏年月日 ]*\d\.?`;

test('Blame shows date and author of every line; running it again closes the annotations', () => withHarness(async h => {
  const ed = await h.open('a.txt');
  await h.run('idemGit.annotate');

  const lines = gutter(ed);
  assert.equal(lines.length, 8);
  for (const l of lines) {
    assert.match(l, new RegExp(`^${DATE}  Tester$`));
  }

  const bg = ([...ed.decorations.values()].flat() as any[]).map(d => d.renderOptions.before.backgroundColor);
  // the order colours: the commits, newest first, spread over the five theme colours
  const commits = [...new Set(h.git('log', '--format=%H', '--', 'a.txt').split('\n'))];
  assert.deepEqual(bg[0], new stub.ThemeColor('idemGit.blame.color1'));
  assert.deepEqual(bg[1], new stub.ThemeColor(`idemGit.blame.color${Math.floor(5 * (commits.length - 1) / commits.length) + 1}`));

  const before = ([...ed.decorations.values()].flat() as any[]).map(d => d.renderOptions.before);
  assert.deepEqual([before[0].color.id, before[1].color.id], ['idemGit.blame.lastCommitForeground', 'idemGit.blame.foreground']);
  assert.deepEqual(stub.control.executed('setContext').filter(a => a[0] === 'idemGit.annotated').at(-1), ['idemGit.annotated', true]);

  await h.run('idemGit.annotate');
  assert.deepEqual(gutter(ed), []);
}));

test('Close Blame removes the annotation gutter', () => withHarness(async h => {
  const ed = await h.open('a.txt');
  await h.run('idemGit.annotate');
  await h.run('idemGit.closeAnnotations');

  assert.deepEqual(gutter(ed), []);
  assert.deepEqual(stub.control.executed('setContext').filter(a => a[0] === 'idemGit.annotated').at(-1), ['idemGit.annotated', false]);
  assert.equal(hover(ed, 0), undefined);
}));

test('Blame settings under their old names (idemGit.annotate.*) count until the new ones are set', () => withHarness(async h => {
  const ed = await h.open('a.txt');
  stub.control.setConfig('idemGit.annotate.names', 'initials');
  await h.run('idemGit.annotate');
  assert.match(gutter(ed)[0], /  T$/);

  stub.control.setConfig('idemGit.blame.names', 'fullName');
  await settle();
  assert.match(gutter(ed)[0], /  Tester$/);
}));

test('Blame writes the full name of an author unless the setting says otherwise', () => withHarness(async h => {
  const ed = await h.open('names.txt');
  await h.run('idemGit.annotate');
  assert.match(gutter(ed)[0], /  John Smith$/);

  stub.control.setConfig('idemGit.blame.names', 'lastName');
  await settle();
  assert.match(gutter(ed)[0], /  Smith$/);
  assert.doesNotMatch(gutter(ed)[0], /John/);
}, {
  setup: ({ git, write }) => {
    write('names.txt', 'one\n');
    git('add', '.');
    git('commit', '-q', '-m', 'names', '--author', 'John Smith <john@example.com>');
  },
}));

test('Annotations follow the blame settings (revision, names, colors)', () => withHarness(async h => {
  const ed = await h.open('a.txt');
  await h.run('idemGit.annotate');

  stub.control.setConfig('idemGit.blame.showRevision', true);
  stub.control.setConfig('idemGit.blame.showDate', false);
  stub.control.setConfig('idemGit.blame.names', 'initials');
  stub.control.setConfig('idemGit.blame.colors', 'hide');
  await settle();

  assert.deepEqual(gutter(ed).slice(0, 2), [`${h.rev().slice(0, 8)}  T`, `${h.rev('HEAD~2').slice(0, 8)}  T`]);
  assert.equal(([...ed.decorations.values()].flat() as any[])[0].renderOptions.before.backgroundColor, undefined);
}));

test('Blame marks lines that are not committed yet', () => withHarness(async h => {
  h.write('a.txt', 'a1 changed\na2\nnew line\n' + A.slice(3));
  const ed = await h.open('a.txt');
  await h.run('idemGit.annotate');

  assert.equal(gutter(ed)[2], '');
  assert.notEqual(gutter(ed)[1], '');
  assert.equal(hover(ed, 2), 'Not committed yet');

  cursor(2);
  await h.run('idemGit.annotate.copyRevision');
  assert.equal(stub.state.clipboard, '');
}));

test('Blame of a file outside of any repository', () => withHarness(async h => {
  fs.writeFileSync(path.join(h.base, 'loose.txt'), 'x\n');
  await stub.window.showTextDocument(stub.Uri.file(path.join(h.base, 'loose.txt')));
  await h.run('idemGit.annotate');
  assert.deepEqual(ui.messages(), ['Blame is not available: the file is not under Git version control']);
}));

test('Annotation hover shows the commit and links to the annotate actions', () => withHarness(async h => {
  const ed = await h.open('a.txt');
  assert.equal(hover(ed, 0), undefined);

  await h.run('idemGit.annotate');
  const first = hover(ed, 0)!;
  const arg = encodeURIComponent(JSON.stringify([{ repo: h.root, hash: h.rev(), path: 'a.txt', line: 0 }]));

  assert.ok(first.startsWith(`commit [${h.rev()}](command:idemGit.annotate.showInLog?${arg})\n\nAuthor: Tester <tester@example\\.com>\n\nDate: `), first);
  assert.ok(first.includes('change a\n\n---\n\n'));
  assert.deepEqual(
    [...first.matchAll(/\[([^\]]+)\]\(command:idemGit\.annotate\.(\w+)\?/g)].slice(1).map(m => [m[1], m[2]]),
    [
      ['Show Diff', 'showDiff'],
      ['Copy Commit Hash', 'copyRevision'],
      ['Blame Commit', 'annotateRevision'],
      ['Blame Previous Commit', 'annotatePrevious'],
    ],
  );
  assert.ok(!hover(ed, 1)!.includes('annotatePrevious'));      // the line comes from the first commit of the file
  assert.equal(hover(ed, 0, 3), undefined);
}));

test('Blame: Copy Commit Hash (cursor line, gutter menu and hover link)', () => withHarness(async h => {
  await h.open('a.txt', 0);
  await h.run('idemGit.annotate');
  await h.run('idemGit.annotate.copyRevision');

  assert.equal(stub.state.clipboard, h.rev());
  assert.deepEqual(stub.state.statusMessages, [`Copied ${h.rev().slice(0, 8)}`]);

  await h.run('idemGit.annotate.copyRevision', { lineNumber: 2 });         // editor line number menu
  assert.equal(stub.state.clipboard, h.rev('HEAD~2'));

  stub.state.clipboard = '';
  await h.run('idemGit.annotate.copyRevision', { repo: h.root, hash: h.rev(), path: 'a.txt', line: 0 });   // hover link
  assert.equal(stub.state.clipboard, h.rev());
}));

test('Blame: Show Diff opens the changes the commit made to the file', () => withHarness(async h => {
  await h.open('a.txt', 0);
  await h.run('idemGit.annotate');
  await h.run('idemGit.annotate.showDiff');

  cursor(1);
  await h.run('idemGit.annotate.showDiff');

  const [changed, added] = h.diffs();
  const short = (r: string) => h.rev(r).slice(0, 8);
  assert.equal(changed.title, `a.txt (${short('HEAD~1')} ↔ ${short('HEAD')})`);
  assert.deepEqual([JSON.parse(changed.left.query).rev, JSON.parse(changed.right.query).rev], [h.rev('HEAD~1'), h.rev()]);
  assert.equal(added.title, `a.txt (added ↔ ${short('HEAD~2')})`);
  assert.deepEqual([JSON.parse(added.left.query).rev, JSON.parse(added.right.query).rev], ['empty', h.rev('HEAD~2')]);
}));

test('Blame: Blame Commit opens the file at the commit of the line, annotated', () => withHarness(async h => {
  await h.open('a.txt', 1);
  await h.run('idemGit.annotate');
  await h.run('idemGit.annotate.annotateRevision');

  const ed = stub.window.activeTextEditor!;
  assert.deepEqual(
    [ed.document.uri.scheme, JSON.parse(ed.document.uri.query)],
    ['idem-git', { repo: h.root, rev: h.rev('HEAD~2'), path: 'a.txt' }],
  );
  assert.equal(ed.document.getText(), 'a1\n' + A);
  assert.equal(gutter(ed).length, 8);
  assert.ok(hover(ed, 0)!.startsWith(`commit [${h.rev('HEAD~2')}]`));
}));

test('Blame: Blame Previous Commit opens the file before the commit of the line', () => withHarness(async h => {
  await h.open('a.txt', 0);
  await h.run('idemGit.annotate');
  await h.run('idemGit.annotate.annotatePrevious');

  const ed = stub.window.activeTextEditor!;
  assert.equal(JSON.parse(ed.document.uri.query).rev, h.rev('HEAD~1'));
  assert.equal(ed.document.getText(), 'a1\n' + A);
  assert.equal(gutter(ed).length, 8);

  // in that revision every line comes from the first commit of the file
  await h.run('idemGit.annotate.annotatePrevious');
  assert.deepEqual(ui.messages(), ['This line was added in the first commit of the file']);
}));

test('Blame: Show in Git Log selects the commit of the line in the Log', () => withHarness(async h => {
  await h.open('a.txt', 1);
  await h.run('idemGit.annotate');
  await h.run('idemGit.annotate.showInLog');
  assert.deepEqual(h.log.last('reveal'), { type: 'reveal', repo: h.root, hash: h.rev('HEAD~2') });
  assert.equal(stub.control.executed('idemGit.log.focus').length, 1);
}));

test('Blame actions do nothing in an editor without annotations', () => withHarness(async h => {
  await h.open('a.txt', 0);
  for (const c of ['copyRevision', 'showDiff', 'annotateRevision', 'annotatePrevious', 'showInLog']) {
    await h.run(`idemGit.annotate.${c}`);
  }

  assert.deepEqual([stub.state.clipboard, h.diffs().length, h.log.last('reveal'), ui.log.length], ['', 0, undefined, 0]);
}));

// ------------------------------------------------------------------ compare

test('Compare with Commit… diffs the file against the chosen revision', () => withHarness(async h => {
  await h.open('a.txt');
  ui.answer('initial');
  await h.run('idemGit.compareWithRevision');

  assert.equal(ui.log[0].title, 'File History: a.txt');
  assert.deepEqual(ui.log[0].items, ['change a', 'initial']);

  const [d] = h.diffs();
  assert.equal(d.title, `a.txt (${h.rev('HEAD~2').slice(0, 8)} ↔ Local)`);
  assert.deepEqual([JSON.parse(d.left.query).rev, d.right.fsPath], [h.rev('HEAD~2'), h.abs('a.txt')]);
  assert.equal((await stub.workspace.openTextDocument(d.left)).getText(), 'a1\n' + A);
}));

test('Compare with Commit… from the Explorer (file argument)', () => withHarness(async h => {
  ui.answer('add c');
  await h.run('idemGit.compareWithRevision', h.uri('src/c.ts'));
  assert.deepEqual(ui.log[0].items, ['add c']);
  assert.equal(h.diffs()[0].title, `c.ts (${h.rev('v1').slice(0, 8)} ↔ Local)`);
}));

test('Compare Merge Base with Local… asks for the branch and lists what changed here since the two parted', () => withHarness(async h => {
  ui.answer('origin/feature');
  await h.run('idemGit.compareMergeBaseWithLocal', h.root);

  // without the current branch, whose merge base is the branch itself
  assert.equal(ui.log[0].title, 'Compare Merge Base with Local');
  assert.deepEqual(ui.log[0].items, ['feature', 'origin/feature', 'origin/main', 'v1']);
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['Merge base of origin/feature ↔ Local', ['a.txt']]);

  // dismissed: nothing is compared
  ui.answer(undefined);
  await h.run('idemGit.compareMergeBaseWithLocal', h.root);
  assert.deepEqual((await h.compared()).all, ['Merge base of origin/feature ↔ Local']);
}));

test('Compare with Branch or Tag… diffs the file against the chosen branch', () => withHarness(async h => {
  await h.open('a.txt');
  ui.answer('feature');
  await h.run('idemGit.compareWithBranch');

  assert.equal(ui.log[0].title, 'Select Branch to Compare');
  assert.deepEqual(ui.log[0].items, ['feature', 'main', 'origin/feature', 'origin/main', 'v1']);

  const [d] = h.diffs();
  assert.equal(d.title, 'a.txt (feature ↔ Local)');
  assert.deepEqual([JSON.parse(d.left.query), d.right.fsPath], [{ repo: h.root, rev: 'feature', path: 'a.txt' }, h.abs('a.txt')]);

  ui.answer('v1');
  await h.run('idemGit.compareWithBranch', h.uri('src/c.ts'));
  assert.equal(h.diffs()[1].title, 'c.ts (v1 ↔ Local)');
}));

test('Compare with Commit… / Branch… without a file under version control', () => withHarness(async h => {
  await h.run('idemGit.compareWithRevision');
  fs.writeFileSync(path.join(h.base, 'loose.txt'), 'x\n');
  await h.run('idemGit.compareWithBranch', stub.Uri.file(path.join(h.base, 'loose.txt')));
  assert.deepEqual(ui.messages(), ['The file is not under Git version control', 'The file is not under Git version control']);
}));

test('Show History opens a Log tab for the file', () => withHarness(async h => {
  await h.open('src/c.ts');
  await h.run('idemGit.showHistory');
  const t = h.log.last('openTab').tab;
  assert.deepEqual([t.title, t.kind, t.filter], ['History: c.ts', 'history', { paths: ['src/c.ts'], follow: true, branches: ['HEAD'] }]);
}));

test('Show History for Selection opens a Log tab for the selected lines', () => withHarness(async h => {
  const ed = await h.open('a.txt');
  ed.selection = new stub.Selection(new stub.Position(1, 0), new stub.Position(3, 0));
  await h.run('idemGit.showHistoryForSelection');
  const t = h.log.last('openTab').tab;
  assert.deepEqual([t.title, t.kind, t.filter], ['History: a.txt (2–3)', 'history', { paths: ['a.txt'], lines: { start: 2, end: 3 } }]);
}));

test('Commit File… focuses the Commit view', () => withHarness(async h => {
  await h.run('idemGit.commitFile', h.uri('a.txt'));
  assert.equal(stub.control.executed('idemGit.commit.focus').length, 1);
  assert.ok(h.commit.last('focusMessage'));
}));

// ------------------------------------------------------------------ branch status bar item

test('Branch status bar item shows the branch, opens the Branches popup and counts incoming and outgoing commits', () => withHarness(async h => {
  const [item] = stub.state.statusBarItems;
  assert.deepEqual(
    [item.text, item.command, item.visible, item.tooltip.value],
    ['$(git-branch) main', 'idemGit.branches', true, 'Git Branch: **main**'],
  );

  await localCommit(h);
  assert.deepEqual([item.text, item.tooltip.value], ['$(git-branch) main ↗1', 'Git Branch: **main**\n\n1 outgoing commit']);

  remoteCommit(h);
  await h.run('idemGit.fetch', h.root);
  assert.deepEqual(
    [item.text, item.tooltip.value],
    ['$(git-branch) main ↙1 ↗1', 'Git Branch: **main**\n\n1 incoming and 1 outgoing commits'],
  );

  ui.answer(undefined);
  await h.run(item.command);
  assert.equal(ui.last('quickPick')!.title, 'Git Branches');
}));

test('Branch status bar item shows a detached HEAD and a paused operation', () => withHarness(async h => {
  const [item] = stub.state.statusBarItems;

  h.git('checkout', '-q', '--detach', 'v1');
  await h.refresh();
  assert.deepEqual(
    [item.text, item.tooltip.value, item.backgroundColor],
    [`$(warning) ${h.rev('v1').slice(0, 8)}`, "Detached HEAD: no branch is checked out", undefined],
  );

  h.git('checkout', '-q', 'main');
  await pause(h, 'cherry-pick');
  assert.equal(item.text, '$(git-branch) Cherry-picking in main');
  assert.equal(item.backgroundColor.id, 'statusBarItem.warningBackground');

  h.git('cherry-pick', '--abort');
  await pause(h, 'revert');
  assert.equal(item.text, '$(git-branch) Reverting in main ↗1');
}, conflicting));

// ------------------------------------------------------------------ repositories

/** Creates another repository (branch `dev`, one commit with file.txt). */
function makeRepo(h: Harness, dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => h.git({ cwd: dir }, ...a);
  g('init', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(dir, 'file.txt'), 'one\n');
  g('add', '.');
  g('commit', '-q', '-m', 'first');

  return dir;
}

/** Names of the repositories the extension knows (the Stash tree groups by repository when there are several). */
async function repositories(h: Harness): Promise<string[]> {
  const nodes = await h.tree('idemGit.stash');
  return nodes.some(n => n.kind === 'repo') ? nodes.map(n => n.repo.name) : ['(single)'];
}

const nested = (rel: string): Fixture => ({
  setup: ({ git, root }) => {
    const dir = path.join(root, rel);
    fs.mkdirSync(dir, { recursive: true });
    git('-C', dir, 'init', '-q', '-b', 'dev');
    git('-C', dir, 'commit', '-q', '--allow-empty', '-m', 'first');
    fs.writeFileSync(path.join(dir, 'file.txt'), 'one\n');
  },
});

/**
 * Stops a merge in the repository of the `nested` fixture on a conflict in its file.txt (branch `side` into
 * `dev`), behind the extension's back. Returns the folder of the repository.
 */
function conflictInNested(h: Harness, rel: string): string {
  const inner = h.abs(rel);
  const g = (...a: string[]) => h.git({ cwd: inner }, ...a);

  g('add', '.');
  g('commit', '-qm', 'file');
  g('checkout', '-q', '-b', 'side');
  fs.writeFileSync(path.join(inner, 'file.txt'), 'side\n');
  g('commit', '-qam', 'side');
  g('checkout', '-q', 'dev');
  fs.writeFileSync(path.join(inner, 'file.txt'), 'dev\n');
  g('commit', '-qam', 'dev');
  assert.throws(() => g('merge', 'side'));

  return inner;
}

test('A nested repository within the scan depth is found at startup', () => withHarness(async h => {
  assert.deepEqual(await repositories(h), ['work', 'inner']);
  assert.equal(stub.state.statusBarItems[0].tooltip.value, 'Git Branch: **main**\n\nRepository: work');
  assert.deepEqual(
    stub.control.executed('setContext').filter(a => a[0] === 'idemGit.hasRepository').at(-1),
    ['idemGit.hasRepository', true],
  );
}, nested('libs/inner')));

test('Repositories are found at any depth; the depth setting limits the scan', () => withHarness(async h => {
  assert.deepEqual(await repositories(h), ['work', 'deep']);

  // a repository created later, deeper than the limit, is not found
  stub.control.setConfig('idemGit.repositoryScanMaxDepth', 2);
  makeRepo(h, h.abs('p/q/r/deeper'));
  makeRepo(h, h.abs('p/near'));
  await h.run('idemGit.refresh');
  assert.deepEqual(await repositories(h), ['work', 'deep', 'near']);
}, nested('x/y/deep')));

test('A repository outside the workspace is not registered by opening one of its files, but can be added', () => withHarness(async h => {
  const other = makeRepo(h, path.join(h.base, 'elsewhere'));
  await stub.window.showTextDocument(stub.Uri.file(path.join(other, 'file.txt')));
  await settle();
  assert.deepEqual(await repositories(h), ['(single)']);

  await h.run('idemGit.repositories');
  const page = h.panel('idemGit.repositories');
  await page.send({ type: 'ready' });
  ui.answer(other);
  await page.send({ type: 'add' });
  assert.deepEqual(await repositories(h), ['work', 'elsewhere']);

  ui.answer('topic', 'Create and Checkout');
  await h.run('idemGit.newBranch', stub.Uri.file(path.join(other, 'file.txt')));   // commands invoked on a file use its repository
  assert.equal(h.git({ cwd: other }, 'rev-parse', '--abbrev-ref', 'HEAD'), 'topic');
  assert.equal(h.branch(), 'main');
}));

test('Several workspace folders: commands ask for the repository', () => withHarness(async h => {
  const other = makeRepo(h, path.join(h.base, 'second'));
  stub.control.setFolders([h.root, other]);
  await settle();
  assert.deepEqual(await repositories(h), ['work', 'second']);

  ui.answer('second', 'topic', 'Create and Checkout');
  await h.run('idemGit.newBranch');

  assert.equal(ui.log[0].title, 'Select repository');
  assert.deepEqual(ui.log[0].items, ['work', 'second']);
  assert.equal(h.git({ cwd: other }, 'rev-parse', '--abbrev-ref', 'HEAD'), 'topic');
  assert.equal(h.branch(), 'main');
}));

test('Repository picker lists the repository of the active editor first', () => withHarness(async h => {
  const other = makeRepo(h, path.join(h.base, 'second'));
  stub.control.setFolders([h.root, other]);
  await settle();
  await stub.window.showTextDocument(stub.Uri.file(path.join(other, 'file.txt')));
  await settle();

  ui.answer(undefined);
  await h.run('idemGit.fetch');

  assert.deepEqual(ui.log[0].items, ['second', 'work']);
}));

test('A file opened while the workspace is being scanned does not register its repository twice', () => withHarness(async h => {
  const other = makeRepo(h, path.join(h.base, 'second'));
  stub.control.setFolders([h.root, other]);
  await stub.window.showTextDocument(stub.Uri.file(path.join(other, 'file.txt')));
  await settle();
  assert.deepEqual(await repositories(h), ['work', 'second']);
}));

test('Branches popup with several repositories opens for the repository of the status bar without asking and names it', () => withHarness(async h => {
  ui.answer(undefined);
  await h.run('idemGit.branches');
  assert.deepEqual(ui.log.map(l => l.title), ['Git Branches in work']);

  await h.open('libs/inner/file.txt');
  ui.answer(undefined);
  await h.run('idemGit.branches');
  assert.deepEqual(ui.log.map(l => l.title), ['Git Branches in work', 'Git Branches in inner']);
  assert.deepEqual(ui.log[1].items.slice(7), ['dev']);
}, nested('libs/inner')));

test('Branches… invoked on a file or folder (Git submenu) opens the popup of its repository without asking', () => withHarness(async h => {
  for (const [target, title] of [
    ['libs/inner/file.txt', 'Git Branches in inner'],
    ['libs/inner', 'Git Branches in inner'],
    ['a.txt', 'Git Branches in work'],
  ]) {
    ui.log.length = 0;
    ui.answer(undefined);
    await h.run('idemGit.branches', stub.Uri.file(h.abs(target)));
    assert.deepEqual(ui.log.map(l => l.title), [title]);
  }
}, nested('libs/inner')));

test('Commands invoked on a side of a diff use the repository of that revision', () => withHarness(async h => {
  const inner = h.abs('libs/inner');
  const uri = stub.Uri.from({
    scheme: 'idem-git',
    path: '/file.txt',
    query: JSON.stringify({ repo: inner, rev: 'HEAD', path: 'file.txt' }),
  });

  ui.answer('topic', 'Create and Checkout');
  await h.run('idemGit.newBranch', uri);

  assert.equal(ui.log.some(l => l.title === 'Select repository'), false);
  assert.equal(h.git({ cwd: inner }, 'rev-parse', '--abbrev-ref', 'HEAD'), 'topic');
  assert.equal(h.branch(), 'main');
}, nested('libs/inner')));

test('Resolve Conflicts… invoked on a file prefers its repository when several have conflicts', () => withHarness(async h => {
  const inner = conflictInNested(h, 'libs/inner');
  await pause(h, 'merge');

  const files = async () => {
    const page = h.panel('idemGit.conflicts');
    await page.send({ type: 'ready' });
    return page.last('state').files.map((f: any) => f.path);
  };

  await h.run('idemGit.resolveConflicts', stub.Uri.file(path.join(inner, 'file.txt')));
  assert.deepEqual(await files(), ['file.txt']);
  await h.run('idemGit.resolveConflicts', stub.Uri.file(h.abs('b.txt')));
  assert.deepEqual(await files(), ['a.txt']);
  assert.equal(ui.log.some(l => l.title === 'Select repository'), false);
}, { setup: f => {
  conflicting.setup!(f);
  nested('libs/inner').setup!(f);
} }));

// ------------------------------------------------------------------ repository status bar item

const repoItem = () => stub.state.statusBarItems.find(i => i.name === 'Git Repository (Idem Git)');

test('Repository status bar item opens the Repositories dialog with a single repository and selects one with several', () => withHarness(async h => {
  assert.deepEqual([repoItem().visible, repoItem().text, repoItem().command], [true, '$(repo) work', 'idemGit.repositories']);
  assert.match(repoItem().tooltip.value, /Click to open Repositories…/);

  await h.run(repoItem().command);
  assert.equal(h.panel('idemGit.repositories').panel.title, 'Repositories');

  makeRepo(h, h.abs('x/y/deep'));
  await h.run('idemGit.refresh');
  await h.open('x/y/deep/file.txt');
  assert.deepEqual([repoItem().visible, repoItem().text, repoItem().command], [true, '$(repo) deep', 'idemGit.selectRepository']);
}));

test('Repository status bar item follows the active editor in auto mode', () => withHarness(async h => {
  const item = repoItem();
  assert.deepEqual(
    [item.visible, item.text, item.tooltip.value],
    [true, '$(repo) work', 'Git Repository: **work**\n\nAuto: follows the active editor\n\nClick to select a repository or open Repositories…'],
  );

  await h.open('libs/inner/file.txt');
  assert.deepEqual([item.text, stub.state.statusBarItems[0].text], ['$(repo) inner', '$(git-branch) dev']);

  await h.open('a.txt');
  assert.deepEqual([item.text, stub.state.statusBarItems[0].text], ['$(repo) work', '$(git-branch) main']);
}, nested('libs/inner')));

test('Repository status bar item → a manually selected repository stays whatever file is opened, until Auto is chosen', () => withHarness(async h => {
  const item = repoItem();
  const [branch] = stub.state.statusBarItems;

  ui.answer('inner');
  await h.run(item.command);
  assert.equal(ui.log[0].title, 'Select Repository');
  assert.deepEqual(ui.log[0].items, ['Auto', 'work', 'inner', 'Repositories…']);
  assert.deepEqual([item.text, branch.text], ['$(repo) inner $(pinned)', '$(git-branch) dev']);
  assert.match(item.tooltip.value, /Selected manually/);

  await h.open('a.txt');
  assert.deepEqual([item.text, branch.text], ['$(repo) inner $(pinned)', '$(git-branch) dev']);

  ui.answer(undefined);
  await h.run('idemGit.branches');
  assert.equal(ui.last('quickPick')!.title, 'Git Branches in inner');

  ui.answer('Auto');
  await h.run(item.command);
  assert.deepEqual([item.text, branch.text], ['$(repo) work', '$(git-branch) main']);
}, nested('libs/inner')));

test('Repository status bar item → a dismissed picker keeps the selection; the selected repository leads other repository pickers', () => withHarness(async h => {
  ui.answer('inner');
  await h.run('idemGit.selectRepository');
  ui.answer(undefined);
  await h.run('idemGit.selectRepository');
  assert.equal(repoItem().text, '$(repo) inner $(pinned)');

  ui.answer(undefined);
  await h.run('idemGit.fetch');
  assert.deepEqual(ui.last('quickPick')!.items, ['inner', 'work']);
}, nested('libs/inner')));

test('Repository status bar item → the selection falls back to auto when the selected repository goes away', () => withHarness(async h => {
  const other = makeRepo(h, path.join(h.base, 'second'));
  stub.control.setFolders([h.root, other]);
  await settle();

  ui.answer('second');
  await h.run('idemGit.selectRepository');
  assert.equal(stub.state.statusBarItems[0].text, '$(git-branch) dev');

  stub.control.setFolders([h.root]);
  await settle();
  assert.deepEqual([repoItem().text, stub.state.statusBarItems[0].text], ['$(repo) work', '$(git-branch) main']);
}));

test('Stash tree → Clear with several repositories asks for the repository', () => withHarness(async h => {
  h.write('a.txt', 'stashed\n');
  h.git('stash', 'push', '-q');

  const inner = h.abs('libs/inner');
  fs.writeFileSync(path.join(inner, 'file.txt'), 'two\n');
  h.git({ cwd: inner }, 'add', '.');
  h.git({ cwd: inner }, 'stash', 'push', '-q');

  ui.answer('inner', 'Clear');
  await h.run('idemGit.stash.clear');

  assert.equal(h.git({ cwd: inner }, 'stash', 'list'), '');
  assert.notEqual(h.git('stash', 'list'), '');
  const nodes = await h.tree('idemGit.stash');
  assert.deepEqual(await Promise.all(nodes.map(async n => (await h.tree('idemGit.stash', n)).length)), [1, 0]);
}, nested('libs/inner')));

test('Stash tree → Clear of a repository node clears that repository without asking which', () => withHarness(async h => {
  h.write('a.txt', 'stashed\n');
  h.git('stash', 'push', '-q');
  await h.refresh();

  const provider = stub.state.treeProviders.get('idemGit.stash');
  const nodes = await h.tree('idemGit.stash');
  assert.deepEqual(nodes.map(n => provider.getTreeItem(n).contextValue), ['stashRepo', 'stashRepoEmpty']);

  ui.answer('Clear');
  await h.run('idemGit.stash.clear', nodes[0]);

  assert.equal(h.git('stash', 'list'), '');
  assert.equal(ui.log.some(l => l.title === 'Select repository'), false);
  assert.equal(stub.control.executed('setContext').filter(a => a[0] === 'idemGit.severalRepositories').map(a => a[1]).pop(), true);
}, nested('libs/inner')));

test('Resolve Conflicts… with several repositories opens the one that has conflicts', () => withHarness(async h => {
  conflictInNested(h, 'libs/inner');

  await h.refresh();
  await h.run('idemGit.resolveConflicts');
  const page = h.panel('idemGit.conflicts');
  await page.send({ type: 'ready' });

  assert.deepEqual(
    [page.last('state').description, page.last('state').files.map((f: any) => f.path)],
    ['Merging branch side into branch dev', ['file.txt']],
  );
}, nested('libs/inner')));

test('Cancelling the repository picker does nothing', () => withHarness(async h => {
  ui.answer(undefined);
  await h.run('idemGit.fetch');
  assert.deepEqual(ui.messages(), []);
}, nested('libs/inner')));

test('Without a repository commands say so and the branch status bar item is hidden', () => withHarness(async h => {
  const empty = path.join(h.base, 'empty');
  fs.mkdirSync(empty);
  stub.control.setFolders([empty]);
  await settle();

  for (const c of ['fetch', 'branches', 'newBranch']) {
    await h.run(`idemGit.${c}`);
  }

  assert.deepEqual(ui.messages(), Array(3).fill('No Git repository is registered in the workspace'));
  assert.equal(stub.state.statusBarItems[0].visible, false);
  assert.deepEqual([repoItem().visible, repoItem().text, repoItem().command], [true, '$(repo) No Repository', 'idemGit.repositories']);
  assert.deepEqual(
    stub.control.executed('setContext').filter(a => a[0] === 'idemGit.hasRepository').at(-1),
    ['idemGit.hasRepository', false],
  );
}));
