// The Git Log view: what the page sends when the user clicks in the commit list, the filters, the tabs and
// the details pane, and what the extension does in return. Branch and tag actions: logBranches.test.ts.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { withHarness, settle, ui, stub, Harness, Fixture, packageJson } from './harness';
import { fileRef, loadLog, loadPage, logCommit as commit } from './harness';
import { mergeLogs } from '../src/util';
import { DATE_PRESETS, monthWeeks, rangeLabel, rangeOfDays } from '../webview/log/dateFilter';
import { commitNear, layoutSections, listIndexOf, listLength, rowAt, sectionOf, sectionText, sortBySide } from '../webview/log/sections';

const subjectsOf = (m: any): string[] => m.commits.map((c: any) => c.subject);

/** A commit context-menu item (or toolbar button) of the log. */
async function act(h: Harness, id: string, subjects: string[], extra: Record<string, unknown> = {}): Promise<any[]> {
  const commits = [];
  for (const s of subjects) {
    commits.push(await commit(h, s));
  }

  await h.log.send({ type: 'action', id, repo: h.root, commits, ...extra });
  return commits;
}

/** A context-menu item of the changed files in the details pane. */
async function fileAct(h: Harness, id: string, subject: string, ...changes: Record<string, unknown>[]): Promise<any> {
  const c = await commit(h, subject);
  await h.log.send({ type: 'action', id, repo: h.root, commits: [c], changes });
  return c;
}

const pick = (h: Harness, key: string, extra: Record<string, unknown> = {}) =>
  h.log.send({ type: 'pick', key, tab: 'main', repo: h.root, ...extra });
const short = (hash: string) => hash.slice(0, 8);
const query = (u: stub.Uri) => JSON.parse(u.query) as { repo: string; rev: string; path: string };
const messageBody = (h: Harness, r = 'HEAD') => h.git('log', '-1', '--format=%B', r).trim();

const A1 = 'a1\na2\na3\na4\na5\na6\na7\na8\n';
const A2 = 'a1 changed\na2\na3\na4\na5\na6\na7\na8\n';

/** Three more commits on main that are not pushed: "local 1" (l1.txt), "local 2" (l2.txt), "local 3" (l3.txt). */
const locals: Fixture = {
  setup: ({ git, write }) => {
    for (const n of [1, 2, 3]) {
      write(`l${n}.txt`, `l${n}\n`);
      git('add', '.');
      git('commit', '-q', '-m', `local ${n}`);
    }
  },
};

// =================================================================== page start, loading, filters

test('Opening the log sends repositories, refs and settings to the page', () => withHarness(async h => {
  const init = h.log.last('init');
  assert.equal(init.active, h.root);
  assert.deepEqual(init.tabs, []);
  assert.deepEqual(init.config, { pageSize: 2000, pullAsks: true });

  const [repo] = init.repos;
  assert.equal(repo.root, h.root);
  assert.equal(repo.head.branch, 'main');
  assert.equal(repo.head.hash, h.rev());
  assert.deepEqual(repo.refs.map((r: any) => r.name).sort(), ['feature', 'main', 'origin/feature', 'origin/main', 'v1']);
  assert.deepEqual(repo.remotes, ['origin']);
  assert.equal(repo.userName, 'Tester');
  assert.deepEqual(repo.favorites, ['main', 'master', 'origin/main', 'origin/master']);

  // a stored Pull method reaches the page: its Pull entries lose the ellipsis
  stub.control.setConfig('idemGit.updateMethod', 'rebase');
  assert.deepEqual(h.log.last('config').config, { pageSize: 2000, pullAsks: false });
}));

test('The log lists the commits of all branches, newest first, and loads further pages on scroll', () => withHarness(async h => {
  const all = await loadPage(h);
  assert.deepEqual(subjectsOf(all), ['change a', 'feature work', 'add c', 'initial']);
  assert.equal(all.hasMore, false);
  assert.equal(all.tab, 'main');

  const head = all.commits[0];
  assert.equal(head.hash, h.rev());
  assert.deepEqual(head.parents, [h.rev('HEAD~1')]);
  assert.equal(head.author, 'Tester');

  const first = await loadPage(h, {}, { count: 3 });
  assert.deepEqual(subjectsOf(first), ['change a', 'feature work', 'add c']);
  assert.equal(first.hasMore, true);

  const next = await loadPage(h, {}, { skip: 3, count: 3 });
  assert.deepEqual(subjectsOf(next), ['initial']);
  assert.equal(next.append, true);
  assert.equal(next.hasMore, false);
}));

test('Navigating to a commit below the loaded pages loads all the commits up to it in one request', () => withHarness(async h => {
  const load = (reveal: unknown, filter = {}, skip = 0) =>
    loadLog(h, { append: skip > 0, reveal, parts: [{ repo: h.root, filter, skip, count: 1 }] });

  // a page of one commit, extended by the rows down to "add c"
  const down = await load({ repo: h.root, hash: h.rev('HEAD~1') });
  assert.deepEqual(subjectsOf(down), ['change a', 'feature work', 'add c', 'initial']);
  assert.equal(down.revealMissing, false);

  // the commits the page has already are not loaded again
  assert.deepEqual(subjectsOf(await load({ repo: h.root, hash: h.rev('HEAD~2') }, {}, 2)), ['add c', 'initial']);

  // the page that was asked for follows the commit
  assert.deepEqual(subjectsOf(await load({ repo: h.root, hash: h.rev() })), ['change a', 'feature work']);

  // the log of the filter lacks the commit: an ordinary page, and the page stops looking for it
  const missing = await load({ repo: h.root, hash: h.rev('feature') }, { branches: ['main'] });
  assert.deepEqual(subjectsOf(missing), ['change a']);
  assert.equal(missing.revealMissing, true);
}));

test('Navigating to a commit loads the other repositories down to the time of the commit', () => withHarness(async h => {
  const m = await loadLog(h, { reveal: { repo: h.root, hash: h.rev('HEAD~2') }, parts: [
    { repo: h.root, filter: {}, skip: 0, count: 1 },
    { repo: libOf(h), filter: {}, skip: 0, count: 1 },
  ] });

  assert.ok(subjectsOf(m).includes('initial'), subjectsOf(m).join());
}, twoRepos));

test('Branch filter shows the commits of the chosen branches or of a range', () => withHarness(async h => {
  assert.deepEqual(subjectsOf(await loadPage(h, { branches: ['feature'] })), ['feature work', 'add c', 'initial']);
  assert.deepEqual(subjectsOf(await loadPage(h, { branches: ['origin/main'] })), ['change a', 'add c', 'initial']);
  assert.deepEqual(subjectsOf(await loadPage(h, { branches: ['v1'] })), ['add c', 'initial']);
  assert.deepEqual(subjectsOf(await loadPage(h, { range: 'main..feature' })), ['feature work']);
}));

test('User filter shows the commits of the chosen authors', () => withHarness(async h => {
  assert.deepEqual(subjectsOf(await loadPage(h, { users: ['Olga'] })), ['by olga']);
  assert.deepEqual(subjectsOf(await loadPage(h, { users: ['Tester'] })), ['change a', 'feature work', 'add c', 'initial']);
  assert.equal((await loadPage(h, { users: ['Olga', 'Tester'] })).commits.length, 5);
}, { setup: ({ git, write }) => {
  write('o.txt', 'o\n');
  git('add', '.');
  git('commit', '-q', '-m', 'by olga', '--author=Olga <olga@example.com>');
} }));

test('Text filter matches commit messages (plain, regex, match case) and a hash', () => withHarness(async h => {
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'CHANGE' })), ['change a']);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'CHANGE', matchCase: true })), []);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'a.d c' })), []);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'a.d c|^init', regex: true })), ['add c', 'initial']);
  // a hash typed into the text field finds the commit although its message does not contain it
  assert.deepEqual(subjectsOf(await loadPage(h, { text: h.rev('feature').slice(0, 10) })), ['feature work']);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'abcdef1234' })), []);
}));

test('Text filter with "changed lines" also finds the commits that added or removed the text', () => withHarness(async h => {
  // "feature" is in the message of one commit and in the file name of its change, not in a changed line
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'gadget', inChanges: true })), ['remove gadget', 'add gadget']);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'gadget' })), ['remove gadget', 'add gadget']);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'Sprocket', inChanges: true })), ['remove gadget', 'add gadget']);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'Sprocket' })), []);

  // the message of the one commit and the lines of others, in the order of the log
  assert.deepEqual(
    subjectsOf(await loadPage(h, { text: 'sprocket|^init', regex: true, inChanges: true })),
    ['remove gadget', 'add gadget', 'initial'],
  );
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'SPROCKET', matchCase: true, inChanges: true })), []);

  // a plain text is not read as a regular expression
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'f(x.y)', inChanges: true })), ['add gadget']);
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'f(x+y)', inChanges: true })), []);
  const bad = await loadPage(h, { text: 'f(x', regex: true, inChanges: true });
  assert.match(bad.error, /^'f\(x' is not a valid regular expression: /);

  // with the other filters, and in pages
  assert.deepEqual(subjectsOf(await loadPage(h, { text: 'sprocket', inChanges: true, paths: ['a.txt'] })), []);
  const first = await loadPage(h, { text: 'sprocket', inChanges: true }, { count: 1 });
  assert.deepEqual([subjectsOf(first), first.hasMore], [['remove gadget'], true]);
  const next = await loadPage(h, { text: 'sprocket', inChanges: true }, { skip: 1, count: 1 });
  assert.deepEqual(subjectsOf(next), ['add gadget']);
  assert.equal(next.hasMore, false);

  // going to a commit: the page is told whether the search has it, and searches on to it by itself
  const go = (subject: string, text: string) => loadLog(h, {
    append: false,
    reveal: { repo: h.root, hash: h.git('log', '--all', '--format=%H', `--grep=${subject}`).trim() },
    parts: [{ repo: h.root, filter: { text, inChanges: true }, skip: 0, count: 1 }],
  });
  const there = await go('add gadget', 'sprocket');
  assert.deepEqual([subjectsOf(there), there.hasMore, there.revealMissing], [['remove gadget'], true, false]);
  assert.equal((await go('add gadget', 'f(x.y)')).revealMissing, false);
  assert.equal((await go('remove gadget', 'f(x.y)')).revealMissing, true);
  assert.equal((await go('initial', 'sprocket')).revealMissing, true);
  assert.equal((await go('initial', 'sprocket|^init')).revealMissing, true); // no regex: the text as it is
  assert.equal((await go('initial', 'init')).revealMissing, false);

  // the search is made anew for a log that has got another commit
  h.write('g.txt', 'f(x.y)\nsprocket two\n');
  h.git('commit', '-q', '-am', 'more gadgets');
  assert.deepEqual(
    subjectsOf(await loadPage(h, { text: 'sprocket', inChanges: true })),
    ['more gadgets', 'remove gadget', 'add gadget'],
  );
}, { setup: ({ git, write }) => {
  write('g.txt', 'a sprocket\nf(x.y)\n');
  git('add', '.');
  git('commit', '-q', '-m', 'add gadget');
  write('g.txt', 'f(x.y)\n');
  git('commit', '-q', '-am', 'remove gadget');
} }));

test('A tab that loads again stops what it was loading before', () => withHarness(async h => {
  const part = (text: string) => ({ repo: h.root, filter: { text, inChanges: true }, skip: 0, count: 10 });
  h.log.clear();

  const first = h.log.send({ type: 'load', tab: 'main', req: 9001, append: false, parts: [part('init')] });
  const second = h.log.send({ type: 'load', tab: 'main', req: 9002, append: false, parts: [part('change')] });
  await Promise.all([first, second]);

  const answers = h.log.posted('commits');
  assert.deepEqual(answers.map((m: any) => [m.req, m.error, subjectsOf(m)]), [[9002, undefined, ['change a']]]);
}));

test('Date filter limits the commits to a period', () => withHarness(async h => {
  const t = 1700000000; // the fixture commits hourly from t + 1h
  assert.deepEqual(subjectsOf(await loadPage(h, { before: t + 7200 })), ['add c', 'initial']);
  assert.deepEqual(subjectsOf(await loadPage(h, { after: t + 9000 })), ['change a', 'feature work']);
  assert.deepEqual(subjectsOf(await loadPage(h, { after: t + 7000, before: t + 11000 })), ['feature work', 'add c']);
}));

test('Date filter › the presets give the period relative to now', () => {
  const at = (y: number, m: number, d: number, hh = 0, mm = 0, ss = 0) => Math.floor(new Date(y, m - 1, d, hh, mm, ss).getTime() / 1000);
  const now = new Date(2024, 2, 15, 10, 30); // March 15th 2024, 10:30
  const range = (label: string) => DATE_PRESETS.find(p => p.label === label)!.range(now);

  assert.deepEqual(
    DATE_PRESETS.map(p => p.label),
    ['Today', 'Yesterday', 'Last 24 hours', 'Last 7 days', 'Last 30 days', 'This month', 'Last month', 'This year'],
  );
  assert.deepEqual(range('Today'), { after: at(2024, 3, 15) });
  assert.deepEqual(range('Yesterday'), { after: at(2024, 3, 14), before: at(2024, 3, 14, 23, 59, 59) });
  assert.deepEqual(range('Last 24 hours'), { after: at(2024, 3, 15, 10, 30) - 86400 });
  assert.deepEqual(range('Last 7 days'), { after: at(2024, 3, 15, 10, 30) - 7 * 86400 });
  assert.deepEqual(range('Last 30 days'), { after: at(2024, 3, 15, 10, 30) - 30 * 86400 });
  assert.deepEqual(range('This month'), { after: at(2024, 3, 1) });
  assert.deepEqual(range('Last month'), { after: at(2024, 2, 1), before: at(2024, 2, 29, 23, 59, 59) });
  assert.deepEqual(range('This year'), { after: at(2024, 1, 1) });

  // the month before January is December of the year before
  assert.deepEqual(
    DATE_PRESETS.find(p => p.label === 'Last month')!.range(new Date(2024, 0, 31, 12)),
    { after: at(2023, 12, 1), before: at(2023, 12, 31, 23, 59, 59) },
  );
});

test('Date filter › a range of days runs from the start of the first to the end of the last day', () => {
  const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
  assert.deepEqual(rangeOfDays('2024-01-02', '2024-01-31'), { after: at('2024-01-02T00:00:00'), before: at('2024-01-31T23:59:59') });
  assert.deepEqual(rangeOfDays('2024-01-02', '2024-01-02'), { after: at('2024-01-02T00:00:00'), before: at('2024-01-02T23:59:59') });

  // days in the wrong order are swapped
  assert.deepEqual(rangeOfDays('2024-01-31', '2024-01-02'), rangeOfDays('2024-01-02', '2024-01-31'));

  // an empty field leaves that end open; no days, no filter
  assert.deepEqual(rangeOfDays('', '2024-02-01'), { after: undefined, before: at('2024-02-01T23:59:59') });
  assert.deepEqual(rangeOfDays('2024-02-01', ''), { after: at('2024-02-01T00:00:00'), before: undefined });
  assert.deepEqual(rangeOfDays('', ''), { after: undefined, before: undefined });
  assert.deepEqual(rangeOfDays('yesterday-ish', '2024-02-31'), { after: undefined, before: undefined });

  // the formatter of the locale puts thin spaces around the dash
  const label = (from: string, to: string) => rangeLabel(rangeOfDays(from, to), 'en-US')?.replace(/\s/g, ' ');
  assert.equal(label('2024-01-02', '2024-01-31'), 'Jan 2 – 31, 2024');
  assert.equal(label('2023-12-30', '2024-01-02'), 'Dec 30, 2023 – Jan 2, 2024');
  assert.equal(label('2024-01-02', '2024-01-02'), 'Jan 2, 2024');
  assert.equal(label('2024-01-02', ''), 'Since Jan 2, 2024');
  assert.equal(label('', '2024-01-31'), 'Until Jan 31, 2024');
  assert.equal(label('', ''), undefined);
});

