// The branches pane of the Git Log view: the context menu and toolbar of local branches, remote branches and tags.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { withHarness, ui, stub, Harness, Fixture } from './harness';

const local = (name: string) => `refs/heads/${name}`;
const remote = (name: string) => `refs/remotes/${name}`;
const tag = (name: string) => `refs/tags/${name}`;

/** A menu item or toolbar button of the branches pane, for the selected ref. */
const act = (h: Harness, id: string, ref?: string, extra: Record<string, unknown> = {}) =>
  h.log.send({ type: 'action', id, repo: h.root, ref, ...extra });
/** The same for several selected branches and tags. */
const actAll = (h: Harness, id: string, list: string[], extra: Record<string, unknown> = {}) =>
  h.log.send({ type: 'action', id, repo: h.root, refs: list, ...extra });
const refs = (h: Harness): any[] => h.log.last('repos').repos[0].refs;
const refNames = (h: Harness, type?: string): string[] => refs(h).filter(r => !type || r.type === type).map(r => r.name).sort();
const branches = (h: Harness) => h.git('branch', '--format=%(refname:short)').split('\n').sort();
const onOrigin = (h: Harness, ...args: string[]) => h.git({ cwd: h.origin }, ...args);
const originHas = (h: Harness, ref: string) => onOrigin(h, 'for-each-ref', '--format=%(refname)', ref) !== '';

const A1 = 'a1\na2\na3\na4\na5\na6\na7\na8\n';
const A2 = 'a1 changed\na2\na3\na4\na5\na6\na7\na8\n';

/** origin/feature is one commit ("feature 2", f2.txt) ahead of the local feature, which tracks it. */
const featureBehind: Fixture = {
  setup: ({ git, write }) => {
    git('checkout', '-q', 'feature');
    write('f2.txt', 'two\n');
    git('add', '.');
    git('commit', '-qm', 'feature 2');
    git('push', '-q', '-u', 'origin', 'feature');
    git('checkout', '-q', 'main');
    git('branch', '-q', '-f', 'feature', 'feature~1');
  },
};

/** origin/main is one commit ("remote 1", r1.txt) ahead of the local main. */
const mainBehind: Fixture = {
  setup: ({ git, write }) => {
    write('r1.txt', 'r1\n');
    git('add', '.');
    git('commit', '-qm', 'remote 1');
    git('push', '-q', 'origin', 'main');
    git('reset', '-q', '--hard', 'HEAD~1');
  },
};

// =================================================================== checkout

test('Checkout (local branch) switches to the branch', () => withHarness(async h => {
  await act(h, 'checkout', local('feature'));
  assert.equal(h.branch(), 'feature');
  assert.equal(h.exists('f.txt'), true);
  assert.equal(stub.state.statusMessages.at(-1), 'Checked out feature');
  assert.equal(h.log.last('repos').repos[0].head.branch, 'feature');
}));

test('Checkout (remote branch) creates a tracking local branch', () => withHarness(async h => {
  await act(h, 'checkout', remote('origin/topic'));
  assert.equal(h.branch(), 'topic');
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'topic@{upstream}'), 'origin/topic');
  assert.equal(h.rev(), h.rev('origin/topic'));
  assert.equal(stub.state.statusMessages.at(-1), 'Checked out new branch topic from origin/topic');
}, { setup: ({ git }) => { git('push', '-q', 'origin', 'feature:topic'); } }));

test('Checkout (remote branch) switches to the local branch of that name when it is at the same commit', () => withHarness(async h => {
  await act(h, 'checkout', remote('origin/feature'));
  assert.equal(h.branch(), 'feature');
  assert.deepEqual(ui.log, []);
  assert.equal(stub.state.statusMessages.at(-1), 'Checked out feature');
}));

test('Checkout (remote branch) asks what to do when the local branch of that name differs', () => withHarness(async h => {
  const before = h.rev('feature');
  await act(h, 'checkout', remote('origin/feature')); // cancelled
  const prompt = ui.last('message')!;
  assert.equal(prompt.title, 'Checkout origin/feature');
  assert.deepEqual(prompt.items, ['Checkout Local Branch', 'Reset Local Branch and Checkout']);
  assert.equal(h.branch(), 'main');

  ui.answer('Checkout Local Branch');
  await act(h, 'checkout', remote('origin/feature'));
  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev(), before);

  h.git('checkout', '-q', 'main');
  await h.refresh();
  ui.answer('Reset Local Branch and Checkout');
  await act(h, 'checkout', remote('origin/feature'));
  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev(), h.rev('origin/feature'));
  assert.notEqual(h.rev(), before);
}, featureBehind));

test('Checkout (tag) detaches HEAD at the tag', () => withHarness(async h => {
  await act(h, 'checkout', tag('v1'));
  assert.equal(h.branch(), 'HEAD');
  assert.equal(h.rev(), h.rev('v1'));
  assert.equal(stub.state.statusMessages.at(-1), 'Checked out v1');
}));

test('Checkout with conflicting local changes › Smart Checkout carries them over', () => withHarness(async h => {
  h.write('a.txt', A2 + 'local\n');
  await h.refresh();

  ui.answer('Smart Checkout');
  await act(h, 'checkout', local('feature'));
  assert.equal(ui.last('message')!.title, 'Git Checkout Problem');
  assert.equal(h.branch(), 'feature');
  assert.equal(h.read('a.txt'), A1 + 'local\n');
  assert.equal(h.git('stash', 'list'), '');
}));

test('Checkout with conflicting local changes › Force Checkout discards them; cancelling stays', () => withHarness(async h => {
  h.write('a.txt', A2 + 'local\n');
  await h.refresh();

  await act(h, 'checkout', local('feature'));
  assert.equal(h.branch(), 'main');
  assert.equal(h.read('a.txt'), A2 + 'local\n');

  ui.answer('Force Checkout');
  await act(h, 'checkout', local('feature'));
  assert.equal(h.branch(), 'feature');
  assert.equal(h.read('a.txt'), A1);
  assert.equal(h.status(), '');
}));

