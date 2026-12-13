// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the states of a chunk and what accepting or ignoring a side does.
//   platform/diff-impl/src/com/intellij/diff/merge/MergeConflictModel.kt
//   platform/diff-impl/src/com/intellij/diff/merge/TextMergeChange.kt
// Rewritten in TypeScript and modified for Idem Git.

// Three-way merge model of the three-pane merge editor (no VS Code dependencies).
// Texts are line arrays; ranges are half-open line ranges [start, end).

export interface LineRange { start: number; end: number; }
export interface LineChange { a: LineRange; b: LineRange; }

/** Above this many differing lines two texts are not aligned line by line any more. */
const MAX_EDITS = 4000;

/** Changed line ranges turning `a` into `b` (Myers' algorithm). */
export function diffLines(a: readonly string[], b: readonly string[]): LineChange[] {
  // intern the lines so that comparisons are integer comparisons
  const ids = new Map<string, number>();
  const intern = (s: string) => {
    let i = ids.get(s);
    if (i === undefined) {
      i = ids.size;
      ids.set(s, i);
    }
    return i;
  };

  const x = a.map(intern);
  const y = b.map(intern);

  let pre = 0;
  while (pre < x.length && pre < y.length && x[pre] === y[pre]) {
    pre++;
  }

  let suf = 0;
  while (suf < x.length - pre && suf < y.length - pre && x[x.length - 1 - suf] === y[y.length - 1 - suf]) {
    suf++;
  }

  const n = x.length - pre - suf;
  const m = y.length - pre - suf;

  // matchA[i] = index in b matched with line i of a (both relative to the middle part)
  const matchA = new Int32Array(n).fill(-1);
  if (n > 0 && m > 0) {
    // v[k] = furthest line of a reached on diagonal k; trace[d] = v before round d, diagonals -d-1..d+1
    const max = Math.min(n + m, MAX_EDITS);
    const off = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = false;
    for (let d = 0; d <= max && !found; d++) {
      trace.push(v.slice(off - d - 1, off + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let i = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        let j = i - k;
        while (i < n && j < m && x[pre + i] === y[pre + j]) {
          i++;
          j++;
        }

        v[off + k] = i;
        if (i >= n && j >= m) {
          found = true;
          break;
        }
      }
    }

    // too different to be worth aligning: the whole middle part is one change
    if (found) {
      let i = n, j = m;
      for (let d = trace.length - 1; d >= 0; d--) {
        const pv = trace[d];
        const at = (k: number) => pv[k + d + 1];
        const k = i - j;
        const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
        const pi = at(pk);
        const pj = pi - pk;

        while (i > pi && j > pj) {
          i--;
          j--;
          matchA[i] = j;
        }

        i = pi;
        j = pj;
      }
    }
  }

  const out: LineChange[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && matchA[i] === j) {
      i++;
      j++;
      continue;
    }

    const si = i, sj = j;
    while (i < n && matchA[i] === -1) {
      i++;
    }

    j = i < n ? matchA[i] : m;
    out.push({ a: { start: pre + si, end: pre + i }, b: { start: pre + sj, end: pre + j } });
  }

  return out;
}

/** A changed part of a line; `line` counts from the first line of the compared lines. */
export interface InnerRange { line: number; start: number; end: number; }

/** Above this many words the changed words of two texts are not looked for. */
const MAX_WORDS = 20000;

interface Word { text: string; line: number; start: number; }

function words(lines: readonly string[]): Word[] {
  const out: Word[] = [];
  lines.forEach((text, line) => {
    // a word, or a single character that is neither part of a word nor white space
    for (const m of text.matchAll(/[\p{L}\p{N}_]+|[^\s]/gu)) {
      out.push({ text: m[0], line, start: m.index });
    }
  });
  return out;
}

/**
 * The words that differ between two blocks of lines, as ranges within their lines (white space alone is no
 * difference). Nothing is returned for blocks that have no word in common: they differ as a whole.
 */