test('Date filter › the calendar of a month has six weeks that start with the first day of the week', () => {
  const days = (year: number, month: number, firstDay: number) => monthWeeks(year, month - 1, firstDay)
    .map(d => `${d.getMonth() + 1}/${d.getDate()}`);

  // February 2024 starts on a Thursday and has 29 days
  const monday = days(2024, 2, 1);
  assert.equal(monday.length, 42);
  assert.deepEqual(monday.slice(0, 4), ['1/29', '1/30', '1/31', '2/1']);
  assert.deepEqual(monday.slice(31), ['2/29', '3/1', '3/2', '3/3', '3/4', '3/5', '3/6', '3/7', '3/8', '3/9', '3/10']);

  const sunday = days(2024, 2, 0);
  assert.deepEqual(sunday.slice(0, 5), ['1/28', '1/29', '1/30', '1/31', '2/1']);

  // a month that starts with the first day of the week has no days of the month before
  assert.equal(days(2024, 9, 0)[0], '9/1');
  assert.equal(days(2024, 9, 1)[0], '8/26');

  // the weeks of January begin in the year before
  assert.equal(monthWeeks(2025, 0, 1)[0].getFullYear(), 2024);
});

test('Path filter shows the commits that touch the chosen files or folders', () => withHarness(async h => {
  assert.deepEqual(subjectsOf(await loadPage(h, { paths: ['src'] })), ['add c']);
  assert.deepEqual(subjectsOf(await loadPage(h, { paths: ['a.txt'] })), ['change a', 'initial']);
  assert.deepEqual(subjectsOf(await loadPage(h, { paths: ['a.txt', 'f.txt'] })), ['change a', 'feature work', 'initial']);
}));

test('Filters combine', () => withHarness(async h => {
  assert.deepEqual(subjectsOf(await loadPage(h, { branches: ['feature'], text: 'c', paths: ['src'], users: ['Tester'] })), ['add c']);
  assert.deepEqual(subjectsOf(await loadPage(h, { branches: ['feature'], text: 'change' })), []);
}));

test('A filter Git cannot evaluate reports the error to the page instead of failing', () => withHarness(async h => {
  const m = await loadPage(h, { branches: ['no-such-branch'] });
  assert.deepEqual(m.commits, []);
  assert.equal(m.hasMore, false);
  assert.match(m.error, /no-such-branch/);
  assert.deepEqual(ui.messages(), []);
}));

test('User filter › Select… offers the authors of the repository', () => withHarness(async h => {
  ui.answer(['Olga']);
  await pick(h, 'users', { current: ['Tester'] });
  assert.deepEqual(ui.last('quickPick')!.items.sort(), ['Olga', 'Tester', 'me']);
  assert.deepEqual(h.log.last('filterValue'), { type: 'filterValue', tab: 'main', key: 'users', value: ['Olga'] });

  // a name is typed and Enter pressed without ticking: the highlighted user is taken, the filter is not cleared
  ui.answer((qp: any) => {
    qp.value = 'Olg';
    qp.activeItems = qp.items.filter((i: any) => i.label === 'Olga');
    qp.selectedItems = [];
    qp.accept.fire();
  });
  await pick(h, 'users', { current: [] });
  assert.deepEqual(h.log.last('filterValue').value, ['Olga']);

  // a list with ticks highlights no item in VS Code: the first one that has the text is taken
  ui.answer((qp: any) => {
    qp.value = 'olg';
    qp.accept.fire();
  });
  await pick(h, 'users', { current: [] });
  assert.deepEqual(h.log.last('filterValue').value, ['Olga']);

  h.log.clear();
  await pick(h, 'users'); // Esc
  assert.equal(h.log.last('filterValue'), undefined);
}, { setup: ({ git, write }) => {
  write('o.txt', 'o\n');
  git('add', '.');
  git('commit', '-q', '-m', 'by olga', '--author=Olga <olga@example.com>');
} }));

test('User filter offers the authors of the newest commits of the current branch, the most recent first', () => withHarness(async h => {
  const recent = () => (h.log.last('repos') ?? h.log.last('init')).repos[0].recentUsers.map((u: any) => u.name);

  // twelve authors on main and one on another branch: the page gets one more than the five it shows besides "me"
  await h.refresh();
  assert.deepEqual(recent(), ['Tester', ...[12, 11, 10, 9, 8].map(i => `Author ${i}`)]);

  // the list follows the current branch
  h.git('checkout', '-q', 'side');
  await h.refresh();
  assert.deepEqual(recent().slice(0, 3), ['Elsewhere', 'Tester', 'Author 12']);
}, { setup: ({ git, write }) => {
  const commit = (file: string, author: string, day: number) => {
    write(file, `${author}\n`);
    git('add', '.');
    git(
      '-c', `user.name=${author}`, 'commit', '-q', '-m', `by ${author}`,
      '--author', `${author} <a@example.com>`, '--date', `2030-01-${String(day).padStart(2, '0')}T12:00:00`,
    );
  };

  for (let i = 1; i <= 12; i++) {
    commit(`o${i}.txt`, `Author ${i}`, i);
  }
  commit('t.txt', 'Tester', 20);

  git('checkout', '-q', '-b', 'side');
  commit('e.txt', 'Elsewhere', 25);
  git('checkout', '-q', 'main');
} }));

test('Path filter › Select in Tree… opens an editor tab with the tracked files and takes the ticked paths', () => withHarness(async h => {
  const current = [{ repo: h.root, paths: ['src'] }];
  await pick(h, 'paths', { current });
  const page = h.panel('idemGit.paths');
  assert.equal(page.panel.title, 'Select Paths to Filter by');

  await page.send({ type: 'ready' });
  const m = page.last('state');
  assert.deepEqual(m.repos.map((r: any) => [r.root, r.name]), [[h.root, path.basename(h.root)]]);
  const files: string[] = m.repos[0].files;
  assert.deepEqual([...files].sort(), h.git('ls-files').split('\n').filter(Boolean).sort());
  assert.ok(files.some(f => f.includes('/')), 'files in subdirectories are listed with their path');
  assert.deepEqual(m.selected, current, 'the current filter is ticked');
  assert.equal(ui.last('openDialog'), undefined);
  assert.equal(h.log.last('filterValue'), undefined);

  const paths = [{ repo: h.root, paths: ['src/c.ts', 'a.txt'] }];
  await page.send({ type: 'select', paths });
  assert.ok(page.panel.disposed, 'selecting closes the tab');
  assert.deepEqual(h.log.last('filterValue'), { type: 'filterValue', tab: 'main', key: 'paths', value: paths });
  assert.deepEqual(subjectsOf(await loadPage(h, { paths: ['.'], branches: ['main'] })), ['change a', 'add c', 'initial']);

  // Cancel leaves the filter alone; opening the picker again replaces a tab that is still open
  h.log.clear();
  await pick(h, 'paths');
  const first = h.panel('idemGit.paths');
  await pick(h, 'paths');
  assert.ok(first.panel.disposed);
  const second = h.panel('idemGit.paths');
  await second.send({ type: 'cancel' });
  assert.ok(second.panel.disposed);
  assert.equal(h.log.last('filterValue'), undefined);
}));

test('Branch filter › Select… offers the branches and tags of the repository', () => withHarness(async h => {
  ui.answer(['feature']);
  await pick(h, 'branches', { current: ['main', 'main..feature'] });
  const shown = ui.last('quickPick')!;
  assert.equal(shown.title, 'Select Branch');
  for (const name of ['HEAD', 'main', 'feature', 'v1', 'main..feature']) {
    assert.ok(shown.items.includes(name), `${name} in ${shown.items.join(', ')}`);
  }
  assert.deepEqual(h.log.last('filterValue'), { type: 'filterValue', tab: 'main', key: 'branches', value: ['feature'] });

  // what the filter has is ticked, also a range, which no branch of the list is: it comes first
  let ticked: string[] = [];
  ui.answer((qp: any) => {
    ticked = qp.selectedItems.map((i: any) => i.label);
    qp.accept.fire();
  });
  await pick(h, 'branches', { current: ['main', 'main..feature'] });
  assert.deepEqual(ticked, ['main..feature', 'main']);
  assert.deepEqual(h.log.last('filterValue').value, ['main..feature', 'main']);

  // a name is typed and Enter pressed without ticking: the highlighted branch is taken
  ui.answer((qp: any) => {
    qp.value = 'feat';
    qp.activeItems = qp.items.filter((i: any) => i.label === 'feature');
    qp.selectedItems = [];
    qp.accept.fire();
  });
  await pick(h, 'branches', { current: [] });
  assert.deepEqual(h.log.last('filterValue').value, ['feature']);

  // a list with ticks highlights no item in VS Code: the first one that has the text is taken
  ui.answer((qp: any) => {
    qp.value = 'FEAT';
    qp.accept.fire();
  });
  await pick(h, 'branches', { current: [] });
  assert.deepEqual(h.log.last('filterValue').value, ['feature']);

  // what is typed and matches nothing is taken as it is, besides what is ticked: ranges and hashes
  ui.answer((qp: any) => {
    qp.value = 'main..feature, v1~1';
    qp.activeItems = [];
    qp.accept.fire();
  });
  await pick(h, 'branches', { current: ['main'] });
  assert.deepEqual(h.log.last('filterValue').value, ['main', 'main..feature', 'v1~1']);

  h.log.clear();
  await pick(h, 'branches'); // Esc
  assert.equal(h.log.last('filterValue'), undefined);
}));

test('Go to Hash/Branch/Tag selects the commit in the log', () => withHarness(async h => {
  ui.answer('v1');
  await pick(h, 'goto');
  assert.deepEqual(
    h.log.last('reveal'),
    { type: 'reveal', tab: 'main', repo: h.root, hash: h.rev('v1'), label: "Commit or reference 'v1'" },
  );

  ui.answer(h.rev('feature').slice(0, 9));
  await pick(h, 'goto');
  assert.equal(h.log.last('reveal').hash, h.rev('feature'));

  h.log.clear();
  ui.answer('nowhere');
  await pick(h, 'goto');
  assert.equal(h.log.last('reveal'), undefined);
  assert.deepEqual(ui.messages(), ["Commit or reference 'nowhere' not found"]);
}));

test('Go To a commit that the filters hide: the filters stay, the message offers to reset them or to open a tab', () => withHarness(async h => {
  const hash = h.rev('v1');
  const failed = { type: 'revealFailed', tab: 'main', repo: h.root, hash, label: "Commit or reference 'v1'", filtered: true };
  await h.log.send(failed);
  assert.deepEqual(
    [ui.last('message')!.title, ui.last('message')!.items],
    ["Commit or reference 'v1' doesn't match the filters", ['View and Reset Filters', 'View in New Tab']],
  );
  assert.equal(h.log.last('reveal'), undefined);

  ui.answer('View and Reset Filters');
  await h.log.send(failed);
  assert.deepEqual(h.log.last('reveal'), { type: 'reveal', tab: 'main', repo: h.root, hash, label: failed.label, resetFilters: true });

  h.log.clear();
  ui.answer('View in New Tab');
  await h.log.send(failed);
  const { tab } = h.log.last('openTab');
  assert.deepEqual([tab.title, tab.kind, tab.repo, tab.filter, tab.closable], ['Log (2)', 'log', '', {}, true]);
  assert.deepEqual(h.log.last('reveal'), { type: 'reveal', repo: h.root, hash, label: failed.label, tab: tab.id });
}));

test('Navigating to a commit the log lacks says so', () => withHarness(async h => {
  await h.log.send({ type: 'revealFailed', tab: 'main', repo: h.root, hash: h.rev('v1'), filtered: false });
  assert.deepEqual(ui.messages(), [`Commit '${h.rev('v1').slice(0, 8)}' not found`]);
}));

// =================================================================== details pane

test('Selecting a commit shows its message, changed files and the branches that contain it', () => withHarness(async h => {
  await h.log.send({ type: 'details', repo: h.root, hashes: [h.rev('v1'), h.rev('feature')] });
  const [c, f] = h.log.posted('details').map(m => m.details);
  assert.equal(c.subject, 'add c');
  assert.deepEqual(c.changes, [{ path: 'src/c.ts', status: 'added' }]);
  assert.deepEqual(f.changes, [{ path: 'f.txt', status: 'added' }]);

  const contained = h.log.posted('contained');
  assert.deepEqual(contained.find(m => m.hash === h.rev('v1')).containedIn.sort(), ['feature', 'main', 'origin/feature', 'origin/main']);
  assert.deepEqual(contained.find(m => m.hash === h.rev('feature')).containedIn.sort(), ['feature', 'origin/feature']);
}, {}));

test('Selecting a commit with a long message shows the whole message', () => withHarness(async h => {
  await h.log.send({ type: 'details', repo: h.root, hashes: [h.rev()] });
  const d = h.log.last('details').details;
  assert.equal(d.subject, 'long one');
  assert.equal(d.body, 'long one\n\nfirst line\nsecond line');
  assert.deepEqual(
    d.changes,
    [{ path: 'b.txt', status: 'deleted' }, { path: 'a2.txt', oldPath: 'a.txt', status: 'renamed' }]
      .sort((x, y) => x.path.localeCompare(y.path)),
  );
}, { setup: ({ git }) => {
  git('rm', '-q', 'b.txt');
  git('mv', 'a.txt', 'a2.txt');
  git('commit', '-q', '-m', 'long one\n\nfirst line\nsecond line');
} }));

test('Selecting several commits shows their combined changes', () => withHarness(async h => {
  await h.log.send({ type: 'rangeChanges', repo: h.root, key: 'k1', from: h.rev('HEAD~2'), to: h.rev() });
  const m = h.log.last('rangeChanges');
  assert.equal(m.key, 'k1');
  assert.deepEqual(m.changes, [{ path: 'a.txt', status: 'modified' }, { path: 'src/c.ts', status: 'added' }]);
}));

test('Clicking a changed file opens its diff against the parent commit', () => withHarness(async h => {
  const c = await commit(h, 'change a');
  await h.log.send({
    type: 'diff',
    repo: h.root,
    change: { path: 'a.txt', status: 'modified' },
    from: c.parents[0],
    to: c.hash,
    preview: true,
  });
  const [d] = h.diffs();
  assert.equal(d.title, `a.txt (${short(c.parents[0])} ↔ ${short(c.hash)})`);
  assert.deepEqual(query(d.left), { repo: h.root, rev: c.parents[0], path: 'a.txt' });
  assert.deepEqual(query(d.right), { repo: h.root, rev: c.hash, path: 'a.txt' });
  assert.deepEqual(stub.control.executed('vscode.diff')[0][3], { preview: true, preserveFocus: true });

  // the documents behind the two sides
  assert.equal((await stub.workspace.openTextDocument(d.left)).getText(), A1);
  assert.equal((await stub.workspace.openTextDocument(d.right)).getText(), A2);

  // double click: a permanent editor; an added file has an empty left side
  const added = await commit(h, 'add c');
  await h.log.send({
    type: 'diff',
    repo: h.root,
    change: { path: 'src/c.ts', status: 'added' },
    from: added.parents[0],
    to: added.hash,
    preview: false,
  });
  const d2 = h.diffs()[1];
  assert.equal(d2.title, `c.ts (added ↔ ${short(added.hash)})`);
  assert.equal(query(d2.left).rev, 'empty');
  assert.deepEqual(stub.control.executed('vscode.diff')[1][3], { preview: false, preserveFocus: false });
}));

