// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the actions on the entries of an interactive rebase and their keys.
//   plugins/git4idea/backend/src/rebase/interactive/dialog/GitInteractiveRebaseDialog.kt
//   plugins/git4idea/backend/src/rebase/interactive/dialog/ChangeEntryStateActions.kt
//   plugins/git4idea/backend/src/rebase/GitRebaseEntry.kt
// Rewritten in TypeScript and modified for Idem Git.

import { fileIcon, folderIcon, statusBadge } from '../shared/fileIcon';
import { channel, clear, h, icon, iconButton, linkButton } from '../shared/dom';
import { showMenu, MenuItem } from '../shared/menu';
import { buildPathTree, Tree } from '../shared/tree';
import { plural, shortHash } from '../shared/format';
import { selectionAfterClick, selectionAfterMove } from '../shared/selection';
import type { Change, Commit, CommitDetails, RebaseTodoEntry } from '../../src/common/types';
import type { RebaseToHost, RebaseToWebview } from '../../src/common/protocol';

const { post, onMessage } = channel<RebaseToHost, RebaseToWebview>();

type Action = RebaseTodoEntry['action'];
interface Entry { commit: Commit; action: Action; message?: string; }

/** Entries in the order the dialog shows them. */
let entries: Entry[] = [];
let original: string[] = [];
let messages: Record<string, string> = {};
let selected = new Set<number>();
let anchor = 0;
/** A row is selected by its index, which is its key as well. */
const keyAt = (i: number) => i;
const details = new Map<string, CommitDetails>();
type FNode = { kind: 'dir'; name: string } | { kind: 'file'; change: Change; hash: string };

const NAMES: Record<Action, string> = {
  pick: 'Pick',
  reword: 'Reword',
  squash: 'Squash',
  fixup: 'Fixup',
  drop: 'Drop',
  edit: 'Edit',
};
const ICONS: Record<Action, string> = {
  pick: 'git-commit',
  reword: 'edit',
  squash: 'fold-up',
  fixup: 'fold-up',
  drop: 'close',
  edit: 'debug-pause',
};

const title = h('h2', 'Rebasing Commits');
const banner = h('div.banner.hidden');
const tbody = h('tbody');
const tableBox = h('div', { style: 'flex:1;overflow:auto;outline:none', tabindex: 0 },
  h('table.grid',
    h('thead', h('tr', h('th', { style: 'width:90px' }, 'Action'), h('th', { style: 'width:84px' }, 'Hash'), h('th', 'Subject'))),
    tbody));
const resetLink = linkButton('Reset', () => reset(), { className: 'hidden' });
const infoBox = h('div.info', { style: 'flex:1 1 40%;overflow:auto;padding:8px 12px;border-top:1px solid var(--border);user-select:text' });

const filesTree = new Tree<FNode>({
  render: (n, el, expanded) => {
    if (n.data.kind === 'dir') {
      el.append(folderIcon(n.data.name, expanded) ?? '', h('span.name', n.data.name));
      return;
    }
    el.classList.add(`st-${n.data.change.status}`, 'st');
    el.append(fileIcon(n.data.change.path), h('span.name', n.data.change.path.split('/').pop()!), statusBadge(n.data.change.status));
  },
  onSelectionChange: nodes => {
    const d = nodes[0]?.data;
    if (nodes.length === 1 && d.kind === 'file') {
      post({ type: 'diff', hash: d.hash, change: d.change });
    }
  },
});

const textButton = (label: string, title: string, onclick: () => void) =>
  h('button.button', { title, onclick }, label) as HTMLButtonElement;
const buttons = {
  up: iconButton('arrow-up', 'Move Up (Alt+Up)', () => move(-1)),
  down: iconButton('arrow-down', 'Move Down (Alt+Down)', () => move(1)),
  pick: textButton('Pick', 'Alt+P', () => setAction('pick')),
  edit: textButton('Stop to Edit', 'Alt+E', () => setAction('edit')),
  reword: textButton('Reword', 'Alt+R / F2', () => startReword()),
  squash: textButton('Squash', 'Alt+S', () => setAction('squash')),
  fixup: textButton('Fixup', 'Alt+F', () => setAction('fixup')),
  drop: textButton('Drop', 'Alt+D / Delete', () => setAction('drop')),
};

const toolbar = h('div.toolbar',
  buttons.up, buttons.down,
  h('span.sep'),
  buttons.pick, buttons.edit,
  h('span.sep'),
  buttons.reword, buttons.squash, buttons.fixup, buttons.drop,
  h('span.spacer'), resetLink);

