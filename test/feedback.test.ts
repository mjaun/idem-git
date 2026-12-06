// What the user is told while git works and when it fails: progress and Cancel of the remote operations,
// the real reason of a failure, local changes that are in the way of a pull, and the Log's own state.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { withHarness, settle, ui, stub, Harness } from './harness';
import { A, buttons, conflicting, pause, remoteCommit } from './commands.util';
import { configureGit, git, GitError, isCancelled } from '../src/git/exec';
import { commitMenuState, commitMenuWhy, refMenuState, refMenuWhy } from '../webview/log/menuState';
import type { LogRepoInfo } from '../src/protocol';
import { brief, explainFailure } from '../src/git/explain';
import { logFailure } from '../src/views/logView';
import type { Commit, Ref } from '../src/git/types';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function until(what: () => unknown, text: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (what()) {
      return;
    }
    await sleep(10);
  }

  throw new Error(`timed out waiting for ${text}`);
}

// ------------------------------------------------------------------ git: progress and cancel

/** Runs a shell command as git (through an alias), in the way the extension runs git. */
const shell = (script: string, options: Parameters<typeof git>[2] = {}) =>
  git(process.cwd(), ['-c', `alias.run=!${script}`, 'run'], options);

test('git: stderr is handed on line by line while the command runs, and logged as it goes', async () => {
  const logged: string[] = [];
  configureGit({ logger: l => logged.push(l) });

  const lines: string[] = [];
  const r = await shell(`printf 'Counting: 1\\rCounting: 2\\rCounting: 2, done.\\nFrom origin\\n' >&2`, { onProgress: l => lines.push(l) });

  assert.deepEqual(lines, ['Counting: 1', 'Counting: 2', 'Counting: 2, done.', 'From origin']);
  assert.equal(r.stderr, 'Counting: 1\rCounting: 2\rCounting: 2, done.\nFrom origin\n');

  // the command first, then what it reported (the last state of a line that was rewritten), then how long it took
  assert.match(logged[0], /^\d\d:\d\d:\d\d\.\d{3} \[.*\] git -c "alias\.run=.*" run$/);
  assert.deepEqual(logged.slice(1, 3), ['  Counting: 2, done.', '  From origin']);
  assert.match(logged[3], /^ {2}\(\d+ ms\)$/);
  assert.equal(logged.length, 4);
});

test('git: a failing command that reports progress is logged with its exit code and still rejects with its output', async () => {
  const logged: string[] = [];
  configureGit({ logger: l => logged.push(l) });

  await assert.rejects(
    shell(`echo 'fatal: no route' >&2; exit 3`, { onProgress: () => undefined }),
    (e: unknown) => e instanceof GitError && e.message === 'no route',
  );
  assert.equal(logged[1], '  fatal: no route');
  assert.match(logged[2], /^ {2}\(\d+ ms, exit code 3\)$/);
});

test('git: aborting the signal stops the process at once; the error tells that it was cancelled', async () => {
  const logged: string[] = [];
  configureGit({ logger: l => logged.push(l) });

  const abort = new AbortController();
  const started = Date.now();
  const p = shell('sleep 20', { signal: abort.signal, onProgress: () => undefined });
  setTimeout(() => abort.abort(), 100);

  await assert.rejects(p, isCancelled);
  assert.ok(Date.now() - started < 5000);
  assert.equal(logged[logged.length - 1], '  cancelled');
  assert.equal(isCancelled(new GitError([], 1, '', 'x')), false);
});

// ------------------------------------------------------------------ fetch, pull, push: Cancel and progress

/** Makes talking to origin take a few seconds. */
const slowRemote = (h: Harness) => h.git('config', 'remote.origin.uploadpack', 'sleep 5; git-upload-pack');

test('Fetch is a notification with Cancel; cancelling stops git and is not reported as a failure', () => withHarness(async h => {
  slowRemote(h);
  const incoming = remoteCommit(h);

  const done = h.run('idemGit.fetch', h.root);
  await until(() => stub.state.progress.some(p => p.title === 'Fetching…'), 'the progress of the fetch');
  const progress = stub.state.progress.find(p => p.title === 'Fetching…')!;
  assert.deepEqual([progress.location, progress.cancellable], [stub.ProgressLocation.Notification, true]);

  await sleep(200);
  const started = Date.now();
  progress.cancel();
  await done;

  assert.ok(Date.now() - started < 4000, 'git was stopped, not waited for');
  assert.deepEqual(ui.messages(), []);
  assert.ok(stub.state.statusMessages.includes('Fetching cancelled'));
  assert.notEqual(h.rev('origin/main'), incoming);

  // the console got the command when it started, and that it was cancelled
  const out = stub.state.output.join('\n');
  assert.match(out, /git fetch --progress[^\n]*\n(.*\n)* {2}cancelled/);
}));

