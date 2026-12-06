// The Push, interactive Rebase and Conflicts dialogs (webview panels): the tests send the messages
// the pages send when the user acts in them.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withHarness, ui, stub, Harness, Fixture, Page, settle } from './harness';
import { A, buttons, conflicting, localCommit, originRef, pause, remoteCommit } from './commands.util';

type Panel = Page & { panel: stub.StubPanel };

// ================================================================== Push

async function openPush(h: Harness): Promise<Panel> {
  await h.run('idemGit.push', h.root);
  const page = h.panel('idemGit.push');
  await page.send({ type: 'ready' });
  return page;
}

const push = (page: Panel, o: Record<string, unknown> = {}) =>
  page.send({ type: 'push', force: false, tags: undefined, noVerify: false, ...o });
const subjects = (page: Panel) => page.last('state').commits.map((c: any) => c.subject);

const backup: Fixture = { setup: ({ git, root }) => {
  const dir = path.join(root, '..', 'backup.git');
  git('init', '-q', '--bare', dir);
  git('remote', 'add', 'backup', dir);
} };

test('Push… shows the outgoing commits of the current branch and its target', () => withHarness(async h => {
  await localCommit(h);
  const page = await openPush(h);
  const s = page.last('state');

  assert.equal(page.panel.title, 'Push Commits');
  assert.deepEqual({ ...s, commits: subjects(page) }, {
    type: 'state', repo: 'work', root: h.root, source: 'main', remote: 'origin', target: 'main', remotes: ['origin'],
    remoteBranches: ['feature', 'main'], isNew: false, setUpstream: false, commits: ['local change'], behind: 0,
  });
}));

test('Push dialog: selecting a commit loads its details', () => withHarness(async h => {
  const hash = await localCommit(h);
  const page = await openPush(h);
  await page.send({ type: 'details', hash });

  const d = page.last('details').details;
  assert.equal(d.hash, hash);
  assert.deepEqual(d.changes.map((c: any) => [c.status, c.path]), [['added', 'local.txt']]);
}));

test('Push dialog: selecting a file of a commit opens its diff', () => withHarness(async h => {
  h.write('a.txt', 'edited\n' + A);
  const hash = await localCommit(h);
  const page = await openPush(h);
  await page.send({ type: 'diff', hash, change: { path: 'a.txt', status: 'modified' } });

  const [d] = h.diffs();
  assert.equal(d.title, `a.txt (${h.rev('HEAD~1').slice(0, 8)} ↔ ${hash.slice(0, 8)})`);
  assert.deepEqual([JSON.parse(d.left.query).rev, JSON.parse(d.right.query).rev], [h.rev('HEAD~1'), hash]);

  // beside the dialog and without taking the focus: the dialog is not buried under the diff
  assert.deepEqual(stub.control.executed('vscode.diff')[0][3], { preview: true, preserveFocus: true, viewColumn: stub.ViewColumn.Beside });
}));

test('Push dialog: a second Push while one is running is ignored; the page is told that it is busy', () => withHarness(async h => {
  const hash = await localCommit(h);
  const page = await openPush(h);

  const click = () => page.webview.received.fireAsync({ type: 'push', force: false, tags: undefined, noVerify: false });
  await Promise.all([click(), click(), page.webview.received.fireAsync({ type: 'fetch' })]);
  await settle();

  assert.equal(originRef(h, 'main'), hash);
  assert.deepEqual(ui.messages(), ['Pushed 1 commit to origin/main']);
  assert.deepEqual(page.posted('busy'), [{ type: 'busy', label: 'Pushing…' }]);
}));

test('Push dialog: the buttons are enabled again after a failed push and after Fetch', () => withHarness(async h => {
  remoteCommit(h);
  await localCommit(h);
  const page = await openPush(h);

  ui.answer(undefined);
  await push(page);
  assert.deepEqual(page.posted('busy'), [{ type: 'busy', label: 'Pushing…' }, { type: 'busy' }]);

  page.clear();
  await page.send({ type: 'fetch' });
  assert.deepEqual(page.posted('busy'), [{ type: 'busy', label: 'Fetching…' }, { type: 'busy' }]);
  assert.equal(page.last('state').behind, 1);
}));

test('Push dialog: a commit made while the dialog is open is listed', () => withHarness(async h => {
  const page = await openPush(h);
  assert.deepEqual(subjects(page), []);

  page.clear();
  await localCommit(h);
  assert.deepEqual(subjects(page), ['local change']);
  assert.equal(page.posted('state').length, 1);
}));

test('Push dialog → Push sends the commits and closes the dialog', () => withHarness(async h => {
  const hash = await localCommit(h);
  const page = await openPush(h);
  await push(page);

  assert.equal(originRef(h, 'main'), hash);
  assert.equal(page.panel.disposed, true);
  assert.deepEqual(ui.messages(), ['Pushed 1 commit to origin/main']);
}));

test('Push dialog → Push with nothing to push', () => withHarness(async h => {
  const page = await openPush(h);
  assert.deepEqual(subjects(page), []);
  await push(page);
  assert.deepEqual(ui.messages(), ['Everything is up to date']);
}));