test('Double click on a commit of the Log does nothing: its files are in the details pane', () => withHarness(async h => {
  await act(h, 'openCommit', ['add c'], { tab: 'main' });
  assert.equal(h.diffs().length, 0);
  assert.equal(stub.control.executed('idemGit.changes.focus').length, 0);
}));

test('Double click on a commit of a file history opens the diff of the file, under the name it had then', () => withHarness(async h => {
  await h.run('idemGit.showHistory', h.uri('renamed.txt'));
  const { tab } = h.log.last('openTab');
  const dbl = (subject: string) => act(h, 'openCommit', [subject], { tab: tab.id });

  const [change] = await dbl('change a');
  assert.equal(h.diffs()[0].title, `a.txt (${short(change.parents[0])} ↔ ${short(change.hash)})`);
  assert.deepEqual(query(h.diffs()[0].right), { repo: h.root, rev: change.hash, path: 'a.txt' });
  assert.deepEqual(stub.control.executed('vscode.diff')[0][3], { preview: false, preserveFocus: false });

  // the commit that renamed the file (and changed another one): the old name on the left
  const [rename] = await dbl('rename a');
  assert.deepEqual(query(h.diffs()[1].left), { repo: h.root, rev: rename.parents[0], path: 'a.txt' });
  assert.deepEqual(query(h.diffs()[1].right), { repo: h.root, rev: rename.hash, path: 'renamed.txt' });

  const [initial] = await dbl('initial');
  assert.equal(h.diffs()[2].title, `a.txt (added ↔ ${short(initial.hash)})`);
}, { setup: ({ git, write }) => {
  git('mv', 'a.txt', 'renamed.txt');
  write('b.txt', 'b changed\n');
  git('commit', '-qam', 'rename a');
} }));

test('Double click on a commit of a folder history or a line history', () => withHarness(async h => {
  // a folder: the files of the commit
  await h.run('idemGit.showHistory', h.uri('src'));
  const [c] = await act(h, 'openCommit', ['add c'], { tab: h.log.last('openTab').tab.id });
  assert.equal((await h.compared()).title, `Commit ${short(c.hash)}`);
  assert.equal(h.diffs().length, 0);

  // lines of a file: the diff of the file
  const editor = await h.open('a.txt');
  editor.selection = new stub.Selection(new stub.Position(0, 0), new stub.Position(0, 5));
  await h.run('idemGit.showHistoryForSelection');
  const [change] = await act(h, 'openCommit', ['change a'], { tab: h.log.last('openTab').tab.id });
  assert.deepEqual(query(h.diffs()[0].right), { repo: h.root, rev: change.hash, path: 'a.txt' });
}));

// =================================================================== tabs

test('Show History opens a history tab for the file, once', () => withHarness(async h => {
  await h.run('idemGit.showHistory', h.uri('a.txt'));
  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, 'History: a.txt');
  assert.equal(tab.kind, 'history');
  assert.equal(tab.repo, h.root);
  assert.equal(tab.closable, true);
  assert.deepEqual(tab.filter, { paths: ['a.txt'], follow: true, branches: ['HEAD'] });
  assert.equal(stub.control.executed('idemGit.log.focus').length, 1);
  assert.deepEqual(subjectsOf(await loadPage(h, tab.filter, { tab: tab.id })), ['change a', 'initial']);

  // again: the same tab is shown, not a second one
  await h.run('idemGit.showHistory', h.uri('a.txt'));
  assert.equal(h.log.last('openTab').tab.id, tab.id);
  await h.run('idemGit.showHistory', h.uri('src/c.ts'));
  assert.notEqual(h.log.last('openTab').tab.id, tab.id);

  // the tabs survive a reload of the page
  await h.log.send({ type: 'ready' });
  assert.deepEqual(h.log.last('init').tabs.map((t: any) => t.title), ['History: a.txt', 'History: c.ts']);
}));

test('Show History: two files of the same name have a tab each, told apart by their paths', () => withHarness(async h => {
  await h.run('idemGit.showHistory', h.uri('a.txt'));
  const first = h.log.last('openTab').tab;
  await h.run('idemGit.showHistory', h.uri('src/a.txt'));
  const second = h.log.last('openTab').tab;
  assert.notEqual(second.id, first.id);
  assert.deepEqual([second.title, second.tooltip], ['History: src/a.txt', 'History of src/a.txt']);

  await h.log.send({ type: 'ready' });
  assert.deepEqual(
    h.log.last('init').tabs.map((t: any) => [t.title, t.tooltip]),
    [['History: a.txt', 'History of a.txt'], ['History: src/a.txt', 'History of src/a.txt']],
  );

  // the tabs are kept for the next time the window opens
  assert.deepEqual(h.context.workspaceState.get('idemGit.logTabs').map((t: any) => t.title), ['History: a.txt', 'History: src/a.txt']);
  await h.log.send({ type: 'closeTab', id: first.id });
  assert.deepEqual(h.context.workspaceState.get('idemGit.logTabs').map((t: any) => t.title), ['History: src/a.txt']);
}, { setup: ({ git, write }) => {
  write('src/a.txt', 'another a\n');
  git('add', '.');
  git('commit', '-qm', 'add src/a.txt');
} }));

test('The branches that contain a commit are told again when asked for (after the refs changed)', () => withHarness(async h => {
  await h.log.send({ type: 'contained', repo: h.root, hash: h.rev('v1') });
  assert.deepEqual(
    h.log.last('contained'),
    { type: 'contained', repo: h.root, hash: h.rev('v1'), containedIn: ['feature', 'main', 'origin/feature', 'origin/main'] },
  );

  await h.log.send({ type: 'contained', repo: h.root, hash: '0123456789012345678901234567890123456789' });
  assert.deepEqual(
    h.log.last('contained'),
    { type: 'contained', repo: h.root, hash: '0123456789012345678901234567890123456789', failed: true },
  );
}));

test('Show History of the root folder shows the history of the whole repository', () => withHarness(async h => {
  await h.run('idemGit.showHistory', h.uri(''));
  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, `History: ${path.basename(h.root)}`);
  assert.deepEqual(tab.filter, { paths: ['.'], follow: true, branches: ['HEAD'] });
  assert.ok(subjectsOf(await loadPage(h, tab.filter, { tab: tab.id })).includes('initial'));
}));

test('Show History follows the file across renames', () => withHarness(async h => {
  await h.run('idemGit.showHistory', h.uri('renamed.txt'));
  const { tab } = h.log.last('openTab');
  assert.deepEqual(subjectsOf(await loadPage(h, tab.filter, { tab: tab.id })), ['rename a', 'change a', 'initial']);
}, { setup: ({ git }) => {
  git('mv', 'a.txt', 'renamed.txt');
  git('commit', '-q', '-m', 'rename a');
} }));

test('Show History of the active editor when no file is given', () => withHarness(async h => {
  await h.open('src/c.ts');
  await h.run('idemGit.showHistory');
  assert.equal(h.log.last('openTab').tab.title, 'History: c.ts');
  assert.deepEqual(h.log.last('openTab').tab.filter.paths, ['src/c.ts']);
}));

test('Show History for Selection opens the history of the selected lines', () => withHarness(async h => {
  const editor = await h.open('a.txt');
  editor.selection = new stub.Selection(new stub.Position(0, 0), new stub.Position(1, 0)); // line 1, selection ends at the start of line 2
  await h.run('idemGit.showHistoryForSelection');
  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, 'History: a.txt (1–1)');
  assert.equal(tab.kind, 'history');
  assert.deepEqual(tab.filter, { paths: ['a.txt'], lines: { start: 1, end: 1 } });

  editor.selection = new stub.Selection(new stub.Position(4, 0), new stub.Position(5, 2));
  await h.run('idemGit.showHistoryForSelection');
  assert.equal(h.log.last('openTab').tab.title, 'History: a.txt (5–6)');
  assert.deepEqual(h.log.last('openTab').tab.filter.lines, { start: 5, end: 6 });
}));

test('Show History for Selection lists the commits that changed the selected lines',
  () => withHarness(async h => {
    const editor = await h.open('a.txt');
    editor.selection = new stub.Selection(new stub.Position(0, 0), new stub.Position(0, 5));
    await h.run('idemGit.showHistoryForSelection');
    const first = h.log.last('openTab').tab;
    const loaded = await loadPage(h, first.filter, { tab: first.id });
    assert.equal(loaded.error, undefined);
    assert.deepEqual(subjectsOf(loaded), ['change a', 'initial']);

    editor.selection = new stub.Selection(new stub.Position(4, 0), new stub.Position(5, 2));
    await h.run('idemGit.showHistoryForSelection');
    const second = h.log.last('openTab').tab;
    assert.deepEqual(subjectsOf(await loadPage(h, second.filter, { tab: second.id })), ['initial']);
  }));

test('Show History for Selection works once a branch is chosen in the tab', () => withHarness(async h => {
  const editor = await h.open('a.txt');
  editor.selection = new stub.Selection(new stub.Position(0, 0), new stub.Position(0, 5));
  await h.run('idemGit.showHistoryForSelection');
  const { tab } = h.log.last('openTab');
  assert.deepEqual(subjectsOf(await loadPage(h, { ...tab.filter, branches: ['main'] }, { tab: tab.id })), ['change a', 'initial']);
  assert.deepEqual(subjectsOf(await loadPage(h, { ...tab.filter, branches: ['feature'] }, { tab: tab.id })), ['initial']);
}));

test('Closing a tab forgets it', () => withHarness(async h => {
  await h.run('idemGit.showHistory', h.uri('a.txt'));
  await h.run('idemGit.showHistory', h.uri('b.txt'));
  await h.log.send({ type: 'closeTab', id: h.log.posted('openTab')[0].tab.id });
  await h.log.send({ type: 'ready' });
  assert.deepEqual(h.log.last('init').tabs.map((t: any) => t.title), ['History: b.txt']);
}));

test('Show Git Log focuses the log view', () => withHarness(async h => {
  await h.run('idemGit.showLog');
  assert.equal(stub.control.executed('idemGit.log.focus').length, 1);
}));

test('A tab opened before the page is ready is delivered when it is', () => withHarness(async h => {
  // the view is created again (e.g. moved to another panel): messages wait for its "ready"
  const page = stub.control.resolveView('idemGit.log').webview;
  await h.run('idemGit.showHistory', h.uri('a.txt'));
  assert.equal(page.last('openTab'), undefined);

  await page.received.fireAsync({ type: 'ready' });
  await settle();
  assert.equal(page.last('openTab').tab.title, 'History: a.txt');
  assert.deepEqual(page.posted.map(m => m.type).slice(0, 2), ['init', 'openTab']);
}));

// =================================================================== commit menu: read-only actions

test('Copy Commit Hash puts the hashes on the clipboard', () => withHarness(async h => {
  const [c] = await act(h, 'copyRevision', ['add c']);
  assert.equal(stub.state.clipboard, c.hash);
  assert.equal(stub.state.statusMessages.at(-1), `Copied ${short(c.hash)}`);

  const two = await act(h, 'copyRevision', ['change a', 'initial']);
  assert.equal(stub.state.clipboard, `${two[0].hash} ${two[1].hash}`);
  assert.equal(stub.state.statusMessages.at(-1), 'Copied 2 commit hashes');
}));

test('Create Patch… › Copy as Patch to Clipboard', () => withHarness(async h => {
  ui.answer('Copy as Patch to Clipboard');
  await act(h, 'createPatch', ['change a']);
  assert.deepEqual(ui.last('quickPick')!.items, ['Save Patch to File…', 'Copy as Patch to Clipboard']);
  assert.match(stub.state.clipboard, /^Subject: \[PATCH\] change a$/m);
  assert.match(stub.state.clipboard, /^-a1\n\+a1 changed$/m);
  assert.equal(stub.state.statusMessages.at(-1), 'Patch copied to clipboard');
}));

test('Create Patch… › Save Patch to File… writes the selected commits, oldest first, and can open the file', () => withHarness(async h => {
  const file = path.join(h.base, 'out.patch');
  ui.answer('Save Patch to File…', file, 'Open');
  await act(h, 'createPatch', ['change a', 'add c']);
  assert.equal(ui.last('saveDialog')!.value, h.abs('commits.patch'));
  const patch = fs.readFileSync(file, 'utf8');
  assert.ok(patch.indexOf('add c') < patch.indexOf('change a'), 'oldest commit first');
  assert.equal(patch.match(/^Subject: \[PATCH\] .*$/gm)!.join(), 'Subject: [PATCH] add c,Subject: [PATCH] change a');
  assert.deepEqual(ui.messages(), ['Patch created: out.patch']);
  assert.equal(stub.window.activeTextEditor?.document.uri.fsPath, file);

  // the patch applies on a branch without these commits
  h.git('checkout', '-q', '-b', 'scratch', 'HEAD~2');
  h.git('am', '-q', file);
  assert.deepEqual(h.subjects(), ['change a', 'add c', 'initial']);

  // cancelling at either step writes nothing
  ui.answer(undefined);
  await act(h, 'createPatch', ['initial']);
  ui.answer('Save Patch to File…', undefined);
  await act(h, 'createPatch', ['initial']);
  assert.equal(ui.last('saveDialog')!.value, h.abs('initial.patch'));
  assert.equal(h.exists('initial.patch'), false);
}));

test('Compare Versions lists the files that differ between two selected commits, older on the left', () => withHarness(async h => {
  const [newer, older] = await act(h, 'compareVersions', ['change a', 'initial']);
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], [`${short(older.hash)} ↔ ${short(newer.hash)}`, ['a.txt', 'src/c.ts']]);
  assert.equal(stub.control.executed('idemGit.changes.focus').length, 1);

  await shown.diff('a.txt');
  await shown.diff('src/c.ts');
  const [a, c] = h.diffs();
  assert.equal(query(a.left).rev, older.hash);
  assert.equal(query(a.right).rev, newer.hash);
  assert.equal(query(c.left).rev, 'empty'); // added: nothing on the left
  assert.equal(query(c.right).rev, newer.hash);

  // the order of the selection does not matter
  await act(h, 'compareVersions', ['initial', 'change a']);
  assert.equal((await h.compared()).title, `${short(older.hash)} ↔ ${short(newer.hash)}`);
}));

test('Compare with Local lists the files that differ between the commit and the working tree', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  const [c] = await act(h, 'compareWithLocal', ['add c']);
  const shown = await h.compared();
  assert.deepEqual([shown.title, shown.files], [`${short(c.hash)} ↔ Local`, ['a.txt', 'b.txt']]);

  // the files are listed; a diff opens only for the one that is clicked
  assert.deepEqual([h.diffs(), stub.control.executed('vscode.changes')], [[], []]);

  await shown.diff('b.txt');
  const [b] = h.diffs();
  assert.equal(b.title, `b.txt (${short(c.hash)} ↔ Local)`);
  assert.equal(query(b.left).rev, c.hash);
  assert.equal(b.right.scheme, 'file');
  assert.equal(b.right.fsPath, h.abs('b.txt'));
}));

test('Compare with Local says so when there are no differences', () => withHarness(async h => {
  await act(h, 'compareWithLocal', ['change a']);
  assert.deepEqual((await h.compared()).files, []);
  assert.equal(stub.control.executed('idemGit.changes.focus').length, 0);
  assert.deepEqual(ui.messages(), ['There are no differences']);
}));

test('Show in Git Log (from a file history) selects the commit in the main log', () => withHarness(async h => {
  const [c] = await act(h, 'showInLog', ['add c']);
  assert.deepEqual(h.log.last('reveal'), { type: 'reveal', repo: h.root, hash: c.hash });
  assert.equal(stub.control.executed('idemGit.log.focus').length, 1);
}));

