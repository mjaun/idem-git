// The three-way merge model behind the three-pane merge editor.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { MergeModel, ResultEdit, diffLines, splitLines, toTextReplace } from '../src/merge/model';

const L = (s: string) => s.split(' ').filter(Boolean);

/** Applies a diff to `a`; must give `b`. */
function patched(a: string[], b: string[]): string[] {
  const out = [...a];
  for (const c of [...diffLines(a, b)].reverse()) {
    out.splice(c.a.start, c.a.end - c.a.start, ...b.slice(c.b.start, c.b.end));
  }
  return out;
}

test('diffLines finds minimal changed ranges', () => {
  assert.deepEqual(diffLines(L('a b c'), L('a b c')), []);
  assert.deepEqual(diffLines(L('a b c'), L('a x c')), [{ a: { start: 1, end: 2 }, b: { start: 1, end: 2 } }]);
  assert.deepEqual(diffLines(L('a b c'), L('a c')), [{ a: { start: 1, end: 2 }, b: { start: 1, end: 1 } }]);
  assert.deepEqual(diffLines(L('a c'), L('a b c')), [{ a: { start: 1, end: 1 }, b: { start: 1, end: 2 } }]);
  assert.deepEqual(diffLines([], L('a b')), [{ a: { start: 0, end: 0 }, b: { start: 0, end: 2 } }]);
  assert.deepEqual(diffLines(L('a b c d e f'), L('x b c y e z')).length, 3);
});

test('diffLines round-trips random texts', () => {
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };

  for (let run = 0; run < 300; run++) {
    const a = Array.from({ length: rnd(30) }, () => 'l' + rnd(6));
    const b = Array.from({ length: rnd(30) }, () => 'l' + rnd(6));
    assert.deepEqual(patched(a, b), b);

    const changes = diffLines(a, b);
    for (let i = 1; i < changes.length; i++) {
      assert.ok(changes[i].a.start > changes[i - 1].a.end || changes[i].b.start > changes[i - 1].b.end);
    }
  }
});

/** A result document driven by the model's edits. */
function doc(m: MergeModel) {
  const lines = [...m.base];
  return {
    lines,
    apply(e: ResultEdit | undefined) {
      assert.ok(e);
      lines.splice(e.start, e.end - e.start, ...e.lines);
    },
    chunk(i: number) {
      const r = m.chunks[i].result;
      return lines.slice(r.start, r.end).join(' ');
    },
  };
}

const base = L('a b c d e f g h');

test('changes of one side, of both sides and conflicts become chunks', () => {
  //          left changes b, inserts after d;   right changes b the same way, deletes f, changes h
  const m = new MergeModel(base, L('a B c d D2 e f g H1'), L('a B c d e g H2'));

  assert.deepEqual(m.chunks.map(c => [c.base.start, c.base.end, c.changed.left, c.changed.right, c.conflict]), [
    [1, 2, true, true, false],   // same change on both sides
    [4, 4, true, false, false],  // insertion left
    [5, 6, false, true, false],  // deletion right
    [7, 8, true, true, true],    // conflict
  ]);

  assert.deepEqual(m.chunks.map(c => [c.left.start, c.left.end, c.right.start, c.right.end]), [
    [1, 2, 1, 2], [4, 5, 4, 4], [6, 7, 5, 5], [8, 9, 6, 7],
  ]);

  assert.deepEqual(
    [
      m.kind(m.chunks[0], 'result'),
      m.kind(m.chunks[1], 'left'),
      m.kind(m.chunks[1], 'right'),
      m.kind(m.chunks[2], 'right'),
      m.kind(m.chunks[3], 'left'),
    ],
    ['modified', 'inserted', undefined, 'deleted', 'conflict'],
  );
  assert.deepEqual(m.counts(), { changes: 3, conflicts: 1 });
});

test('an insertion next to a change of the other side is a conflict', () => {
  const m = new MergeModel(L('a b c'), L('a B c'), L('a b X c'));
  assert.equal(m.chunks.length, 1);
  assert.ok(m.chunks[0].conflict);
  assert.deepEqual([m.lines(m.chunks[0], 'left'), m.lines(m.chunks[0], 'right')], [['B'], ['b', 'X']]);
});

test('applying all non-conflicting changes and resolving the conflict gives the merged text', () => {
  const m = new MergeModel(base, L('a B c d D2 e f g H1'), L('a B c d e g H2'));
  const d = doc(m);

  // as the editor does it: later chunks first, so that the edits are in the coordinates before the batch
  for (const { chunk, side } of m.nonConflicting().reverse()) {
    d.apply(m.accept(chunk, side));
  }

  assert.equal(d.lines.join(' '), 'a B c d D2 e g h');
  assert.deepEqual(m.counts(), { changes: 0, conflicts: 1 });

  const c = m.chunks[3];
  assert.equal(d.chunk(3), 'h');
  d.apply(m.accept(c, 'right'));
  assert.equal(d.lines.join(' '), 'a B c d D2 e g H2');
  assert.equal(m.resolved(c), false, 'the left side is still pending');

  d.apply(m.accept(c, 'left'));
  assert.equal(d.lines.join(' '), 'a B c d D2 e g H2 H1', 'the second side is appended');
  assert.equal(m.unresolved.length, 0);
  assert.equal(m.accept(c, 'left'), undefined);
});

