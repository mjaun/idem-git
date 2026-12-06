// Helpers shared by the command, branch, dialog and stash tests.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Fixture, Harness, ui } from './harness';

export const A = 'a2\na3\na4\na5\na6\na7\na8\n';

/** A commit made by "somebody else": created in a second clone and pushed to origin. Returns its hash. */
export function remoteCommit(h: Harness, branch = 'main', file = 'remote.txt', content = 'remote\n', message = 'remote change'): string {
  const dir = path.join(h.base, 'clone');
  if (!fs.existsSync(dir)) {
    h.git({ cwd: h.base }, 'clone', '-q', h.origin, dir);
  }

  const g = (...a: string[]) => h.git({ cwd: dir }, ...a);
  g('fetch', '-q');
  g('checkout', '-q', '-B', branch, `origin/${branch}`);

  fs.writeFileSync(path.join(dir, file), content);
  g('add', '.');
  g('commit', '-q', '-m', message);
  g('push', '-q', 'origin', branch);

  return g('rev-parse', 'HEAD');
}

/** A local commit made behind the extension's back. */
export async function localCommit(h: Harness, file = 'local.txt', content = 'local\n', message = 'local change'): Promise<string> {
  h.write(file, content);
  h.git('add', '.');
  h.git('commit', '-q', '-m', message);
  await h.refresh();
  return h.rev();
}

/** `feature` also changes the first line of a.txt ("feature a"), so it conflicts with main's "change a". */
export const conflicting: Fixture = {
  setup: ({ git, write }) => {
    git('checkout', '-q', 'feature');
    write('a.txt', 'a1 feature\n' + A);
    git('commit', '-q', '-am', 'feature a');
    git('checkout', '-q', 'main');
  },
};

/** Runs git expecting it to stop (conflicts), then lets the extension notice the new state. */
export async function stopped(h: Harness, ...args: string[]): Promise<void> {
  assert_throws(() => h.git(...args));
  await h.refresh();
}

function assert_throws(fn: () => unknown): void {
  try {
    fn();
  } catch {
    return;
  }

  throw new Error('git was expected to stop on conflicts');
}

/** Puts the repository into a paused operation with a conflict in a.txt (use with the `conflicting` fixture). */
export async function pause(h: Harness, op: 'merge' | 'rebase' | 'cherry-pick' | 'revert'): Promise<void> {
  if (op === 'merge') {
    await stopped(h, 'merge', 'feature');
  } else if (op === 'rebase') {
    await stopped(h, 'rebase', 'feature');
  } else if (op === 'cherry-pick') {
    await stopped(h, 'cherry-pick', 'feature');
  } else {
    h.write('a.txt', 'a1 changed again\n' + A);
    h.git('commit', '-q', '-am', 'change a again');
    await stopped(h, 'revert', '--no-edit', 'HEAD~1');
  }
}

/** Items of the last quick pick with the title. */
export function items(title: string | RegExp): string[] {
  const s = [...ui.log]
    .reverse()
    .find(l => l.kind === 'quickPick' && (typeof title === 'string' ? l.title === title : title.test(l.title)));
  if (!s) {
    throw new Error(`no quick pick ${title}; shown: ${ui.log.map(l => l.title).join(' | ')}`);
  }

  return s.items;
}

/** The buttons a message offered. */
export function buttons(message: string | RegExp): string[] {
  const s = [...ui.log]
    .reverse()
    .find(l => l.kind === 'message' && (typeof message === 'string' ? l.title === message : message.test(l.title)));
  if (!s) {
    throw new Error(`no message ${message}; shown: ${ui.messages().join(' | ')}`);
  }

  return s.items;
}

/** Branches (or tags) of origin with their hashes. */
export function originRef(h: Harness, ref: string): string | undefined {
  try {
    return h.git({ cwd: h.origin }, 'rev-parse', '--verify', '-q', ref);
  } catch {
    return undefined;
  }
}