export function diffWords(a: readonly string[], b: readonly string[]): { a: InnerRange[]; b: InnerRange[] } {
  const wa = words(a), wb = words(b);
  const out = { a: [] as InnerRange[], b: [] as InnerRange[] };
  if (!wa.length || !wb.length || wa.length + wb.length > MAX_WORDS) {
    return out;
  }

  const changes = diffLines(wa.map(w => w.text), wb.map(w => w.text));
  const same = (list: Word[], side: 'a' | 'b') => list.length - changes.reduce((n, c) => n + len(c[side]), 0);
  if (!same(wa, 'a') && !same(wb, 'b')) {
    return out;
  }

  const add = (to: InnerRange[], list: Word[], r: LineRange) => {
    for (let i = r.start; i < r.end; i++) {
      const w = list[i];
      const last = to[to.length - 1];
      // changed words that follow each other in a line are one range
      if (last && i > r.start && last.line === w.line) {
        last.end = w.start + w.text.length;
      } else {
        to.push({ line: w.line, start: w.start, end: w.start + w.text.length });
      }
    }
  };

  for (const c of changes) {
    add(out.a, wa, c.a);
    add(out.b, wb, c.b);
  }

  return out;
}

export type Side = 'left' | 'right';
export type Pane = Side | 'result';
export type ChunkKind = 'modified' | 'inserted' | 'deleted' | 'conflict';

export interface Chunk {
  readonly index: number;
  readonly base: LineRange;
  readonly left: LineRange;
  readonly right: LineRange;
  /** Where the chunk currently is in the result document. */
  result: LineRange;
  /** Which sides differ from the base. */
  readonly changed: Readonly<Record<Side, boolean>>;
  /** Both sides changed the same lines differently. */
  readonly conflict: boolean;
  /** Sides that still have to be accepted or ignored. */
  pending: Record<Side, boolean>;
  /** A side's lines have been put into the result (a second accepted side is appended). */
  applied: boolean;
}

export type ModelSnapshot = { result: LineRange; pending: Record<Side, boolean>; applied: boolean }[];

/** Replace the result lines [start, end) with `lines`. */
export interface ResultEdit { start: number; end: number; lines: string[]; }

const len = (r: LineRange) => r.end - r.start;

function touches(a: LineRange, b: LineRange): boolean {
  // an insertion point conflicts with a change it lies in or next to
  return len(a) === 0 || len(b) === 0 ? a.start <= b.end && b.start <= a.end : a.start < b.end && b.start < a.end;
}

export class MergeModel {
  readonly chunks: Chunk[] = [];

  constructor(readonly base: readonly string[], readonly left: readonly string[], readonly right: readonly string[]) {
    const dl = diffLines(base, left);
    const dr = diffLines(base, right);
    let il = 0, ir = 0;
    let offL = 0, offR = 0; // line offset of the side against the base before the current chunk

    while (il < dl.length || ir < dr.length) {
      const first = ir >= dr.length || (il < dl.length && dl[il].a.start <= dr[ir].a.start) ? dl[il] : dr[ir];
      const range = { ...first.a };
      let hasL = false, hasR = false;
      let dL = 0, dR = 0;

      // take every change of either side that overlaps what the chunk covers so far
      for (;;) {
        const fromLeft = il < dl.length && (dl[il] === first || touches(dl[il].a, range));
        if (!fromLeft && !(ir < dr.length && (dr[ir] === first || touches(dr[ir].a, range)))) {
          break;
        }

        const c = fromLeft ? dl[il++] : dr[ir++];
        range.start = Math.min(range.start, c.a.start);
        range.end = Math.max(range.end, c.a.end);

        if (fromLeft) {
          dL += len(c.b) - len(c.a);
          hasL = true;
        } else {
          dR += len(c.b) - len(c.a);
          hasR = true;
        }
      }

      const l = { start: range.start + offL, end: range.end + offL + dL };
      const r = { start: range.start + offR, end: range.end + offR + dR };
      offL += dL;
      offR += dR;

      const same = hasL && hasR && len(l) === len(r) && left.slice(l.start, l.end).every((s, k) => s === right[r.start + k]);
      this.chunks.push({
        index: this.chunks.length, base: range, left: l, right: r, result: { ...range },
        changed: { left: hasL, right: hasR }, conflict: hasL && hasR && !same,
        pending: { left: hasL, right: hasR }, applied: false,
      });
    }
  }

