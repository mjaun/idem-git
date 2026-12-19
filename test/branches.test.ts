// The Branches popup (idemGit.branches): its top-level entries and the actions of local branches,
// the current branch, remote branches and tags.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withHarness, ui, stub, Harness, Fixture } from './harness';
import { A, buttons, conflicting, items, localCommit, originRef, pause, remoteCommit } from './scenarios';

/** Opens the popup, chooses an entry (branch, tag or command) and answers the prompts that follow. */
async function popup(h: Harness, ...answers: Parameters<typeof ui.answer>): Promise<void> {
  ui.answer(...answers);
  await h.run('idemGit.branches', h.root);
}

const tab = (h: Harness) => h.log.last('openTab')?.tab;
const tracking: Fixture = { setup: ({ git }) => { git('branch', '-q', '-u', 'origin/feature', 'feature'); } };
/** The commits of feature are on no other branch, not on the remote either. */
const onlyLocalFeature: Fixture = { setup: ({ git }) => { git('update-ref', '-d', 'refs/remotes/origin/feature'); } };
const noLocalFeature: Fixture = { setup: ({ git }) => { git('branch', '-q', '-D', 'feature'); } };

// ------------------------------------------------------------------ the popup itself

test('Branches popup lists commands, recent, local and remote branches and tags', () => withHarness(async h => {
  h.git('checkout', '-q', 'feature');
  h.git('checkout', '-q', 'main');
  await h.refresh();
  await popup(h, undefined);

  assert.deepEqual(items('Git Branches'), [
    'Fetch', 'Pull…', 'Push…', 'Commit…', 'Manage Remotes…', 'New Branch…', 'Checkout Tag or Commit…',
    'feature', 'main', 'feature', 'origin/feature', 'origin/main', 'v1',
  ]);
}));

test('Branches popup shows the tracked branch and incoming/outgoing counts of a branch', () => withHarness(async h => {
  await localCommit(h);
  remoteCommit(h);
  h.git('fetch', '-q');

  let rows: { label: string; description?: string }[] = [];
  await popup(h, (qp: any) => {
    rows = qp.items;
    qp.hide();
  });

  assert.equal(rows.find(r => r.label === '$(target) main')?.description, '↙1 ↗1  origin/main');
  assert.equal(rows.find(r => r.label === '$(git-branch) feature')?.description, '');
}));

test('Branches popup: typing filters and Enter opens the actions of the branch', () => withHarness(async h => {
  await popup(h, { value: 'feat', pick: 'feature' }, undefined);
  assert.equal(ui.last('quickPick')?.title, "Branch 'feature'");
}));

test('Branches popup: the arrow button of a branch opens its actions and Back returns to the popup', () => withHarness(async h => {
  await popup(h, { itemButton: ['feature', 0] }, { buttons: [0] }, undefined);
  assert.deepEqual(ui.log.map(l => l.title), ['Git Branches', "Branch 'feature'", 'Git Branches']);
  assert.equal(h.branch(), 'main');
}));

test('Branches popup → Pull', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  await popup(h, 'Pull…', 'Merge incoming changes into the current branch');
  assert.equal(h.rev(), incoming);
}));

test('Branches popup → Pull has no ellipsis while the method is stored: it asks nothing', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await popup(h, 'Pull');
  assert.deepEqual(items('Git Branches').slice(0, 3), ['Fetch', 'Pull', 'Push…']);
  assert.equal(h.rev(), incoming);
}));

test('The Pull twin of the palette pulls', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await h.run('idemGit.updateProjectNow', h.root);
  assert.equal(h.rev(), incoming);
}));

test('Branches popup → Commit… focuses the Commit view', () => withHarness(async h => {
  await popup(h, 'Commit…');
  assert.equal(stub.control.executed('idemGit.commit.focus').length, 1);
  assert.ok(h.commit.last('focusMessage'));
}));

test('Branches popup → Push… opens the Push dialog', () => withHarness(async h => {
  await popup(h, 'Push…');
  assert.equal(h.panel('idemGit.push').panel.title, 'Push Commits');
}));

test('Branches popup → Fetch', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  await popup(h, 'Fetch');
  assert.equal(originRef(h, 'main'), incoming);
  assert.notEqual(h.rev(), incoming);
  assert.deepEqual(stub.state.statusMessages, ['Fetch successful']);
}));

test('Branches popup → Manage Remotes…', () => withHarness(async h => {
  await popup(h, 'Manage Remotes…');
  assert.equal(h.panel('idemGit.remotes').panel.title, 'Git Remotes');
}));

/** The descriptions of the command entries that carry one. */
async function unavailable(h: Harness): Promise<Record<string, string>> {
  let rows: { label: string; description?: string }[] = [];
  await popup(h, (qp: any) => {
    rows = qp.items;
    qp.hide();
  });

  return Object.fromEntries(
    rows
      .filter(r => r.description && !/git-branch|target|tag\)/.test(r.label))
      .map(r => [r.label.replace(/^\$\(.*?\) /, ''), r.description!]),
  );
}

test('Branches popup: nothing is unavailable in an idle repository with a remote', () => withHarness(async h => {
  assert.deepEqual(await unavailable(h), {});
}));

test('Branches popup: Pull, Push… and Fetch are unavailable without a remote and do nothing', () => withHarness(async h => {
  const why = 'No remotes are defined';
  assert.deepEqual(await unavailable(h), { 'Pull…': why, 'Push…': why, Fetch: why });

  for (const entry of ['Pull…', 'Push…', 'Fetch']) {
    let open = false;
    await popup(h, (qp: any) => {
      qp.selectedItems = [qp.items.find((i: any) => i.label.endsWith(entry))];
      qp.accept.fire();
      open = qp.visible;
      qp.hide();
    });

    assert.equal(open, true, `${entry} keeps the popup open`);
  }

  assert.deepEqual(ui.log.map(l => `${l.kind} ${l.title}`), Array(4).fill('quickPick Git Branches'));
}, { noRemote: true }));

