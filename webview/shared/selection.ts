/** What is selected in a list of rows, and the index of the row that a range (Shift) starts from. */
export interface ListSelection<K> {
  selected: Set<K>;
  anchor: number;
}

/** The key under which the row at an index is selected; undefined where the list has no row. */
export type KeyAt<K> = (index: number) => K | undefined;

/** The keys of the rows from the anchor to the row at the index, in the order of the list. */
function rangeFromAnchor<K>(anchor: number, index: number, keyAt: KeyAt<K>): Set<K> {
  const keys = new Set<K>();

  for (let k = Math.min(anchor, index); k <= Math.max(anchor, index); k++) {
    const key = keyAt(k);
    if (key !== undefined) {
      keys.add(key);
    }
  }

  return keys;
}

/**
 * The selection after a click on the row at the index: with Shift the rows from the anchor to it, with Ctrl (Cmd)
 * the row is added to or taken out of the selection, and otherwise it alone is selected. The anchor stays where
 * it is for a range and is the clicked row otherwise.
 */
export function selectionAfterClick<K>(
  current: ListSelection<K>,
  index: number,
  ev: MouseEvent,
  keyAt: KeyAt<K>,
): ListSelection<K> {
  if (ev.shiftKey) {
    return { selected: rangeFromAnchor(current.anchor, index, keyAt), anchor: current.anchor };
  }

  // the clicked row is one of the list
  const key = keyAt(index) as K;

  if (ev.ctrlKey || ev.metaKey) {
    if (current.selected.has(key)) {
      current.selected.delete(key);
    } else {
      current.selected.add(key);
    }

    return { selected: current.selected, anchor: index };
  }

  return { selected: new Set([key]), anchor: index };
}

/**
 * The selection after the keyboard moved to the row at the index, which is brought into the `count` rows of the
 * list first: that row alone, or with `extend` the rows from the anchor to it. `index` of the result is the row
 * moved to. Undefined when the list has no such row (it is empty), and nothing is to change then.
 */
export function selectionAfterMove<K>(
  current: ListSelection<K>,
  index: number,
  count: number,
  extend: boolean,
  keyAt: KeyAt<K>,
): (ListSelection<K> & { index: number }) | undefined {
  index = Math.max(0, Math.min(count - 1, index));

  const key = keyAt(index);
  if (key === undefined) {
    return undefined;
  }

  if (extend) {
    return { selected: rangeFromAnchor(current.anchor, index, keyAt), anchor: current.anchor, index };
  }

  return { selected: new Set([key]), anchor: index, index };
}
