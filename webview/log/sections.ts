// The two sections of a comparison of two branches: the commits of each one that the other lacks, under a
// header row each. The rows of the list are then the headers and the commits of the sections that are open.

export interface Section {
  /** The branch whose commits the section lists, and the one that lacks them. */
  name: string;
  other: string;
  /** Its commits among the commits of the tab: where they start, and how many they are. */
  start: number;
  count: number;
  collapsed: boolean;
}

/** What a row of the list shows: a commit (by its index), the header of a section, or that more commits are loading. */
export type ListRow = { kind: 'commit'; commit: number } | { kind: 'section'; section: number } | { kind: 'more' };

/** The commits of the first branch before those of the second one, each in the order they came in. */
export function sortBySide<T extends { side?: 0 | 1 }>(commits: T[]): T[] {
  return [...commits.filter(c => !c.side), ...commits.filter(c => c.side)];
}

/** The sections of commits that are sorted by side. */
export function layoutSections(sides: [string, string], commits: { side?: 0 | 1 }[], collapsed: boolean[]): Section[] {
  const first = commits.filter(c => !c.side).length;
  return [
    { name: sides[0], other: sides[1], start: 0, count: first, collapsed: !!collapsed[0] },
    { name: sides[1], other: sides[0], start: first, count: commits.length - first, collapsed: !!collapsed[1] },
  ];
}

/** The section a commit is in. */
export function sectionOf(sections: Section[], commit: number): number {
  return sections.findIndex(s => commit >= s.start && commit < s.start + s.count);
}

/** How many rows the list has: without sections, the commits and the row that tells that more are loading. */
export function listLength(sections: Section[] | undefined, commits: number, hasMore: boolean): number {
  const more = hasMore ? 1 : 0;
  if (!sections) {
    return commits + more;
  }

  return sections.reduce((n, s) => n + 1 + (s.collapsed ? 0 : s.count), 0) + more;
}

/** What the row of the list shows. */
export function rowAt(sections: Section[] | undefined, commits: number, index: number): ListRow {
  if (!sections) {
    return index < commits ? { kind: 'commit', commit: index } : { kind: 'more' };
  }

  let at = 0;
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    const shown = s.collapsed ? 0 : s.count;
    if (index === at) {
      return { kind: 'section', section: i };
    }
    if (index <= at + shown) {
      return { kind: 'commit', commit: s.start + index - at - 1 };
    }

    at += 1 + shown;
  }

  return { kind: 'more' };
}

/** The row of the list a commit is in, or -1 for a commit of a collapsed section. */
export function listIndexOf(sections: Section[] | undefined, commit: number): number {
  if (!sections) {
    return commit;
  }

  let at = 0;
  for (const s of sections) {
    if (commit >= s.start && commit < s.start + s.count) {
      return s.collapsed ? -1 : at + 1 + commit - s.start;
    }

    at += 1 + (s.collapsed ? 0 : s.count);
  }

  return -1;
}

/**
 * The commit of the row of the list, or of the nearest row with a commit: further on in the direction first
 * (1 down, -1 up), then the other way. Undefined when no commit is shown.
 */
export function commitNear(sections: Section[] | undefined, commits: number, index: number, dir: 1 | -1): number | undefined {
  const last = listLength(sections, commits, false) - 1;
  const from = Math.max(0, Math.min(last, index));
  for (const d of [dir, -dir]) {
    for (let i = from; i >= 0 && i <= last; i += d) {
      const row = rowAt(sections, commits, i);
      if (row.kind === 'commit') {
        return row.commit;
      }
    }
  }

  return undefined;
}

/**
 * What the header of a section says after the name of its branch. `more`: not all the commits are loaded
 * yet; `filtered`: the commits are those that match the filters of the tab.
 */
export function sectionText(s: Section, more: boolean, filtered: boolean): string {
  const what = `${filtered ? 'matching ' : ''}${s.count === 1 && !more ? 'commit' : 'commits'} that ${s.other} lacks`;
  return `${s.count ? s.count.toLocaleString() + (more ? '+' : '') : 'no'} ${what}`;
}