test('Branches popup: Pull and Push… are unavailable on a detached HEAD', () => withHarness(async h => {
  h.git('checkout', '-q', '--detach');
  await h.refresh();
  assert.deepEqual(await unavailable(h), { 'Pull…': 'Detached HEAD', 'Push…': 'Detached HEAD' });
}));

test('Branches popup: Pull is unavailable during a merge', () => withHarness(async h => {
  await pause(h, 'merge');
  assert.deepEqual(await unavailable(h), { 'Pull…': 'Unfinished merge' });
}, conflicting));

test('Branches popup → New Branch…', () => withHarness(async h => {
  await popup(h, 'New Branch…', 'topic', 'Create and Checkout');
  assert.equal(h.branch(), 'topic');
  assert.equal(h.rev('topic'), h.rev('main'));
}));

test('Branches popup → Checkout Tag or Commit…', () => withHarness(async h => {
  await popup(h, 'Checkout Tag or Commit…', 'v1');
  assert.equal(h.branch(), 'HEAD');
  assert.equal(h.rev(), h.rev('v1'));
}));

test('Branches popup during a rebase → Continue Rebase / Skip Commit / Abort Rebase', () => withHarness(async h => {
  await pause(h, 'rebase');
  await popup(h, 'Abort Rebase', 'Abort');
  assert.deepEqual(items('Git Branches').slice(5, 8), ['Continue Rebase', 'Skip Commit', 'Abort Rebase']);
  assert.equal(h.branch(), 'main');
  assert.equal(h.status(), '');

  await pause(h, 'rebase');
  await popup(h, 'Skip Commit', 'Skip Commit');
  assert.deepEqual(h.subjects('main', 2), ['feature a', 'feature work']); // "change a" was skipped

  h.git('reset', '-q', '--hard', 'origin/main');
  await pause(h, 'rebase');
  h.write('a.txt', 'resolved\n' + A);
  h.git('add', 'a.txt');
  await popup(h, 'Continue Rebase');
  assert.deepEqual(h.subjects('main', 2), ['change a', 'feature a']);
  assert.equal(h.read('a.txt'), 'resolved\n' + A);
}, conflicting));

test('Branches popup during a merge → Abort Merge', () => withHarness(async h => {
  await pause(h, 'merge');
  await popup(h, 'Abort Merge', 'Abort');
  assert.deepEqual(items('Git Branches').slice(5, 7), ['Abort Merge', 'New Branch…']);
  assert.equal(h.status(), '');
  assert.equal(h.exists('.git/MERGE_HEAD'), false);
}, conflicting));

test('Branches popup during a cherry-pick → Continue Cherry-Pick / Abort Cherry-Pick', () => withHarness(async h => {
  await pause(h, 'cherry-pick');
  await popup(h, 'Abort Cherry-Pick', 'Abort');
  assert.deepEqual(items('Git Branches').slice(5, 7), ['Continue Cherry-Pick', 'Abort Cherry-Pick']);
  assert.equal(h.status(), '');

  await pause(h, 'cherry-pick');
  h.write('a.txt', 'resolved\n' + A);
  h.git('add', 'a.txt');
  await popup(h, 'Continue Cherry-Pick');
  assert.deepEqual(h.subjects('main', 2), ['feature a', 'change a']);
  assert.ok(ui.messages().includes('Cherry-Pick successful'));
}, conflicting));

test('Branches popup during a revert → Abort Revert', () => withHarness(async h => {
  await pause(h, 'revert');
  await popup(h, 'Abort Revert', 'Abort');
  assert.deepEqual(items('Git Branches').slice(5, 7), ['Abort Revert', 'New Branch…']);
  assert.equal(h.status(), '');
  assert.equal(h.exists('.git/REVERT_HEAD'), false);
}, conflicting));

// ------------------------------------------------------------------ local branch

test('Local branch: the list of actions', () => withHarness(async h => {
  await popup(h, 'feature', undefined);
  // Pull needs a tracked branch
  assert.deepEqual(items("Branch 'feature'"), [
    "Compare with 'main'", 'Compare with Local', 'Compare Merge Base with Local', 'Checkout', "New Branch…",
    'Reset Current Branch to Here…',
    "Merge into 'main'", "Rebase 'main' onto", "Interactively Rebase 'main' onto…",
    'Push…', 'Rename…', 'Delete',
  ]);
}));

test('Local branch with a tracked branch: the list of actions', () => withHarness(async h => {
  await popup(h, 'feature', undefined);
  assert.deepEqual(items("Branch 'feature'"), [
    "Compare with 'main'", 'Compare with Local', 'Compare Merge Base with Local', 'Checkout', "New Branch…",
    'Reset Current Branch to Here…',
    "Merge into 'main'", "Rebase 'main' onto", "Interactively Rebase 'main' onto…",
    'Pull', 'Push…', 'Unset Upstream', 'Rename…', 'Delete',
  ]);
}, tracking));

test('Branch actions while an operation is in progress: nothing that merges, rebases or pulls into the current branch', () => withHarness(async h => {
  await pause(h, 'merge');

  // a reset stays possible, as in the menu of a commit
  await popup(h, 'feature', undefined);
  assert.deepEqual(
    items("Branch 'feature'"),
    [
      "Compare with 'main'", 'Compare with Local', 'Compare Merge Base with Local', 'Checkout', "New Branch…",
      'Reset Current Branch to Here…', 'Push…', 'Rename…', 'Delete',
    ],
  );

  await popup(h, 'origin/feature', undefined);
  assert.deepEqual(
    items("Branch 'origin/feature'"),
    [
      "Compare with 'main'", 'Compare with Local', 'Compare Merge Base with Local', 'Checkout', "New Branch…",
      'Reset Current Branch to Here…', "Set as Upstream for 'main'", 'Rename…', 'Delete',
    ],
  );

  await popup(h, 'v1', undefined);
  assert.deepEqual(
    items("Tag 'v1'"),
    [
      "Compare with 'main'", 'Compare with Local', 'Compare Merge Base with Local', 'Checkout',
      'Reset Current Branch to Here…', 'Push to origin', 'Delete',
    ],
  );
}, conflicting));