test('Fetch reports what git says while it runs', () => withHarness(async h => {
  remoteCommit(h);
  await h.run('idemGit.fetch', h.root);

  const progress = stub.state.progress.find(p => p.title === 'Fetching…')!;
  assert.ok(progress.done);
  assert.ok(progress.reports.some(l => /^From /.test(l)), progress.reports.join(' | '));
  assert.ok(stub.state.statusMessages.includes('Fetch successful'));
}));

test('Local operations keep their progress in the status bar, without Cancel', () => withHarness(async h => {
  ui.answer('feature', []);
  await h.run('idemGit.merge', h.root);
  const progress = stub.state.progress.find(p => /^Merging/.test(p.title))!;
  assert.deepEqual([progress.location, progress.cancellable], [stub.ProgressLocation.Window, false]);
}));

test('Push dialog: Cancel while pushing stops the push and keeps the dialog; afterwards it closes it', () => withHarness(async h => {
  h.write('new.txt', 'x\n');
  h.git('add', '.');
  h.git('commit', '-q', '-m', 'to push');
  await h.refresh();

  // the hook keeps the push busy
  h.write('.git/hooks/pre-push', '#!/bin/sh\nsleep 5\n');
  fs.chmodSync(h.abs('.git/hooks/pre-push'), 0o755);

  await h.run('idemGit.push', h.root);
  const page = h.panel('idemGit.push');
  await page.send({ type: 'ready' });

  const pushing = page.send({ type: 'push', force: false });
  await until(() => stub.state.progress.some(p => p.title === 'Pushing…'), 'the progress of the push');
  await sleep(200);
  await page.webview.received.fireAsync({ type: 'cancel' });
  await pushing;

  assert.equal(page.panel.disposed, false);
  assert.deepEqual(ui.messages(), []);
  assert.ok(stub.state.statusMessages.includes('Pushing cancelled'));
  assert.notEqual(h.git({ cwd: h.origin }, 'rev-parse', 'main'), h.rev());
  assert.deepEqual(page.posted('busy').map(m => m.label), ['Pushing…', undefined]);

  await page.send({ type: 'cancel' });
  assert.equal(page.panel.disposed, true);
}));

// ------------------------------------------------------------------ the real reason of a failure

test('A fetch that fails while a merge is stopped on conflicts reports the failure of the fetch', () => withHarness(async h => {
  await pause(h, 'merge');
  h.git('remote', 'set-url', 'origin', h.base + '/nowhere.git');
  await h.run('idemGit.fetch', h.root);

  const shown = ui.messages();
  assert.equal(shown.length, 1);
  assert.match(shown[0], /^Fetch failed: .*nowhere\.git/s);
  assert.doesNotMatch(shown[0], /conflict/i);

  // the conflicts are still there to be resolved
  assert.deepEqual(buttons(/^Fetch failed/), ['Resolve…', 'Manage Remotes…', 'Show Console']);
}, conflicting));

test('An operation that stops on conflicts is still reported as that', () => withHarness(async h => {
  ui.answer('feature', []);
  await h.run('idemGit.merge', h.root);
  assert.deepEqual(ui.messages(), ['Merge stopped due to conflicts']);
}, conflicting));

// ------------------------------------------------------------------ pull with local changes

const stashes = (h: Harness) => h.git('stash', 'list').split('\n').filter(Boolean);

test('Pull with rebase stashes local changes and brings them back', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  h.write('b.txt', 'b1\nnot committed\n');
  await h.refresh();

  stub.control.setConfig('idemGit.updateMethod', 'rebase');
  await h.run('idemGit.updateProject', h.root);

  assert.equal(h.rev(), incoming);
  assert.equal(h.read('b.txt'), 'b1\nnot committed\n');
  assert.deepEqual(stashes(h), []);
  assert.ok(stub.state.statusMessages.includes('Local changes were stashed for the pull and restored'));
  assert.ok(!ui.messages().some(m => /failed/i.test(m)), ui.messages().join(' | '));
}));