test('Push dialog → Push Tags: All', () => withHarness(async h => {
  await localCommit(h);
  h.git('tag', 'light', 'feature');
  const page = await openPush(h);
  await push(page, { tags: 'all' });

  assert.equal(originRef(h, 'refs/tags/light'), h.rev('feature'));
  assert.equal(originRef(h, 'refs/tags/v1'), h.rev('v1'));
  assert.equal(originRef(h, 'main'), h.rev());
}));

test('Push dialog → Push Tags: Current Branch pushes only annotated tags of the pushed commits', () => withHarness(async h => {
  await localCommit(h);
  h.git('tag', '-a', 'release', '-m', 'release');
  h.git('tag', '-a', 'elsewhere', '-m', 'elsewhere', 'feature~0');
  h.git('tag', 'light');

  const page = await openPush(h);
  await push(page, { tags: 'follow' });

  assert.equal(originRef(h, 'refs/tags/release^{}'), h.rev());
  assert.equal(originRef(h, 'refs/tags/light'), undefined);
}));

test('Push dialog → Push runs the pre-push hook unless "Run Git hooks" is off', () => withHarness(async h => {
  const hash = await localCommit(h);
  fs.mkdirSync(h.abs('.git/hooks'), { recursive: true });
  fs.writeFileSync(h.abs('.git/hooks/pre-push'), '#!/bin/sh\necho hook says no >&2\nexit 1\n', { mode: 0o755 });

  const page = await openPush(h);
  await push(page);
  assert.notEqual(originRef(h, 'main'), hash);
  assert.match(ui.messages()[0], /^Push failed/);
  assert.equal(page.panel.disposed, false);

  await push(page, { noVerify: true });
  assert.equal(originRef(h, 'main'), hash);
}));

test('Push dialog: choosing another target branch (setTarget)', () => withHarness(async h => {
  const page = await openPush(h);
  await page.send({ type: 'setTarget', target: 'feature' });
  assert.equal(page.last('state').target, 'feature');
  assert.deepEqual(subjects(page), ['change a']);
  assert.equal(page.last('state').behind, 1);

  await page.send({ type: 'setTarget', remote: 'backup', target: 'main' });
  assert.deepEqual([page.last('state').remote, page.last('state').isNew, page.last('state').remoteBranches], ['backup', true, []]);
}, backup));

test('Push dialog: editing the target to a new branch name pushes to a new branch', () => withHarness(async h => {
  const page = await openPush(h);
  ui.answer({ value: 'review/topic', pick: 'review/topic' });
  await page.send({ type: 'editTarget' });

  assert.deepEqual(ui.last('quickPick')!.items, ['review/topic', 'feature', 'main']);
  assert.deepEqual([page.last('state').target, page.last('state').isNew], ['review/topic', true]);

  await push(page);
  assert.equal(originRef(h, 'review/topic'), h.rev());
  assert.deepEqual(ui.messages(), ['Pushed main to new branch origin/review/topic']);
}));

test('Push dialog: editing the target to an existing remote branch', () => withHarness(async h => {
  const page = await openPush(h);
  ui.answer('feature');
  await page.send({ type: 'editTarget' });
  assert.equal(ui.last('quickPick')!.title, 'Push main → origin');
  assert.deepEqual([page.last('state').target, page.last('state').isNew], ['feature', false]);
}));

test('Push dialog: selecting another remote (editRemote)', () => withHarness(async h => {
  const page = await openPush(h);
  ui.answer('backup');
  await page.send({ type: 'editRemote' });

  assert.deepEqual(ui.last('quickPick')!.items, ['backup', 'origin']);
  assert.deepEqual([page.last('state').remote, page.last('state').isNew], ['backup', true]);
  assert.deepEqual(subjects(page), []);       // only commits that are on no remote yet are listed

  await push(page);
  assert.equal(h.git({ cwd: path.join(h.base, 'backup.git') }, 'rev-parse', 'main'), h.rev());
}, backup));

test('Push dialog → Fetch shows incoming commits', () => withHarness(async h => {
  const page = await openPush(h);
  const incoming = remoteCommit(h);
  await page.send({ type: 'fetch' });
  assert.equal(h.rev('origin/main'), incoming);
  assert.equal(page.last('state').behind, 1);
}));

test('Push dialog → Force Push asks for confirmation and overwrites the remote branch', () => withHarness(async h => {
  h.git('commit', '-q', '--amend', '-m', 'change a (amended)');
  await h.refresh();
  const page = await openPush(h);

  await push(page, { force: true });           // confirmation not answered
  assert.equal(ui.last('message')!.detail, 'Force push to origin/main? This may overwrite commits on the remote.');
  assert.notEqual(originRef(h, 'main'), h.rev());
  assert.equal(page.panel.disposed, false);

  ui.answer('Force Push');
  await push(page, { force: true });
  assert.equal(originRef(h, 'main'), h.rev());
  assert.equal(ui.last('message')!.title, 'Force pushed main to origin/main');
}));