test('Set as Upstream makes the remote branch the tracked branch of the current one; Unset Upstream removes it', () => withHarness(async h => {
  await act(h, 'setAsUpstream', remote('origin/feature'));
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'main@{upstream}').trim(), 'origin/feature');
  assert.equal(stub.state.statusMessages.at(-1), 'Branch main now tracks origin/feature');

  await act(h, 'unsetUpstream', local('main'));
  assert.equal(h.git('for-each-ref', '--format=%(upstream:short)', 'refs/heads/main'), '');
  assert.equal(stub.state.statusMessages.at(-1), 'Branch main no longer tracks origin/feature');
}));

// =================================================================== new branch / tag, rename, delete

test('New Branch from \'feature\'… creates a branch at the selected branch', () => withHarness(async h => {
  ui.answer('topic', 'Create and Checkout');
  await act(h, 'newBranch', local('feature'));
  assert.equal(ui.last('input')!.title, 'Create Branch from feature');
  assert.equal(h.branch(), 'topic');
  assert.equal(h.rev(), h.rev('feature'));
}));

test('New Branch from a remote branch proposes its name without the remote', () => withHarness(async h => {
  ui.answer({ value: 'feature-copy' }, 'Create and Checkout');
  await act(h, 'newBranch', remote('origin/feature'));
  assert.equal(ui.last('input')!.value, 'feature');
  assert.equal(h.branch(), 'feature-copy');
  assert.equal(h.rev(), h.rev('origin/feature'));
}));

test('New Branch (toolbar, nothing selected) creates a branch at HEAD', () => withHarness(async h => {
  ui.answer('from head', 'Create and Checkout');
  await act(h, 'newBranch');
  assert.equal(ui.last('input')!.title, 'Create New Branch');
  assert.equal(h.branch(), 'from-head'); // spaces are replaced
  assert.equal(h.rev(), h.rev('main'));
}));

test('New Tag on a branch tags its commit', () => withHarness(async h => {
  ui.answer('feature-tag');
  await act(h, 'newTag', local('feature'));
  assert.equal(h.rev('feature-tag'), h.rev('feature'));

  ui.answer('head-tag');
  await act(h, 'newTag');
  assert.equal(h.rev('head-tag'), h.rev('main'));
}));

test('Rename… renames the local branch', () => withHarness(async h => {
  ui.answer('feature/renamed');
  await act(h, 'rename', local('feature'));
  const prompt = ui.last('input')!;
  assert.equal(prompt.title, 'Rename Branch feature');
  assert.equal(prompt.value, 'feature');
  assert.deepEqual(branches(h), ['feature/renamed', 'main']);
  assert.equal(stub.state.statusMessages.at(-1), 'Branch feature was renamed to feature/renamed');
  assert.deepEqual(refNames(h, 'local'), ['feature/renamed', 'main']);

  // the current branch can be renamed too
  ui.answer('trunk');
  await act(h, 'rename', local('main'));
  assert.equal(h.branch(), 'trunk');
}));

test('Rename… of a remote branch renames it on the remote', () => withHarness(async h => {
  ui.answer('renamed');
  await act(h, 'rename', remote('origin/feature'));

  assert.equal(ui.last('input')!.title, 'Rename Remote Branch origin/feature');
  assert.deepEqual(refNames(h, 'remote'), ['origin/main', 'origin/renamed']);
  assert.deepEqual(h.git({ cwd: h.origin }, 'branch', '--format=%(refname:short)').split('\n').sort(), ['main', 'renamed']);
}));

test('Rename… to the same name, an existing name or cancelled changes nothing', () => withHarness(async h => {
  ui.answer('feature');
  await act(h, 'rename', local('feature'));
  await act(h, 'rename', local('feature'));

  // an existing name is refused: the input box stays open with the error
  let error: unknown;
  ui.answer((box: any) => {
    box.value = 'main';
    box.valueEmitter.fire('main');
    box.accept.fire();
    error = box.validationMessage;
    box.hide();
  });
  await act(h, 'rename', local('feature'));
  assert.equal(error, 'Branch name main already exists');
  assert.deepEqual(branches(h), ['feature', 'main']);
}));

test('Delete (local branch, merged) deletes it; Restore brings it back', () => withHarness(async h => {
  await act(h, 'delete', local('done'));
  assert.deepEqual(branches(h), ['feature', 'main']);
  const info = ui.last('message')!;
  assert.equal(info.title, 'Deleted branch done');
  assert.deepEqual(info.items, ['Restore']);
  assert.deepEqual(refNames(h, 'local'), ['feature', 'main']);

  h.git('branch', 'done', 'v1');
  await h.refresh();
  ui.answer('Restore');
  await act(h, 'delete', local('done'));
  assert.deepEqual(branches(h), ['done', 'feature', 'main']);
  assert.equal(h.rev('done'), h.rev('v1'));
  assert.equal(stub.state.statusMessages.at(-1), 'Restored branch done');
}, { setup: ({ git }) => git('branch', 'done', 'v1') }));

test('Delete (local branch with unmerged commits) deletes it and says so; View Commits shows what was discarded', () => withHarness(async h => {
  h.git('push', '-q', 'origin', '--delete', 'feature'); // so that the commits are nowhere else
  h.git('fetch', '-q', '--prune');
  await h.refresh();

  const tip = h.rev('feature');
  ui.answer('Delete Anyway', 'View Commits');
  await act(h, 'delete', local('feature'));
  assert.deepEqual(branches(h), ['main']);
  const info = ui.last('message')!;
  assert.equal(info.title, 'Deleted branch feature. Unmerged commits were discarded');
  assert.deepEqual(info.items, ['Restore', 'View Commits']);

  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, 'Unmerged: feature');
  assert.equal(tab.kind, 'compare');
  assert.equal(tab.filter.range, `${h.rev()}..${tip}`);
}));