test('Annotations › Show in Git Log selects the commit of the line in the log', () => withHarness(async h => {
  await h.open('a.txt', 2);
  await h.run('idemGit.annotate');
  await h.run('idemGit.annotate.showInLog');
  assert.deepEqual(h.log.last('reveal'), { type: 'reveal', repo: h.root, hash: h.rev('HEAD~2') }); // line 3 is from "initial"

  await h.run('idemGit.annotate.showInLog', { lineNumber: 1 }); // from the gutter menu of line 1
  assert.equal(h.log.last('reveal').hash, h.rev());
}));

// =================================================================== commit menu: checkout, branch, tag

test('Checkout Commit detaches HEAD at the commit', () => withHarness(async h => {
  const [c] = await act(h, 'checkoutRevision', ['add c']);
  assert.equal(h.branch(), 'HEAD');
  assert.equal(h.rev(), c.hash);
  assert.equal(stub.state.statusMessages.at(-1), `Checked out ${short(c.hash)}`);
  assert.equal(h.log.last('repos').repos[0].head.branch, undefined);
}));

test('Checkout Commit with conflicting local changes offers Smart Checkout and Force Checkout', () => withHarness(async h => {
  h.write('a.txt', A2 + 'local\n');
  await h.refresh();

  // cancel: nothing happens
  await act(h, 'checkoutRevision', ['add c']);
  const prompt = ui.last('message')!;
  assert.equal(prompt.title, 'Git Checkout Problem');
  assert.deepEqual(prompt.items, ['Smart Checkout', 'Force Checkout']);
  assert.match(prompt.detail!, /a\.txt/);
  assert.equal(h.branch(), 'main');

  // smart: the local change is carried over
  ui.answer('Smart Checkout');
  await act(h, 'checkoutRevision', ['add c']);
  assert.equal(h.rev(), h.rev('v1'));
  assert.equal(h.read('a.txt'), A1 + 'local\n');
  assert.equal(h.git('stash', 'list'), '');

  // force: the local change is dropped
  ui.answer('Force Checkout');
  await act(h, 'checkoutRevision', ['change a']);
  assert.equal(h.rev(), h.rev('main'));
  assert.equal(h.read('a.txt'), A2);
  assert.equal(h.status(), '');
}));

test('Checkout › branch (commit menu) checks out the branch at the commit', () => withHarness(async h => {
  await act(h, 'checkout', ['feature work'], { ref: 'refs/heads/feature' });
  assert.equal(h.branch(), 'feature');
}));

test('New Branch… (commit menu) creates a branch at the commit and checks it out', () => withHarness(async h => {
  ui.answer('topic', 'Create and Checkout');
  const [c] = await act(h, 'newBranch', ['add c']);
  assert.equal(ui.last('input')!.title, `Create Branch from ${short(c.hash)}`);
  assert.equal(ui.last('input')!.value, '');
  assert.equal(h.branch(), 'topic');
  assert.equal(h.rev(), c.hash);
  assert.equal(stub.state.statusMessages.at(-1), 'Branch topic was created and checked out');
}));

test('New Branch… (commit menu) with "Create Only" only creates the branch', () => withHarness(async h => {
  ui.answer('topic', 'Create Only');
  const [c] = await act(h, 'newBranch', ['initial']);
  assert.equal(h.branch(), 'main');
  assert.equal(h.rev('topic'), c.hash);
  assert.equal(stub.state.statusMessages.at(-1), 'Branch topic was created');

  // cancelled
  await act(h, 'newBranch', ['initial']);
  assert.deepEqual(h.git('branch', '--format=%(refname:short)').split('\n').sort(), ['feature', 'main', 'topic']);
}));

test('New Branch… with the name of an existing branch overwrites it', () => withHarness(async h => {
  const old = h.rev('feature');
  ui.answer('feature', 'Create and Checkout', 'Overwrite');
  const [c] = await act(h, 'newBranch', ['initial']);
  assert.equal(ui.last('message')!.detail, `Branch feature already exists (at ${old.slice(0, 8)}). It will be moved to ${c.hash.slice(0, 8)}; commits that are only in feature will no longer be in any branch.`);
  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev('feature'), c.hash);
}));

test('New Tag… creates a tag on the commit', () => withHarness(async h => {
  ui.answer('v2');
  const [c] = await act(h, 'newTag', ['change a']);
  assert.equal(ui.last('input')!.title, `Create New Tag on ${c.hash.slice(0, 8)}`);
  assert.equal(h.rev('v2'), c.hash);
  assert.equal(stub.state.statusMessages.at(-1), 'Created tag v2');
  assert.ok(h.log.last('repos').repos[0].refs.some((r: any) => r.name === 'v2' && r.type === 'tag'));

  for (const [name, why] of [['v1', 'Tag v1 already exists'], ['a b', 'Tag name must not contain spaces']]) {
    ui.answer(name);
    await act(h, 'newTag', ['initial']);
    assert.equal(ui.last('input')!.detail, `invalid: ${why}`);
  }

  assert.deepEqual(h.git('tag').split('\n'), ['v1', 'v2']);
}));

// =================================================================== commit menu: cherry-pick, revert, reset

test('Cherry-Pick applies the commit on the current branch', () => withHarness(async h => {
  const [c] = await act(h, 'cherryPick', ['feature work']);
  assert.deepEqual(h.subjects(), ['feature work', 'change a', 'add c', 'initial']);
  assert.equal(h.read('f.txt'), 'feature\n');
  assert.notEqual(h.rev(), c.hash);
  assert.equal(messageBody(h), 'feature work');
  assert.deepEqual(ui.messages(), [`Cherry-pick successful: ${short(c.hash)} feature work`]);
}));

test('Cherry-Pick of several commits applies them oldest first', () => withHarness(async h => {
  await act(h, 'cherryPick', ['feature 2', 'feature work']);
  assert.deepEqual(h.subjects(), ['feature 2', 'feature work', 'change a', 'add c', 'initial']);
  assert.equal(h.read('f.txt'), 'feature\nmore\n');
  assert.deepEqual(ui.messages(), ['Cherry-pick successful: 2 commits']);
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('f.txt', 'feature\nmore\n');
  git('commit', '-qam', 'feature 2');
  git('checkout', '-q', 'main');
} }));

test('Cherry-Pick of a commit whose changes the branch has already skips it instead of staying stopped on an empty commit', () => withHarness(async h => {
  await act(h, 'cherryPick', ['feature work']);
  const head = h.rev();
  const [c] = await act(h, 'cherryPick', ['feature work']);
  assert.equal(h.rev(), head);
  assert.equal(fs.existsSync(path.join(h.root, '.git/CHERRY_PICK_HEAD')), false);
  assert.equal(ui.messages().at(-1), `Nothing was cherry-picked: main has the changes of ${short(c.hash)} feature work already`);

  // among others: the rest is applied
  await act(h, 'cherryPick', ['feature 2', 'feature work']);
  assert.deepEqual(h.subjects().slice(0, 2), ['feature 2', 'feature work']);
  assert.equal(ui.messages().at(-1), 'Cherry-pick successful: 1 commit (1 commit skipped: main has its changes already)');
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('f.txt', 'feature\nmore\n');
  git('commit', '-qam', 'feature 2');
  git('checkout', '-q', 'main');
} }));

test('Cherry-Pick records the origin when the setting is on', () => withHarness(async h => {
  stub.control.setConfig('idemGit.cherryPick.addSuffix', true);
  const [c] = await act(h, 'cherryPick', ['feature work']);
  assert.equal(messageBody(h), `feature work\n\n(cherry picked from commit ${c.hash})`);
}));

test('Cherry-Pick with uncommitted changes in the way stashes them only on request, and restores them', () => withHarness(async h => {
  h.write('a.txt', A2.replace('a4', 'a4 local'));
  await h.refresh();
  const old = h.rev();

  await act(h, 'cherryPick', ['feature a8']);
  const failed = ui.last('message')!;
  assert.equal(failed.title, 'Cherry-pick failed: local changes to a.txt are in the way. Commit, stash or discard them first.');
  assert.deepEqual(failed.items, ['Stash Changes and Retry']);
  assert.equal(h.rev(), old, 'nothing is stashed unasked');
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: mine');

  ui.answer('Stash Changes and Retry');
  await act(h, 'cherryPick', ['feature a8']);
  assert.deepEqual(h.subjects().slice(0, 2), ['feature a8', 'change a']);
  assert.equal(h.read('a.txt'), A2.replace('a4', 'a4 local').replace('a8', 'a8 feature'));
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: mine', 'the stash of the user is still the only one');
  assert.match(ui.messages().at(-1)!, /^Cherry-pick successful/);
}, {
  setup: ({ git, write }) => {
    git('checkout', '-q', 'feature');
    write('a.txt', A1.replace('a8', 'a8 feature'));
    git('commit', '-qam', 'feature a8');
    git('checkout', '-q', 'main');
    write('b.txt', 'b1\nstashed by the user\n');
    git('stash', 'push', '-q', '-m', 'mine');
  },
}));

test('Cherry-Pick that stops on conflicts keeps the stashed changes and offers Restore once it is over', () => withHarness(async h => {
  h.write('a.txt', A2.replace('a8', 'a8 local'));
  await h.refresh();

  ui.answer('Stash Changes and Retry');
  await act(h, 'cherryPick', ['feature a']);
  const stopped = ui.log.find(l => l.title.startsWith('Cherry-pick stopped due to conflicts'))!;
  assert.equal(stopped.title, 'Cherry-pick stopped due to conflicts. Local changes are stashed.');
  assert.deepEqual(stopped.items, ['Abort', 'View Stash']);
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: Uncommitted changes before Cherry-Pick');
  assert.equal(h.commit.last('state').state.repos[0].savedChanges, 'offer');

  ui.answer('Abort', 'Restore');
  await h.run('idemGit.abortOperation', h.root);
  await settle();
  const offer = ui.log.find(l => l.title === 'Local changes were saved to the stash before Cherry-Pick.')!;
  assert.deepEqual(offer.items, ['Restore', 'View Stash']);
  assert.equal(h.read('a.txt'), A2.replace('a8', 'a8 local'));
  assert.equal(h.git('stash', 'list'), '');
  assert.equal(h.exists('.git/idem-git/autostash.json'), false);
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('a.txt', 'a1 feature\na2\na3\na4\na5\na6\na7\na8\n');
  git('commit', '-qam', 'feature a');
  git('checkout', '-q', 'main');
} }));

test('Cherry-Pick that conflicts stops and opens the conflicts dialog', () => withHarness(async h => {
  await act(h, 'cherryPick', ['feature a']);
  assert.ok(ui.messages().includes('Cherry-pick stopped due to conflicts'));
  assert.deepEqual(ui.log.find(l => l.title === 'Cherry-pick stopped due to conflicts')!.items, ['Abort']);
  assert.match(h.status(), /^UU a\.txt$/m);
  assert.equal(h.log.last('repos').repos[0].head.operation, 'cherry-pick');

  const dialog = h.panel('idemGit.conflicts');
  await dialog.send({ type: 'ready' });
  assert.deepEqual(dialog.last('state').files.map((f: any) => f.path), ['a.txt']);
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('a.txt', 'a1 feature\na2\na3\na4\na5\na6\na7\na8\n');
  git('commit', '-qam', 'feature a');
  git('checkout', '-q', 'main');
} }));

test('Revert Commit adds a commit that undoes it', () => withHarness(async h => {
  const [c] = await act(h, 'revert', ['change a']);
  assert.deepEqual(h.subjects(), ['Revert "change a"', 'change a', 'add c', 'initial']);
  assert.equal(h.read('a.txt'), A1);
  assert.deepEqual(ui.messages(), [`Revert successful: ${short(c.hash)} change a`]);
}));

// The palette has the three entries of the commit menu that make sense for a commit that is named
test('Palette › Cherry-Pick Commit…, Revert Commit… and Interactively Rebase from Commit… ask for the commit', () => withHarness(async h => {
  const { commands, menus } = packageJson().contributes;
  for (const [id, title] of [
    ['cherryPickCommit', 'Cherry-Pick Commit…'],
    ['revertCommit', 'Revert Commit…'],
    ['interactiveRebaseFrom', 'Interactively Rebase from Commit…'],
  ]) {
    const { command: _c, ...rest } = commands.find((c: any) => c.command === `idemGit.${id}`);
    // not while an operation is in progress
    assert.deepEqual(rest, { title, category: 'Idem Git', enablement: 'idemGit.canMerge' });
    assert.equal(menus.commandPalette.find((m: any) => m.command === `idemGit.${id}`).when, 'idemGit.hasRepository');
  }

  ui.answer('feature');
  await h.run('idemGit.cherryPickCommit', h.root);
  assert.equal(ui.log[0].prompt, 'Commit to cherry-pick: a branch, tag, hash or an expression like HEAD~1');
  assert.deepEqual(h.subjects().slice(0, 2), ['feature work', 'change a']);
  assert.deepEqual(ui.messages(), [`Cherry-pick successful: ${short(h.rev('feature'))} feature work`]);

  ui.answer('HEAD~1');
  await h.run('idemGit.revertCommit', h.root);
  assert.deepEqual(h.subjects().slice(0, 2), ['Revert "change a"', 'feature work']);
  assert.equal(h.read('a.txt'), A1);

  // a name that is no commit is not accepted, and nothing happens without one
  const before = h.rev();
  ui.answer('no-such-commit');
  await h.run('idemGit.revertCommit', h.root);
  await h.run('idemGit.cherryPickCommit', h.root);
  assert.equal(h.rev(), before);

  ui.answer('HEAD~1');
  await h.run('idemGit.interactiveRebaseFrom', h.root);
  const dialog = h.panel('idemGit.rebase');
  await dialog.send({ type: 'ready' });
  assert.deepEqual(dialog.last('state').commits.map((c: any) => c.subject), ['feature work', 'Revert "change a"']);
  assert.equal(h.rev(), before);
}));

test('Revert Commit of several commits', () => withHarness(async h => {
  await act(h, 'revert', ['change a', 'add c']);
  assert.deepEqual(h.subjects().slice(0, 2), ['Revert "add c"', 'Revert "change a"']);
  assert.equal(h.exists('src/c.ts'), false);
  assert.equal(h.read('a.txt'), A1);
  assert.deepEqual(ui.messages(), ['Revert successful: 2 commits']);
}));

test('Revert Commit refuses merge commits', () => withHarness(async h => {
  await act(h, 'revert', ['merged feature']);
  assert.deepEqual(ui.messages(), ['Merge commits cannot be reverted']);
  assert.equal(h.subjects()[0], 'merged feature');
}, { setup: ({ git }) => git('merge', '-q', '--no-ff', '-m', 'merged feature', 'feature') }));

for (const [label, mode, expected] of [
  // status after resetting main to "add c" with a.txt committed-changed, b.txt modified locally
  ['Soft', 'soft', { status: 'M  a.txt\n M b.txt', a: A2, b: 'b1\nlocal\n' }],
  ['Mixed', 'mixed', { status: ' M a.txt\n M b.txt', a: A2, b: 'b1\nlocal\n' }],
  ['Hard', 'hard', { status: '', a: A1, b: 'b1\n' }],
  ['Keep', 'keep', { status: ' M b.txt', a: A1, b: 'b1\nlocal\n' }],
] as const) {
  test(`Reset Current Branch to Here… › ${label}`, () => withHarness(async h => {
    h.write('b.txt', 'b1\nlocal\n');
    await h.refresh();

    const old = h.rev();
    ui.answer(label, ...(mode === 'hard' ? ['Reset'] : []));
    const [c] = await act(h, 'reset', ['add c']);

    const prompt = ui.last('quickPick')!;
    assert.equal(prompt.title, `Git Reset: main → ${short(c.hash)} "add c" by Tester`);
    assert.deepEqual(prompt.items, ['Soft', 'Mixed', 'Hard', 'Keep']);

    assert.equal(h.branch(), 'main');
    assert.equal(h.rev(), c.hash);
    assert.equal(h.status(), expected.status);
    assert.equal(h.read('a.txt'), expected.a);
    assert.equal(h.read('b.txt'), expected.b);

    // the reset can be undone from its notification
    const done = ui.last('message')!;
    assert.match(done.title, new RegExp(`^Reset main to ${short(c.hash)}: \\d commits? left the branch$`));
    assert.deepEqual(done.items, ['Undo']);
    assert.equal(h.rev('origin/main'), old); // the remote is untouched
    assert.equal(h.context.workspaceState.get('idemGit.resetMode'), mode);
  }));
}