test('Pull with merge stashes local changes only when they are in the way, and brings them back', () => withHarness(async h => {
  // the incoming commit changes the last line of a.txt, the local change its second line
  const incoming = remoteCommit(h, 'main', 'a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\na8 remote\n');
  h.write('a.txt', 'a1 changed\na2 mine\na3\na4\na5\na6\na7\na8\n');
  await h.refresh();

  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await h.run('idemGit.updateProject', h.root);

  assert.equal(h.rev(), incoming);
  assert.equal(h.read('a.txt'), 'a1 changed\na2 mine\na3\na4\na5\na6\na7\na8 remote\n');
  assert.deepEqual(stashes(h), []);
  assert.ok(stub.state.statusMessages.includes('Local changes were stashed for the pull and restored'));
  assert.ok(!ui.messages().some(m => /failed|overwritten/i.test(m)), ui.messages().join(' | '));
}));

test('Pull with merge leaves local changes alone when they are not in the way', () => withHarness(async h => {
  const incoming = remoteCommit(h);
  h.write('b.txt', 'b1\nnot committed\n');
  await h.refresh();

  stub.control.setConfig('idemGit.updateMethod', 'merge');
  await h.run('idemGit.updateProject', h.root);

  assert.equal(h.rev(), incoming);
  assert.equal(h.read('b.txt'), 'b1\nnot committed\n');
  assert.ok(!stub.state.output.some(l => /git stash/.test(l)));
  assert.ok(!stub.state.statusMessages.includes('Local changes were stashed for the pull and restored'));
}));

test('Pull with rebase that stops on conflicts keeps the local changes in the stash until it is over', () => withHarness(async h => {
  remoteCommit(h, 'main', 'b.txt', 'theirs\n');
  h.write('b.txt', 'mine\n');
  h.git('commit', '-q', '-am', 'mine');
  h.write('a.txt', 'a1 changed\n' + A + 'not committed\n');
  await h.refresh();

  stub.control.setConfig('idemGit.updateMethod', 'rebase');
  await h.run('idemGit.updateProject', h.root);

  assert.deepEqual(ui.messages(), ['Rebase stopped due to conflicts. Local changes are stashed and will be restored afterwards.']);
  assert.equal(stashes(h).length, 1);

  // aborting the rebase brings them back
  ui.answer('Abort');
  await h.run('idemGit.abortOperation', h.root);
  await settle();

  assert.equal(h.read('a.txt'), 'a1 changed\n' + A + 'not committed\n');
  assert.deepEqual(stashes(h), []);
}));

// ------------------------------------------------------------------ Log: loading

let req = 0;

async function loadPage(h: Harness, filter: Record<string, unknown> = {}, o: { skip?: number } = {}): Promise<any> {
  const id = ++req;
  await h.log.send({
    type: 'load',
    tab: 'main',
    req: id,
    append: !!o.skip,
    parts: [{ repo: h.root, filter, skip: o.skip ?? 0, count: 100 }],
  });
  return h.log.posted('commits').find(m => m.req === id);
}

const flags = (m: any): Record<string, string> =>
  Object.fromEntries(m.commits.map((c: any) => [c.subject, `${c.inHead ? 'head' : '-'} ${c.rewritable ? 'rewritable' : '-'}`]));

test('Log: every commit tells whether it is in the current branch and can be rewritten, whatever the filter', () => withHarness(async h => {
  // all branches, as the Log shows them
  assert.deepEqual(flags(await loadPage(h, { branches: ['main', 'feature'] })), {
    'change a': 'head rewritable', 'feature work': '- -', 'add c': 'head rewritable', initial: 'head rewritable',
  });

  // a text filter shows commits without their neighbours: the answer is the same
  assert.deepEqual(flags(await loadPage(h, { text: 'add c' })), { 'add c': 'head rewritable' });
  assert.deepEqual(flags(await loadPage(h, { text: 'feature', branches: ['feature'] })), { 'feature work': '- -' });

  // HEAD is not among the loaded commits
  assert.deepEqual(
    flags(await loadPage(h, {}, { skip: 1 })),
    { 'feature work': '- -', 'add c': 'head rewritable', initial: 'head rewritable' },
  );
}));