test('Delete (local branch with unmerged commits) › Restore recreates it with its tracked branch', () => withHarness(async h => {
  const tip = h.rev('feature');
  ui.answer('Delete Anyway', 'Restore');
  await act(h, 'delete', local('feature'));
  assert.equal(h.rev('feature'), tip);
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
}, { setup: ({ git }) => {
  git('branch', '-q', '-u', 'origin/feature', 'feature');
  git('branch', '-q', '-f', 'feature', 'feature~1');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  git('branch', '-q', '-f', 'feature', 'HEAD');
  git('reset', '-q', '--hard', 'HEAD~1');
} }));

test('Delete (local branch) › Delete Upstream Branch also deletes the branch on the remote', () => withHarness(async h => {
  ui.answer('Delete Upstream Branch');
  await act(h, 'delete', local('feature'));
  assert.deepEqual(ui.log.find(l => l.title.startsWith('Deleted branch feature'))!.items.slice(-1), ['Delete Upstream Branch']);
  assert.deepEqual(branches(h), ['main']);
  assert.equal(originHas(h, 'refs/heads/feature'), false);
  assert.equal(ui.last('message')!.title, 'Deleted remote branch origin/feature');
  assert.deepEqual(refNames(h, 'remote'), ['origin/main']);
}, { setup: ({ git }) => git('branch', '-q', '-u', 'origin/feature', 'feature') }));

test('Delete does nothing for the current branch', () => withHarness(async h => {
  await act(h, 'delete', local('main'));
  assert.deepEqual(branches(h), ['feature', 'main']);
  assert.deepEqual(ui.log, []);
}));

test('Delete (several local branches) deletes them together; Restore brings them back', () => withHarness(async h => {
  const tip = h.rev('feature');
  ui.answer('Restore');
  await actAll(h, 'delete', [local('done'), local('old'), local('feature'), local('main')]);
  assert.deepEqual(ui.log.map(l => [l.title, l.items]), [
    ['Deleted 3 branches: done, old, feature', ['Restore', 'Delete Upstream Branch']],
  ]);
  assert.deepEqual(branches(h), ['done', 'feature', 'main', 'old']);
  assert.equal(h.rev('feature'), tip);
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
  assert.equal(stub.state.statusMessages.at(-1), 'Restored 3 branches');

  await actAll(h, 'delete', [local('done'), local('old'), local('feature'), local('main')]);
  assert.deepEqual(branches(h), ['main'], 'all but the current branch');
  assert.deepEqual(refNames(h, 'local'), ['main']);
}, { setup: ({ git }) => {
  git('branch', 'done', 'v1');
  git('branch', 'old', 'v1');
  git('branch', '-q', '-u', 'origin/feature', 'feature');
} }));

test('Delete (several local branches) asks once when commits would be lost, also those that only the deleted branches share', () => withHarness(async h => {
  await actAll(h, 'delete', [local('feature'), local('copy'), local('done')]); // cancelled
  assert.deepEqual(ui.log.map(l => [l.title, l.detail, l.items]), [[
    'Delete 3 Branches?',
    'Not fully merged: feature (1 commit), copy (1 commit). The commits that no other branch or tag contains will be discarded.',
    ['Delete Anyway'],
  ]]);
  assert.deepEqual(branches(h), ['copy', 'done', 'feature', 'main']);

  // one of the two alone loses nothing: the other one still has the commit
  ui.log = [];
  await actAll(h, 'delete', [local('copy'), local('done')]);
  assert.deepEqual(ui.messages(), ['Deleted 2 branches: copy, done']);

  ui.log = [];
  ui.answer('Delete Anyway');
  await actAll(h, 'delete', [local('feature'), local('main')]);
  assert.deepEqual(ui.messages(), ['Delete Branch feature?', 'Deleted branch feature. Unmerged commits were discarded']);
  assert.deepEqual(branches(h), ['main']);
}, { setup: ({ git }) => {
  git('push', '-q', 'origin', '--delete', 'feature');
  git('branch', 'copy', 'feature');
  git('branch', 'done', 'v1');
} }));

test('Delete (several remote branches) deletes them on the remote after one confirmation', () => withHarness(async h => {
  await actAll(h, 'delete', [remote('origin/feature'), remote('origin/topic')]); // not confirmed
  const confirm = ui.last('message')!;
  assert.equal(confirm.title, 'Delete Remote Branches');
  assert.equal(confirm.detail, 'Delete remote branches origin/feature, origin/topic?');
  assert.deepEqual(confirm.items, ['Delete', 'Delete with Local Branch topic']);
  assert.equal(originHas(h, 'refs/heads/topic'), true);

  ui.log = [];
  ui.answer(/^Delete with Local Branch/);
  await actAll(h, 'delete', [remote('origin/feature'), remote('origin/topic')]);
  assert.equal(originHas(h, 'refs/heads/feature'), false);
  assert.equal(originHas(h, 'refs/heads/topic'), false);
  assert.deepEqual(ui.messages().slice(1), ['Deleted remote branches origin/feature, origin/topic', 'Deleted branch topic']);
  assert.deepEqual(refNames(h, 'remote'), ['origin/main']);
  assert.deepEqual(branches(h), ['feature', 'main']);
}, { setup: ({ git }) => {
  git('branch', 'topic', 'v1');
  git('push', '-q', '-u', 'origin', 'topic');
} }));