// a click on a button of the toolbar leaves the keys with the table (not while a message is edited in a row)
toolbar.addEventListener('click', () => {
  if (!(document.activeElement instanceof HTMLInputElement)) {
    tableBox.focus();
  }
});

function updateToolbar(): void {
  const none = selected.size === 0;
  const squashable = [...selected].some(canSquash);

  buttons.up.disabled = none || selected.has(0);
  buttons.down.disabled = none || selected.has(entries.length - 1);
  buttons.pick.disabled = buttons.edit.disabled = buttons.reword.disabled = buttons.drop.disabled = none;
  buttons.squash.disabled = buttons.fixup.disabled = !squashable;
}

const startButton = h('button.button.primary', { onclick: () => start() }, 'Start Rebasing') as HTMLButtonElement;
const cancelButton = h('button.button', { onclick: () => post({ type: 'cancel', dirty: isDirty() }) }, 'Cancel') as HTMLButtonElement;

document.getElementById('root')!.append(h('div.dialog', title, banner, toolbar,
  h('div.panes',
    h('div.pane', { style: 'flex:1 1 58%;border-right:1px solid var(--border)' }, tableBox),
    h('div.pane', { style: 'flex:1 1 42%' }, filesTree.el, infoBox)),
  h('div.footer', h('span.spacer'),
    startButton, cancelButton)));

function isDirty(): boolean {
  return entries.some((e, i) => e.action !== 'pick' || e.commit.hash !== original[i]);
}

/** While git rebases by the plan the dialog only shows that. */
let busy = false;

function setBusy(label?: string): void {
  busy = !!label;
  startButton.disabled = cancelButton.disabled = busy;
  startButton.textContent = label ?? 'Start Rebasing';
  document.querySelector('.dialog')?.classList.toggle('busy', busy);
}

function showBanner(kind: 'warning' | 'error', text: string): void {
  clear(banner);
  banner.classList.remove('hidden');
  banner.classList.toggle('error', kind === 'error');
  banner.append(icon(kind), h('span', { style: 'white-space:pre-wrap' }, text));
}

function reset(): void {
  const byHash = new Map(entries.map(e => [e.commit.hash, e.commit]));
  entries = original.map(hash => ({ commit: byHash.get(hash)!, action: 'pick' as Action }));
  render();
}

/** The first (oldest) entry cannot be squashed into anything. */
const canSquash = (i: number) => entries.slice(0, i).some(e => e.action !== 'drop');

function setAction(a: Action): void {
  for (const i of selected) {
    if ((a === 'squash' || a === 'fixup') && !canSquash(i)) {
      continue;
    }

    entries[i].action = a;
    if (a !== 'reword') {
      entries[i].message = undefined;
    }
  }

  render();
}

function move(delta: number): void {
  const idx = [...selected].sort((a, b) => a - b);
  if (!idx.length) {
    return;
  }
  if (delta < 0 && idx[0] === 0) {
    return;
  }
  if (delta > 0 && idx[idx.length - 1] === entries.length - 1) {
    return;
  }

  // The anchor is a row, not a place: it goes along when it is one of the moved rows, and is where the moved
  // rows pushed it otherwise (it need not be selected: Ctrl+click takes the anchor out of the selection).
  const anchorEntry = entries[anchor];

  const order = delta < 0 ? idx : idx.reverse();
  for (const i of order) {
    [entries[i], entries[i + delta]] = [entries[i + delta], entries[i]];
  }

  selected = new Set(idx.map(i => i + delta));
  anchor = Math.max(0, entries.indexOf(anchorEntry));

  // a squash/fixup that ended up first becomes a pick
  const first = entries.findIndex(e => e.action !== 'drop');
  if (first >= 0 && (entries[first].action === 'squash' || entries[first].action === 'fixup')) {
    entries[first].action = 'pick';
  }

  render();
}

function startReword(): void {
  const i = [...selected][0];
  if (i === undefined) {
    return;
  }

  const e = entries[i];
  const cell = tbody.children[i]?.querySelector('.rb-subject') as HTMLElement | null;
  if (!cell) {
    return;
  }

  clear(cell);
  const input = h('input', {
    type: 'text',
    value: (e.message ?? messages[e.commit.hash] ?? e.commit.subject).split('\n')[0],
    style: 'width:100%',
  }) as HTMLInputElement;

  let done = false;
  const apply = (ok: boolean) => {
    if (done) {
      return;
    }

    done = true;

    const v = input.value.trim();
    const old = messages[e.commit.hash] ?? e.commit.subject;
    if (ok && v && v !== old.split('\n')[0]) {
      e.action = 'reword';
      const rest = old.includes('\n') ? old.slice(old.indexOf('\n')) : '';
      e.message = v + rest;
    }

    render();
    tableBox.focus();
  };

  input.addEventListener('keydown', ev => {
    ev.stopPropagation();

    if (ev.key === 'Enter') {
      apply(true);
    }
    if (ev.key === 'Escape') {
      apply(false);
    }
  });

  input.addEventListener('blur', () => apply(true));

  cell.append(input);
  input.focus();
  input.select();
}