test('Push of a new branch creates it on the remote and tracks it', () => withHarness(async h => {
  ui.answer('topic');
  await h.run('idemGit.newBranch', h.root);
  await localCommit(h);

  const page = await openPush(h);
  const s = page.last('state');
  assert.deepEqual([s.source, s.target, s.isNew, s.setUpstream, subjects(page)], ['topic', 'topic', true, true, ['local change']]);

  await push(page);
  assert.equal(originRef(h, 'topic'), h.rev());
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'topic@{upstream}'), 'origin/topic');
  assert.deepEqual(ui.messages(), ['Pushed topic to new branch origin/topic']);
}));

test('Push rejected → Rebase updates the branch and pushes again', () => withHarness(async h => {
  remoteCommit(h);
  await localCommit(h);
  const page = await openPush(h);

  ui.answer('Rebase');
  await push(page);

  assert.deepEqual(buttons('Push Rejected'), ['Merge', 'Rebase', 'Force Push']);
  assert.deepEqual(h.subjects('HEAD', 2), ['local change', 'remote change']);
  assert.equal(originRef(h, 'main'), h.rev());
  assert.equal(page.panel.disposed, true);
  assert.equal(ui.last('message')!.title, 'Pushed 1 commit to origin/main');
}));

test('Push rejected → Merge merges the remote changes and pushes again', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  const local = await localCommit(h);
  const page = await openPush(h);

  ui.answer('Merge');
  await push(page);

  assert.deepEqual(h.git('log', '-1', '--format=%P').split(' '), [local, incoming]);
  assert.equal(originRef(h, 'main'), h.rev());
  assert.equal(page.panel.disposed, true);
}));

test('Push rejected → cancelling leaves everything as it was', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  const local = await localCommit(h);
  const page = await openPush(h);
  await push(page);

  assert.equal(ui.last('message')!.title, 'Push Rejected');
  assert.equal(originRef(h, 'main'), incoming);
  assert.equal(h.rev(), local);
  assert.equal(page.panel.disposed, false);
}));

test('Push rejected → Force Push (after a fetch) overwrites the remote commits', () => withHarness(async h => {
  remoteCommit(h);
  const local = await localCommit(h);
  const page = await openPush(h);
  await page.send({ type: 'fetch' });

  ui.answer('Force Push', 'Force Push');
  await push(page);

  assert.equal(originRef(h, 'main'), local);
  assert.equal(ui.last('message')!.title, 'Force pushed main to origin/main');
}));

test('A force push that the server refuses (receive.denyNonFastForwards) says so and does not offer to force again', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  h.git({ cwd: h.origin } as any, 'config', 'receive.denyNonFastForwards', 'true');
  await localCommit(h);
  const page = await openPush(h);
  await page.send({ type: 'fetch' });

  ui.answer('Force Push', 'Force Push');
  await push(page);

  assert.equal(originRef(h, 'main'), incoming);
  assert.deepEqual(ui.messages(), ['Push Rejected', 'Force Push', 'Force Push Refused']);
  assert.match(ui.last('message')!.detail!, /^origin does not allow replacing the commits of main/);
}));

// Current behaviour (see report): the force push uses --force-with-lease, so remote commits that were
// never fetched are not overwritten and the "Push Rejected" dialog simply comes up again.
test('Push rejected → Force Push does not overwrite remote commits that were not fetched', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  await localCommit(h);
  const page = await openPush(h);

  ui.answer('Force Push', 'Force Push');
  await push(page);

  assert.equal(originRef(h, 'main'), incoming);
  // it does not come back to "Push Rejected": it says that the remote has to be fetched first
  assert.deepEqual(ui.messages(), ['Push Rejected', 'Force Push', 'Force Push Rejected']);
  assert.deepEqual(ui.last('message')!.items, ['Fetch']);
  assert.match(ui.last('message')!.detail!, /^origin\/main has changed since the last fetch, so the force push did not overwrite it\./);
  assert.equal(page.panel.disposed, false);
}));

test('Push rejected → Force Push → Fetch shows the commits a force push would replace', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  await localCommit(h);
  const page = await openPush(h);

  ui.answer('Force Push', 'Force Push', 'Fetch');
  await push(page);

  assert.equal(h.rev('origin/main'), incoming);
  assert.equal(page.last('state').behind, 1);
  assert.equal(page.panel.disposed, false);
}));

test('Push rejected → Merge with conflicts closes the dialog and opens the Conflicts dialog', () => withHarness(async h => {
  remoteCommit(h, 'main', 'b.txt', 'theirs\n');
  await localCommit(h, 'b.txt', 'mine\n');
  const page = await openPush(h);

  ui.answer('Merge');
  await push(page);

  assert.equal(page.panel.disposed, true);
  assert.ok(ui.messages().includes('Merge stopped due to conflicts'));
  assert.equal(h.panel('idemGit.conflicts').panel.title, 'Conflicts');
  assert.equal(h.status(), 'UU b.txt');
}));