test('Delete (several tags) deletes them after one confirmation; Restore and Delete on Remote act on all', () => withHarness(async h => {
  const at = h.rev('v2');
  await actAll(h, 'delete', [tag('v1'), tag('v2')]); // not confirmed
  const confirm = ui.last('message')!;
  assert.equal(confirm.title, 'Delete 2 Tags?');
  assert.equal(confirm.detail, 'The tags v1, v2 are deleted in this repository, not on the remote.');
  assert.equal(h.git('tag'), 'v1\nv2');

  ui.answer('Delete', 'Restore');
  await actAll(h, 'delete', [tag('v1'), tag('v2')]);
  assert.equal(ui.last('message')!.title, 'Deleted 2 tags: v1, v2');
  assert.deepEqual(ui.last('message')!.items, ['Restore', 'Delete on Remote']);
  assert.equal(h.git('tag'), 'v1\nv2');
  assert.equal(h.git('rev-parse', 'refs/tags/v2'), at, 'the annotated tag is its tag object again');
  assert.equal(stub.state.statusMessages.at(-1), 'Restored 2 tags');

  ui.log = [];
  ui.answer('Delete', 'Delete on Remote', 'Delete');
  await actAll(h, 'delete', [tag('v1'), tag('v2')]);
  assert.equal(h.git('tag'), '');
  assert.equal(originHas(h, 'refs/tags/v1'), false);
  assert.equal(originHas(h, 'refs/tags/v2'), false);
  assert.deepEqual(ui.messages().slice(-2), ['Delete 2 Tags on origin?', 'Deleted 2 tags on origin']);
}, { setup: ({ git }) => {
  git('tag', '-a', '-m', 'second', 'v2', 'feature');
  git('push', '-q', 'origin', 'v1', 'v2');
} }));

test('Delete (branches and tags together) deletes each kind in turn; a remote branch that goes too is not offered again', () => withHarness(async h => {
  ui.answer('Delete', 'Delete');
  await actAll(h, 'delete', [local('feature'), remote('origin/feature'), tag('v1')]);
  assert.deepEqual(ui.log.map(l => [l.title, l.items]), [
    ['Delete Remote Branch', ['Delete']],
    ['Deleted remote branch origin/feature', []],
    ['Delete Tag v1?', ['Delete']],
    ['Deleted branch feature', ['Restore']],
    ['Deleted tag v1', ['Restore', 'Delete on Remote']],
  ]);
  assert.deepEqual(branches(h), ['main']);
  assert.equal(originHas(h, 'refs/heads/feature'), false);
  assert.equal(h.git('tag'), '');
}, { setup: ({ git }) => git('branch', '-q', '-u', 'origin/feature', 'feature') }));

test('Delete (remote branch) deletes the branch on the remote after confirmation', () => withHarness(async h => {
  await act(h, 'delete', remote('origin/feature')); // not confirmed
  const confirm = ui.last('message')!;
  assert.equal(confirm.title, 'Delete Remote Branch');
  assert.equal(confirm.detail, 'Delete remote branch origin/feature?');
  assert.deepEqual(confirm.items, ['Delete']);
  assert.equal(originHas(h, 'refs/heads/feature'), true);

  ui.answer('Delete');
  await act(h, 'delete', remote('origin/feature'));
  assert.equal(originHas(h, 'refs/heads/feature'), false);
  assert.equal(originHas(h, 'refs/heads/main'), true);
  assert.deepEqual(branches(h), ['feature', 'main']); // the local branch stays
  assert.equal(ui.last('message')!.title, 'Deleted remote branch origin/feature');
  assert.deepEqual(refNames(h, 'remote'), ['origin/main']);
}));

test('Delete (remote branch) › Delete with Local Branch deletes both, asking before commits are lost', () => withHarness(async h => {
  ui.answer(/^Delete with Local Branch/, 'Delete Anyway');
  await act(h, 'delete', remote('origin/feature'));
  assert.deepEqual(ui.log[0].items, ['Delete', 'Delete with Local Branch feature']);
  assert.equal(originHas(h, 'refs/heads/feature'), false);
  assert.deepEqual(branches(h), ['main']);

  // the local branch goes like any local branch: its commits are on no other branch now
  assert.deepEqual(ui.messages().slice(1), [
    'Deleted remote branch origin/feature',
    'Delete Branch feature?',
    'Deleted branch feature. Unmerged commits were discarded',
  ]);
  assert.deepEqual(ui.last('message')!.items, ['Restore', 'View Commits']);
}, { setup: ({ git }) => git('branch', '-q', '-u', 'origin/feature', 'feature') }));

test('Delete (tag) deletes the tag; Restore brings it back', () => withHarness(async h => {
  const at = h.rev('v1');
  await act(h, 'delete', tag('v1'));
  assert.equal(h.rev('v1'), at, 'not confirmed');
  assert.equal(ui.last('message')!.title, 'Delete Tag v1?');

  ui.answer('Delete');
  await act(h, 'delete', tag('v1'));
  assert.equal(h.git('tag'), '');
  const info = ui.last('message')!;
  assert.equal(info.title, 'Deleted tag v1');
  assert.deepEqual(info.items, ['Restore', 'Delete on Remote']);
  assert.deepEqual(refNames(h, 'tag'), []);

  h.git('tag', 'v1', at);
  await h.refresh();
  ui.answer('Delete', 'Restore');
  await act(h, 'delete', tag('v1'));
  assert.equal(h.rev('v1'), at);
}));

test('Delete (tag) › Delete on Remote removes the tag from the remote too', () => withHarness(async h => {
  assert.equal(originHas(h, 'refs/tags/v1'), true);
  ui.answer('Delete', 'Delete on Remote', 'Delete');
  await act(h, 'delete', tag('v1'));
  assert.equal(h.git('tag'), '');
  assert.equal(originHas(h, 'refs/tags/v1'), false);
}, { setup: ({ git }) => git('push', '-q', 'origin', 'v1') }));