function render(): void {
  clear(tbody);
  entries.forEach((e, i) => {
    const subject = (e.message ?? e.commit.subject).split('\n')[0];
    const tr = h('tr', { className: `rb-${e.action} ${selected.has(i) ? 'selected' : ''}` },
      h('td', icon(ICONS[e.action]), ' ', h('span.rb-action', NAMES[e.action])),
      h('td', { style: 'font-family:var(--vscode-editor-font-family)' }, shortHash(e.commit.hash)),
      h('td.rb-subject', { title: subject }, subject));

    tr.addEventListener('mousedown', ev => {
      if (ev.button === 2 && selected.has(i)) {
        return;
      }

      ({ selected, anchor } = selectionAfterClick({ selected, anchor }, i, ev, keyAt));
      syncSelection();
    });

    tr.addEventListener('dblclick', () => startReword());

    tr.addEventListener('contextmenu', ev => {
      ev.preventDefault();

      const squashable = [...selected].some(canSquash);
      const items: MenuItem[] = [
        { label: 'Pick', hint: 'Alt+P', run: () => setAction('pick') },
        { label: 'Stop to Edit', hint: 'Alt+E', run: () => setAction('edit') },
        { label: 'Reword', hint: 'Alt+R', run: () => startReword() },
        { label: 'Squash', hint: 'Alt+S', enabled: squashable, run: () => setAction('squash') },
        { label: 'Fixup', hint: 'Alt+F', enabled: squashable, run: () => setAction('fixup') },
        { label: 'Drop', hint: 'Alt+D', run: () => setAction('drop') },
      ];
      showMenu(items, ev.clientX, ev.clientY);
    });

    tbody.append(tr);
  });

  resetLink.classList.toggle('hidden', !isDirty());

  // the host keeps the plan, for the case that the tab is closed without Cancel
  post({
    type: 'plan',
    entries: isDirty() ? entries.map(e => ({ hash: e.commit.hash, action: e.action, message: e.message })) : undefined,
  });
  renderDetails();
}

function syncSelection(): void {
  [...tbody.children].forEach((tr, i) => tr.classList.toggle('selected', selected.has(i)));
  renderDetails();
}

function renderDetails(): void {
  updateToolbar();
  clear(infoBox);

  const i = [...selected][0];
  const e = selected.size === 1 ? entries[i] : undefined;
  if (!e) {
    filesTree.setRoots([]);
    infoBox.append(h('div.muted', selected.size ? 'Select to show commit details' : 'No commits selected'));
    return;
  }

  const d = details.get(e.commit.hash);
  if (!d) {
    post({ type: 'details', hash: e.commit.hash });
  }

  const items = (d?.changes ?? []).map(c => ({ path: c.path, change: c }));
  filesTree.setRoots(buildPathTree<(typeof items)[number], FNode>(
    items,
    'd:',
    name => ({ kind: 'dir', name }),
    it => ({ kind: 'file', change: it.change, hash: e.commit.hash }),
    it => `f:${it.path}`,
  ));

  infoBox.append(
    h('div', { style: 'font-weight:600;white-space:pre-wrap' }, e.message ?? messages[e.commit.hash] ?? e.commit.subject),
    h('div.muted', { style: 'margin-top:6px' },
      `${shortHash(e.commit.hash)} ${e.commit.author} <${e.commit.email}> on ${new Date(e.commit.authorDate * 1000).toLocaleString()}`),
  );
}