test('Push rejected for a branch that is not checked out asks to check it out', () => withHarness(async h => {
  remoteCommit(h, 'feature');
  h.git('branch', '-q', '-f', 'feature', 'feature~1');
  h.git('commit', '-q', '--allow-empty', '-m', 'unrelated');   // keep main current
  await h.refresh();

  ui.answer('feature', 'Push…');
  await h.run('idemGit.branches', h.root);
  const page = h.panel('idemGit.push');
  await page.send({ type: 'ready' });

  h.git('branch', '-q', '-f', 'feature', 'v1');
  h.git('checkout', '-q', 'feature');
  h.write('n.txt', 'n\n');
  h.git('add', '.');
  h.git('commit', '-qm', 'other feature work');
  h.git('checkout', '-q', 'main');

  ui.answer('Merge');
  await push(page);
  assert.equal(ui.last('message')!.title, 'Check out feature to pull into it before pushing.');
}));

test('Push dialog → Cancel closes the dialog without pushing', () => withHarness(async h => {
  const hash = await localCommit(h);
  const page = await openPush(h);
  await page.send({ type: 'cancel' });
  assert.equal(page.panel.disposed, true);
  assert.notEqual(originRef(h, 'main'), hash);
}));

test('Push… in detached HEAD state is refused', () => withHarness(async h => {
  h.git('checkout', '-q', '--detach');
  await h.refresh();
  await h.run('idemGit.push', h.root);
  assert.deepEqual(ui.messages(), ['Cannot push: detached HEAD. Check out a branch first.']);
  assert.equal(stub.state.panels.length, 0);
}));

test('Push… without remotes offers to define one', () => withHarness(async h => {
  ui.answer('Define Remote', 'origin', path.join(h.base, 'new.git'));
  await h.run('idemGit.push', h.root);
  await settle();
  assert.equal(ui.messages()[0], 'Cannot push: no remotes are defined');

  // the Git Remotes window asks for the first remote at once
  await h.panel('idemGit.remotes').send({ type: 'ready' });
  assert.equal(h.git('remote', 'get-url', 'origin'), path.join(h.base, 'new.git'));
}, { noRemote: true }));

// ================================================================== Interactive rebase

/** main gets three more commits; rebasing onto feature interactively then offers four commits. */
const three: Fixture = {
  setup: ({ git, write }) => {
    for (const n of ['one', 'two', 'three']) {
      write(`${n}.txt`, `${n}\n`);
      git('add', '.');
      git('commit', '-q', '-m', n);
    }
  },
};

async function openRebase(h: Harness): Promise<{ page: Panel; hash: Record<string, string> }> {
  ui.answer('feature', ['--interactive']);
  await h.run('idemGit.rebase', h.root);

  const page = h.panel('idemGit.rebase');
  await page.send({ type: 'ready' });

  const hash: Record<string, string> = {};
  for (const c of page.last('state').commits) {
    hash[c.subject] = c.hash;
  }

  return { page, hash };
}

test('Rebase… with --interactive opens the editor with the commits to put on the upstream; nothing is rebased before Start', () => withHarness(async h => {
  const before = h.rev();
  const { page, hash } = await openRebase(h);

  assert.equal(page.panel.title, 'Rebasing Commits');
  const s = page.last('state');
  assert.deepEqual([s.branch, s.onto], ['main', 'feature']);
  assert.deepEqual(s.commits.map((c: any) => c.subject), ['change a', 'one', 'two', 'three']);
  assert.deepEqual(Object.values(s.messages), ['change a', 'one', 'two', 'three']);
  assert.equal(h.rev(), before);
  assert.deepEqual(ui.messages(), []);

  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'drop', hash: hash.one },
    { action: 'pick', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });

  assert.equal(page.panel.disposed, true);
  assert.deepEqual(h.subjects('HEAD', 4), ['three', 'two', 'change a', 'feature work']);
  assert.equal(h.rev('HEAD~3'), h.rev('feature'));
  assert.deepEqual(buttons('Rebase successful'), ['Undo']);
}, three));

test('Rebase… with --interactive → Cancel leaves the branch where it was', () => withHarness(async h => {
  const before = h.rev();
  const { page } = await openRebase(h);
  await page.send({ type: 'cancel', dirty: false });
  assert.equal(page.panel.disposed, true);
  assert.equal(h.rev(), before);
}, three));

test('Rebase dialog → a rebase that git refuses keeps the dialog and its plan, with what git said', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  const before = h.rev();
  h.write('.git/hooks/pre-rebase', '#!/bin/sh\necho "not on a Friday" >&2\nexit 1\n');
  fs.chmodSync(path.join(h.root, '.git/hooks/pre-rebase'), 0o755);

  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'drop', hash: hash.one },
    { action: 'pick', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });

  assert.equal(page.panel.disposed, false);
  assert.equal(h.rev(), before);
  assert.match(page.last('failed').message, /not on a Friday/);
  assert.equal(page.last('busy').label, undefined);

  // it can be started again
  fs.rmSync(path.join(h.root, '.git/hooks/pre-rebase'));
  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'drop', hash: hash.one },
    { action: 'pick', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });
  assert.equal(page.panel.disposed, true);
  assert.equal(h.exists('one.txt'), false);
}, three));