  lines(c: Chunk, side: Side): string[] {
    const r = c[side];
    return (side === 'left' ? this.left : this.right).slice(r.start, r.end);
  }

  resolved(c: Chunk): boolean { return !c.pending.left && !c.pending.right; }

  private readonly innerCache = new Map<string, { base: InnerRange[]; side: InnerRange[] }>();

  /** The words a side changed in a chunk: where they are in the base lines and in the side's lines. */
  inner(c: Chunk, side: Side): { base: InnerRange[]; side: InnerRange[] } {
    const key = `${c.index}:${side}`;
    let r = this.innerCache.get(key);
    if (!r) {
      // lines that were only added or only removed have no counterpart to compare with
      const d = c.changed[side] && len(c.base) && len(c[side])
        ? diffWords(this.base.slice(c.base.start, c.base.end), this.lines(c, side))
        : { a: [], b: [] };
      this.innerCache.set(key, r = { base: d.a, side: d.b });
    }

    return r;
  }

  /** The result still has the lines of the common ancestor for the chunk. */
  untouched(c: Chunk, resultLine: (line: number) => string | undefined): boolean {
    if (c.applied || len(c.result) !== len(c.base)) {
      return false;
    }

    for (let i = 0; i < len(c.base); i++) {
      if (resultLine(c.result.start + i) !== this.base[c.base.start + i]) {
        return false;
      }
    }

    return true;
  }

  /** How a pane shows the chunk; undefined when the pane's side did not change it. */
  kind(c: Chunk, pane: Pane): ChunkKind | undefined {
    if (pane !== 'result' && !c.changed[pane]) {
      return undefined;
    }
    if (c.conflict) {
      return 'conflict';
    }

    const side = pane === 'result' ? (c.changed.left ? 'left' : 'right') : pane;
    return len(c.base) === 0 ? 'inserted' : len(c[side]) === 0 ? 'deleted' : 'modified';
  }

  get unresolved(): Chunk[] { return this.chunks.filter(c => !this.resolved(c)); }

  counts(): { changes: number; conflicts: number } {
    const u = this.unresolved;
    const conflicts = u.filter(c => c.conflict).length;
    return { changes: u.length - conflicts, conflicts };
  }

  /** Everything that changes while merging: where the chunks are and what is left to do. */
  snapshot(): ModelSnapshot {
    return this.chunks.map(c => ({ result: { ...c.result }, pending: { ...c.pending }, applied: c.applied }));
  }

  restore(snapshot: ModelSnapshot): void {
    this.chunks.forEach((c, i) => {
      c.result = { ...snapshot[i].result };
      c.pending = { ...snapshot[i].pending };
      c.applied = snapshot[i].applied;
    });
  }

  private shift(after: Chunk, delta: number): void {
    if (!delta) {
      return;
    }

    for (let i = after.index + 1; i < this.chunks.length; i++) {
      this.chunks[i].result.start += delta;
      this.chunks[i].result.end += delta;
    }
  }

  /**
   * Takes a side's lines into the result. Returns the edit to make in the result document
   * (already reflected in the chunk ranges), or undefined when the side is not pending.
   */
  accept(c: Chunk, side: Side): ResultEdit | undefined {
    if (!c.pending[side]) {
      return undefined;
    }

    const lines = this.lines(c, side);
    // the first accepted side replaces the base lines, a second one (conflicts) goes below it
    const edit: ResultEdit = c.applied
      ? { start: c.result.end, end: c.result.end, lines }
      : { start: c.result.start, end: c.result.end, lines };

    const delta = lines.length - (edit.end - edit.start);
    c.result.end += delta;
    c.applied = true;
    c.pending[side] = false;
    if (!c.conflict) {
      c.pending = { left: false, right: false };
    }

    this.shift(c, delta);
    return edit;
  }