test('Push to origin (tag) pushes the tag', () => withHarness(async h => {
  assert.equal(originHas(h, 'refs/tags/v1'), false);
  await act(h, 'pushTag', tag('v1'), { remote: 'origin' });
  assert.equal(onOrigin(h, 'rev-parse', 'refs/tags/v1'), h.rev('v1'));
  assert.deepEqual(ui.messages(), ['Pushed tag v1 to origin']);
}));

// =================================================================== compare

test('Push to origin (several tags) pushes them in one push', () => withHarness(async h => {
  await actAll(h, 'pushTag', [tag('v1'), tag('v2'), local('feature')], { remote: 'origin' });
  assert.equal(onOrigin(h, 'rev-parse', 'refs/tags/v1'), h.rev('v1'));
  assert.equal(onOrigin(h, 'rev-parse', 'refs/tags/v2'), h.rev('v2'));
  assert.deepEqual(ui.messages(), ['Pushed 2 tags to origin']);
}, { setup: ({ git }) => git('tag', 'v2', 'feature') }));

test('Compare with \'main\' opens a tab with the commits of the branch that the current one lacks, and those it lacks', () => withHarness(async h => {
  await act(h, 'compare', local('feature'));
  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, 'feature ↔ main');
  assert.equal(tab.kind, 'compare');
  assert.deepEqual([tab.filter, tab.sides], [{ range: 'feature...main' }, ['feature', 'main']]);

  // the commits of both branches come in one page, each with the branch it is of
  const parts = [{ repo: h.root, filter: tab.filter, skip: 0, count: 50, sides: true }];
  await h.log.send({ type: 'load', tab: tab.id, req: 1, parts });
  const { commits } = h.log.last('commits');
  assert.equal(h.log.last('commits').tab, tab.id);
  assert.deepEqual(commits.filter((c: any) => c.side === 0).map((c: any) => c.subject), ['feature work']);
  assert.deepEqual(commits.filter((c: any) => c.side === 1).map((c: any) => c.subject), ['change a']);

  // a hash in the text filter finds a commit of the comparison, and no other one
  const find = async (rev: string) => {
    await h.log.send({ type: 'load', tab: tab.id, req: 2, parts: [{ ...parts[0], filter: { ...tab.filter, text: h.rev(rev) } }] });
    return h.log.last('commits').commits.map((c: any) => [c.subject, c.side]);
  };
  assert.deepEqual(await find('main'), [['change a', 1]]);
  assert.deepEqual(await find('feature'), [['feature work', 0]]);
  assert.deepEqual(await find('feature~1'), []);

  // what the tab asks for its changed files
  await h.log.send({ type: 'rangeChanges', repo: h.root, key: tab.id, from: 'main', to: 'feature' });
  assert.deepEqual(h.log.last('rangeChanges').changes, [{ path: 'a.txt', status: 'modified' }, { path: 'f.txt', status: 'added' }]);
}));

test('Compare Branches (two selected) opens a tab with the commits that only one of the two has', () => withHarness(async h => {
  await act(h, 'compareBranches', undefined, { a: 'origin/main', b: 'feature' });
  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, 'feature ↔ origin/main');
  assert.equal(tab.kind, 'compare');
  assert.deepEqual([tab.filter, tab.sides], [{ range: 'feature...origin/main' }, ['feature', 'origin/main']]);
}));

test('A comparison is the tab of its two branches, whichever is named first', () => withHarness(async h => {
  await act(h, 'compare', local('feature'));
  const first = h.log.last('openTab').tab;

  await act(h, 'compareBranches', undefined, { a: 'feature', b: 'main' });
  const { tab } = h.log.last('openTab');
  assert.deepEqual([tab.id, tab.title, tab.sides], [first.id, 'main ↔ feature', ['main', 'feature']]);

  // a page that loads later gets the tab as it was left
  await h.log.send({ type: 'ready' });
  assert.deepEqual(h.log.last('init').tabs.map((t: any) => t.title), ['main ↔ feature']);

  // the tabs of other ranges have no sides
  await act(h, 'fileHistory', undefined, { changes: [{ path: 'a.txt', status: 'modified' }] });
  assert.equal(h.log.last('openTab').tab.sides, undefined);
}));

test('A comparison that was saved with one direction and the other one to swap to shows both', () => withHarness(async h => {
  await h.log.send({ type: 'ready' });
  const [tab] = h.log.last('init').tabs;
  assert.deepEqual(tab, {
    id: 'old', title: 'feature ↔ main', repo: h.root, filter: { range: 'feature...main' }, sides: ['feature', 'main'],
    kind: 'compare', closable: true,
  });
}, {
  workspaceState: root => ({
    'idemGit.logTabs': [{
      id: 'old', title: 'feature → main', repo: root, filter: { range: 'main..feature' }, kind: 'compare', closable: true,
      swap: { title: 'main → feature', filter: { range: 'feature..main' } },
    }],
  }),
}));

test('Show Files Diff (two selected) shows the files that differ between the branches', () => withHarness(async h => {
  await act(h, 'showFilesDiff', undefined, { a: 'main', b: 'feature' });
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['main ↔ feature', ['a.txt', 'f.txt']]);

  await act(h, 'showFilesDiff', undefined, { a: 'main', b: 'origin/main' });
  assert.deepEqual(ui.messages(), ['There are no differences']);
}));

test('Compare with \'main\' of a tag opens a tab that compares the tag with the current branch', () => withHarness(async h => {
  h.git('tag', 'vf', 'feature');
  await h.refresh();
  await act(h, 'compare', tag('vf'));
  const { tab } = h.log.last('openTab');
  assert.deepEqual([tab.title, tab.kind, tab.filter], ['vf ↔ main', 'compare', { range: 'vf...main' }]);
}));

