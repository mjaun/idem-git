// This file is derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// which changes are included in the commit.
//   platform/vcs-impl/src/com/intellij/vcs/commit/ChangesViewCommitWorkflowHandler.kt
// Rewritten in TypeScript and modified for Idem Git.

// Which changes are checked for the commit when the list of changes is (re)built. A refresh never
// checks anything: a file that a save or a formatter changed does not slip into a commit the user has
// narrowed down. New changes are checked when the Commit… action is invoked.

export interface Inclusion {
  /** Ids of the checked files. */
  checked: Set<string>;
  /** Changes that have been checked at some time: not "new" any more. */
  known: Set<string>;
}

/**
 * Brings the inclusion in line with the changes that exist now.
 * - `first`: the view has just loaded, all changes are checked;
 * - `commit`: Commit… was invoked. New changes are checked; with nothing checked at all, all changes are;
 * - `refresh`: nothing is added.
 *
 * `changes` are the ids of the changes of tracked files (untracked files are checked by hand only).
 */
export function syncInclusion(inc: Inclusion, changes: string[], mode: 'first' | 'commit' | 'refresh'): void {
  const all = new Set(changes);
  for (const id of [...inc.known]) {
    if (!all.has(id)) {
      inc.known.delete(id);
    }
  }

  if (mode === 'first') {
    for (const id of changes) {
      inc.checked.add(id);
    }
  } else if (mode === 'commit') {
    for (const id of changes) {
      if (!inc.known.has(id)) {
        inc.checked.add(id);
      }
    }

    if (!inc.checked.size) {
      for (const id of changes) {
        inc.checked.add(id);
      }
    }
  }

  noteIncluded(inc, changes);
}

/** Remembers the checked changes: unchecking one later is a decision that is kept. */
export function noteIncluded(inc: Inclusion, changes: Iterable<string>): void {
  for (const id of changes) {
    if (inc.checked.has(id)) {
      inc.known.add(id);
    }
  }
}