test('Reset Current Branch to Here… preselects the mode used last and does nothing when cancelled', () => withHarness(async h => {
  const old = h.rev();
  await act(h, 'reset', ['add c']); // Esc
  assert.equal(h.rev(), old);

  // Enter on the preselected item: Mixed the first time
  ui.answer({});
  await act(h, 'reset', ['add c']);
  assert.equal(h.status(), ' M a.txt');

  h.git('reset', '-q', '--hard', old);
  ui.answer('Soft');
  await act(h, 'reset', ['add c']);

  h.git('reset', '-q', '--hard', old);
  ui.answer({}); // now Soft is preselected
  await act(h, 'reset', ['add c']);
  assert.equal(h.status(), 'M  a.txt');
}));

// =================================================================== commit menu: rewriting history

test('Edit Commit Message… rewords the last commit', () => withHarness(async h => {
  ui.answer('change a, better');
  const [c] = await act(h, 'reword', ['change a']);
  const prompt = ui.last('input')!;
  assert.equal(prompt.title, 'Edit Commit Message');
  assert.equal(prompt.value, 'change a');
  assert.deepEqual(h.subjects(), ['change a, better', 'add c', 'initial']);
  assert.equal(h.rev('HEAD~1'), c.parents[0]);
  assert.equal(h.read('a.txt'), A2);

  const done = ui.last('message')!;
  assert.equal(done.title, 'Commit message changed');
  assert.deepEqual(done.items, ['Undo']);
}));

test('Edit Commit Message… rewords a last commit that has no changes', () => withHarness(async h => {
  ui.answer('empty, better');
  await act(h, 'reword', ['empty one']);
  assert.deepEqual(h.subjects().slice(0, 2), ['empty, better', 'change a']);
  assert.equal(h.git('diff', '--name-only', 'HEAD~1', 'HEAD'), '');
}, { setup: ({ git }) => { git('commit', '-q', '--allow-empty', '-m', 'empty one'); } }));

test('Edit Commit Message… › Undo restores the old commit', () => withHarness(async h => {
  const old = h.rev();
  ui.answer('something else', 'Undo');
  await act(h, 'reword', ['change a']);
  assert.equal(h.rev(), old);
  assert.equal(stub.state.statusMessages.at(-1), 'Undone');
}));

test('Edit Commit Message… rewords an older commit and keeps the later ones and local changes', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  ui.answer('add the c module');
  await act(h, 'reword', ['add c']);
  assert.deepEqual(h.subjects(), ['change a', 'add the c module', 'initial']);
  assert.equal(h.status(), ' M b.txt');
  assert.equal(h.read('b.txt'), 'b1\nlocal\n');
  assert.equal(h.git('stash', 'list'), '');
  assert.equal(h.git('diff', 'origin/main', 'HEAD', '--stat'), ''); // same content as before
  assert.equal(ui.last('message')!.title, 'Commit message changed');
}));

test('Edit Commit Message… with an unchanged, empty or cancelled message changes nothing', () => withHarness(async h => {
  const old = h.rev();
  ui.answer('change a');
  await act(h, 'reword', ['change a']);

  ui.answer('   ');
  await act(h, 'reword', ['change a']);
  assert.equal(ui.last('input')!.detail, 'invalid: Specify commit message');

  await act(h, 'reword', ['change a']);
  assert.equal(h.rev(), old);
  assert.deepEqual(ui.messages(), []);
}));

test('Edit Commit Message… of a multi-line message opens an editor and applies it when the tab is closed', () => withHarness(async h => {
  await act(h, 'reword', ['long one']);
  assert.equal(ui.last('input'), undefined);
  const doc = stub.window.activeTextEditor!.document;
  assert.match(doc.uri.fsPath, /[\\/]\.git[\\/]idem-git[\\/]message-[\w-]+[\\/]COMMIT_EDITMSG$/);
  assert.match(doc.getText(), /^long one\n\nfirst line\nsecond line\n\n# -+ >8 -+\n# Edit Commit Message: Edit message for commit \w{8} by Tester\n/);
  assert.deepEqual(h.subjects().slice(0, 1), ['long one']); // nothing happens while the tab is open

  // a line that starts with # is part of the message: only what is below the scissors line is not
  fs.writeFileSync(doc.uri.fsPath, doc.getText().replace('long one\n\nfirst line\nsecond line', 'long one, reworded\n\n#123 other body'));
  stub.control.closeTab(doc.uri);
  await settle();
  assert.equal(messageBody(h), 'long one, reworded\n\n#123 other body');
  assert.equal(fs.existsSync(path.dirname(doc.uri.fsPath)), false, 'the temporary file is gone');
  assert.equal(h.read('b.txt'), 'b1\nlong\n');
  assert.equal(ui.last('message')!.title, 'Commit message changed');
}, { setup: ({ git, write }) => {
  write('b.txt', 'b1\nlong\n');
  git('commit', '-qam', 'long one\n\nfirst line\nsecond line');
} }));

test('Edit Commit Message… in the editor: an emptied or untouched message changes nothing', () => withHarness(async h => {
  const old = h.rev();
  for (const text of ['\n# ------------------------ >8 ------------------------\n# nothing above\n', undefined]) {
    await act(h, 'reword', ['long one']);
    const doc = stub.window.activeTextEditor!.document;
    if (text !== undefined) {
      fs.writeFileSync(doc.uri.fsPath, text);
    }

    stub.control.closeTab(doc.uri);
    await settle();
    assert.equal(h.rev(), old);
  }

  assert.deepEqual(ui.messages(), []);
}, { setup: ({ git, write }) => {
  write('b.txt', 'b1\nlong\n');
  git('commit', '-qam', 'long one\n\nfirst line\nsecond line');
} }));

test('Edit Commit Message… is refused for a commit outside the current branch', () => withHarness(async h => {
  ui.answer('never asked');
  await act(h, 'reword', ['feature work']);
  assert.deepEqual(ui.messages(), ['The commit is not in the current branch']);
  assert.equal(ui.last('input'), undefined);
  ui.answers.length = 0;
}));

/** The fixup the Commit view is in, and its "Fixup Commit" button with the given files checked. */
const fixupState = (h: Harness) => h.commit.last('state').state.fixup;
const fixupCommit = (h: Harness, paths: string[]) =>
  h.commit.send({ type: 'fixup', files: paths.map(p => fileRef(h, p)), noVerify: false });

test('Fixup… turns the Commit view into a fixup of the commit; Cancel Fixup turns it back', () => withHarness(async h => {
  h.write('a.txt', A2 + 'fix\n');
  await h.refresh();

  const old = h.rev();
  const [c] = await act(h, 'fixup', ['add c']);
  assert.deepEqual(fixupState(h), { repo: h.root, hash: c.hash, subject: 'add c' });
  assert.equal(stub.control.executed('idemGit.commit.focus').length, 1);
  assert.equal(h.commit.last('setMessage'), undefined);

  await h.commit.send({ type: 'cancelFixup' });
  assert.equal(fixupState(h), undefined);

  // nothing is folded once the fixup is cancelled
  await fixupCommit(h, ['a.txt']);
  assert.equal(h.rev(), old);
  assert.equal(h.status(), ' M a.txt');
}));

test('Fixup Commit folds the checked changes into the commit and keeps the others; Undo brings them back', () => withHarness(async h => {
  h.write('src/c.ts', 'export const c = 2;\n');
  h.write('b.txt', 'b1\nlocal\n');
  h.write('new.txt', 'n\n');
  await h.refresh();

  const old = h.rev();
  await act(h, 'fixup', ['add c']);
  await fixupCommit(h, ['src/c.ts', 'new.txt']);
  assert.deepEqual(h.subjects(), ['change a', 'add c', 'initial']);
  assert.equal(h.git('show', 'HEAD~1:src/c.ts'), 'export const c = 2;');
  assert.equal(h.git('show', 'HEAD~1:new.txt'), 'n');
  assert.equal(messageBody(h, 'HEAD~1'), 'add c');
  assert.equal(h.status(), ' M b.txt');
  assert.equal(fixupState(h), undefined);
  assert.match(ui.last('message')!.title, /^2 files folded into [0-9a-f]{8}: add c$/);
  assert.deepEqual(ui.last('message')!.items, ['Undo']);

  h.write('src/c.ts', 'export const c = 3;\n');
  await h.refresh();

  const before = h.rev();
  ui.answer('Undo');
  await act(h, 'fixup', ['add c']);
  await fixupCommit(h, ['src/c.ts']);
  assert.equal(h.rev(), before);
  assert.equal(h.read('src/c.ts'), 'export const c = 3;\n');
  assert.equal(h.status(), ' M b.txt\n M src/c.ts');
  assert.notEqual(before, old);
}));

test('Fixup Commit of the last commit amends it and keeps its message', () => withHarness(async h => {
  h.write('a.txt', A2 + 'fix\n');
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  await act(h, 'fixup', ['change a']);
  await fixupCommit(h, ['a.txt']);
  assert.deepEqual(h.subjects(), ['change a', 'add c', 'initial']);
  assert.equal(h.git('show', 'HEAD:a.txt'), (A2 + 'fix\n').trim());
  assert.equal(h.status(), ' M b.txt');
  assert.equal(fixupState(h), undefined);
}));

test('Fixup Commit without checked files does nothing', () => withHarness(async h => {
  h.write('a.txt', A2 + 'fix\n');
  await h.refresh();

  const old = h.rev();
  const [c] = await act(h, 'fixup', ['add c']);
  await fixupCommit(h, []);
  assert.equal(h.rev(), old);
  assert.equal(fixupState(h).hash, c.hash);
}));

test('Fixup Commit that conflicts with a later commit stops the rebase; aborting it brings the changes back', () => withHarness(async h => {
  const again = A2.replace('a1 changed', 'a1 again');
  h.write('a.txt', again);
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  const old = h.rev();
  await act(h, 'fixup', ['initial']);
  await fixupCommit(h, ['a.txt']);
  assert.equal(h.commit.last('state').state.repos[0].head.operation, 'rebase');
  assert.equal(fixupState(h), undefined);

  h.git('rebase', '--abort');
  await h.refresh();
  await h.refresh();
  assert.equal(h.rev(), old);
  assert.equal(h.read('a.txt'), again);
  assert.equal(h.status(), ' M a.txt\n M b.txt');
  assert.equal(h.git('stash', 'list'), '');
}));

test('Fixup Commit that conflicts: resolving and continuing folds the changes and restores the other ones', () => withHarness(async h => {
  h.write('a.txt', A2.replace('a1 changed', 'a1 again'));
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  await act(h, 'fixup', ['initial']);
  await fixupCommit(h, ['a.txt']);

  // the fixup conflicts with "initial", then "change a" with the result
  for (const text of [A1.replace('a1', 'a1 again'), A2]) {
    h.write('a.txt', text);
    h.git('add', 'a.txt');
    try {
      h.git('-c', 'core.editor=true', 'rebase', '--continue');
    } catch { /* the next conflict */ }
  }

  await h.refresh();
  await h.refresh();
  assert.deepEqual(h.subjects(), ['change a', 'add c', 'initial']);
  assert.equal(h.git('show', 'HEAD~2:a.txt').split('\n')[0], 'a1 again');
  assert.equal(h.status(), ' M b.txt');
  assert.equal(h.git('stash', 'list'), '');
}));

test('Fixup… needs local changes', () => withHarness(async h => {
  h.write('untracked.txt', 'new\n'); // untracked files do not count
  await h.refresh();
  await act(h, 'fixup', ['add c']);
  assert.deepEqual(ui.messages(), ['There are no local changes to fold into the commit']);
  assert.equal(fixupState(h), undefined);
}));

test('Drop Commit removes the commit after confirmation', () => withHarness(async h => {
  ui.answer('Drop');
  await act(h, 'drop', ['add c']);
  const confirm = ui.log.find(l => l.modal)!;
  assert.equal(confirm.title, 'Drop Commit');
  assert.equal(confirm.detail, "Drop 1 commit from the 'main' branch?");

  assert.deepEqual(h.subjects(), ['change a', 'initial']);
  assert.equal(h.exists('src/c.ts'), false);
  assert.equal(h.read('a.txt'), A2);
  assert.equal(ui.last('message')!.title, 'Dropped 1 commit');
  assert.deepEqual(ui.last('message')!.items, ['Undo']);
}));

test('Drop Commits removes several commits and keeps local changes; Undo brings them back', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  const old = h.rev();
  ui.answer('Drop');
  await act(h, 'drop', ['local 3', 'local 1']);
  assert.equal(ui.log.find(l => l.modal)!.title, 'Drop Commits');
  assert.deepEqual(h.subjects(), ['local 2', 'change a', 'add c', 'initial']);
  assert.deepEqual([h.exists('l1.txt'), h.exists('l2.txt'), h.exists('l3.txt')], [false, true, false]);
  assert.equal(h.status(), ' M b.txt');
  assert.equal(ui.last('message')!.title, 'Dropped 2 commits');

  ui.answer('Drop', 'Undo');
  await act(h, 'drop', ['local 2']);
  assert.deepEqual(h.subjects(), ['local 2', 'change a', 'add c', 'initial']);
  assert.equal(h.status(), ' M b.txt');
  assert.notEqual(h.rev(), old);
}, locals));

test('Drop Commit does nothing when not confirmed, and is refused outside the current branch', () => withHarness(async h => {
  const old = h.rev();
  await act(h, 'drop', ['add c']);
  assert.equal(h.rev(), old);

  ui.answer('Drop');
  await act(h, 'drop', ['feature work']);
  assert.equal(ui.messages().at(-1), 'The commit is not in the current branch');
  assert.equal(h.rev('feature'), h.rev('origin/feature'));
  ui.answers.length = 0;
}));

