// The startup notification that offers to disable VS Code's built-in Git extension.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withHarness, ui, stub, Fixture, settle } from './harness';

const QUESTION = /built-in Git extension is enabled/;

/** The built-in Git extension is installed; the fixture runs before the extension starts. */
const builtin = (before?: () => void): Fixture => ({ setup: () => {
  stub.extensions.all = [{ id: 'vscode.git' }];
  before?.();
} });

const asked = () => ui.log.filter(l => l.kind === 'message' && QUESTION.test(l.title));

test('startup offers to disable the built-in Git extension', () => withHarness(async () => {
  await settle();
  assert.equal(asked().length, 1);
  assert.deepEqual(asked()[0].items, ['Disable', "Don't Ask Again"]);
  assert.equal(asked()[0].modal, undefined);
  // closing the notification changes nothing
  assert.equal(stub.state.config.has('git.enabled'), false);
}, builtin()));

test('Disable switches git.enabled off in the user settings', () => withHarness(async h => {
  await settle();
  assert.equal(stub.state.config.get('git.enabled'), false);
  assert.equal(stub.state.configTargets.get('git.enabled'), stub.ConfigurationTarget.Global);

  assert.equal(h.context.globalState.get('idemGit.builtinGit.dontAsk'), undefined);
}, builtin(() => ui.answer('Disable'))));

test("Don't Ask Again is remembered across windows and leaves Git enabled", () => withHarness(async h => {
  await settle();
  assert.equal(h.context.globalState.get('idemGit.builtinGit.dontAsk'), true);
  assert.equal(stub.state.config.has('git.enabled'), false);
  // the next start does not ask
  const { offerToDisableBuiltinGit } = await import('../src/features/builtinGit');
  await offerToDisableBuiltinGit(h.context);
  assert.equal(asked().length, 1);
}, builtin(() => ui.answer("Don't Ask Again"))));

test('startup does not ask when the built-in Git extension is already off', async () => {
  await withHarness(async () => {
    await settle();
    assert.equal(asked().length, 0);
  }, builtin(() => stub.control.setConfig('git.enabled', false)));

  // disabled as an extension: it is not among the extensions
  await withHarness(async () => {
    await settle();
    assert.equal(asked().length, 0);
  });
});
