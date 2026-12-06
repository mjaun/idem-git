// The changed blocks of a file as a zero-context diff: reading them, moving them to where the editor shows
// them, and making the patch of the ones that are committed (partial commits).
import * as crypto from 'node:crypto';
import { Hunk } from '../common/types';

/** A hunk with its text in the diff (latin1, to stay byte-exact). */
export type RawHunk = Hunk & { text: string };

/** The lines of one side of a diff; `end` is the last line that can change places. */
export interface DiffSide { lines: string[]; end: number }

/**
 * Splits a zero-context diff of one file into its header and its hunks, and gives each hunk its key.
 * `align` may move the hunks before that (see `alignWithEditor`): the keys are of the hunks as they are shown.
 */
export async function parseHunks(
  text: string, align: (hunks: RawHunk[]) => Promise<void>,
): Promise<{ header: string; hunks: RawHunk[] }> {
  const first = text.search(/^@@ /m);
  if (first < 0) {
    return { header: text, hunks: [] };
  }

  const hunks: RawHunk[] = [];
  for (const part of text.slice(first).split(/^(?=@@ )/m)) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(part);
    if (!m) {
      continue;
    }

    hunks.push({
      key: '', text: part, splittable: false,
      oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]),
      newStart: Number(m[3]), newLines: m[4] === undefined ? 1 : Number(m[4]),
    });
  }

  await align(hunks);

  const seen = new Map<string, number>();
  for (const h of hunks) {
    const body = h.text.slice(h.text.indexOf('\n') + 1);
    const digest = crypto.createHash('sha1').update(body, 'latin1').digest('hex').slice(0, 16);
    const n = seen.get(digest) ?? 0;
    seen.set(digest, n + 1);
    h.key = `${digest}:${n}`;

    // a missing newline at the end of the file ties the last lines together: such a hunk stays whole
    h.splittable = h.newLines > 1 && !/^\\/m.test(body);
  }

  return { header: text.slice(0, first), hunks };
}

/**
 * Moves pure insertions and deletions to where VS Code's diff editor shows them. Where a block starts or ends
 * with a line equal to its neighbour (a blank line, a brace) it can sit at several places; Git and the editor
 * choose differently, and the checkboxes belong on the lines the editor highlights. The patch stays equivalent.
 * `read` gives the lines of the new side of the diff (`inserted`) or of the old one.
 */
export async function alignWithEditor(hunks: RawHunk[], read: (inserted: boolean) => Promise<DiffSide | undefined>): Promise<void> {
  const pure = (h: RawHunk) => (h.oldLines === 0) !== (h.newLines === 0) && !/^\\/m.test(h.text);
  if (!hunks.some(pure)) {
    return;
  }

  const files = new Map<boolean, DiffSide | undefined>();
  for (let i = 0; i < hunks.length; i++) {
    const h = hunks[i];
    if (!pure(h)) {
      continue;
    }

    const inserted = h.oldLines === 0;
    if (!files.has(inserted)) {
      files.set(inserted, await read(inserted));
    }
    const file = files.get(inserted);
    if (!file) {
      continue;
    }

    // the block in the file that has it, as 0-based [start, end); the hunks beside it bound the way it can go
    const side = (x: RawHunk) => inserted
      ? { start: x.newLines ? x.newStart - 1 : x.newStart, len: x.newLines }
      : { start: x.oldLines ? x.oldStart - 1 : x.oldStart, len: x.oldLines };
    const { start, len } = side(h);
    const prev = i > 0 ? side(hunks[i - 1]) : undefined;
    const min = prev ? prev.start + prev.len + 1 : 0;
    const max = i + 1 < hunks.length ? side(hunks[i + 1]).start - 1 : file.end;

    const delta = bestShift(file.lines, start, start + len, min, max);
    if (!delta) {
      continue;
    }

    h.oldStart += delta;
    h.newStart += delta;
    const body = file.lines.slice(start + delta, start + len + delta).map(l => (inserted ? '+' : '-') + l + '\n').join('');
    h.text = `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${body}`;
  }
}

