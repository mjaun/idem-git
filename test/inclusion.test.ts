// Which changes the Commit view checks when its list is rebuilt (webview/commit/inclusion.ts).
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Inclusion, noteIncluded, syncInclusion } from '../webview/commit/inclusion';

const inc = (checked: string[] = [], known: string[] = []): Inclusion => ({ checked: new Set(checked), known: new Set(known) });
const checked = (i: Inclusion) => [...i.checked].sort();

test('The first state checks all changes of the active changelist', () => {
  const i = inc();
  syncInclusion(i, ['a', 'b'], ['x'], 'first');
  assert.deepEqual(checked(i), ['a', 'b']);
});

test('A refresh does not check a change that appeared, whether the selection was narrowed or not', () => {
  const all = inc(['a', 'b'], ['a', 'b']);
  syncInclusion(all, ['a', 'b', 'new'], [], 'refresh');
  assert.deepEqual(checked(all), ['a', 'b']);
  const narrowed = inc(['a'], ['a', 'b']); // after Commit File… on a
  syncInclusion(narrowed, ['a', 'b', 'new'], [], 'refresh');
  assert.deepEqual(checked(narrowed), ['a']);
  const none = inc();
  syncInclusion(none, ['new'], [], 'refresh');
  assert.deepEqual(checked(none), []);
});

test('Commit… checks the new changes of the active changelist and keeps what the user unchecked', () => {
  const i = inc(['a'], ['a', 'b']); // b was checked once and has been unchecked
  syncInclusion(i, ['a', 'b', 'new'], [], 'commit');
  assert.deepEqual(checked(i), ['a', 'new']);
});

test('Commit… with nothing checked checks the whole active changelist', () => {
  const i = inc([], ['a', 'b']);
  syncInclusion(i, ['a', 'b'], ['x'], 'commit');
  assert.deepEqual(checked(i), ['a', 'b']);
});

test('Commit… adds nothing while changes of another changelist are checked', () => {
  const i = inc(['x']);
  syncInclusion(i, ['a', 'new'], ['x'], 'commit');
  assert.deepEqual(checked(i), ['x']);
});

test('Changes that are gone are forgotten: the same file counts as new when it changes again', () => {
  const i = inc(['a'], ['a', 'b']);
  syncInclusion(i, ['a'], [], 'refresh'); // b was committed or reverted
  noteIncluded(i, ['a']);
  syncInclusion(i, ['a', 'b'], [], 'commit');
  assert.deepEqual(checked(i), ['a', 'b']);
});