test('Squash Commits… joins the selected commits into one with a combined message', () => withHarness(async h => {
  await act(h, 'squash', ['local 3', 'local 2']);
  const doc = stub.window.activeTextEditor!.document;
  assert.match(doc.getText(), /^local 2\n\n\nlocal 3\n\n# -+ >8 -+\n# Squashed Commit Message: Edit message for squashed commit\n/);
  assert.match(doc.getText(), /you are asked to confirm before anything is changed/);

  fs.writeFileSync(doc.uri.fsPath, 'locals two and three\n');
  ui.answer('Squash');
  stub.control.closeTab(doc.uri);
  await settle();

  const confirm = ui.log.find(l => l.title === 'Squash Commits')!;
  assert.deepEqual(
    [confirm.modal, confirm.items, confirm.detail],
    [true, ['Squash'], 'Squash 2 commits into one with this message?\n\nlocals two and three'],
  );
  assert.deepEqual(h.subjects(), ['locals two and three', 'local 1', 'change a', 'add c', 'initial']);
  assert.equal(h.git('show', '--name-only', '--format=', 'HEAD'), 'l2.txt\nl3.txt');
  assert.equal(h.status(), '');
  assert.equal(ui.last('message')!.title, 'Commits squashed');
}, locals));

test('Squash Commits… does nothing when the message tab is closed and the squash is not confirmed', () => withHarness(async h => {
  const old = h.rev();
  await act(h, 'squash', ['local 3', 'local 2']);
  stub.control.closeTab(stub.window.activeTextEditor!.document.uri);
  await settle();
  assert.equal(ui.last('message')!.title, 'Squash Commits');
  assert.equal(h.rev(), old);
}, locals));

test('Squash Commits… is refused when the branch has moved while the message was edited', () => withHarness(async h => {
  await act(h, 'squash', ['local 3', 'local 2']);

  h.write('late.txt', 'late\n');
  h.git('add', '.');
  h.git('commit', '-q', '-m', 'made meanwhile');
  const head = h.rev();

  ui.answer('Squash');
  stub.control.closeTab(stub.window.activeTextEditor!.document.uri);
  await settle();
  assert.equal(h.rev(), head);
  assert.equal(ui.messages().at(-1), 'Nothing was changed: the repository has changed in the meantime');
}, locals));

test('Squash Commits… of commits that are not adjacent keeps the proposed message when it is confirmed unchanged', () => withHarness(async h => {
  await act(h, 'squash', ['local 3', 'local 1']);
  ui.answer('Squash');
  stub.control.closeTab(stub.window.activeTextEditor!.document.uri);
  await settle();

  assert.deepEqual(h.subjects(), ['local 2', 'local 1', 'change a', 'add c', 'initial']);
  assert.equal(messageBody(h, 'HEAD~1'), 'local 1\n\nlocal 3');
  assert.equal(h.git('show', '--name-only', '--format=', 'HEAD~1'), 'l1.txt\nl3.txt');
  assert.deepEqual([h.exists('l1.txt'), h.exists('l2.txt'), h.exists('l3.txt')], [true, true, true]);
}, locals));

test('Squash Commits… is cancelled by emptying the message', () => withHarness(async h => {
  const old = h.rev();
  await act(h, 'squash', ['local 3', 'local 2']);
  const doc = stub.window.activeTextEditor!.document;
  fs.writeFileSync(doc.uri.fsPath, '');
  stub.control.closeTab(doc.uri);
  await settle();
  assert.equal(h.rev(), old);

  await act(h, 'squash', ['local 3']); // a single commit: nothing to squash
  assert.equal(h.rev(), old);
  assert.deepEqual(ui.messages(), []);
}, locals));

// =================================================================== interactive rebase dialog

/** Opens "Interactively Rebase from Here…" on a commit and returns the dialog with its state. */
async function rebaseDialog(h: Harness, from: string) {
  await act(h, 'interactiveRebase', [from]);
  const dialog = h.panel('idemGit.rebase');
  await dialog.send({ type: 'ready' });

  const state = dialog.last('state');
  const hash = (subject: string): string => state.commits.find((c: any) => c.subject === subject).hash;
  return { dialog, state, hash };
}

test('Interactively Rebase from Here… opens the rebase dialog with the commits up to HEAD', () => withHarness(async h => {
  const { dialog, state } = await rebaseDialog(h, 'local 1');
  assert.equal(dialog.panel.title, 'Rebasing Commits');
  assert.equal(state.branch, 'main');
  assert.deepEqual(state.commits.map((c: any) => c.subject), ['local 1', 'local 2', 'local 3']); // oldest first
  assert.equal(state.messages[state.commits[0].hash], 'local 1');

  // selecting a row loads its details, clicking a file opens the diff
  await dialog.send({ type: 'details', hash: state.commits[1].hash });
  assert.deepEqual(dialog.last('details').details.changes, [{ path: 'l2.txt', status: 'added' }]);
  await dialog.send({ type: 'diff', hash: state.commits[1].hash, change: { path: 'l2.txt', status: 'added' } });
  assert.equal(h.diffs()[0].title, `l2.txt (added ↔ ${short(state.commits[1].hash)})`);
}, locals));

test('Rebase dialog › Start Rebasing drops, rewords and squashes as arranged', () => withHarness(async h => {
  const { dialog, hash } = await rebaseDialog(h, 'change a');
  // what the dialog sends for: change a = pick, local 1 = reword, local 3 moved up and squashed into it, local 2 = drop
  await dialog.send({
    type: 'start', entries: [
      { action: 'pick', hash: hash('change a') },
      { action: 'pick', hash: hash('local 1') },
      { action: 'squash', hash: hash('local 3'), message: 'one and three\n\ntogether' },
      { action: 'drop', hash: hash('local 2') },
    ],
  });

  assert.equal(dialog.panel.disposed, true);
  assert.deepEqual(h.subjects(), ['one and three', 'change a', 'add c', 'initial']);
  assert.equal(messageBody(h), 'one and three\n\ntogether');
  assert.equal(h.git('show', '--name-only', '--format=', 'HEAD'), 'l1.txt\nl3.txt');
  assert.equal(h.exists('l2.txt'), false);
  assert.equal(h.rev('HEAD~1'), h.rev('origin/main')); // the picked commit is unchanged
  assert.equal(ui.last('message')!.title, 'Rebase successful');
  assert.deepEqual(ui.last('message')!.items, ['Undo']);
}, locals));

test('Rebase dialog › Start Rebasing rewords, reorders and fixes up, keeping local changes; Undo restores the branch', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  const old = h.rev();
  const first = await rebaseDialog(h, 'local 1');
  await first.dialog.send({
    type: 'start', entries: [
      { action: 'pick', hash: first.hash('local 3') },
      { action: 'reword', hash: first.hash('local 1'), message: 'first, renamed' },
      { action: 'fixup', hash: first.hash('local 2') },
    ],
  });

  assert.deepEqual(h.subjects().slice(0, 3), ['first, renamed', 'local 3', 'change a']);
  assert.equal(h.git('show', '--name-only', '--format=', 'HEAD'), 'l1.txt\nl2.txt');
  assert.equal(h.status(), ' M b.txt');
  assert.equal(h.git('stash', 'list'), '');

  ui.answer('Undo');
  const second = await rebaseDialog(h, 'local 3');
  await second.dialog.send({
    type: 'start', entries: [
      { action: 'drop', hash: second.hash('local 3') },
      { action: 'pick', hash: second.hash('first, renamed') },
    ],
  });
  assert.deepEqual(h.subjects().slice(0, 3), ['first, renamed', 'local 3', 'change a']); // undone
  assert.equal(h.status(), ' M b.txt');
  assert.notEqual(h.rev(), old);
}, locals));

test('Rebase dialog › a commit marked "edit" stops the rebase there; Continue finishes it', () => withHarness(async h => {
  const { dialog, hash } = await rebaseDialog(h, 'local 2');
  ui.answer('Continue');
  await dialog.send({ type: 'start', entries: [{ action: 'edit', hash: hash('local 2') }, { action: 'pick', hash: hash('local 3') }] });
  const stopped = ui.log.find(l => l.title === 'Rebase stopped for editing')!;
  assert.deepEqual(stopped.items, ['Continue', 'Abort']);
  assert.deepEqual(h.subjects().slice(0, 2), ['local 3', 'local 2']);
  assert.equal(fs.existsSync(path.join(h.root, '.git', 'rebase-merge')), false);
  assert.equal(h.branch(), 'main');
}, locals));

test('Rebase dialog › Cancel closes it; with changes made it asks before discarding them', () => withHarness(async h => {
  const old = h.rev();
  const { dialog } = await rebaseDialog(h, 'local 2');
  await dialog.send({ type: 'cancel', dirty: true }); // the question is dismissed: the dialog stays
  assert.equal(ui.last('message')!.title, 'Cancel Rebase');
  assert.deepEqual(ui.last('message')!.items, ['Discard']);
  assert.equal(dialog.panel.disposed, false);

  ui.answer('Discard');
  await dialog.send({ type: 'cancel', dirty: true });
  assert.equal(dialog.panel.disposed, true);

  const again = await rebaseDialog(h, 'local 2');
  await again.dialog.send({ type: 'cancel', dirty: false });
  assert.equal(again.dialog.panel.disposed, true);
  assert.equal(ui.messages().length, 2); // no further question
  assert.equal(h.rev(), old);
}, locals));

test('Interactively Rebase from Here… on the initial commit asks first and then rebases the whole branch', () => withHarness(async h => {
  await act(h, 'interactiveRebase', ['initial']); // not confirmed
  assert.equal(ui.last('message')!.title, 'Editing Initial Commit');
  assert.equal(stub.state.panels.length, 0);

  ui.answer('Edit');
  const { dialog, state, hash } = await rebaseDialog(h, 'initial');
  assert.deepEqual(state.commits.map((c: any) => c.subject), ['initial', 'add c', 'change a']);
  await dialog.send({
    type: 'start', entries: [
      { action: 'reword', hash: hash('initial'), message: 'the beginning' },
      { action: 'pick', hash: hash('add c') },
      { action: 'pick', hash: hash('change a') },
    ],
  });
  assert.deepEqual(h.subjects(), ['change a', 'add c', 'the beginning']);
}));

test('Interactively Rebase from Here… is refused outside the current branch and across merge commits', () => withHarness(async h => {
  await act(h, 'interactiveRebase', ['side']);
  assert.deepEqual(ui.messages(), ['The commit is not in the current branch']);

  await act(h, 'interactiveRebase', ['change a']);
  assert.equal(ui.messages().at(-1), 'Interactive rebase is not available: the selected range contains merge commits');

  await act(h, 'interactiveRebase', ['merged feature']);
  assert.equal(ui.messages().at(-1), 'The selected commit has 2 parents');
  assert.equal(stub.state.panels.length, 0);
}, { setup: ({ git, write }) => {
  git('merge', '-q', '--no-ff', '-m', 'merged feature', 'feature');
  git('checkout', '-q', '-b', 'side', 'v1');
  write('s.txt', 's\n');
  git('add', '.');
  git('commit', '-qm', 'side');
  git('checkout', '-q', 'main');
} }));

// =================================================================== commit menu: push, rebase

test('Log: every commit tells whether the upstream of the current branch has it already', () => withHarness(async h => {
  // commits of other branches are not in question: there is no pushing up to them
  const pushed = async () => Object.fromEntries(
    (await loadPage(h)).commits.filter((c: any) => c.inHead).map((c: any) => [c.subject, !!c.pushed]),
  );
  const all = await pushed();
  assert.deepEqual([all['local 3'], all['local 2'], all['local 1']], [false, false, false]);
  assert.deepEqual(Object.entries(all).filter(([s]) => !s.startsWith('local ')).map(([, p]) => p).filter(p => !p), []);

  // pushed up to "local 2": only "local 3" is left to push
  h.git('push', '-q', 'origin', 'HEAD~1:main');
  await h.refresh();
  const after = await pushed();
  assert.deepEqual([after['local 3'], after['local 2'], after['local 1']], [false, true, true]);

  // a branch without an upstream has everything to push
  h.git('checkout', '-q', '-b', 'fresh');
  await h.refresh();
  assert.deepEqual(Object.values(await pushed()).filter(Boolean), []);
}, locals));

test('Push All up to Here… opens the push dialog for the commits up to the selected one and pushes them', () => withHarness(async h => {
  const [c] = await act(h, 'pushUpTo', ['local 2']);
  const dialog = h.panel('idemGit.push');
  await dialog.send({ type: 'ready' });
  const state = dialog.last('state');
  assert.equal(state.source, 'main');
  assert.equal(state.remote, 'origin');
  assert.equal(state.target, 'main');
  assert.deepEqual(state.commits.map((x: any) => x.subject), ['local 2', 'local 1']);

  await dialog.send({ type: 'push', force: false });
  assert.equal(h.git({ cwd: h.origin }, 'rev-parse', 'main'), c.hash);
  assert.deepEqual(h.subjects('origin/main').slice(0, 2), ['local 2', 'local 1']);
  assert.equal(h.subjects()[0], 'local 3'); // still local
  assert.equal(dialog.panel.disposed, true);
  assert.deepEqual(ui.messages(), ['Pushed 2 commits to origin/main']);
}, locals));

test('Rebase onto (a commit without a branch or tag) rebases the current branch onto it', () => withHarness(async h => {
  const [c] = await act(h, 'rebaseOntoCommit', ['change a']);
  assert.equal(h.branch(), 'feature');
  assert.deepEqual(h.subjects(), ['feature work', 'change a', 'add c', 'initial']);
  assert.equal(h.rev('HEAD~1'), c.hash);
  assert.deepEqual(ui.messages(), [`Rebased feature onto ${c.hash}`]);
}, { setup: ({ git }) => git('checkout', '-q', 'feature') }));

test('Interactively Rebase onto… (a commit) opens the rebase dialog for the commits that are not in it', () => withHarness(async h => {
  const before = h.rev();
  const [c] = await act(h, 'rebaseInteractivelyOntoCommit', ['change a']);
  const dialog = h.panel('idemGit.rebase');
  await dialog.send({ type: 'ready' });
  const state = dialog.last('state');
  assert.equal(state.onto, c.hash);
  assert.deepEqual(state.commits.map((x: any) => x.subject), ['feature work']);
  assert.equal(h.rev(), before);
}, { setup: ({ git }) => git('checkout', '-q', 'feature') }));

test('Rebase onto (a commit) is not possible with a detached HEAD', () => withHarness(async h => {
  await act(h, 'rebaseOntoCommit', ['change a']);
  assert.deepEqual(ui.messages(), ['Rebase is not possible in the detached HEAD state']);
  assert.equal(h.rev(), h.rev('feature'));
}, { setup: ({ git }) => git('checkout', '-q', '--detach', 'feature') }));

test('Merge into (a commit without a branch or tag) merges it into the current branch', () => withHarness(async h => {
  const [c] = await act(h, 'mergeCommit', ['change a']);
  assert.equal(h.branch(), 'feature');
  assert.equal(h.rev('HEAD^2'), c.hash);
  assert.equal(h.subjects()[0], `Merge commit '${c.hash}' into feature`);
  assert.deepEqual(ui.messages(), [`Merged ${c.hash} into feature`]);
}, { setup: ({ git }) => git('checkout', '-q', 'feature') }));

test('Merge into and Rebase onto take the commit by the branch or tag the menu names it by', () => withHarness(async h => {
  h.git('tag', 'on-main', 'main');
  await act(h, 'mergeCommit', ['change a'], { ref: 'refs/heads/main' });
  assert.equal(h.subjects()[0], "Merge branch 'main' into feature");

  h.git('reset', '-q', '--hard', 'HEAD~1');
  await act(h, 'mergeCommit', ['change a'], { ref: 'refs/tags/on-main' });
  assert.equal(h.subjects()[0], "Merge tag 'on-main' into feature");

  h.git('reset', '-q', '--hard', 'HEAD~1');
  await act(h, 'rebaseOntoCommit', ['change a'], { ref: 'refs/heads/main' });
  assert.deepEqual(ui.messages(), ['Merged main into feature', 'Merged on-main into feature', 'Rebased feature onto main']);
}, { setup: ({ git }) => git('checkout', '-q', 'feature') }));

test("Compare with 'branch' opens a tab with the commits that only the commit or only HEAD has", () => withHarness(async h => {
  const c = await commit(h, 'change a');
  await h.log.send({ type: 'action', id: 'compareWithHead', repo: h.root, commits: [c], name: 'main', base: 'feature' });
  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, 'main ↔ feature');
  assert.equal(tab.kind, 'compare');
  assert.deepEqual([tab.filter, tab.sides], [{ range: 'main...feature' }, ['main', 'feature']]);

  // a commit without a branch or tag is told by its hash
  await h.log.send({ type: 'action', id: 'compareWithHead', repo: h.root, commits: [c] });
  assert.equal(h.log.last('openTab').tab.title, `${c.hash.slice(0, 8)} ↔ feature`);
}, { setup: ({ git }) => git('checkout', '-q', 'feature') }));

// =================================================================== changed files of a commit