test('Log: commits before a merge commit of the current branch are in it, but cannot be rewritten', () => withHarness(async h => {
  h.git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
  h.write('late.txt', 'x\n');
  h.git('add', '.');
  h.git('commit', '-q', '-m', 'after the merge');
  await h.refresh();

  assert.deepEqual(flags(await loadPage(h, { text: 'e' })), {
    'after the merge': 'head rewritable', 'merge feature': 'head -', 'change a': 'head -', 'feature work': 'head -',
  });
}));

test('Log: when more commits cannot be loaded the list does not end: the error comes with "more to load"', () => withHarness(async h => {
  const first = await loadPage(h);
  assert.equal(first.error, undefined);

  h.git('update-ref', '-d', 'refs/heads/feature');
  const more = await loadPage(h, { branches: ['feature'] }, { skip: 2 });
  assert.match(more.error, /feature/);
  assert.deepEqual([more.append, more.commits.length, more.hasMore], [true, 0, true]);

  // a list that cannot be loaded at all has nothing more
  const none = await loadPage(h, { branches: ['feature'] });
  assert.match(none.error, /feature/);
  assert.equal(none.hasMore, false);
}));

// ------------------------------------------------------------------ Log: why a menu entry is disabled

const head = (o: Partial<LogRepoInfo['head']> = {}): LogRepoInfo['head'] =>
  ({ branch: 'main', hash: 'c3', operation: 'none', upstream: 'origin/main', ...o } as LogRepoInfo['head']);
const info = (h: Partial<LogRepoInfo['head']> = {}, o: Partial<LogRepoInfo> = {}): LogRepoInfo =>
  ({ root: '/r', name: 'r', head: head(h), refs: [], remotes: ['origin'], favorites: [], hasChanges: true, ...o } as LogRepoInfo);
const commit = (hash: string, ...parents: string[]): Commit => ({
  hash,
  parents,
  author: 'A', email: 'a@x', authorDate: 0,
  committer: 'A', committerEmail: 'a@x', commitDate: 0,
  subject: hash,
});
const local = (name: string, o: Partial<Ref> = {}): Ref => ({ name, fullName: `refs/heads/${name}`, type: 'local', hash: 'b1', ...o });

test('Log menu › a disabled commit entry tells why', () => {
  // outside the current branch
  const other = commitMenuWhy(info(), { commits: [commit('x1', 'c1')], allInHead: false, rewritable: false });
  for (const k of ['reword', 'fixup', 'drop', 'squash', 'interactiveRebase', 'pushUpTo'] as const) {
    assert.equal(other[k], 'The commit is not in the current branch', k);
  }

  assert.deepEqual([other.cherryPick, other.reset, other.newBranch, other.rebaseOnto], [undefined, undefined, undefined, undefined]);

  // in the current branch, behind a merge commit
  const behind = commitMenuWhy(info(), { commits: [commit('c1', 'c0')], allInHead: true, rewritable: false });
  assert.match(behind.drop!, /^There are merge commits between the selected commit and HEAD/);
  assert.equal(behind.pushUpTo, undefined);

  // a merge commit
  const merge = commitMenuWhy(info(), { commits: [commit('m', 'a', 'b')], allInHead: true, rewritable: false });
  // git would need to be told the parent to take a merge commit against
  assert.equal(merge.cherryPick, 'A merge commit cannot be cherry-picked here');
  assert.deepEqual([merge.drop, merge.revert], ['The selected commit has 2 parents', 'A merge commit cannot be reverted here']);

  // during an operation
  const rebasing = commitMenuWhy(info({ operation: 'merge' }), { commits: [commit('c3', 'c2')], allInHead: true, rewritable: true });
  assert.deepEqual([rebasing.reword, rebasing.drop, rebasing.cherryPick],
    ['Cannot reword during merge', 'Cannot drop during merge', 'Cannot cherry-pick during merge']);
  assert.equal(
    commitMenuWhy(info({ operation: 'merge' }), { commits: [commit('x1', 'c1')], allInHead: false, rewritable: false }).rebaseOnto,
    'Cannot rebase during merge',
  );

  // the HEAD commit has nothing to be compared with HEAD
  assert.equal(
    commitMenuWhy(info(), { commits: [{ ...commit('c2', 'c1'), hash: info().head.hash! }], allInHead: true, rewritable: true })
      .compareWithHead,
    'It is the commit that is checked out',
  );

  // merging a commit the current branch has, or rebasing onto it, does nothing
  const sel0 = { commits: [commit('c2', 'c1')], allInHead: true, rewritable: true };
  assert.deepEqual([commitMenuWhy(info(), sel0).mergeCommit, commitMenuWhy(info(), sel0).rebaseOnto],
    ['The commit is already in the current branch', 'The commit is already in the current branch']);

  // several commits, no local changes, no remote, detached HEAD
  const two = commitMenuWhy(info(), { commits: [commit('c3', 'c2'), commit('c2', 'c1')], allInHead: true, rewritable: true });
  assert.deepEqual([two.reset, two.reword, two.drop], ['Select a single commit', 'Select a single commit', undefined]);

  const sel = { commits: [commit('c2', 'c1')], allInHead: true, rewritable: true };
  assert.equal(commitMenuWhy(info({}, { hasChanges: false }), sel).fixup, 'There are no local changes to fold into the commit');
  assert.equal(commitMenuWhy(info({}, { remotes: [] }), sel).pushUpTo, 'No remotes are defined');
  assert.equal(
    commitMenuWhy(info({ branch: undefined }), { ...sel, allInHead: false }).rebaseOnto,
    'Rebase is not possible in the detached HEAD state',
  );
});