test('Rebase dialog: a plan of a dialog that was closed with its tab is there when it opens again', () => withHarness(async h => {
  const first = await openRebase(h);
  const plan = [
    { hash: first.hash['change a'], action: 'pick' },
    { hash: first.hash.two, action: 'pick' },
    { hash: first.hash.one, action: 'drop' },
    { hash: first.hash.three, action: 'pick' },
  ];
  await first.page.send({ type: 'plan', entries: plan });
  first.page.panel.dispose();

  const again = await openRebase(h);
  assert.deepEqual(again.page.last('state').plan, plan);

  // Cancel gives the plan up
  await again.page.send({ type: 'plan', entries: plan });
  ui.answer('Discard');
  await again.page.send({ type: 'cancel', dirty: true });

  const third = await openRebase(h);
  assert.equal(third.page.last('state').plan, undefined);
}, three));

test('Rebase dialog: selecting a commit loads its details and a file opens its diff', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  await page.send({ type: 'details', hash: hash.two });
  assert.deepEqual(page.last('details').details.changes.map((c: any) => c.path), ['two.txt']);

  await page.send({ type: 'diff', hash: hash['change a'], change: { path: 'a.txt', status: 'modified' } });
  assert.equal(h.diffs()[0].title, `a.txt (${h.rev(hash['change a'] + '^').slice(0, 8)} ↔ ${hash['change a'].slice(0, 8)})`);
  assert.deepEqual(stub.control.executed('vscode.diff')[0][3], { preview: true, preserveFocus: true, viewColumn: stub.ViewColumn.Beside });
}, three));

test('Rebase dialog: a commit made while the dialog is open is added to the list', () => withHarness(async h => {
  const { page } = await openRebase(h);
  page.clear();
  const added = await localCommit(h);

  const s = page.last('state');
  assert.equal(s.changed, true);
  assert.deepEqual(s.commits.map((c: any) => c.subject), ['change a', 'one', 'two', 'three', 'local change']);
  assert.equal(s.messages[added], 'local change');
  assert.equal(page.posted('state').length, 1);
}, three));

test('Rebase dialog: when the commits are gone (reset to the base) the dialog closes', () => withHarness(async h => {
  const { page } = await openRebase(h);
  h.git('reset', '-q', '--hard', 'feature');
  await h.refresh();
  assert.equal(page.panel.disposed, true);
  assert.equal(ui.messages().at(-1), 'The interactive rebase dialog was closed: main has changed.');
}, three));

test('Rebase dialog → Start Rebasing with a plan for another HEAD does not rebase', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);

  // HEAD moves and the page answers before the extension noticed
  h.git('reset', '-q', '--hard', 'HEAD~1');
  const head = h.rev();
  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'drop', hash: hash.one },
    { action: 'pick', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });

  assert.equal(h.rev(), head);
  assert.equal(page.panel.disposed, false);
  assert.deepEqual(page.last('state').commits.map((c: any) => c.subject), ['change a', 'one', 'two']);
  assert.equal(ui.messages().at(-1), 'The rebase was not started: main has changed. Check the commits and start again.');
}, three));

test('Rebase dialog → Start Rebasing with reword, squash, fixup and drop', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  await page.send({ type: 'start', entries: [
    { action: 'reword', hash: hash['change a'], message: 'change a, reworded\n\nwith a body' },
    { action: 'pick', hash: hash.one },
    { action: 'squash', hash: hash.two, message: 'one\n\ntwo' },
    { action: 'drop', hash: hash.three },
  ] });

  assert.equal(page.panel.disposed, true);
  assert.deepEqual(h.subjects('HEAD', 3), ['one', 'change a, reworded', 'feature work']);
  assert.equal(h.git('log', '-1', '--format=%b').trim(), 'two');
  assert.equal(h.git('log', '-1', '--format=%b', 'HEAD~1').trim(), 'with a body');
  assert.deepEqual(h.git('show', '--name-only', '--format=', 'HEAD').split('\n'), ['one.txt', 'two.txt']);
  assert.equal(h.exists('three.txt'), false);
  assert.deepEqual(buttons('Rebase successful'), ['Undo']);
}, three));

test('Rebase dialog → Start Rebasing with a fixup and reordered commits', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash.three },
    { action: 'pick', hash: hash.one },
    { action: 'fixup', hash: hash.two },
    { action: 'pick', hash: hash['change a'] },
  ] });

  assert.deepEqual(h.subjects('HEAD', 4), ['change a', 'one', 'three', 'feature work']);
  assert.equal(h.git('log', '-1', '--format=%b', 'HEAD~1'), '');
}, three));

test('Rebase dialog → Start Rebasing, then Undo restores the previous commits', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  const before = h.rev();
  ui.answer('Undo');
  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'drop', hash: hash.one },
    { action: 'pick', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });

  assert.equal(h.rev(), before);
  assert.ok(h.exists('one.txt'));
}, three));

test('Rebase dialog → Start Rebasing keeps uncommitted changes', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  h.write('b.txt', 'uncommitted\n');
  await h.refresh();

  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'drop', hash: hash.one },
    { action: 'pick', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });

  assert.deepEqual(h.subjects('HEAD', 3), ['three', 'two', 'change a']);
  assert.equal(h.status(), ' M b.txt');
  assert.equal(h.git('stash', 'list'), '');
}, three));