test('Changed file › Open File (F4) opens the working tree file', () => withHarness(async h => {
  await fileAct(h, 'openFile', 'add c', { path: 'src/c.ts', status: 'added' });
  const doc = stub.window.activeTextEditor!.document;
  assert.equal(doc.uri.scheme, 'file');
  assert.equal(doc.uri.fsPath, h.abs('src/c.ts'));
}));

test('Changed file › Open File at Commit shows the file as of the commit', () => withHarness(async h => {
  const c = await fileAct(h, 'openRepositoryVersion', 'initial', { path: 'a.txt', status: 'added' }, { path: 'b.txt', status: 'added' });
  assert.deepEqual(stub.window.visibleTextEditors.map(e => query(e.document.uri)), [
    { repo: h.root, rev: c.hash, path: 'a.txt' }, { repo: h.root, rev: c.hash, path: 'b.txt' },
  ]);
  assert.equal(stub.window.visibleTextEditors[0].document.getText(), A1);
}));

test('Changed file › Open File at Commit of a deleted file shows it as of the parent commit', () => withHarness(async h => {
  const c = await fileAct(h, 'openRepositoryVersion', 'remove b', { path: 'b.txt', status: 'deleted' });
  const doc = stub.window.activeTextEditor!.document;
  assert.equal(query(doc.uri).rev, c.parents[0]);
  assert.equal(doc.getText(), 'b1\n');
}, { setup: ({ git }) => {
  git('rm', '-q', 'b.txt');
  git('commit', '-qm', 'remove b');
} }));

test('Changed file › Compare with Local compares the version of the commit with the working tree', () => withHarness(async h => {
  const c = await fileAct(h, 'compareFileWithLocal', 'add c', { path: 'a.txt', status: 'modified' });
  const [d] = h.diffs();
  assert.equal(d.title, `a.txt (${short(c.hash)} ↔ Local)`);
  assert.deepEqual(query(d.left), { repo: h.root, rev: c.hash, path: 'a.txt' });
  assert.equal(d.right.fsPath, h.abs('a.txt'));
  assert.equal(d.right.scheme, 'file');
}));

test('Changed file › Compare Before with Local compares the version before the commit with the working tree', () => withHarness(async h => {
  const c = await fileAct(h, 'compareBeforeWithLocal', 'change a', { path: 'a.txt', status: 'modified' });
  const [d] = h.diffs();
  assert.equal(d.title, `a.txt (${short(c.parents[0])} ↔ Local)`);
  assert.equal(query(d.left).rev, c.parents[0]);
  assert.equal(d.right.fsPath, h.abs('a.txt'));

  // the first commit has no "before"
  await fileAct(h, 'compareBeforeWithLocal', 'initial', { path: 'a.txt', status: 'added' });
  assert.equal(h.diffs().length, 1);
}));

test('Changed file › Compare Before with Local of a renamed file takes the old name on the left', () => withHarness(async h => {
  const c = await fileAct(h, 'compareBeforeWithLocal', 'rename a', { path: 'renamed.txt', oldPath: 'a.txt', status: 'renamed' });
  const [d] = h.diffs();
  assert.deepEqual(query(d.left), { repo: h.root, rev: c.parents[0], path: 'a.txt' });
  assert.equal(d.right.fsPath, h.abs('renamed.txt'));
}, { setup: ({ git }) => {
  git('mv', 'a.txt', 'renamed.txt');
  git('commit', '-q', '-m', 'rename a');
} }));

test('Changed file › Revert Selected Changes undoes the change of the commit in the working tree', () => withHarness(async h => {
  const c = await fileAct(h, 'revertChanges', 'change a', { path: 'a.txt', status: 'modified' });
  assert.equal(h.read('a.txt'), A1);
  assert.equal(h.status(), ' M a.txt'); // not staged, not committed
  assert.equal(h.rev(), c.hash);
  assert.equal(stub.state.statusMessages.at(-1), `Reverted 1 change from ${short(c.hash)}`);
}));

test('Changed file › Revert Selected Changes reverts only the selected files of the commit', () => withHarness(async h => {
  await fileAct(h, 'revertChanges', 'two files', { path: 'b.txt', status: 'modified' });
  assert.equal(h.read('b.txt'), 'b1\n');
  assert.equal(h.exists('n.txt'), true);
  assert.equal(h.status(), ' M b.txt');

  // an added file is removed again
  await fileAct(h, 'revertChanges', 'two files', { path: 'n.txt', status: 'added' });
  assert.equal(h.exists('n.txt'), false);
}, { setup: ({ git, write }) => {
  write('b.txt', 'b1\nb2\n');
  write('n.txt', 'n\n');
  git('add', '.');
  git('commit', '-qm', 'two files');
} }));

test('Changed file › Cherry-Pick Selected Changes applies the change of the commit to the working tree', () => withHarness(async h => {
  const c = await fileAct(h, 'cherryPickChanges', 'feature work', { path: 'f.txt', status: 'added' });
  assert.equal(h.read('f.txt'), 'feature\n');
  assert.equal(h.status(), '?? f.txt');
  assert.deepEqual(h.subjects(), ['change a', 'add c', 'initial']);
  assert.equal(stub.state.statusMessages.at(-1), `Applied 1 change from ${short(c.hash)}`);
}));

test('Changed file › Cherry-Pick Selected Changes merges the change into a file that differs on this branch', () => withHarness(async h => {
  await fileAct(h, 'cherryPickChanges', 'feature a', { path: 'a.txt', status: 'modified' });
  assert.equal(h.read('a.txt'), 'a1 changed\na2\na3\na4\na5\na6\na7\na8 feature\n');
  assert.equal(h.status(), ' M a.txt');
  assert.deepEqual(ui.messages(), []);
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('a.txt', 'a1\na2\na3\na4\na5\na6\na7\na8 feature\n');
  git('commit', '-qam', 'feature a');
  git('checkout', '-q', 'main');
} }));

test('Changed file › Cherry-Pick and Revert Selected Changes apply to a file with local edits elsewhere in it; edits in the way are told', () => withHarness(async h => {
  h.write('a.txt', 'a1 changed\na2\na3\nlocal\na5\na6\na7\na8\n');
  await h.refresh();

  // the change of the commit (the last line) is away from the local edit
  await fileAct(h, 'cherryPickChanges', 'feature a', { path: 'a.txt', status: 'modified' });
  assert.deepEqual(ui.messages(), []);
  assert.equal(h.read('a.txt'), 'a1 changed\na2\na3\nlocal\na5\na6\na7\na8 feature\n');

  // the change of this commit (the first line) has the local edit among the lines it relies on
  await fileAct(h, 'revertChanges', 'change a', { path: 'a.txt', status: 'modified' });
  assert.equal(ui.messages()[0], 'Could not revert the changes: The local changes of a.txt are in the way: the changes of the commit do not fit the file as it is now. Commit, stash or discard the local changes first.');
  assert.equal(h.read('a.txt'), 'a1 changed\na2\na3\nlocal\na5\na6\na7\na8 feature\n');
  assert.equal(h.status(), ' M a.txt');
}, { setup: ({ git, write }) => {
  git('checkout', '-q', 'feature');
  write('a.txt', 'a1\na2\na3\na4\na5\na6\na7\na8 feature\n');
  git('commit', '-qam', 'feature a');
  git('checkout', '-q', 'main');
} }));

test('Changed file › Revert Selected Changes works on a file that was only touched', () => withHarness(async h => {
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(h.abs('a.txt'), later, later);
  await fileAct(h, 'revertChanges', 'change a', { path: 'a.txt', status: 'modified' });
  assert.deepEqual(ui.messages(), []);
  assert.equal(h.read('a.txt'), A1);
}));

test('Changed file › Restore from Commit overwrites the working tree file with the version of the commit', () => withHarness(async h => {
  // not confirmed: the file stays as it is
  const before = h.read('a.txt');
  const c = await fileAct(h, 'getFromRevision', 'initial', { path: 'a.txt', status: 'added' });
  assert.equal(ui.last('message')!.title, 'Restore from Commit');
  assert.equal(ui.last('message')!.detail, `a.txt will be overwritten with the content from ${short(c.hash)}; uncommitted changes will be lost.`);
  assert.equal(h.read('a.txt'), before);

  ui.answer('Restore');
  await fileAct(h, 'getFromRevision', 'initial', { path: 'a.txt', status: 'added' });
  assert.equal(h.read('a.txt'), A1);
  assert.equal(h.status(), ' M a.txt');

  // a file from another branch that does not exist here
  const asked = ui.messages().length;
  await fileAct(h, 'getFromRevision', 'feature work', { path: 'f.txt', status: 'added' });
  assert.equal(ui.messages().length, asked);   // nothing is overwritten: no question
  assert.equal(h.read('f.txt'), 'feature\n');
  assert.equal(h.commit.last('state') !== undefined, true);
  assert.deepEqual(h.changes(), ['modified a.txt', 'untracked f.txt']);
}));

test('Changed file › Restore from Commit of a file the commit deleted removes it', () => withHarness(async h => {
  h.git('checkout', '-q', 'HEAD~1', '--', 'b.txt'); // the file is back in the working tree
  assert.equal(h.exists('b.txt'), true);

  const c = await fileAct(h, 'getFromRevision', 'remove b', { path: 'b.txt', status: 'deleted' });
  assert.equal(ui.last('message')!.detail, `b.txt does not exist in ${short(c.hash)} and will be moved to the trash.`);
  assert.equal(h.exists('b.txt'), true);

  ui.answer('Restore');
  await fileAct(h, 'getFromRevision', 'remove b', { path: 'b.txt', status: 'deleted' });
  assert.equal(h.exists('b.txt'), false);
}, { setup: ({ git }) => {
  git('rm', '-q', 'b.txt');
  git('commit', '-qm', 'remove b');
} }));

test('Changed file › Restore from Commit Before makes the files what they were before the commit', () => withHarness(async h => {
  // not confirmed: the files stay as they are
  const c = await fileAct(h, 'getFromBefore', 'change a', { path: 'a.txt', status: 'modified' });
  assert.equal(ui.last('message')!.title, 'Restore from Commit');
  assert.equal(
    ui.last('message')!.detail,
    `a.txt will be overwritten with the content from ${short(c.parents[0])}; uncommitted changes will be lost.`,
  );
  assert.equal(h.read('a.txt'), A2);

  ui.answer('Restore');
  await fileAct(h, 'getFromBefore', 'change a', { path: 'a.txt', status: 'modified' });
  assert.equal(h.read('a.txt'), A1);
  assert.equal(h.status(), ' M a.txt');

  // a file the commit added did not exist before it
  ui.answer('Restore');
  const add = await fileAct(h, 'getFromBefore', 'add c', { path: 'src/c.ts', status: 'added' });
  assert.equal(ui.last('message')!.detail, `src/c.ts does not exist in ${short(add.parents[0])} and will be moved to the trash.`);
  assert.equal(h.exists('src/c.ts'), false);

  // nor did anything before the first commit
  ui.answer('Restore');
  const root = await fileAct(h, 'getFromBefore', 'initial', { path: 'b.txt', status: 'added' });
  assert.equal(ui.last('message')!.detail, `b.txt does not exist in the commit before ${short(root.hash)} and will be moved to the trash.`);
  assert.equal(h.exists('b.txt'), false);
}));

test('Changed file › Restore from Commit Before brings back a deleted file and undoes a rename', () => withHarness(async h => {
  const asked = ui.messages().length;
  await fileAct(h, 'getFromBefore', 'remove b', { path: 'b.txt', status: 'deleted' });
  assert.equal(ui.messages().length, asked); // nothing is overwritten: no question
  assert.equal(h.read('b.txt'), 'b1\n');

  ui.answer('Restore');
  await fileAct(h, 'getFromBefore', 'rename a', { path: 'renamed.txt', oldPath: 'a.txt', status: 'renamed' });
  assert.equal(h.read('a.txt'), A2);
  assert.equal(h.exists('renamed.txt'), false);
}, { setup: ({ git }) => {
  git('mv', 'a.txt', 'renamed.txt');
  git('commit', '-q', '-m', 'rename a');
  git('rm', '-q', 'b.txt');
  git('commit', '-qm', 'remove b');
} }));

test('Changed file › Restore from Commit Before of a file several commits changed goes back before the oldest of them', () => withHarness(async h => {
  const newest = await commit(h, 'change a');
  const change = { path: 'a.txt', status: 'modified' };
  ui.answer('Restore');
  await h.log.send({
    type: 'action',
    id: 'getFromBefore',
    repo: h.root,
    commits: [newest],
    changes: [change],
    files: [{ change, commit: newest, from: h.rev('HEAD~2') }],
  });

  assert.equal(h.read('a.txt'), h.git('show', 'HEAD~2:a.txt') + '\n');
}, { setup: ({ git, write }) => {
  write('a.txt', 'a0\n');
  git('commit', '-qam', 'older a');
  write('a.txt', 'a1 changed\na2\na3\na4\na5\na6\na7\na8\n');
  git('commit', '-qam', 'change a');
} }));

test('Changed file › History Up to Here opens the history of the file up to the commit', () => withHarness(async h => {
  const c = await fileAct(h, 'fileHistory', 'add c', { path: 'a.txt', status: 'modified' });
  const { tab } = h.log.last('openTab');
  assert.equal(tab.title, 'History: a.txt');
  assert.equal(tab.kind, 'history');
  assert.deepEqual(tab.filter, { paths: ['a.txt'], follow: true, range: c.hash });
  assert.deepEqual(subjectsOf(await loadPage(h, tab.filter, { tab: tab.id })), ['initial']); // "change a" came later

  await fileAct(h, 'fileHistory', 'add c', { path: 'src/c.ts', status: 'added' });
  assert.equal(h.log.last('openTab').tab.title, 'History: c.ts');
}));

test('Changed file › Annotate opens the version of the commit with annotations', () => withHarness(async h => {
  const c = await fileAct(h, 'annotate', 'change a', { path: 'a.txt', status: 'modified' });
  const editor = stub.window.activeTextEditor!;
  assert.deepEqual(query(editor.document.uri), { repo: h.root, rev: c.hash, path: 'a.txt' });
  assert.deepEqual(stub.control.executed('setContext').filter(a => a[0] === 'idemGit.annotated').at(-1), ['idemGit.annotated', true]);
  const decorated = [...editor.decorations.values()].flat();
  assert.equal(decorated.length >= 8, true, 'every line is annotated');
  assert.deepEqual(ui.messages(), []);
}));

// =================================================================== several repositories

/**
 * A second repository `lib` nested in the working copy, with "lib one" (one.txt, between "initial" and "add c")
 * and "lib two" (two.txt, between "feature work" and "change a") on main, by Olga.
 */
const twoRepos: Fixture = {
  setup: ({ root }) => {
    const lib = path.join(root, 'lib');
    fs.mkdirSync(lib);

    const git = (date: number, ...args: string[]) => execFileSync('git', args, {
      cwd: lib,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Olga',
        GIT_AUTHOR_EMAIL: 'olga@example.com',
        GIT_AUTHOR_DATE: `${date} +0000`,
        GIT_COMMITTER_DATE: `${date} +0000`,
      },
    });

    git(0, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(lib, 'one.txt'), 'one\n');
    git(0, 'add', '.');
    git(1700000000 + 5400, 'commit', '-q', '-m', 'lib one');

    fs.writeFileSync(path.join(lib, 'two.txt'), 'two\n');
    git(0, 'add', '.');
    git(1700000000 + 12600, 'commit', '-q', '-m', 'lib two');
  },
};

const libOf = (h: Harness) => path.join(h.root, 'lib');