test('Log menu › an entry is enabled exactly when there is no reason against it', () => {
  const selections = [
    { commits: [commit('c3', 'c2')], allInHead: true, rewritable: true },
    { commits: [commit('x1', 'c1')], allInHead: false, rewritable: false },
    { commits: [commit('m', 'a', 'b'), commit('c2', 'c1')], allInHead: true, rewritable: false },
  ];

  for (const i of [info(), info({ operation: 'rebase' }), info({ branch: undefined }, { remotes: [], hasChanges: false })]) {
    for (const sel of selections) {
      const why = commitMenuWhy(i, sel) as Record<string, string | undefined>;
      const can = commitMenuState(i, sel) as Record<string, boolean>;
      assert.deepEqual(Object.keys(can), Object.keys(why));
      for (const k of Object.keys(why)) {
        assert.equal(can[k], why[k] === undefined, k);
      }
    }

    for (const ref of [local('main'), local('feature'), local('feature', { upstream: 'origin/feature', upstreamGone: true })]) {
      const why = refMenuWhy(i, ref) as Record<string, string | undefined>;
      const can = refMenuState(i, ref) as Record<string, boolean>;
      for (const k of Object.keys(why)) {
        assert.equal(can[k], why[k] === undefined, k);
      }
    }
  }
});

test('Log menu › a disabled branch entry tells why', () => {
  const current = refMenuWhy(info(), local('main', { upstream: 'origin/main' }));
  assert.deepEqual(
    [current.checkout, current.merge, current.rebaseOnto, current.update],
    ['It is the current branch', 'It is the current branch', 'It is the current branch', undefined],
  );

  assert.equal(refMenuWhy(info(), local('feature')).update, 'The branch has no upstream branch');
  assert.equal(
    refMenuWhy(info(), local('feature', { upstream: 'origin/feature', upstreamGone: true })).update,
    'The upstream branch origin/feature no longer exists',
  );
  assert.equal(refMenuWhy(info(), local('feature')).unsetUpstream, 'The branch has no upstream branch');

  const merging = refMenuWhy(info({ operation: 'merge' }), local('feature', { upstream: 'origin/feature' }));
  assert.deepEqual(
    [merging.merge, merging.rebaseOnto, merging.pull, merging.update],
    ['Cannot merge during merge', 'Cannot rebase during merge', 'Cannot pull during merge', undefined],
  );

  const remote: Ref = { name: 'origin/main', fullName: 'refs/remotes/origin/main', type: 'remote', remote: 'origin', hash: 'b1' };
  assert.equal(refMenuWhy(info(), remote).setAsUpstream, 'It is the upstream of main already');
  assert.equal(refMenuWhy(info({ branch: undefined }), remote).pull, 'Pull is not possible in the detached HEAD state');
});

// ------------------------------------------------------------------ failures in plain words

