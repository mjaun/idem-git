// Which changes are checked for the commit when the list of changes is (re)built. Like IDEA
// (ChangesViewCommitWorkflowHandler), a refresh never checks anything: a file that a save or a formatter
// changed does not slip into a commit the user has narrowed down. New changes of the active changelist are
// checked when the Commit… action is invoked.

export interface Inclusion {
  /** Ids of the checked files. */
  checked: Set<string>;
  /** Changes of the active changelist that have been checked at some time: not "new" any more. */
  known: Set<string>;
}

/**
 * Brings the inclusion in line with the changes that exist now.
 * - `first`: the view has just loaded, all changes of the active changelist are checked;
 * - `commit`: Commit… was invoked. New changes of the active changelist are checked, unless changes of another
 *   changelist are (a commit takes one changelist). With nothing checked at all, the whole active list is;
 * - `refresh`: nothing is added.
 *
 * `active` are the ids of the tracked changes of the active changelist, `other` those of the other changelists.
 */
export function syncInclusion(inc: Inclusion, active: string[], other: Iterable<string>, mode: 'first' | 'commit' | 'refresh'): void {
  const activeSet = new Set(active);
  for (const id of [...inc.known]) if (!activeSet.has(id)) inc.known.delete(id);
  if (mode === 'first') {
    for (const id of active) inc.checked.add(id);
  } else if (mode === 'commit' && ![...other].some(id => inc.checked.has(id))) {
    for (const id of active) if (!inc.known.has(id)) inc.checked.add(id);
    if (!inc.checked.size) for (const id of active) inc.checked.add(id);
  }
  noteIncluded(inc, active);
}

/** Remembers the checked changes of the active changelist: unchecking one later is a decision that is kept. */
export function noteIncluded(inc: Inclusion, active: Iterable<string>): void {
  for (const id of active) if (inc.checked.has(id)) inc.known.add(id);
}