test('Compare Merge Base with Local shows what changed here since the branch and the current one parted', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  await act(h, 'compareMergeBaseWithLocal', local('feature'));
  let shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['Merge base of feature ↔ Local', ['a.txt', 'b.txt']]);

  // a merge moves the merge base: the comparison follows it, and what both have now is no difference
  h.git('merge', '-q', '--no-edit', 'feature');
  await h.refresh();
  await shown.refresh();
  shown = await h.compared();
  assert.deepEqual(shown.files, ['a.txt', 'b.txt']);
  await shown.diff('a.txt');
  assert.equal(JSON.parse(h.diffs()[0].left.query).rev, h.rev('feature'));

  // a tag on the current commit: only the local change is left
  h.git('tag', 'here');
  await h.refresh();
  await act(h, 'compareMergeBaseWithLocal', tag('here'));
  shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['Merge base of here ↔ Local', ['b.txt']]);
}));

test('Compare Merge Base with Local says so when the branch has no commit in common with the current one', () => withHarness(async h => {
  h.git('checkout', '-q', '--orphan', 'island');
  h.git('commit', '-q', '-m', 'island');
  h.git('checkout', '-q', 'main');
  await h.refresh();

  await act(h, 'compareMergeBaseWithLocal', local('island'));
  assert.deepEqual(ui.messages(), ["'island' and 'main' have no commit in common"]);
  assert.equal((await h.compared()).title, undefined);
}));

test('Compare with Local shows the files that differ from the branch or tag', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  await act(h, 'diffWithWorkingTree', local('feature'));
  let shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['feature ↔ Local', ['a.txt', 'b.txt', 'f.txt']]);

  await act(h, 'diffWithWorkingTree', tag('v1'));
  shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], ['v1 ↔ Local', ['a.txt', 'b.txt']]);

  await shown.diff('b.txt');
  const [b] = h.diffs();
  assert.equal(JSON.parse(b.left.query).rev, 'v1');
  assert.equal(b.right.fsPath, h.abs('b.txt'));
}));

// =================================================================== rebase, merge

test('Rebase \'main\' onto \'feature\' rebases the current branch onto the selected one', () => withHarness(async h => {
  await act(h, 'rebaseOnto', local('feature'));
  assert.equal(h.branch(), 'main');
  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
  assert.equal(h.rev('HEAD~1'), h.rev('feature'));
  assert.deepEqual(ui.messages(), ['Rebased main onto feature']);
}));

test('Interactively Rebase \'main\' onto \'feature\'… opens the rebase dialog for the commits that are not in the branch', () => withHarness(async h => {
  const before = h.rev();
  await act(h, 'rebaseInteractivelyOnto', local('feature'));
  const dialog = h.panel('idemGit.rebase');
  await dialog.send({ type: 'ready' });
  const state = dialog.last('state');
  assert.equal(state.onto, 'feature');
  assert.deepEqual(state.commits.map((c: any) => c.subject), ['change a']);
  assert.equal(h.rev(), before); // nothing is rebased before Start Rebasing
}));

test('Reset Current Branch to Here… moves the current branch to the selected branch or tag', () => withHarness(async h => {
  const old = h.rev();
  ui.answer('Hard');
  await act(h, 'reset', local('feature'));

  const prompt = ui.last('quickPick')!;
  assert.equal(prompt.title, 'Git Reset: main → feature');
  assert.deepEqual(prompt.items, ['Soft', 'Mixed', 'Hard', 'Keep']);
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev(), h.rev('feature'));
  assert.equal(h.status(), '');

  // the reset can be undone from its notification
  const done = ui.last('message')!;
  assert.match(done.title, /^Reset main to feature: \d commits? left the branch$/);
  assert.deepEqual(done.items, ['Undo']);

  h.git('reset', '-q', '--hard', old);
  ui.answer('Hard');
  await act(h, 'reset', tag('v1'));
  assert.equal(ui.last('quickPick')!.title, 'Git Reset: main → v1');
  assert.equal(h.rev(), h.rev('v1'));
}));

test('Rebase onto a branch that conflicts stops and opens the conflicts dialog', () => withHarness(async h => {
  await act(h, 'rebaseOnto', local('feature'));
  assert.ok(ui.messages().includes('Rebase stopped due to conflicts'));
  assert.equal(h.log.last('repos').repos[0].head.operation, 'rebase');
  assert.equal(h.panel('idemGit.conflicts').panel.title, 'Conflicts');
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('a.txt', 'a1 feature\na2\na3\na4\na5\na6\na7\na8\n');
  git('commit', '-qam', 'feature a');
  git('checkout', '-q', 'main');
} }));

test('Merge \'feature\' into \'main\' merges the branch', () => withHarness(async h => {
  await act(h, 'merge', local('feature'));
  assert.equal(h.branch(), 'main');
  assert.deepEqual(h.git('log', '-1', '--format=%P').split(' '), [h.rev('origin/main'), h.rev('feature')]);
  assert.equal(h.read('f.txt'), 'feature\n');

  const done = ui.last('message')!;
  assert.equal(done.title, 'Merged feature into main');
  assert.deepEqual(done.items, ['Delete Branch']);
  assert.deepEqual(branches(h), ['feature', 'main']);
}));

test('Merge › Delete feature deletes the merged branch', () => withHarness(async h => {
  ui.answer('Delete Branch');
  await act(h, 'merge', local('feature'));
  assert.deepEqual(branches(h), ['main']);
  assert.equal(ui.last('message')!.title, 'Deleted branch feature');
}));

test('Merge of a remote branch or tag offers no deletion; a merged one is "Already up to date"', () => withHarness(async h => {
  await act(h, 'merge', remote('origin/feature'));
  assert.equal(ui.last('message')!.title, 'Merged origin/feature into main');
  assert.deepEqual(ui.last('message')!.items, []);
  assert.equal(h.exists('f.txt'), true);

  const head = h.rev();
  await act(h, 'merge', tag('v1'));
  assert.equal(ui.last('message')!.title, 'Already up to date');
  assert.equal(h.rev(), head);
}));