test('Local branch → Checkout', () => withHarness(async h => {
  await popup(h, 'feature', 'Checkout');
  assert.equal(h.branch(), 'feature');
  assert.deepEqual(stub.state.statusMessages, ['Checked out feature']);
}));

test('Local branch → Checkout with conflicting local changes: Smart Checkout keeps them', () => withHarness(async h => {
  h.write('a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\nlocal edit\n');
  await popup(h, 'feature', 'Checkout', 'Smart Checkout');

  const problem = ui.log.find(l => l.title === 'Git Checkout Problem')!;
  assert.match(problem.detail!, /would be overwritten by the checkout:\na\.txt\n/);
  assert.deepEqual(problem.items, ['Smart Checkout', 'Force Checkout']);

  assert.equal(h.branch(), 'feature');
  assert.equal(h.read('a.txt'), 'a1\na2\na3\na4\na5\na6\na7\nlocal edit\n');
  assert.equal(h.git('stash', 'list'), '');
}));

test('Local branch → Checkout with conflicting local changes: Force Checkout discards them', () => withHarness(async h => {
  h.write('a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\nlocal edit\n');
  await popup(h, 'feature', 'Checkout', 'Force Checkout');
  assert.equal(h.branch(), 'feature');
  assert.equal(h.status(), '');
}));

test('Local branch → Checkout with conflicting local changes: cancelling stays on the branch', () => withHarness(async h => {
  h.write('a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\nlocal edit\n');
  await popup(h, 'feature', 'Checkout', undefined);
  assert.equal(h.branch(), 'main');
  assert.equal(h.status(), ' M a.txt');
}));

test("Local branch → New Branch…", () => withHarness(async h => {
  await popup(h, 'feature', "New Branch…", 'topic', 'Create and Checkout');
  assert.equal(ui.last('input')?.title, 'Create Branch from feature');
  assert.equal(h.branch(), 'topic');
  assert.equal(h.rev('topic'), h.rev('feature'));
}));

test("Local branch → Compare with 'main' opens a Log tab with the commits missing in main", () => withHarness(async h => {
  await popup(h, 'feature', "Compare with 'main'");
  const t = tab(h);
  assert.deepEqual([t.title, t.kind, t.filter], ['feature ↔ main', 'compare', { range: 'feature...main' }]);
  assert.equal(stub.control.executed('idemGit.log.focus').length, 1);
}));

test('Local branch → Compare with Local', () => withHarness(async h => {
  await popup(h, 'feature', 'Compare with Local');
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['feature ↔ Local', ['a.txt', 'f.txt']]);
  assert.deepEqual(shown.files.map(f => shown.node(f).change.status), ['modified', 'deleted']);

  await shown.diff('a.txt');
  await shown.diff('f.txt');

  const [a, f] = h.diffs();
  assert.equal(JSON.parse(a.left.query).rev, 'feature');
  assert.equal(a.right.fsPath, h.abs('a.txt'));
  assert.deepEqual([JSON.parse(f.left.query).rev, JSON.parse(f.right.query).rev], ['feature', 'empty']); // not in the working tree
}));

test("Local branch → Rebase 'main' onto", () => withHarness(async h => {
  await popup(h, 'feature', "Rebase 'main' onto");
  assert.equal(h.branch(), 'main');
  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
  assert.ok(ui.messages().includes('Rebased main onto feature'));
}));

test('Local branch → Reset Current Branch to Here… asks for the mode and moves the current branch', () => withHarness(async h => {
  await popup(h, 'feature', 'Reset Current Branch to Here…', 'Hard');
  assert.equal(ui.last('quickPick')?.title, 'Git Reset: main → feature');
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev(), h.rev('feature'));
}));

test("Local branch → Interactively Rebase 'main' onto… opens the rebase dialog", () => withHarness(async h => {
  const before = h.rev();
  await popup(h, 'feature', "Interactively Rebase 'main' onto…");
  const dialog = h.panel('idemGit.rebase');
  await dialog.send({ type: 'ready' });

  assert.equal(dialog.last('state').onto, 'feature');
  assert.equal(h.rev(), before);
}));

test("Local branch → Rebase 'main' onto with conflicts opens the Conflicts dialog", () => withHarness(async h => {
  await popup(h, 'feature', "Rebase 'main' onto");
  assert.deepEqual(buttons('Rebase stopped due to conflicts'), ['Abort']);
  const page = h.panel('idemGit.conflicts');
  await page.send({ type: 'ready' });
  assert.equal(page.last('state').description, 'Rebasing branch main onto branch feature');
}, conflicting));

test("Local branch → Merge into 'main', then Delete feature from the notification", () => withHarness(async h => {
  const feature = h.rev('feature');
  await popup(h, 'feature', "Merge into 'main'", 'Delete Branch');

  assert.deepEqual(h.git('log', '-1', '--format=%P').split(' '), [h.rev('origin/main'), feature]);
  assert.deepEqual(buttons('Merged feature into main'), ['Delete Branch']);
  assert.equal(h.git('branch', '--list', 'feature'), '');
  assert.deepEqual(buttons('Deleted branch feature'), ['Restore']);
}));