  /** Leaves the result as it is for a side. */
  ignore(c: Chunk, side: Side): boolean {
    if (!c.pending[side]) {
      return false;
    }

    c.pending[side] = false;
    if (!c.conflict) {
      c.pending = { left: false, right: false };
    }

    return true;
  }

  /** Chunks "apply non-conflicting changes" would take: all, or only those of one side. */
  nonConflicting(side?: Side): { chunk: Chunk; side: Side }[] {
    const out: { chunk: Chunk; side: Side }[] = [];

    for (const c of this.chunks) {
      if (c.conflict || this.resolved(c)) {
        continue;
      }

      const s: Side = side ?? (c.changed.left ? 'left' : 'right');
      if (c.changed[s]) {
        out.push({ chunk: c, side: s });
      }
    }

    return out;
  }

  /** Follows an edit made in the result document: the text between `start` and `end` was replaced by `text`. */
  track(start: { line: number; character: number }, end: { line: number; character: number }, text: string): void {
    const breaks = text.split('\n');
    const newlines = breaks.length - 1;
    const delta = newlines - (end.line - start.line);

    // first line that is completely behind the new text
    const endColumn = newlines ? breaks[newlines].length : start.character + text.length;
    const behind = start.line + newlines + (endColumn === 0 ? 0 : 1);

    // a chunk boundary sits at column 0 of `line`
    const map = (line: number, isEnd: boolean): number => {
      if (line <= start.line) {
        return line;
      }
      if (line > end.line || (line === end.line && end.character === 0)) {
        return line + delta;
      }

      // the boundary was inside the replaced text
      return isEnd ? behind : start.line;
    };

    let floor = 0;
    for (const c of this.chunks) {
      const s = Math.max(floor, map(c.result.start, false));
      const e = Math.max(s, map(c.result.end, true));
      c.result = { start: s, end: e };
      floor = e;
    }
  }

  /** The line of pane `to` shown next to `line` of pane `from`. */
  mapLine(from: Pane, to: Pane, line: number): number {
    let pf = 0, pt = 0; // ends of the previous chunk
    for (const c of this.chunks) {
      const f = c[from], t = c[to];
      if (line < f.start) {
        return Math.min(pt + (line - pf), t.start);
      }
      if (line < f.end) {
        return t.start + Math.min(len(t), Math.round((line - f.start) * len(t) / len(f)));
      }

      pf = f.end;
      pt = t.end;
    }

    return pt + (line - pf);
  }
}

/** Splits a text into the lines an editor shows (a trailing line break yields a last, empty line). */
export function splitLines(text: string): string[] {
  return text.split(/\r\n|\n/);
}

export interface TextReplace {
  start: { line: number; character: number };
  end: { line: number; character: number };
  text: string;
}

/** Turns a line edit into a text edit for a document with `lineCount` lines. */
export function toTextReplace(edit: ResultEdit, lineCount: number, lineLength: (line: number) => number, eol: string): TextReplace {
  const last = lineCount - 1;
  if (edit.end < lineCount) {
    return {
      start: { line: edit.start, character: 0 },
      end: { line: edit.end, character: 0 },
      text: edit.lines.map(l => l + eol).join(''),
    };
  }

  const docEnd = { line: last, character: lineLength(last) };
  if (edit.start > 0) {
    // up to the end of the document: the line break before the first replaced line goes with it
    const from = Math.min(edit.start, lineCount) - 1;
    return { start: { line: from, character: lineLength(from) }, end: docEnd, text: edit.lines.map(l => eol + l).join('') };
  }

  return { start: { line: 0, character: 0 }, end: docEnd, text: edit.lines.join(eol) };
}