/** Loads a page of the log over both repositories. */
async function loadBoth(
  h: Harness,
  filter: Record<string, unknown> = {},
  o: { skip?: [number, number]; count?: number } = {},
): Promise<any> {
  const [a, b] = o.skip ?? [0, 0];

  return loadLog(h, { append: a + b > 0, parts: [
    { repo: h.root, filter, skip: a, count: o.count ?? 100 },
    { repo: libOf(h), filter, skip: b, count: o.count ?? 100 },
  ] });
}

test('With several repositories the log lists the commits of all of them together, newest first', () => withHarness(async h => {
  assert.deepEqual(h.log.last('init').repos.map((r: any) => r.name).sort(), ['lib', 'work']);

  const all = await loadBoth(h);
  assert.deepEqual(subjectsOf(all), ['change a', 'lib two', 'feature work', 'add c', 'lib one', 'initial']);
  assert.equal(all.hasMore, false);

  // every commit says which repository it is from
  assert.deepEqual(all.commits.map((c: any) => path.basename(c.repo)), ['work', 'lib', 'work', 'work', 'lib', 'work']);

  // one repository alone, as the Repository filter asks for it
  const lib = await loadLog(h, { parts: [{ repo: libOf(h), filter: {}, skip: 0, count: 100 }] });
  assert.deepEqual(subjectsOf(lib), ['lib two', 'lib one']);

  // filters apply to every repository
  assert.deepEqual(subjectsOf(await loadBoth(h, { users: ['Olga'] })), ['lib two', 'lib one']);
  assert.deepEqual(subjectsOf(await loadBoth(h, { text: 'one' })), ['lib one']);
  // a branch that only one repository has
  assert.deepEqual(subjectsOf(await loadBoth(h, { branches: ['feature'] })), ['feature work', 'add c', 'initial']);
}, twoRepos));

test('With several repositories further pages continue each repository where the last page stopped', () => withHarness(async h => {
  // two commits per repository: the list ends where the first repository runs out of loaded commits
  const first = await loadBoth(h, {}, { count: 2 });
  assert.deepEqual(subjectsOf(first), ['change a', 'lib two', 'feature work']);
  assert.equal(first.hasMore, true);
  assert.equal(first.append, false);

  const second = await loadBoth(h, {}, { skip: [2, 1], count: 2 });
  assert.deepEqual(subjectsOf(second), ['add c', 'lib one', 'initial']);
  assert.equal(second.append, true);

  const third = await loadBoth(h, {}, { skip: [4, 2], count: 2 });
  assert.deepEqual(subjectsOf(third), []);
  assert.equal(third.hasMore, false);
}, twoRepos));

test('With several repositories the filter popups and Go To look in all of them', () => withHarness(async h => {
  const repos = [h.root, libOf(h)];
  ui.answer([]);
  await pick(h, 'users', { repos });
  assert.deepEqual(ui.last('quickPick')!.items.sort(), ['Olga', 'Tester', 'me']);

  // the path tree has one root per repository
  await pick(h, 'paths', { repos });
  const page = h.panel('idemGit.paths');
  await page.send({ type: 'ready' });
  const trees = page.last('state').repos;
  assert.deepEqual(trees.map((r: any) => r.root), repos);
  assert.ok(trees[1].files.includes('two.txt'));
  assert.ok(!trees[0].files.some((f: string) => f.endsWith('two.txt')), 'a nested repository keeps its files to itself');

  const libHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: libOf(h), encoding: 'utf8' }).trim();
  ui.answer(libHead.slice(0, 10));
  await pick(h, 'goto', { repos });
  assert.deepEqual(
    h.log.last('reveal'),
    { type: 'reveal', tab: 'main', repo: libOf(h), hash: libHead, label: `Commit or reference '${libHead.slice(0, 10)}'` },
  );

  ui.answer('v1');
  await pick(h, 'goto', { repos });
  assert.deepEqual(
    h.log.last('reveal'),
    { type: 'reveal', tab: 'main', repo: h.root, hash: h.rev('v1'), label: "Commit or reference 'v1'" },
  );
}, twoRepos));

test('Go To looks in the repositories that the log filters out too, after the ones it shows', () => withHarness(async h => {
  const libHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: libOf(h), encoding: 'utf8' }).trim();
  const label = `Commit or reference '${libHead.slice(0, 10)}'`;

  // the Repository filter shows the outer repository only
  ui.answer(libHead.slice(0, 10));
  await pick(h, 'goto', { repos: [h.root] });
  assert.deepEqual(h.log.last('reveal'), { type: 'reveal', tab: 'main', repo: libOf(h), hash: libHead, label });

  // the log lacks the commit and says so: resetting the filters is offered
  ui.answer('View and Reset Filters');
  await h.log.send({ type: 'revealFailed', tab: 'main', repo: libOf(h), hash: libHead, label, filtered: true });
  assert.equal(ui.last('message')!.title, `${label} doesn't match the filters`);
  assert.deepEqual(h.log.last('reveal'), { type: 'reveal', tab: 'main', repo: libOf(h), hash: libHead, label, resetFilters: true });

  // a name that both have is the one of a repository that is shown
  ui.answer('main');
  await pick(h, 'goto', { repo: libOf(h), repos: [libOf(h)] });
  assert.deepEqual([h.log.last('reveal').repo, h.log.last('reveal').hash], [libOf(h), libHead]);
  ui.answer('main');
  await pick(h, 'goto', { repos: [h.root] });
  assert.deepEqual([h.log.last('reveal').repo, h.log.last('reveal').hash], [h.root, h.rev('main')]);

  // a history has its repository only
  await fileAct(h, 'fileHistory', 'add c', { path: 'a.txt', status: 'modified' });
  const history = h.log.last('openTab').tab.id;
  h.log.clear();
  ui.answer(libHead.slice(0, 10));
  await pick(h, 'goto', { tab: history, repos: [h.root] });
  assert.equal(h.log.last('reveal'), undefined);
  assert.equal(ui.last('message')!.title, `${label} not found`);
}, twoRepos));

test('The Git Log is told which repository the status bar names, for Current of the Repository filter', () => withHarness(async h => {
  await h.open('a.txt');
  await h.log.send({ type: 'ready' });
  assert.equal(h.log.last('init').active, h.root);
  assert.equal(h.log.last('activeRepo'), undefined);

  // the current repository follows the active editor
  await h.open('lib/one.txt');
  assert.deepEqual(h.log.last('activeRepo'), { type: 'activeRepo', root: libOf(h) });

  // another file of the same repository is no news
  await h.open('lib/two.txt');
  assert.equal(h.log.posted('activeRepo').length, 1);

  await h.open('a.txt');
  assert.deepEqual(h.log.last('activeRepo'), { type: 'activeRepo', root: h.root });
}, twoRepos));

test('Merging logs keeps the order of each log and stops where a log with more commits runs out', () => {
  const log = (name: string, dates: number[], hasMore = false) => ({
    commits: dates.map(d => ({ id: `${name}${d}`, commitDate: d })),
    hasMore,
  });
  const ids = (r: { commits: { id: string }[] }) => r.commits.map(c => c.id).join(' ');

  const done = mergeLogs([log('a', [9, 7, 3]), log('b', [8, 4]), log('c', [])]);
  assert.equal(ids(done), 'a9 b8 a7 b4 a3');
  assert.equal(done.hasMore, false);

  // a has more commits after a7: they may be newer than b4, which waits for the next page
  const partial = mergeLogs([log('a', [9, 7], true), log('b', [8, 4])]);
  assert.equal(ids(partial), 'a9 b8 a7');
  assert.equal(partial.hasMore, true);

  // an older commit listed before a newer one (date order follows the parents) stays where its log has it
  assert.equal(ids(mergeLogs([log('a', [5, 9, 2]), log('b', [6])])), 'b6 a5 a9 a2');

  // one log passes through unchanged
  assert.deepEqual(mergeLogs([log('a', [2, 1], true)]), log('a', [2, 1], true));
});

// =================================================================== local changes around a rewrite, Undo

/** "set x" and "set y" both change the first line of a.txt: dropping the first makes the second conflict. */
const stacked: Fixture = {
  setup: ({ git, write }) => {
    write('a.txt', A2.replace('a1 changed', 'x'));
    git('commit', '-qam', 'set x');
    write('a.txt', A2.replace('a1 changed', 'y'));
    git('commit', '-qam', 'set y');
  },
};

test('Drop Commit that stops on conflicts keeps the local changes stashed and restores them after Abort', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  const old = h.rev();
  ui.answer('Drop');
  await act(h, 'drop', ['set x']);
  const stopped = ui.log.find(l => l.title.startsWith('Rebase stopped due to conflicts'))!;
  assert.equal(stopped.title, 'Rebase stopped due to conflicts. Local changes are stashed and will be restored afterwards.');
  assert.deepEqual(stopped.items, ['Abort', 'View Stash']);
  assert.equal(h.read('b.txt'), 'b1\n');
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: Uncommitted changes before Dropping commits');
  assert.equal(h.commit.last('state').state.repos[0].savedChanges, 'auto');

  ui.answer('Abort');
  await h.run('idemGit.abortOperation', h.root);
  await settle();
  assert.equal(h.rev(), old);
  assert.equal(h.read('b.txt'), 'b1\nlocal\n');
  assert.equal(h.git('stash', 'list'), '');
  assert.equal(h.commit.last('state').state.repos[0].savedChanges, undefined);
}, stacked));

test('Drop Commit that stops on conflicts restores the local changes after Continue', () => withHarness(async h => {
  h.write('b.txt', 'b1\nlocal\n');
  await h.refresh();

  ui.answer('Drop');
  await act(h, 'drop', ['set x']);

  h.write('a.txt', A2.replace('a1 changed', 'y'));
  h.git('add', 'a.txt');
  await h.refresh();
  await h.run('idemGit.continueOperation', h.root);
  await settle();

  assert.deepEqual(h.subjects().slice(0, 2), ['set y', 'change a']);
  assert.equal(h.status(), ' M b.txt');
  assert.equal(h.read('b.txt'), 'b1\nlocal\n');
  assert.equal(h.git('stash', 'list'), '');
}, stacked));

test('Drop Commit whose local changes cannot be restored says so, without a success message', () => withHarness(async h => {
  h.write('b.txt', 'bx local\n');
  await h.refresh();

  ui.answer('Drop');
  await act(h, 'drop', ['set bx']);
  assert.deepEqual(h.subjects().slice(0, 2), ['change a', 'add c']);
  const warning = ui.log.find(l => l.title.startsWith('Local changes were not restored'))!;
  assert.match(warning.title, /^Local changes were not restored after Dropping commits: unstashing them left conflicts\. They are still in the stash\./);
  assert.deepEqual(warning.items, ['Resolve…', 'View Stash']);
  assert.equal(h.git('stash', 'list', '--format=%gs'), 'On main: Uncommitted changes before Dropping commits');
  assert.ok(!ui.messages().some(m => m.startsWith('Dropped')));

  // there is no Undo over half-restored files, but it says where the branch was
  assert.ok(ui.messages().some(m => /^main was at [0-9a-f]{8} before the commit was dropped: reset to that commit to take this back/.test(m)));
}, { setup: ({ git, write }) => {
  write('b.txt', 'bx\n');
  git('commit', '-qam', 'set bx');
} }));

test('Undo of an old notification is refused once the branch has moved on', () => withHarness(async h => {
  let undo!: (v: string) => void;
  ui.answer('Drop', () => new Promise<string>(r => { undo = r; }));
  await act(h, 'drop', ['local 3']);
  assert.equal(ui.last('message')!.title, 'Dropped 1 commit');

  h.write('later.txt', 'later\n');
  h.git('add', '.');
  h.git('commit', '-q', '-m', 'made after the drop');

  const head = h.rev();
  undo('Undo');
  await settle();
  assert.equal(h.rev(), head);
  assert.deepEqual(h.subjects().slice(0, 2), ['made after the drop', 'local 2']);
  assert.equal(ui.messages().at(-1), 'Cannot undo: the repository has already been changed');
}, locals));

// =================================================================== the sections of a comparison

test('A comparison lists the commits of its first branch, then those of the second one, under a header each', () => {
  // as they are loaded: by date, the two branches mixed
  const loaded = [{ id: 'm2', side: 1 }, { id: 'f2', side: 0 }, { id: 'f1', side: 0 }, { id: 'm1', side: 1 }, { id: 'f0', side: 0 }] as const;
  const commits = sortBySide([...loaded]);
  assert.deepEqual(commits.map(c => c.id), ['f2', 'f1', 'f0', 'm2', 'm1']);

  const sections = layoutSections(['feature', 'main'], commits, []);
  assert.deepEqual(sections.map(s => [s.name, s.other, s.start, s.count]), [['feature', 'main', 0, 3], ['main', 'feature', 3, 2]]);
  assert.deepEqual([sectionOf(sections, 2), sectionOf(sections, 3)], [0, 1]);

  const rows = (s: typeof sections, more: boolean) => Array.from({ length: listLength(s, commits.length, more) }, (_, i) => {
    const row = rowAt(s, commits.length, i);
    return row.kind === 'commit' ? commits[row.commit].id : row.kind === 'section' ? `[${s[row.section].name}]` : '…';
  });
  assert.deepEqual(rows(sections, true), ['[feature]', 'f2', 'f1', 'f0', '[main]', 'm2', 'm1', '…']);
  assert.deepEqual(commits.map((_, i) => listIndexOf(sections, i)), [1, 2, 3, 5, 6]);

  // the keys go past the headers: down from the last commit of a section, up from the first one, and stay at the ends
  const near = (s: typeof sections, index: number, dir: 1 | -1) => commits[commitNear(s, commits.length, index, dir)!]?.id;
  assert.deepEqual([near(sections, 4, 1), near(sections, 4, -1), near(sections, 0, -1), near(sections, 99, 1)], ['m2', 'f0', 'f2', 'm1']);

  // a collapsed section keeps its header, and its commits are no rows
  const collapsed = layoutSections(['feature', 'main'], commits, [true]);
  assert.deepEqual(rows(collapsed, false), ['[feature]', '[main]', 'm2', 'm1']);
  assert.deepEqual(commits.map((_, i) => listIndexOf(collapsed, i)), [-1, -1, -1, 2, 3]);
  assert.equal(near(collapsed, 0, 1), 'm2');
  assert.equal(commitNear(layoutSections(['feature', 'main'], commits, [true, true]), commits.length, 0, 1), undefined);

  // a branch without commits of its own has its header still
  const ahead = layoutSections(['feature', 'main'], commits.slice(0, 3), []);
  assert.deepEqual(rows(ahead, false), ['[feature]', 'f2', 'f1', 'f0', '[main]']);

  // a tab without sections has its commits as rows
  assert.deepEqual([listLength(undefined, 5, true), rowAt(undefined, 5, 4), rowAt(undefined, 5, 5)], [6, { kind: 'commit', commit: 4 }, { kind: 'more' }]);
  assert.deepEqual([listIndexOf(undefined, 4), commitNear(undefined, 5, 7, 1)], [4, 4]);
});

test('The header of a section of a comparison tells how many commits its branch has that the other one lacks', () => {
  const [feature, main] = layoutSections(['feature', 'main'], [{ side: 0 }, { side: 0 }, { side: 1 }], []);
  const [, none] = layoutSections(['feature', 'main'], [{ side: 0 }], []);
  assert.equal(sectionText(feature, false, false), '2 commits that main lacks');
  assert.equal(sectionText(main, false, false), '1 commit that feature lacks');
  assert.equal(sectionText(none, false, false), 'no commits that feature lacks');
  assert.equal(sectionText(main, false, true), '1 matching commit that feature lacks');
  assert.equal(sectionText(none, false, true), 'no matching commits that feature lacks');
  // more commits are on their way
  assert.equal(sectionText(main, true, false), '1+ commits that feature lacks');
});