test('Known failures are explained in a sentence, with the thing to do as a button', () => {
  const x = (out: string) => explainFailure(out);

  assert.match(
    x("fatal: Unable to create '/r/.git/index.lock': File exists.\n\nAnother git process seems to be running")!.text,
    /^Another Git process seems to be running in this repository \(index\.lock exists\)/,
  );
  assert.deepEqual(
    x("remote: Invalid username or password.\nfatal: Authentication failed for 'https://example.com/r.git/'")!.action,
    { label: 'Manage Remotes…', command: 'idemGit.manageRemotes' },
  );
  assert.match(
    x('git@example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.')!.text,
    /SSH/,
  );
  assert.equal(
    x("fatal: unable to access 'https://nowhere.example/r.git/': Could not resolve host: nowhere.example")!.text,
    'Cannot reach nowhere.example. Check the network connection and the URL of the remote.',
  );
  assert.deepEqual(
    x(' ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs')!.action,
    { label: 'Pull…', command: 'idemGit.updateProject' },
  );
  assert.match(
    x('error: gpg failed to sign the data\nerror: unable to sign the tag')!.text,
    /^Signing failed\. A passphrase cannot be asked for here/,
  );

  const dirty = x('error: Your local changes to the following files would be overwritten by merge:\n\ta.txt\n\tsrc/b.ts\nPlease commit your changes or stash them before you merge.\nAborting')!;
  assert.equal(dirty.text, 'Local changes to a.txt, src/b.ts are in the way. Commit, stash or discard them first.');
  assert.equal(dirty.action!.label, 'Stash Changes…');

  assert.match(
    x('error: The following untracked working tree files would be overwritten by merge:\n\tnew.txt\nPlease move or remove them')!.text,
    /^Untracked file new\.txt would be overwritten/,
  );

  // a failed `stash pop` prints the status below the message: its files are not those in the way
  assert.equal(x('error: Your local changes to the following files would be overwritten by merge:\n\tREADME.md\nPlease commit your changes or stash them before you merge.\nAborting\nOn branch main\nChanges not staged for commit:\n\tmodified:   README.md\n\tmodified:   index.html\n')!.text,
    'Local changes to README.md are in the way. Commit, stash or discard them first.');
  assert.equal(
    x("error: Entry 'README.md' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision 'abc'.")!.text,
    'Local changes to README.md are in the way. Commit, stash or discard them first.',
  );
  assert.match(
    x('error: You must edit all merge conflicts and then mark them as resolved using git add')!.text,
    /^There are uncommitted changes, and the rebase cannot continue over them/,
  );

  for (const out of [
    "fatal: bad revision 'HEAD'",
    "fatal: Failed to resolve 'HEAD' as a valid ref.",
    'error: src refspec dev does not match any',
  ]) {
    assert.equal(x(out)!.text, 'The repository has no commits yet. Commit something first.');
  }

  assert.equal(x('fatal: something nobody has seen before'), undefined);

  // git's own words are cut to what a notification can show
  assert.equal(brief('one\ntwo\n\nthree\nfour\n'), 'one\ntwo\nthree …');
});

test('A failure without a remote to reach offers Manage Remotes…, which opens it for that repository', () => withHarness(async h => {
  h.git('remote', 'set-url', 'origin', h.base + '/nowhere.git');
  ui.answer('Manage Remotes…');
  await h.run('idemGit.fetch', h.root);
  await settle();

  assert.match(ui.messages()[0], /^Fetch failed: The remote repository .*nowhere\.git was not found\. Check the URL of the remote and your access to it\.$/);
  assert.equal(h.panel('idemGit.remotes').panel.title, 'Git Remotes');
}));

test('Apply Patch… with conflicts leaves them to the Conflicts dialog', () => withHarness(async h => {
  // made against "a1 changed": the first line is "feature a" on this branch by now
  const patch = h.git('diff', 'HEAD~1', 'HEAD', '--', 'a.txt') + '\n';
  h.git('checkout', '-q', 'feature');
  await h.refresh();

  const file = h.base + '/change.patch';
  fs.writeFileSync(file, patch);
  ui.answer(file);
  await h.run('idemGit.applyPatch', h.root);

  assert.equal(h.status(), 'UU a.txt');
  assert.equal(h.panel('idemGit.conflicts').panel.title, 'Conflicts');
  assert.deepEqual(ui.messages(), []);
  assert.ok(stub.state.statusMessages.includes('Apply Patch: there are conflicts to resolve'));
}, conflicting));

test('A text filter that is no regular expression is told as that in the Log', () => {
  const e = new GitError(['log'], 128, '', "fatal: command line, '(abc': Unmatched ( or \\(\n");
  assert.equal(logFailure(e), "'(abc' is not a valid regular expression: Unmatched ( or \\(. Correct it, or switch Regex off to search for the text as it is.");
  assert.equal(logFailure(new Error('bad revision')), 'bad revision');
});