/** Converts the table into todo entries; squash groups get a combined message on their last member. */
function start(): void {
  if (busy) {
    return;
  }

  const out: { action: Action; hash: string; message?: string }[] = [];
  let group: { parts: string[]; custom: boolean } | undefined;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const msg = e.message ?? messages[e.commit.hash] ?? e.commit.subject;

    if (e.action === 'drop') {
      out.push({ action: 'drop', hash: e.commit.hash });
      continue;
    }

    if (e.action === 'squash' || e.action === 'fixup') {
      if (group && e.action === 'squash') {
        group.parts.push(msg);
        group.custom = true;
      }
      out.push({ action: e.action, hash: e.commit.hash });
    } else {
      group = { parts: [msg], custom: e.action === 'reword' };
      out.push({ action: e.action === 'reword' ? 'pick' : e.action, hash: e.commit.hash });
    }

    // close the group when the next non-dropped entry starts a new one
    const next = entries.slice(i + 1).find(x => x.action !== 'drop');
    if (group && (!next || (next.action !== 'squash' && next.action !== 'fixup'))) {
      if (group.custom) {
        const last = out[out.length - 1];
        last.message = group.parts.join('\n\n');
        if (last.action === 'pick') {
          last.action = 'reword';
        }
      }
      group = undefined;
    }
  }

  post({ type: 'start', entries: out });
}

tableBox.addEventListener('keydown', e => {
  if (busy) {
    return;
  }

  const cur = [...selected].sort((a, b) => a - b);

  const sel = (i: number) => {
    // an index is always a key, so there is a selection to move to even in an empty table
    const next = selectionAfterMove({ selected, anchor }, i, entries.length, e.shiftKey, keyAt)!;
    ({ selected, anchor } = next);

    render();
    tbody.children[next.index]?.scrollIntoView({ block: 'nearest' });
  };

  const k = e.key.toLowerCase();
  if (e.altKey && e.key === 'ArrowUp') {
    move(-1);
  } else if (e.altKey && e.key === 'ArrowDown') {
    move(1);
  } else if (e.key === 'ArrowUp') {
    sel((cur[0] ?? 1) - 1);
  } else if (e.key === 'ArrowDown') {
    sel((cur[cur.length - 1] ?? -1) + 1);
  } else if (e.altKey && k === 'p') {
    setAction('pick');
  } else if (e.altKey && k === 'e') {
    setAction('edit');
  } else if ((e.altKey && k === 'r') || e.key === 'F2') {
    startReword();
  } else if (e.altKey && k === 's') {
    setAction('squash');
  } else if (e.altKey && k === 'f') {
    setAction('fixup');
  } else if ((e.altKey && k === 'd') || e.key === 'Delete') {
    setAction('drop');
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    start();
  } else if (e.key === 'Escape') {
    post({ type: 'cancel', dirty: isDirty() });
  } else {
    return;
  }

  e.preventDefault();

  // VS Code hands the keys of a webview on to the window, where Alt+E, Alt+S, … open the menu bar: a key that
  // did something here stops here
  e.stopPropagation();
});

onMessage(m => {
  if (m.type === 'state') {
    messages = m.messages;
    const commits = m.commits;
    title.textContent = m.onto ? `Rebasing ${m.branch} onto ${m.onto}` : `Rebasing Commits (${m.branch})`;

    if (m.changed) {
      // HEAD moved while the dialog was open
      const added = commits.slice(original.length);
      const onTop = commits.length > original.length && original.every((hash, i) => commits[i].hash === hash);
      showBanner('warning', onTop
        ? `${m.branch} has changed: ${plural(added.length, 'new commit')} ${added.length === 1 ? 'was' : 'were'} added to the list.`
        : `${m.branch} has changed: the commits were read again${isDirty() ? ' and the planned actions were discarded' : ''}.`);

      if (onTop) {
        // what was planned so far still applies: the new commits are picked after it
        entries.push(...added.map(c => ({ commit: c, action: 'pick' as Action })));
        original = commits.map(c => c.hash);
        render();
        return;
      }
    }

    entries = commits.map(c => ({ commit: c, action: 'pick' as Action }));
    original = entries.map(x => x.commit.hash);

    const plan = m.plan;
    if (plan && plan.length === commits.length && plan.every(p => commits.some(c => c.hash === p.hash))) {
      // the dialog was closed with its tab while it had a plan: here it is again
      const byHash = new Map(commits.map(c => [c.hash, c]));
      entries = plan.map(p => ({ commit: byHash.get(p.hash)!, action: p.action, message: p.message }));
      showBanner('warning', 'The actions planned when the dialog was closed are back. Reset returns to the commits as they are.');
    }

    selected = new Set([entries.length - 1]);
    anchor = entries.length - 1;
    render();
    tableBox.focus();
  } else if (m.type === 'busy') {
    setBusy(m.label);
  } else if (m.type === 'failed') {
    showBanner('error', `The rebase was not started: ${m.message}`);
    tableBox.focus();
  } else if (m.type === 'details') {
    details.set(m.details.hash, m.details);
    renderDetails();
  }
});

post({ type: 'ready' });