/**
 * How far VS Code's diff moves the inserted (or deleted) lines [start, end) of a file, staying within [min, max]:
 * of all equivalent places the one whose borders are indented least, the topmost of equally good ones
 * (shiftDiffToBetterPosition of its default diff algorithm).
 */
function bestShift(lines: string[], start: number, end: number, min: number, max: number): number {
  const limit = 100;
  let up = 0;
  while (up < limit && start - up - 1 >= min && lines[start - up - 1] === lines[end - up - 1]) {
    up++;
  }

  let down = 0;
  while (down < limit && end + down < max && lines[start + down] === lines[end + down]) {
    down++;
  }

  if (!up && !down) {
    return 0;
  }

  const indent = (i: number) => (i < 0 || i >= lines.length ? 0 : /^[ \t]*/.exec(lines[i])![0].length);
  let best = 0;
  let bestCost = Infinity;
  for (let d = -up; d <= down; d++) {
    // the border in the other file lies between the same two lines as the block's outer neighbours
    const cost = 2 * (indent(start + d - 1) + indent(end + d)) + indent(start + d) + indent(end + d - 1);
    if (cost < bestCost) {
      bestCost = cost;
      best = d;
    }
  }

  return best;
}

/** What of a hunk is committed, given the excluded hunk keys and `<key>#<line>` entries of its file. */
export function includedParts(h: RawHunk, excluded: string[]): RawHunk[] {
  if (excluded.includes(h.key)) {
    return [];
  }

  const prefix = h.key + '#';
  const lines = new Set(excluded.filter(x => x.startsWith(prefix)).map(x => Number(x.slice(prefix.length))));
  return lines.size && h.splittable ? splitHunk(h, lines) : [h];
}

/**
 * Splits a zero-context hunk into the hunks that remain when some of its new lines are left out.
 * The n-th new line replaces the n-th old line; old lines beyond the new ones go with the last new line,
 * new lines beyond the old ones are insertions of their own. Leaving a new line out keeps its old lines.
 */
export function splitHunk(h: RawHunk, excludedLines: Set<number>): RawHunk[] {
  const rows = h.text.slice(h.text.indexOf('\n') + 1).split('\n');
  if (rows[rows.length - 1] === '') {
    rows.pop();
  }

  const old = rows.filter(r => r.startsWith('-'));
  const add = rows.filter(r => r.startsWith('+'));

  const out: { from: number; to: number; added: string[] }[] = [];
  for (let i = 0; i < add.length; i++) {
    if (excludedLines.has(i)) {
      continue;
    }

    // the old lines [from, to) this new line replaces
    const from = Math.min(i, old.length);
    const to = i >= old.length ? old.length : i === add.length - 1 ? old.length : i + 1;
    const last = out[out.length - 1];
    if (last && last.to === from) {
      last.to = to;
      last.added.push(add[i]);
    } else {
      out.push({ from, to, added: [add[i]] });
    }
  }

  return out.map(p => {
    const oldLines = p.to - p.from;
    // an insertion names the old line it follows
    const oldStart = oldLines ? h.oldStart + p.from : old.length ? h.oldStart + old.length - 1 : h.oldStart;
    const body = [...old.slice(p.from, p.to), ...p.added].map(r => r + '\n').join('');
    return { key: '', oldStart, oldLines, newStart: 0, newLines: p.added.length, splittable: false, text: '@@\n' + body };
  });
}

/**
 * Joins a subset of zero-context hunks into a patch body. The new-side line numbers are recomputed
 * as if only these hunks existed: `git apply --unidiff-zero` positions pure insertions by them.
 */
export function renumber(hunks: RawHunk[]): string {
  let delta = 0;
  let out = '';
  for (const h of hunks) {
    const newStart = h.oldLines === 0 ? h.oldStart + 1 + delta : h.newLines === 0 ? h.oldStart - 1 + delta : h.oldStart + delta;
    const body = h.text.slice(h.text.indexOf('\n') + 1);
    out += `@@ -${h.oldStart},${h.oldLines} +${newStart},${h.newLines} @@\n${body}`;
    delta += h.newLines - h.oldLines;
  }

  return out;
}