test('Local branch → Pull fast-forwards the branch without checking it out', () => withHarness(async h => {
  const incoming = remoteCommit(h, 'feature');
  await popup(h, 'feature', 'Pull');
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev('feature'), incoming);
  assert.deepEqual(stub.state.statusMessages, ['Pulled feature']);
}, tracking));

test('Local branch: Pull is not offered for a branch without tracked branch', () => withHarness(async h => {
  await popup(h, 'feature', undefined);
  assert.equal(items("Branch 'feature'").includes('Pull'), false);
}));

test('Local branch: Pull is not offered for a branch with commits of its own, which a fetch cannot fast-forward', () => withHarness(async h => {
  await popup(h, 'feature', undefined);
  assert.equal(items("Branch 'feature'").includes('Pull'), false);
}, { setup: f => {
  tracking.setup!(f);
  f.git('checkout', '-q', 'feature');
  f.write('x.txt', 'x\n');
  f.git('add', '.');
  f.git('commit', '-qm', 'local feature');
  f.git('checkout', '-q', 'main');
} }));

test('Local branch → Push… opens the Push dialog for that branch', () => withHarness(async h => {
  await popup(h, 'feature', 'Push…');
  const page = h.panel('idemGit.push');
  await page.send({ type: 'ready' });
  const s = page.last('state');
  assert.deepEqual([s.source, s.remote, s.target, s.isNew, s.setUpstream], ['feature', 'origin', 'feature', false, true]);
}));

test('Local branch → Rename…', () => withHarness(async h => {
  await popup(h, 'feature', 'Rename…', 'renamed branch');
  assert.equal(ui.last('input')?.value, 'feature');
  assert.equal(h.git('branch', '--list', 'feature'), '');
  assert.equal(h.rev('renamed-branch'), h.rev('origin/feature'));
  assert.deepEqual(stub.state.statusMessages, ['Branch feature was renamed to renamed-branch']);
}));

test('Local branch → Rename… offers to rename the upstream branch of the same name as well', () => withHarness(async h => {
  const tip = originRef(h, 'feature');
  await popup(h, 'feature', 'Rename…', 'renamed', 'Rename Remote Branch');

  assert.deepEqual(buttons('Branch feature was renamed to renamed'), ['Rename Remote Branch']);
  assert.equal(originRef(h, 'feature'), undefined);
  assert.equal(originRef(h, 'renamed'), tip);
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'renamed@{upstream}'), 'origin/renamed');
  // both have the new name: there is nothing left to offer
  assert.deepEqual(buttons('Renamed remote branch origin/feature to origin/renamed'), []);
}, tracking));

test('Local branch → Rename…: the upstream branch keeps its name unless asked', () => withHarness(async h => {
  await popup(h, 'feature', 'Rename…', 'renamed');
  assert.ok(originRef(h, 'feature'));
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'renamed@{upstream}'), 'origin/feature');
}, tracking));

test('Local branch → Rename… does not offer the upstream when its name differs or the new name is taken on the remote', () => withHarness(async h => {
  h.git('branch', '-q', '-u', 'origin/main', 'feature');
  await h.refresh();
  await popup(h, 'feature', 'Rename…', 'renamed');
  assert.deepEqual(stub.state.statusMessages, ['Branch feature was renamed to renamed']);

  h.git('branch', '-q', 'main2', 'main');
  h.git('push', '-q', '-u', 'origin', 'main2');
  await h.refresh();
  await popup(h, 'main2', 'Rename…', 'feature');
  assert.deepEqual(stub.state.statusMessages.slice(1), ['Branch main2 was renamed to feature']);
}));

test('Local branch → Rename… to the name of an existing branch is refused', () => withHarness(async h => {
  let validation: unknown;
  await popup(h, 'feature', 'Rename…', (input: any) => {
    input.value = 'main';
    input.valueEmitter.fire('main');
    input.accept.fire();
    validation = input.validationMessage;
    input.hide();
  });

  assert.equal(validation, 'Branch name main already exists');
  assert.equal(h.rev('feature'), h.rev('origin/feature'));
}));

test('Local branch → Delete, then Restore', () => withHarness(async h => {
  const feature = h.rev('feature');
  await popup(h, 'feature', 'Delete', 'Restore');

  assert.deepEqual(buttons('Deleted branch feature'), ['Restore', 'Delete Upstream Branch']);
  assert.equal(h.rev('feature'), feature);
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
  assert.deepEqual(stub.state.statusMessages, ['Restored branch feature']);
}, tracking));

test('Local branch → Delete (unmerged, commits on no other branch) asks first; then View Commits', () => withHarness(async h => {
  const feature = h.rev('feature');
  await popup(h, 'feature', 'Delete', 'Delete Anyway', 'View Commits');

  const asked = ui.log.find(l => l.title === 'Delete Branch feature?')!;
  assert.deepEqual(
    [asked.detail, asked.items],
    [
      'The branch is not fully merged: 1 commit that no other branch or tag contains will be discarded.',
      ['Delete Anyway', 'View Commits'],
    ],
  );

  assert.deepEqual(buttons('Deleted branch feature. Unmerged commits were discarded'), ['Restore', 'View Commits']);
  assert.equal(h.git('branch', '--list', 'feature'), '');

  const t = tab(h);
  assert.deepEqual([t.title, t.kind, t.filter], ['Unmerged: feature', 'compare', { range: `${h.rev()}..${feature}` }]);
  assert.ok(stub.state.output.some((l: string) => l === `Deleted branch feature (was ${feature.slice(0, 8)})`));
}, onlyLocalFeature));