test('applying only one side leaves the other side\'s changes', () => {
  const m = new MergeModel(base, L('a B c d D2 e f g H1'), L('a B c d e g H2'));
  const d = doc(m);

  for (const { chunk, side } of m.nonConflicting('right').reverse()) {
    d.apply(m.accept(chunk, side));
  }

  assert.equal(d.lines.join(' '), 'a B c d e g h');
  assert.deepEqual(m.unresolved.map(c => c.index), [1, 3]);
});

test('ignoring keeps the result and resolves the side', () => {
  const m = new MergeModel(base, L('a B c d D2 e f g H1'), L('a B c d e g H2'));

  assert.ok(m.ignore(m.chunks[1], 'left'));
  assert.ok(m.resolved(m.chunks[1]));
  assert.ok(m.ignore(m.chunks[3], 'left'));
  assert.equal(m.resolved(m.chunks[3]), false);

  const d = doc(m);
  d.apply(m.accept(m.chunks[3], 'right'));
  assert.ok(m.resolved(m.chunks[3]));
  assert.equal(d.lines.join(' '), 'a b c d e f g H2');
});

test('a snapshot brings back ranges and what was resolved', () => {
  const m = new MergeModel(base, L('a B c d D2 e f g H1'), L('a B c d e g H2'));
  const start = m.snapshot();
  const d = doc(m);

  for (const { chunk, side } of m.nonConflicting().reverse()) {
    d.apply(m.accept(chunk, side));
  }

  const applied = m.snapshot();
  assert.deepEqual(m.chunks.map(c => [c.result.start, c.result.end]), [[1, 2], [4, 5], [6, 6], [7, 8]]);

  m.restore(start);
  assert.deepEqual(m.counts(), { changes: 3, conflicts: 1 });
  assert.deepEqual(m.chunks.map(c => [c.result.start, c.result.end]), [[1, 2], [4, 4], [5, 6], [7, 8]]);

  m.restore(applied);
  assert.deepEqual(m.counts(), { changes: 0, conflicts: 1 });
  assert.equal(d.chunk(1), 'D2');
});

test('edits in the result move and resize the chunks', () => {
  const m = new MergeModel(base, L('a B c d D2 e f g H1'), L('a B c d e g H2'));
  const r = () => m.chunks.map(c => [c.result.start, c.result.end]);
  assert.deepEqual(r(), [[1, 2], [4, 4], [5, 6], [7, 8]]);

  m.track({ line: 0, character: 1 }, { line: 0, character: 1 }, '\nx\ny');        // two lines added after "a"
  assert.deepEqual(r(), [[3, 4], [6, 6], [7, 8], [9, 10]]);
  m.track({ line: 3, character: 1 }, { line: 3, character: 1 }, '\n');        // Enter inside the first chunk
  assert.deepEqual(r(), [[3, 5], [7, 7], [8, 9], [10, 11]]);
  m.track({ line: 5, character: 2 }, { line: 5, character: 4 }, 'xyz');       // typing in the line below the first chunk
  m.track({ line: 3, character: 0 }, { line: 3, character: 0 }, 'x');         // ... and at its very start
  assert.deepEqual(r(), [[3, 5], [7, 7], [8, 9], [10, 11]]);
  m.track({ line: 0, character: 0 }, { line: 3, character: 0 }, '');        // the three lines above it deleted
  assert.deepEqual(r(), [[0, 2], [4, 4], [5, 6], [7, 8]]);
  m.track({ line: 5, character: 0 }, { line: 6, character: 0 }, '');        // the third chunk's line deleted
  assert.deepEqual(r(), [[0, 2], [4, 4], [5, 5], [6, 7]]);
  m.track({ line: 1, character: 0 }, { line: 6, character: 0 }, 'x\n');        // a selection across chunks replaced by one line
  assert.deepEqual(r(), [[0, 2], [2, 2], [2, 2], [2, 3]]);
});

test('lines map between the panes around and inside chunks', () => {
  const m = new MergeModel(base, L('a B c d D2 e f g H1'), L('a B c d e g H2'));
  assert.equal(m.mapLine('left', 'right', 0), 0);
  assert.equal(m.mapLine('left', 'right', 5), 4);   // "e"
  assert.equal(m.mapLine('left', 'right', 7), 5);   // "g": after the line the right side deleted
  assert.equal(m.mapLine('right', 'left', 5), 7);
  assert.equal(m.mapLine('left', 'result', 4), 4);  // the inserted line shows the insertion point
  assert.equal(m.mapLine('result', 'left', 7), 8);
  assert.equal(m.mapLine('result', 'right', 20), 19);
});

test('line edits become text edits, also at the end of the document', () => {
  const len = () => 3;
  assert.deepEqual(toTextReplace({ start: 1, end: 2, lines: ['x', 'y'] }, 4, len, '\n'),
    { start: { line: 1, character: 0 }, end: { line: 2, character: 0 }, text: 'x\ny\n' });
  assert.deepEqual(toTextReplace({ start: 2, end: 4, lines: ['x'] }, 4, len, '\n'),
    { start: { line: 1, character: 3 }, end: { line: 3, character: 3 }, text: '\nx' });
  assert.deepEqual(toTextReplace({ start: 4, end: 4, lines: ['x'] }, 4, len, '\r\n'),
    { start: { line: 3, character: 3 }, end: { line: 3, character: 3 }, text: '\r\nx' });
  assert.deepEqual(toTextReplace({ start: 0, end: 4, lines: ['x', 'y'] }, 4, len, '\n'),
    { start: { line: 0, character: 0 }, end: { line: 3, character: 3 }, text: 'x\ny' });

  assert.deepEqual(splitLines('a\r\nb\n'), ['a', 'b', '']);
});