test('Rebase dialog → Start Rebasing with "edit" stops at the commit; Continue finishes the rebase', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  ui.answer('Continue');
  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'edit', hash: hash.one },
    { action: 'pick', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });

  assert.deepEqual(buttons('Rebase stopped for editing'), ['Continue', 'Abort']);
  assert.equal(h.exists('.git/rebase-merge'), false);
  assert.deepEqual(h.subjects('HEAD', 4), ['three', 'two', 'one', 'change a']);
  assert.ok(ui.messages().includes('Rebase successful'));
}, three));

test('Rebase dialog → Start Rebasing with "edit", then Abort restores the branch', () => withHarness(async h => {
  const { page, hash } = await openRebase(h);
  const before = h.rev();
  ui.answer('Abort', 'Abort');
  await page.send({ type: 'start', entries: [
    { action: 'pick', hash: hash['change a'] },
    { action: 'edit', hash: hash.one },
    { action: 'drop', hash: hash.two },
    { action: 'pick', hash: hash.three },
  ] });

  assert.equal(h.exists('.git/rebase-merge'), false);
  assert.equal(h.rev(), before);
  assert.equal(h.branch(), 'main');
}, three));

test('Rebase dialog → Cancel closes the dialog; with changes it asks first', () => withHarness(async h => {
  const { page } = await openRebase(h);
  const before = h.rev();

  await page.send({ type: 'cancel', dirty: true });       // not confirmed
  assert.equal(ui.last('message')!.detail, 'Discard changes and cancel rebase?');
  assert.equal(page.panel.disposed, false);

  ui.answer('Discard');
  await page.send({ type: 'cancel', dirty: true });
  assert.equal(page.panel.disposed, true);
  assert.equal(h.rev(), before);
}, three));

test('Rebase dialog → Cancel without changes closes at once', () => withHarness(async h => {
  const { page } = await openRebase(h);
  await page.send({ type: 'cancel', dirty: false });
  assert.equal(page.panel.disposed, true);
  assert.deepEqual(ui.messages(), []);
}, three));

test('Rebase… with --interactive onto a branch that contains everything has nothing to edit', () => withHarness(async h => {
  ui.answer('origin/main', ['--interactive']);
  await h.run('idemGit.rebase', h.root);
  // no commits of its own: the branch is only moved, as without --interactive
  assert.deepEqual(ui.messages(), ['Rebased main onto origin/main']);
  assert.equal(stub.state.panels.length, 0);
}));

// ================================================================== Conflicts

async function openConflicts(h: Harness): Promise<Panel> {
  await h.run('idemGit.resolveConflicts', h.root);
  const page = h.panel('idemGit.conflicts');
  await page.send({ type: 'ready' });
  return page;
}

/** feature also deletes b.txt (main modifies it) and changes src/c.ts (as main does). */
const moreConflicts: Fixture = {
  setup: f => {
    conflicting.setup!(f);
    f.git('checkout', '-q', 'feature');
    f.git('rm', '-q', 'b.txt');
    f.write('src/c.ts', 'export const c = "feature";\n');
    f.git('commit', '-q', '-am', 'feature: more');
    f.git('checkout', '-q', 'main');
    f.write('b.txt', 'b main\n');
    f.write('src/c.ts', 'export const c = "main";\n');
    f.git('commit', '-q', '-am', 'main: more');
  },
};

test('Resolve Conflicts… lists the conflicting files of a merge', () => withHarness(async h => {
  await pause(h, 'merge');
  const page = await openConflicts(h);
  assert.deepEqual(page.last('state'), {
    type: 'state', description: 'Merging branch feature into branch main', yours: 'main', theirs: 'feature',
    files: [
      { path: 'a.txt', yours: 'Modified', theirs: 'Modified' },
      { path: 'b.txt', yours: 'Modified', theirs: 'Deleted' },
      { path: 'src/c.ts', yours: 'Modified', theirs: 'Modified' },
    ],
  });
}, moreConflicts));

test('Resolve Conflicts… without conflicts says so', () => withHarness(async h => {
  await h.run('idemGit.resolveConflicts', h.root);
  assert.deepEqual(ui.messages(), ['There are no conflicts']);
  assert.equal(stub.state.panels.length, 0);
}));

test('Resolve Conflicts… twice reuses the open dialog', () => withHarness(async h => {
  await pause(h, 'merge');
  await openConflicts(h);
  await h.run('idemGit.resolveConflicts');
  assert.equal(stub.state.panels.length, 1);
}, conflicting));

test('Conflicts dialog → Accept Yours keeps the local version; then Commit Merge', () => withHarness(async h => {
  await pause(h, 'merge');
  const page = await openConflicts(h);

  ui.answer('Commit Merge');
  await page.send({ type: 'accept', side: 'yours', paths: ['a.txt'] });

  assert.equal(h.read('a.txt'), 'a1 changed\n' + A);
  assert.equal(page.panel.disposed, true);
  assert.deepEqual(buttons('All conflicts are resolved. Commit the merge?'), ['Commit Merge']);
  assert.equal(h.exists('.git/MERGE_HEAD'), false);
  assert.deepEqual(h.git('log', '-1', '--format=%P').split(' '), [h.rev('origin/main'), h.rev('feature')]);
  assert.ok(ui.messages().includes('Merge successful'));
  assert.ok(stub.state.statusMessages.includes('Accepted yours for 1 file'));
}, conflicting));