test('Local branch → Delete (unmerged): cancelling keeps the branch, View Commits shows them and keeps it too', () => withHarness(async h => {
  const feature = h.rev('feature');
  await popup(h, 'feature', 'Delete', undefined);
  assert.equal(h.rev('feature'), feature);
  assert.equal(tab(h), undefined);

  await popup(h, 'feature', 'Delete', 'View Commits');
  assert.equal(h.rev('feature'), feature);
  assert.equal(tab(h).title, 'Unmerged: feature');
  assert.equal(ui.log.some(l => l.title.startsWith('Deleted Branch')), false);
}, onlyLocalFeature));

test('Local branch → Delete (unmerged, but its commits are on the remote) deletes without asking', () => withHarness(async h => {
  await popup(h, 'feature', 'Delete');
  assert.equal(h.git('branch', '--list', 'feature'), '');
  assert.deepEqual(buttons('Deleted branch feature'), ['Restore']);
}));

test('Local branch → Delete does not offer Delete Upstream Branch when the upstream is a local branch', () => withHarness(async h => {
  await popup(h, 'feature', 'Delete');
  assert.equal(h.git('branch', '--list', 'feature'), '');
  assert.deepEqual(buttons('Deleted branch feature'), ['Restore']);
}, { setup: ({ git }) => { git('branch', '-q', '-u', 'main', 'feature'); } }));

test('Local branch → Delete, then Delete Upstream Branch', () => withHarness(async h => {
  await popup(h, 'feature', 'Delete', 'Delete Upstream Branch');
  assert.equal(h.git('branch', '--list', 'feature'), '');
  assert.equal(originRef(h, 'feature'), undefined);
  assert.ok(ui.messages().includes('Deleted remote branch origin/feature'));
}, tracking));

// ------------------------------------------------------------------ current branch

test('Current branch: the list of actions', () => withHarness(async h => {
  await popup(h, 'main', undefined);
  assert.deepEqual(items("Branch 'main'"), ['Compare with Local', "New Branch…", 'Pull…', 'Push…', 'Unset Upstream', 'Rename…']);

  // Pull asks nothing while the method is stored
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await popup(h, 'main', undefined);
  assert.equal(items("Branch 'main'")[2], 'Pull');
}));

test("Current branch → New Branch… with Create Only", () => withHarness(async h => {
  await popup(h, 'main', "New Branch…", 'topic', 'Create Only');
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev('topic'), h.rev('main'));
}));

test('Current branch → Compare with Local', () => withHarness(async h => {
  await popup(h, 'main', 'Compare with Local');
  assert.deepEqual(ui.messages(), ['There are no differences']);

  h.write('b.txt', 'edited\n');
  await popup(h, 'main', 'Compare with Local');
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['main ↔ Local', ['b.txt']]);
}));

test('Local branch → Compare Merge Base with Local leaves out what the branch got since the two parted', () => withHarness(async h => {
  h.write('b.txt', 'edited\n');
  await popup(h, 'feature', 'Compare Merge Base with Local');

  // f.txt, which only feature has, is not listed as deleted, as it is by Compare with Local
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['Merge base of feature ↔ Local', ['a.txt', 'b.txt']]);

  await shown.diff('a.txt');
  const [a] = h.diffs();
  assert.deepEqual([JSON.parse(a.left.query).rev, a.right.fsPath], [h.rev('v1'), h.abs('a.txt')]);
}));

test('Current branch → Pull pulls the tracked branch', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  // as the Pull command: the method is asked for while the setting says so
  await popup(h, 'main', 'Pull…', 'Merge incoming changes into the current branch');
  assert.equal(h.rev(), incoming);
  assert.ok(h.exists('remote.txt'));
}));

test('Current branch → Pull uses the configured method without asking', () => withHarness(async h => {
  await localCommit(h);
  remoteCommit(h);
  stub.control.setConfig('idemGit.updateMethod', 'rebase');
  await popup(h, 'main', 'Pull');
  assert.deepEqual(h.subjects('main', 2), ['local change', 'remote change']); // rebased, no merge commit
}));

test('Current branch → Push…', () => withHarness(async h => {
  await localCommit(h);
  await popup(h, 'main', 'Push…');
  const page = h.panel('idemGit.push');
  await page.send({ type: 'ready' });
  assert.deepEqual(page.last('state').commits.map((c: any) => c.subject), ['local change']);
}));

test('Current branch → Rename…', () => withHarness(async h => {
  await popup(h, 'main', 'Rename…', 'trunk');
  assert.equal(h.branch(), 'trunk');
}));

// ------------------------------------------------------------------ remote branch

test('Remote branch: the list of actions', () => withHarness(async h => {
  await popup(h, 'origin/feature', undefined);
  assert.deepEqual(items("Branch 'origin/feature'"), [
    "Compare with 'main'", 'Compare with Local', 'Compare Merge Base with Local', 'Checkout', "New Branch…",
    'Reset Current Branch to Here…',
    "Merge into 'main'", "Rebase 'main' onto", "Interactively Rebase 'main' onto…",
    "Pull into 'main' Using Rebase", "Pull into 'main' Using Merge", "Set as Upstream for 'main'", 'Rename…', 'Delete',
  ]);
}));

test('Remote branch → Checkout creates a tracking local branch', () => withHarness(async h => {
  await popup(h, 'origin/feature', 'Checkout');
  assert.equal(h.branch(), 'feature');
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
  assert.deepEqual(stub.state.statusMessages, ['Checked out new branch feature from origin/feature']);
}, noLocalFeature));

test('Remote branch → Checkout when the local branch exists checks that one out', () => withHarness(async h => {
  await popup(h, 'origin/feature', 'Checkout');
  assert.equal(h.branch(), 'feature');
  assert.deepEqual(ui.messages(), []);
}));