test('Merge that conflicts stops and opens the conflicts dialog', () => withHarness(async h => {
  await act(h, 'merge', local('feature'));
  assert.ok(ui.messages().includes('Merge stopped due to conflicts'));
  assert.match(h.status(), /^UU a\.txt$/m);
  assert.equal(h.log.last('repos').repos[0].head.operation, 'merge');
  assert.equal(h.panel('idemGit.conflicts').panel.title, 'Conflicts');
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('a.txt', 'a1 feature\na2\na3\na4\na5\na6\na7\na8\n');
  git('commit', '-qam', 'feature a');
  git('checkout', '-q', 'main');
} }));

// =================================================================== update, pull, push, fetch

test('Pull (branch that is not checked out) fast-forwards it to its tracked branch', () => withHarness(async h => {
  await act(h, 'update', local('feature'));
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev('feature'), h.rev('origin/feature'));
  assert.deepEqual(h.subjects('feature').slice(0, 2), ['feature 2', 'feature work']);
  assert.equal(stub.state.statusMessages.at(-1), 'Pulled feature');
  assert.deepEqual(ui.log, []);
}, featureBehind));

test('Pull (current branch) pulls the tracked branch', () => withHarness(async h => {
  // as the Pull command does: by the configured method
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await act(h, 'update', local('main'));
  assert.equal(h.rev(), h.rev('origin/main'));
  assert.equal(h.read('r1.txt'), 'r1\n');
  assert.equal(ui.last('message')!.title, '1 file changed in 1 commit');

  await act(h, 'update', local('main'));
  assert.equal(ui.last('message')!.title, 'Already up to date');
}, mainBehind));

test('Pull of a branch without a tracked branch, or one that has diverged, explains why not', () => withHarness(async h => {
  await act(h, 'update', local('plain'));
  assert.deepEqual(ui.messages(), ["Branch 'plain' has no upstream branch"]);

  const before = h.rev('feature');
  await act(h, 'update', local('feature'));
  assert.equal(ui.messages().at(-1), "Could not pull feature: it has diverged from origin/feature. Check out the branch and pull.");
  assert.equal(h.rev('feature'), before);
}, {
  setup: ({ git, write }) => {
    git('branch', 'plain');
    git('checkout', '-q', 'feature');
    git('branch', '-q', '-u', 'origin/feature');
    git('reset', '-q', '--hard', 'HEAD~1');
    write('other.txt', 'o\n');
    git('add', '.');
    git('commit', '-qm', 'other feature work');
    git('checkout', '-q', 'main');
  },
}));

test('Pull (several branches) fast-forwards those it can with one fetch and names those that have diverged', () => withHarness(async h => {
  const diverged = h.rev('apart');
  await actAll(h, 'update', [local('feature'), local('topic'), local('apart'), local('plain')]);
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev('feature'), h.rev('origin/feature'));
  assert.equal(h.rev('topic'), h.rev('origin/topic'));
  assert.equal(h.rev('apart'), diverged);
  assert.equal(stub.state.statusMessages.at(-1), 'Pulled feature, topic');
  assert.deepEqual(ui.messages(), ['Could not pull apart: it has diverged from origin/apart. Check out the branch and pull.']);
  assert.equal(refs(h).find(r => r.name === 'topic').behind, 0);
}, {
  setup: h => {
    featureBehind.setup!(h);
    h.git('branch', 'plain');
    h.git('push', '-q', 'origin', 'feature:topic', 'feature:apart');
    h.git('branch', '-q', '--track', 'topic', 'origin/topic');
    h.git('branch', '-q', '--track', 'apart', 'origin/apart');
    h.git('branch', '-q', '-f', 'topic', 'v1');
    h.git('checkout', '-q', 'apart');
    h.git('reset', '-q', '--hard', 'v1');
    h.git('commit', '-q', '--allow-empty', '-m', 'apart');
    h.git('checkout', '-q', 'main');
  },
}));

test('Pull (several branches with the current one) pulls into the current branch as Pull does', () => withHarness(async h => {
  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await actAll(h, 'update', [local('main'), local('feature')]);
  assert.equal(h.rev(), h.rev('origin/main'));
  assert.equal(h.rev('feature'), h.rev('origin/feature'));
  assert.equal(ui.last('message')!.title, '1 file changed in 1 commit');
}, { setup: h => { mainBehind.setup!(h); featureBehind.setup!(h); } }));

test('Pull into \'main\' Using Merge merges the remote branch into the current one', () => withHarness(async h => {
  await act(h, 'pullMerge', remote('origin/feature'));
  assert.equal(h.branch(), 'main');
  assert.deepEqual(h.git('log', '-1', '--format=%P').split(' '), [h.rev('origin/main'), h.rev('origin/feature')]);
  assert.equal(h.read('f.txt'), 'feature\n');
  assert.match(ui.last('message')!.title, /^1 file changed in \d commits?$/);
}));

test('Pull into \'main\' Using Rebase rebases the current branch onto the remote branch', () => withHarness(async h => {
  await act(h, 'pullRebase', remote('origin/feature'));
  assert.equal(h.branch(), 'main');
  assert.deepEqual(h.subjects(), ['change a', 'feature work', 'add c', 'initial']);
  assert.equal(h.rev('HEAD~1'), h.rev('origin/feature'));
}));

test('Pull fetches what is new on the remote first', () => withHarness(async h => {
  // the remote moves on behind our back
  const other = path.join(h.base, 'other');
  h.git({ cwd: h.base }, 'clone', '-q', h.origin, other);
  h.git(
    { cwd: other },
    '-c', 'user.name=Other', '-c', 'user.email=other@example.com',
    'commit', '-q', '--allow-empty', '-m', 'from elsewhere',
  );
  h.git({ cwd: other }, 'push', '-q', 'origin', 'main');

  await act(h, 'pullMerge', remote('origin/main'));
  assert.deepEqual(h.subjects().slice(0, 2), ['from elsewhere', 'change a']);
  assert.equal(h.rev(), onOrigin(h, 'rev-parse', 'main'));
}));