test('Conflicts dialog → Accept Theirs takes the incoming version', () => withHarness(async h => {
  await pause(h, 'merge');
  const page = await openConflicts(h);
  await page.send({ type: 'accept', side: 'theirs', paths: ['a.txt'] });

  assert.equal(h.read('a.txt'), 'a1 feature\n' + A);
  assert.equal(h.status(), 'M  a.txt\nA  f.txt');
  assert.ok(h.exists('.git/MERGE_HEAD'));      // the offer to commit was not answered
}, conflicting));

test('Conflicts dialog: accepting some files keeps the dialog open with the rest', () => withHarness(async h => {
  await pause(h, 'merge');
  const page = await openConflicts(h);
  await page.send({ type: 'accept', side: 'theirs', paths: ['a.txt', 'src/c.ts'] });

  assert.deepEqual(page.last('state').files, [{ path: 'b.txt', yours: 'Modified', theirs: 'Deleted' }]);
  assert.equal(page.panel.disposed, false);
  assert.equal(h.read('src/c.ts'), 'export const c = "feature";\n');
  assert.deepEqual(ui.messages(), []);
}, moreConflicts));

test('Conflicts dialog: accepting the deleted side removes the file, accepting the modified side keeps it', () => withHarness(async h => {
  await pause(h, 'merge');
  let page = await openConflicts(h);
  await page.send({ type: 'accept', side: 'theirs', paths: ['b.txt'] });

  assert.equal(h.exists('b.txt'), false);
  assert.match(h.status(), /^D  b\.txt$/m);

  h.git('merge', '--abort');
  await pause(h, 'merge');
  page = await openConflicts(h);
  await page.send({ type: 'accept', side: 'yours', paths: ['b.txt'] });

  assert.equal(h.read('b.txt'), 'b main\n');
  assert.doesNotMatch(h.status(), /b\.txt/);
}, moreConflicts));

test('Conflicts dialog: Merge… (double click, Enter) of a file that one side deleted says to accept a side and opens no editor', () => withHarness(async h => {
  await pause(h, 'merge');
  const page = await openConflicts(h);
  await page.send({ type: 'merge', path: 'b.txt' });

  assert.deepEqual(ui.messages(), ['b.txt exists on one side only: there is nothing to merge. Use Accept Yours or Accept Theirs to keep or delete the file.']);
  assert.match(h.status(), /^UD b\.txt$/m);
  assert.equal(h.read('b.txt'), 'b main\n');
}, moreConflicts));

test('Conflicts dialog → Merge… with the built-in merge editor configured opens the three-way merge editor; closing it resolves the file', () => withHarness(async h => {
  stub.control.setConfig('idemGit.merge.editor', 'builtin');
  await pause(h, 'merge');
  const page = await openConflicts(h);
  await page.send({ type: 'merge', path: 'a.txt' });

  const [[arg]] = stub.control.executed('_open.mergeEditor');
  const rev = (u: stub.Uri) => JSON.parse(u.query).rev;
  assert.deepEqual([rev(arg.base), rev(arg.input1.uri), rev(arg.input2.uri), arg.output.fsPath], [':1', ':2', ':3', h.abs('a.txt')]);
  assert.deepEqual(
    [arg.input1.title, arg.input1.description, arg.input2.title, arg.input2.description],
    ['Yours', 'Your version, branch main', 'Theirs', 'Changes from feature'],
  );

  // the editor panes get the three versions
  const text = async (u: stub.Uri) => (await stub.workspace.openTextDocument(u)).getText().split('\n')[0];
  assert.deepEqual([await text(arg.base), await text(arg.input1.uri), await text(arg.input2.uri)], ['a1', 'a1 changed', 'a1 feature']);

  h.write('a.txt', 'a1 merged\n' + A);
  ui.answer('Commit Merge');
  stub.control.closeTab(h.uri('a.txt'));
  await settle();

  assert.equal(h.exists('.git/MERGE_HEAD'), false);
  assert.equal(h.git('show', 'HEAD:a.txt'), ('a1 merged\n' + A).trimEnd());
  assert.equal(page.panel.disposed, true);
}, conflicting));

test('Conflicts dialog → Merge…: closing the built-in editor with conflict markers left keeps the conflict', () => withHarness(async h => {
  stub.control.setConfig('idemGit.merge.editor', 'builtin');
  await pause(h, 'merge');
  const page = await openConflicts(h);
  await page.send({ type: 'merge', path: 'a.txt' });

  stub.control.closeTab(h.uri('a.txt'));
  await settle();

  assert.equal(h.status(), 'UU a.txt\nA  f.txt');
  assert.equal(page.panel.disposed, false);
}, conflicting));

test('Conflicts dialog → Close', () => withHarness(async h => {
  await pause(h, 'merge');
  const page = await openConflicts(h);
  await page.send({ type: 'close' });
  assert.equal(page.panel.disposed, true);
  assert.equal(h.status(), 'UU a.txt\nA  f.txt');
}, conflicting));