test('Remote branch → Checkout when the local branch differs: Checkout Local Branch', () => withHarness(async h => {
  remoteCommit(h, 'feature');
  h.git('fetch', '-q');
  const local = h.rev('feature');

  await popup(h, 'origin/feature', 'Checkout', 'Checkout Local Branch');
  assert.deepEqual(buttons('Checkout origin/feature'), ['Checkout Local Branch', 'Reset Local Branch and Checkout']);

  // the local branch is only behind: resetting it loses nothing, and the dialog says so
  assert.equal(ui.log.find(l => l.title === 'Checkout origin/feature')!.detail,
    "Local branch 'feature' already exists and is 1 commit behind 'origin/feature' and has no commits of its own.\n\nReset Local Branch and Checkout moves 'feature' forward to 'origin/feature'; no commit is lost.");

  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev(), local);
}));

test('Remote branch → Checkout when the local branch differs: Reset Local Branch and Checkout', () => withHarness(async h => {
  const incoming = remoteCommit(h, 'feature');
  h.git('fetch', '-q');
  await popup(h, 'origin/feature', 'Checkout', 'Reset Local Branch and Checkout');

  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev(), incoming);
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
}));

test('Remote branch → Checkout when the local branch has commits of its own: the dialog counts them, the old tip goes to the Git console', () => withHarness(async h => {
  remoteCommit(h, 'feature');
  h.git('fetch', '-q');
  const local = h.rev('feature');

  await popup(h, 'origin/feature', 'Checkout', 'Reset Local Branch and Checkout');
  assert.equal(ui.log.find(l => l.title === 'Checkout origin/feature')!.detail,
    "Local branch 'feature' already exists and has 1 commit that 'origin/feature' does not have and is 1 commit behind it.\n\nReset Local Branch and Checkout makes 'feature' the same as 'origin/feature': that commit is dropped from the branch.");

  assert.equal(h.rev('feature'), h.rev('origin/feature'));
  assert.ok(stub.state.output.some((l: string) => l === `Reset branch feature to origin/feature (was ${local.slice(0, 8)})`));
}, { setup: f => {
  f.git('checkout', '-q', 'feature');
  f.write('x.txt', 'x\n');
  f.git('add', '.');
  f.git('commit', '-qm', 'local feature');
  f.git('checkout', '-q', 'main');
} }));

test("Remote branch → New Branch… proposes the branch name", () => withHarness(async h => {
  await popup(h, 'origin/feature', "New Branch…", {}, 'Create and Checkout');
  assert.equal(ui.last('input')?.value, 'feature');
  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev(), h.rev('origin/feature'));
}, noLocalFeature));

test("Remote branch → Set as Upstream for 'main' makes it the tracked branch and is not offered again", () => withHarness(async h => {
  await popup(h, 'origin/feature', "Set as Upstream for 'main'");
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'main@{upstream}').trim(), 'origin/feature');
  assert.equal(h.branch(), 'main');

  await popup(h, 'origin/feature', undefined);
  assert.equal(items("Branch 'origin/feature'").includes("Set as Upstream for 'main'"), false);
}));

test('Local branch → Unset Upstream removes the tracked branch and is not offered again', () => withHarness(async h => {
  await popup(h, 'feature', 'Unset Upstream');
  assert.equal(h.git('for-each-ref', '--format=%(upstream:short)', 'refs/heads/feature'), '');
  await popup(h, 'feature', undefined);
  assert.equal(items("Branch 'feature'").includes('Unset Upstream'), false);
}, tracking));

test("Remote branch → Compare with 'main'", () => withHarness(async h => {
  await popup(h, 'origin/feature', "Compare with 'main'");
  assert.deepEqual([tab(h).title, tab(h).filter], ['origin/feature ↔ main', { range: 'origin/feature...main' }]);
}));

test('Remote branch → Compare with Local', () => withHarness(async h => {
  await popup(h, 'origin/feature', 'Compare with Local');
  assert.equal((await h.compared()).title, 'origin/feature ↔ Local');
}));

test("Remote branch → Rebase 'main' onto", () => withHarness(async h => {
  await popup(h, 'origin/feature', "Rebase 'main' onto");
  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
}));

test("Remote branch → Merge into 'main'", () => withHarness(async h => {
  await popup(h, 'origin/feature', "Merge into 'main'");
  assert.equal(h.git('log', '-1', '--format=%P').split(' ')[1], h.rev('origin/feature'));
  assert.deepEqual(buttons('Merged origin/feature into main'), []);
}));

test("Remote branch → Pull into 'main' Using Rebase", () => withHarness(async h => {
  const incoming = remoteCommit(h, 'feature');
  await popup(h, 'origin/feature', "Pull into 'main' Using Rebase");
  assert.deepEqual(h.subjects('HEAD', 3), ['change a', 'remote change', 'feature work']);
  assert.equal(h.rev('HEAD~1'), incoming);
}));

test("Remote branch → Pull into 'main' Using Merge", () => withHarness(async h => {
  const incoming = remoteCommit(h, 'feature');
  await popup(h, 'origin/feature', "Pull into 'main' Using Merge");
  assert.deepEqual(h.git('log', '-1', '--format=%P').split(' '), [h.rev('origin/main'), incoming]);
}));

test('Remote branch → Delete', () => withHarness(async h => {
  await popup(h, 'origin/feature', 'Delete', 'Delete');
  assert.equal(ui.log.find(l => l.title === 'Delete Remote Branch')?.detail, 'Delete remote branch origin/feature?');
  assert.equal(originRef(h, 'feature'), undefined);
  assert.equal(h.git('branch', '-r', '--list', 'origin/feature'), '');
  assert.ok(h.rev('feature'));
  assert.ok(ui.messages().includes('Deleted remote branch origin/feature'));
}));