test('Push… (branch) opens the push dialog for the branch and pushes it', () => withHarness(async h => {
  await act(h, 'push', local('feature'));
  const dialog = h.panel('idemGit.push');
  assert.equal(dialog.panel.title, 'Push Commits');

  await dialog.send({ type: 'ready' });
  const state = dialog.last('state');
  assert.equal(state.source, 'feature');
  assert.equal(state.remote, 'origin');
  assert.equal(state.target, 'feature');
  assert.equal(state.isNew, false);
  assert.deepEqual(state.commits.map((c: any) => c.subject), ['feature 2']);

  await dialog.send({ type: 'push', force: false });
  assert.equal(onOrigin(h, 'rev-parse', 'feature'), h.rev('feature'));
  assert.equal(h.branch(), 'main');
  assert.equal(dialog.panel.disposed, true);
  assert.deepEqual(ui.messages(), ['Pushed 1 commit to origin/feature']);
  assert.equal(h.git('rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('f2.txt', 'two\n');
  git('add', '.');
  git('commit', '-qm', 'feature 2');
  git('checkout', '-q', 'main');
} }));

test('Push… (new branch) pushes it as a new remote branch; Cancel closes the dialog', () => withHarness(async h => {
  await act(h, 'push', local('fresh'));
  const dialog = h.panel('idemGit.push');
  await dialog.send({ type: 'ready' });
  assert.equal(dialog.last('state').isNew, true);
  assert.equal(dialog.last('state').target, 'fresh');

  await dialog.send({ type: 'cancel' });
  assert.equal(dialog.panel.disposed, true);
  assert.equal(originHas(h, 'refs/heads/fresh'), false);

  await act(h, 'push', local('fresh'));
  const again = h.panel('idemGit.push');
  await again.send({ type: 'ready' });
  await again.send({ type: 'push', force: false });
  assert.equal(onOrigin(h, 'rev-parse', 'fresh'), h.rev('fresh'));
  assert.deepEqual(ui.messages(), ['Pushed fresh to new branch origin/fresh']);
}, { setup: ({ git }) => git('branch', 'fresh', 'v1') }));

test('Fetch gets new branches and commits from the remote', () => withHarness(async h => {
  onOrigin(h, 'branch', 'elsewhere', 'feature');
  onOrigin(h, 'branch', '-D', '-q', 'feature');

  await act(h, 'fetch');
  assert.equal(h.rev('origin/elsewhere'), h.rev('feature'));
  assert.equal(stub.state.statusMessages.at(-1), 'Fetch successful');
  assert.ok(refNames(h, 'remote').includes('origin/elsewhere'));
}));

test('Fetch without a remote says so', () => withHarness(async h => {
  await act(h, 'fetch');
  assert.deepEqual(ui.messages(), ['Cannot fetch: no remotes are defined']);
}, { noRemote: true }));

test('Manage Remotes… of a repository opens the Git Remotes window', () => withHarness(async h => {
  await act(h, 'manageRemotes');
  const page = h.panel('idemGit.remotes');
  await page.send({ type: 'ready' });
  assert.deepEqual(page.last('state').remotes.map((r: any) => r.name), ['origin']);
}));

test('Refresh re-reads branches and tags changed outside the editor', () => withHarness(async h => {
  h.git('branch', 'outside', 'v1');
  h.git('tag', 'v2');
  h.git('checkout', '-q', 'feature');
  h.log.clear();

  await act(h, 'refresh');
  assert.deepEqual(refNames(h), ['feature', 'main', 'origin/feature', 'origin/main', 'outside', 'v1', 'v2']);
  assert.equal(h.log.last('repos').repos[0].head.branch, 'feature');
}));

test('Mark/Unmark as Favorite toggles the star of a branch', () => withHarness(async h => {
  const fav = (): string[] => h.log.last('repos').repos[0].favorites;
  await h.log.send({ type: 'favorite', repo: h.root, names: ['feature'], on: true });
  assert.deepEqual(fav(), ['main', 'master', 'origin/main', 'origin/master', 'feature']);
  await h.log.send({ type: 'favorite', repo: h.root, names: ['main'], on: false });
  assert.deepEqual(fav(), ['master', 'origin/main', 'origin/master', 'feature']);
  await h.log.send({ type: 'favorite', repo: h.root, names: ['feature'], on: false });
  assert.deepEqual(fav(), ['master', 'origin/main', 'origin/master']);

  // several selected branches are marked together, those that are marked already stay so
  await h.log.send({ type: 'favorite', repo: h.root, names: ['feature', 'origin/main', 'origin/feature'], on: true });
  assert.deepEqual(fav(), ['master', 'origin/main', 'origin/master', 'feature', 'origin/feature']);
  await h.log.send({ type: 'favorite', repo: h.root, names: ['feature', 'origin/feature'], on: false });
  assert.deepEqual(fav(), ['master', 'origin/main', 'origin/master']);

  // kept for the next start of the page
  await h.log.send({ type: 'ready' });
  assert.deepEqual(h.log.last('init').repos[0].favorites, ['master', 'origin/main', 'origin/master']);
}));

test('An action for a branch that no longer exists does nothing', () => withHarness(async h => {
  for (const id of ['checkout', 'merge', 'delete', 'rename', 'rebaseOnto', 'update', 'compare']) {
    await act(h, id, local('gone'));
  }

  assert.equal(h.branch(), 'main');
  assert.deepEqual(ui.log, []);
  assert.equal(h.log.last('openTab'), undefined);
}));