test('Conflicts dialog during a rebase: Yours is the rebased branch, Theirs the new base', () => withHarness(async h => {
  stub.control.setConfig('idemGit.merge.editor', 'builtin');
  await pause(h, 'rebase');
  const page = await openConflicts(h);

  assert.deepEqual(page.last('state'), {
    type: 'state',
    description: 'Rebasing branch main onto branch feature',
    yours: 'main',
    theirs: 'feature',
    files: [{ path: 'a.txt', yours: 'Modified', theirs: 'Modified' }],
  });

  await page.send({ type: 'merge', path: 'a.txt' });
  const [[arg]] = stub.control.executed('_open.mergeEditor');
  assert.deepEqual([JSON.parse(arg.input1.uri.query).rev, JSON.parse(arg.input2.uri.query).rev], [':3', ':2']);

  ui.answer('Continue Rebase');
  await page.send({ type: 'accept', side: 'yours', paths: ['a.txt'] });

  assert.equal(h.read('a.txt'), 'a1 changed\n' + A);
  assert.deepEqual(buttons('All conflicts are resolved. Continue the rebase?'), ['Continue Rebase']);
  assert.equal(h.exists('.git/rebase-merge'), false);
  assert.deepEqual(h.subjects('HEAD', 2), ['change a', 'feature a']);
}, conflicting));

test('Conflicts dialog during a rebase → Accept Theirs takes the version of the new base', () => withHarness(async h => {
  await pause(h, 'rebase');
  const page = await openConflicts(h);
  await page.send({ type: 'accept', side: 'theirs', paths: ['a.txt'] });
  assert.equal(h.read('a.txt'), 'a1 feature\n' + A);
}, conflicting));

test('Conflicts dialog during a cherry-pick: description and Continue Cherry-Pick', () => withHarness(async h => {
  await pause(h, 'cherry-pick');
  const page = await openConflicts(h);
  const short = h.rev('feature').slice(0, 8);

  assert.deepEqual(page.last('state'), {
    type: 'state',
    description: `Conflicts during cherry-picking commit ${short} made by Tester`,
    yours: 'main',
    theirs: short,
    files: [{ path: 'a.txt', yours: 'Modified', theirs: 'Modified' }],
  });

  ui.answer('Continue Cherry-Pick');
  await page.send({ type: 'accept', side: 'theirs', paths: ['a.txt'] });

  assert.deepEqual(h.subjects('HEAD', 2), ['feature a', 'change a']);
  assert.equal(h.read('a.txt'), 'a1 feature\n' + A);
}, conflicting));

test('Conflicts dialog during a revert: description and Continue Revert', () => withHarness(async h => {
  await pause(h, 'revert');
  const page = await openConflicts(h);
  const short = h.rev('HEAD~1').slice(0, 8);

  assert.deepEqual(
    [page.last('state').description, page.last('state').yours, page.last('state').theirs],
    [`Conflicts during reverting commit ${short}`, 'main', short],
  );

  ui.answer('Continue Revert');
  await page.send({ type: 'accept', side: 'theirs', paths: ['a.txt'] });

  assert.equal(h.exists('.git/REVERT_HEAD'), false);
  assert.equal(h.read('a.txt'), 'a1\n' + A);
  assert.equal(h.subjects('HEAD', 1)[0], 'Revert "change a"');
}, conflicting));

test('Conflict notification → Abort; the Conflicts dialog is open without asking', () => withHarness(async h => {
  ui.answer('feature', [], 'Abort', 'Abort');
  await h.run('idemGit.merge', h.root);

  assert.deepEqual(buttons('Merge stopped due to conflicts'), ['Abort']);
  assert.equal(h.exists('.git/MERGE_HEAD'), false);
  assert.equal(h.status(), '');
  assert.equal(stub.state.panels.every(p => p.disposed), true);

  ui.answer('feature', []);
  await h.run('idemGit.merge', h.root);
  assert.equal(stub.state.panels.filter(p => !p.disposed).length, 1);
}, conflicting));

// ------------------------------------------------------------------ merge that does not commit

test('Merge… with --squash says that the changes are not committed yet, and does not offer to delete the branch', () => withHarness(async h => {
  const before = h.rev();
  ui.answer('feature', ['--squash'], 'Commit…');
  await h.run('idemGit.merge', h.root);

  assert.equal(h.rev(), before);
  assert.equal(h.status(), 'A  f.txt');

  const told = ui.last('message')!;
  assert.equal(told.title, 'The changes of feature are in the working tree (1 file), but not committed. Commit them to finish the merge into main.');
  assert.deepEqual(told.items, ['Commit…']);
  assert.equal(stub.control.executed('idemGit.commit.focus').length, 1);
}));

test('Merge… with --no-commit leaves the merge to be committed and says so', () => withHarness(async h => {
  ui.answer('feature', ['--no-commit']);
  await h.run('idemGit.merge', h.root);
  assert.equal(h.exists('.git/MERGE_HEAD'), true);
  assert.match(ui.last('message')!.title, /^The changes of feature are in the working tree \(1 file\), but not committed\./);
}));