test('Remote branch → Delete with Local Branch asks before commits are lost, and the local branch can be restored', () => withHarness(async h => {
  const feature = h.rev('feature');
  // the commit of feature is on no other branch once the remote branch is gone
  await popup(h, 'origin/feature', 'Delete', 'Delete with Local Branch feature', 'Delete Anyway', 'Restore');

  assert.equal(originRef(h, 'feature'), undefined);
  assert.ok(ui.messages().includes('Deleted remote branch origin/feature'));

  const asked = ui.log.find(l => l.title === 'Delete Branch feature?')!;
  assert.equal(asked.detail, 'The branch is not fully merged: 1 commit that no other branch or tag contains will be discarded.');
  assert.deepEqual(buttons('Deleted branch feature. Unmerged commits were discarded'), ['Restore', 'View Commits']);

  assert.equal(h.rev('feature'), feature);
  assert.ok(stub.state.output.some((l: string) => l === `Deleted branch feature (was ${feature.slice(0, 8)})`));
}, tracking));

test('Remote branch → Delete with Local Branch: the local branch stays when its commits are not given up', () => withHarness(async h => {
  const feature = h.rev('feature');
  await popup(h, 'origin/feature', 'Delete', 'Delete with Local Branch feature', undefined);
  assert.equal(originRef(h, 'feature'), undefined);
  assert.equal(h.rev('feature'), feature);
}, tracking));

test('Remote branch → Delete can be cancelled', () => withHarness(async h => {
  await popup(h, 'origin/feature', 'Delete', undefined);
  assert.ok(originRef(h, 'feature'));
}));

test('Remote branch → Rename… renames it on the remote', () => withHarness(async h => {
  const tip = originRef(h, 'feature');
  await popup(h, 'origin/feature', 'Rename…', 'topic/renamed');

  const prompt = ui.last('input')!;
  assert.deepEqual([prompt.title, prompt.value], ['Rename Remote Branch origin/feature', 'feature']);
  assert.equal(originRef(h, 'feature'), undefined);
  assert.equal(originRef(h, 'topic/renamed'), tip);
  assert.equal(h.git('branch', '-r', '--format=%(refname:short)'), 'origin/main\norigin/topic/renamed');
  // the local branch did not track it: it is left alone, and renaming it is not offered
  assert.equal(h.rev('feature'), tip);
  assert.deepEqual(buttons('Renamed remote branch origin/feature to origin/topic/renamed'), []);
}));

test('Remote branch → Rename…: the local branch that tracks it follows, and can be renamed as well', () => withHarness(async h => {
  await popup(h, 'origin/feature', 'Rename…', 'renamed', 'Rename Local Branch');

  assert.equal(h.git('rev-parse', '--abbrev-ref', 'renamed@{upstream}'), 'origin/renamed');
  assert.equal(h.git('branch', '--list', 'feature'), '');
  assert.deepEqual(stub.state.statusMessages, ['Branch feature was renamed to renamed']);
}, tracking));

test('Remote branch → Rename…: the local branch keeps its name unless asked', () => withHarness(async h => {
  await popup(h, 'origin/feature', 'Rename…', 'renamed');
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/renamed');
}, tracking));

test('Remote branch → Rename… to a name that the remote has is refused', () => withHarness(async h => {
  let validation: unknown;
  await popup(h, 'origin/feature', 'Rename…', (input: any) => {
    input.value = 'main';
    input.valueEmitter.fire('main');
    input.accept.fire();
    validation = input.validationMessage;
    input.hide();
  });

  assert.equal(validation, 'Branch name main already exists on origin');
  assert.ok(originRef(h, 'feature'));
}));

test('Remote branch → Rename… is refused when the branch has commits on the remote that were not fetched', () => withHarness(async h => {
  const theirs = remoteCommit(h, 'feature');
  await popup(h, 'origin/feature', 'Rename…', 'renamed');

  assert.equal(originRef(h, 'feature'), theirs);
  assert.equal(originRef(h, 'renamed'), undefined);
  assert.deepEqual(
    buttons('origin/feature was not renamed: the branches of origin have changed since they were last fetched. Fetch and rename again.'),
    ['Fetch'],
  );
}));

test('Remote branch → Rename… on a server without atomic pushes', () => withHarness(async h => {
  h.git({ cwd: h.origin }, 'config', 'receive.advertiseAtomic', 'false');
  const tip = originRef(h, 'feature');
  await popup(h, 'origin/feature', 'Rename…', 'renamed');

  assert.equal(originRef(h, 'feature'), undefined);
  assert.equal(originRef(h, 'renamed'), tip);
}));

// ------------------------------------------------------------------ tag

const tagV2: Fixture = { setup: ({ git }) => {
  git('tag', 'v2', 'feature');
  git('push', '-q', 'origin', 'v2');
} };

test('Tag: the list of actions', () => withHarness(async h => {
  await popup(h, 'v1', undefined);
  assert.equal(ui.last('quickPick')?.title, "Tag 'v1'");
  assert.deepEqual(
    items("Tag 'v1'"),
    [
      "Compare with 'main'", 'Compare with Local', 'Compare Merge Base with Local', 'Checkout',
      'Reset Current Branch to Here…', "Merge into 'main'", 'Push to origin', 'Delete',
    ],
  );
}));

test('Tag → Checkout detaches HEAD at the tag', () => withHarness(async h => {
  await popup(h, 'v1', 'Checkout');
  assert.equal(h.branch(), 'HEAD');
  assert.equal(h.rev(), h.rev('v1'));
}));

test("Tag → Compare with 'main' opens a Log tab with the commits missing in main", () => withHarness(async h => {
  await popup(h, 'v2', "Compare with 'main'");
  assert.deepEqual([tab(h).title, tab(h).kind, tab(h).filter], ['v2 ↔ main', 'compare', { range: 'v2...main' }]);
}, tagV2));

test('Tag → Compare with Local', () => withHarness(async h => {
  await popup(h, 'v1', 'Compare with Local');
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['v1 ↔ Local', ['a.txt']]);
}));

