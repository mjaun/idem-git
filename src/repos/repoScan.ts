// This file is derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the detection of the repositories.
//   platform/vcs-impl/src/com/intellij/openapi/vcs/roots/VcsRootDetectorImpl.java
//   platform/vcs-impl/src/com/intellij/openapi/vcs/roots/VcsRootScanner.kt
//   plugins/git4idea/backend/src/roots/GitRootChecker.java
//   plugins/git4idea/backend/src/GitUtil.java
// Rewritten in TypeScript and modified for Idem Git.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { git } from '../git/exec';

/** A repository found on disk by a scan. */
export interface DetectedRoot {
  root: string;
  /** Ignored by the repository around it (.gitignore): listed, but not registered automatically. */
  ignored: boolean;
}

/** Directories a scan does not descend into: hidden ones and those of package managers. */
const SKIPPED = /^(\..*|vendor|node_modules)$/;

/**
 * Whether the directory is the root of a working tree: `.git` is a directory with a HEAD, or a file that
 * points to the directory of a linked working tree or a submodule.
 */
export async function isGitRoot(dir: string): Promise<boolean> {
  const dotGit = path.join(dir, '.git');
  try {
    const st = await fs.promises.stat(dotGit);
    if (st.isDirectory()) {
      return (await fs.promises.stat(path.join(dotGit, 'HEAD'))).isFile();
    }
    if (!st.isFile()) {
      return false;
    }

    const m = /^gitdir:\s*(.+)$/m.exec(await fs.promises.readFile(dotGit, 'utf8'));
    return !!m && (await fs.promises.stat(path.resolve(dir, m[1].trim()))).isDirectory();
  } catch {
    return false;
  }
}

async function isIgnoredBy(root: string, dir: string): Promise<boolean> {
  try {
    return (await git(root, ['check-ignore', '-q', '--', dir], { silent: true, okCodes: [1] })).code === 0;
  } catch {
    return false;
  }
}

async function submodulePaths(root: string): Promise<string[]> {
  let text: string;
  try {
    text = await fs.promises.readFile(path.join(root, '.gitmodules'), 'utf8');
  } catch {
    return [];
  }

  return [...text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map(m => path.resolve(root, m[1]));
}

const isInside = (dir: string, parent: string) => dir.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/**
 * Looks for repositories:
 * - below each folder, `maxDepth` levels deep (negative: the whole tree), also inside a repository found on
 *   the way, but not in hidden, `vendor` and `node_modules` directories and not through symbolic links;
 * - above a folder that is not a repository itself: the nearest repository that does not ignore the folder,
 *   below the home directory only;
 * - the submodules of the repositories found and of the `known` ones, wherever they are.
 */
export async function detectRepositories(folders: string[], maxDepth: number, known: string[] = []): Promise<DetectedRoot[]> {
  const roots: string[] = [];
  const checked = new Map<string, boolean>();

  const isRoot = async (dir: string) => {
    let r = checked.get(dir);
    if (r === undefined) {
      checked.set(dir, r = await isGitRoot(dir));
    }
    return r;
  };

  const add = (dir: string) => {
    if (!roots.includes(dir)) {
      roots.push(dir);
    }
  };

  /** Roots that are registered whether or not a repository around them ignores them. */
  const direct = new Set<string>();

  const below = async (dir: string, depth: number, out: string[]): Promise<void> => {
    if (maxDepth >= 0 && depth > maxDepth) {
      return;
    }

    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    await Promise.all(entries.map(async e => {
      if (!e.isDirectory() || SKIPPED.test(e.name)) {
        return;
      }

      const sub = path.join(dir, e.name);
      if (await isRoot(sub)) {
        out.push(sub);
      }
      await below(sub, depth + 1, out);
    }));
  };

  const home = os.homedir();
  const seenAbove = new Set<string>();
  for (const folder of folders) {
    if (await isRoot(folder)) {
      add(folder);
      direct.add(folder);
    } else {
      for (let dir = path.dirname(folder); dir !== home && !seenAbove.has(dir); dir = path.dirname(dir)) {
        seenAbove.add(dir);
        if (await isRoot(dir) && !await isIgnoredBy(dir, folder)) {
          add(dir);
          direct.add(dir);
          break;
        }

        if (path.dirname(dir) === dir) {
          break;
        }
      }
    }

    const nested: string[] = [];
    await below(folder, 1, nested);
    nested.sort().forEach(add);
  }

  const submodules = new Set<string>();
  const queue = [...roots, ...known.filter(k => !roots.includes(k))];
  for (let i = 0; i < queue.length; i++) {
    for (const sub of await submodulePaths(queue[i])) {
      if (queue.includes(sub) || !await isRoot(sub)) {
        continue;
      }

      queue.push(sub);
      add(sub);
      submodules.add(sub);
    }
  }

  // nearest repository around each root first, so that what is below an ignored repository is ignored too
  const result: DetectedRoot[] = [];
  const all = [...new Set([...roots, ...known])];
  for (const root of [...roots].sort()) {
    let ignored = false;
    if (!direct.has(root) && !submodules.has(root)) {
      const parent = all.filter(r => r !== root && isInside(root, r)).sort((a, b) => b.length - a.length)[0];
      if (parent) {
        ignored = !!result.find(r => r.root === parent)?.ignored || await isIgnoredBy(parent, root);
      }
    }

    result.push({ root, ignored });
  }

  return roots.map(root => result.find(r => r.root === root)!);
}