test("Tag → Merge into 'main'", () => withHarness(async h => {
  await popup(h, 'v2', "Merge into 'main'");
  assert.equal(h.git('log', '-1', '--format=%P').split(' ')[1], h.rev('v2'));
  assert.ok(ui.messages().includes('Merged v2 into main'));
}, tagV2));

test("Tag → Merge of a tag that is already contained reports 'Already up to date'", () => withHarness(async h => {
  const before = h.rev();
  await popup(h, 'v1', "Merge into 'main'");
  assert.equal(h.rev(), before);
  assert.deepEqual(ui.messages(), ['Already up to date']);
}));

test('Tag → Push to origin', () => withHarness(async h => {
  assert.equal(originRef(h, 'refs/tags/v1'), undefined);
  await popup(h, 'v1', 'Push to origin');
  assert.equal(originRef(h, 'refs/tags/v1'), h.rev('v1'));
  assert.deepEqual(ui.messages(), ['Pushed tag v1 to origin']);
}));

test('Tag → Delete, then Restore', () => withHarness(async h => {
  const v1 = h.rev('v1');
  await popup(h, 'v1', 'Delete', 'Delete', 'Restore');
  assert.deepEqual(buttons('Deleted tag v1'), ['Restore', 'Delete on Remote']);
  assert.equal(h.rev('v1'), v1);
}));

test('Tag → Delete, then Delete on Remote', () => withHarness(async h => {
  await popup(h, 'v2', 'Delete', 'Delete', 'Delete on Remote', 'Delete');
  assert.equal(h.git('tag', '--list', 'v2'), '');
  assert.equal(originRef(h, 'refs/tags/v2'), undefined);
}, tagV2));

// ------------------------------------------------------------------ Smart Checkout and the stash

/** A stash the user made earlier: nothing the extension does for a checkout may pop it. */
const userStash: Fixture = { setup: ({ git, write }) => {
  write('b.txt', 'b1\nstashed by the user\n');
  git('stash', 'push', '-q', '-m', 'mine');
} };

test('Checkout blocked by an untracked file offers no Smart Checkout and leaves the stash of the user alone', () => withHarness(async h => {
  h.write('f.txt', 'untracked, and the branch has a file of that name\n');
  await popup(h, 'feature', 'Checkout', 'Smart Checkout');

  const problem = ui.last('message')!;
  assert.equal(problem.title, 'Could not check out: untracked file would be overwritten (f.txt). Move or delete it first.');
  assert.deepEqual([problem.modal, problem.items], [undefined, []]);

  assert.equal(h.branch(), 'main');
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: mine');
  assert.equal(h.read('b.txt'), 'b1\n');

  ui.answers.length = 0;
}, userStash));

test('Smart Checkout restores its own stash, not the one of the user', () => withHarness(async h => {
  h.write('a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\nlocal edit\n');
  await popup(h, 'feature', 'Checkout', 'Smart Checkout');

  assert.equal(h.branch(), 'feature');
  assert.equal(h.read('a.txt'), 'a1\na2\na3\na4\na5\na6\na7\nlocal edit\n');
  assert.equal(h.read('b.txt'), 'b1\n');
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: mine');
}, userStash));

test('Smart Checkout whose changes conflict on the other branch says that they stay in the stash', () => withHarness(async h => {
  h.write('a.txt', 'a1 mine\na2\na3\na4\na5\na6\na7\na8\n');
  await popup(h, 'feature', 'Checkout', 'Smart Checkout');

  assert.equal(h.branch(), 'feature');
  const warning = ui.log.find(l => l.title.startsWith('Local changes were not restored'))!;
  assert.match(warning.title, /^Local changes were not restored after Checkout: unstashing them left conflicts/);
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: Uncommitted changes before Checkout');
}));

// ------------------------------------------------------------------ merge and rebase with local changes

test('Rebase onto a branch stashes local changes and brings them back', () => withHarness(async h => {
  h.write('b.txt', 'b1\nnot committed\n');
  await h.refresh();
  await popup(h, 'feature', "Rebase 'main' onto");

  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
  assert.equal(h.read('b.txt'), 'b1\nnot committed\n');
  assert.equal(h.git('stash', 'list'), '');
  assert.ok(stub.state.statusMessages.includes('Local changes were stashed for the rebase and restored'));
  assert.deepEqual(ui.messages(), ['Rebased main onto feature']);
}));

test('Merge stashes local changes that are in the way and brings them back', () => withHarness(async h => {
  h.git('checkout', '-q', '-b', 'side');
  h.write('a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\na8 side\n');
  h.git('commit', '-qam', 'side work');
  h.git('checkout', '-q', 'main');

  h.write('a.txt', 'a1 changed\na2 mine\na3\na4\na5\na6\na7\na8\n');
  await h.refresh();
  await popup(h, 'side', "Merge into 'main'");

  assert.equal(h.rev(), h.rev('side'));
  assert.equal(h.read('a.txt'), 'a1 changed\na2 mine\na3\na4\na5\na6\na7\na8 side\n');
  assert.equal(h.git('stash', 'list'), '');
  assert.ok(stub.state.statusMessages.includes('Local changes were stashed for the merge and restored'));
  assert.ok(!ui.messages().some(m => /failed|overwritten/i.test(m)), ui.messages().join(' | '));
}));

test('Merge leaves local changes alone when they are not in the way', () => withHarness(async h => {
  h.write('b.txt', 'b1\nnot committed\n');
  await h.refresh();
  await popup(h, 'feature', "Merge into 'main'");
  assert.equal(h.read('b.txt'), 'b1\nnot committed\n');
  assert.ok(!stub.state.output.some(l => /git stash/.test(l)));
}));
