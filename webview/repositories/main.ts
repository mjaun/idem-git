import { channel, clear, h, icon, linkButton } from '../shared/dom';
import { selectionAfterClick, selectionAfterMove } from '../shared/selection';
import { REPO_PALETTE } from '../../src/common/repoColor';
import type { RepositoriesToHost, RepositoriesToWebview, RepositoryRow } from '../../src/common/protocol';

const { post, onMessage } = channel<RepositoriesToHost, RepositoriesToWebview>();

type Entry = RepositoryRow;

let entries: Entry[] = [];
let auto = true;
let scanning = false;
/** Git cannot be run: whether a folder holds a repository is not known then. */
let gitMissing = false;
let selected = new Set<string>();
let anchor = 0;

const tbody = h('tbody');
const box = h('div', { style: 'flex:1;overflow:auto;outline:none', tabindex: 0 },
  h('table.grid',
    h('thead', h('tr', h('th', 'Repository'), h('th', { style: 'width:30%' }, 'Branch'), h('th', { style: 'width:60px' }, 'Color'))),
    tbody));
const btnAdd = h('button.button', {
  title: 'Register a repository that scanning does not find',
  onclick: () => post({ type: 'add' }),
}, 'Add…') as HTMLButtonElement;
const btnRegister = h('button.button', { onclick: () => register() }, 'Register') as HTMLButtonElement;
const btnUnregister = h('button.button', { onclick: () => unregister() }, 'Unregister') as HTMLButtonElement;
const btnUp = h('button.button', {
  title: 'Move the repository up in the lists of repositories (Alt+Up)',
  onclick: () => move(-1),
}, 'Move Up') as HTMLButtonElement;
const btnDown = h('button.button', {
  title: 'Move the repository down in the lists of repositories (Alt+Down)',
  onclick: () => move(1),
}, 'Move Down') as HTMLButtonElement;
const btnRescan = h('button.button', {
  title: 'Look for repositories in the workspace again',
  onclick: () => post({ type: 'rescan' }),
}, 'Rescan') as HTMLButtonElement;
const autoBox = h('span.checkbox');
const autoRow = h('label.repo-auto', { tabindex: 0, role: 'checkbox', onclick: () => toggleAuto() },
  autoBox, h('span', 'Enable automatic registration'),
  h('span.muted', 'Register the repositories found in the workspace as they appear'));
const progress = h('span.progress');
const banner = h('div.banner.hidden');

document.getElementById('root')!.append(h('div.dialog', h('h2', 'Repositories'), banner,
  h('div', { style: 'display:flex;gap:12px;flex:1;min-height:0' },
    h('div.panes', { style: 'flex:1' }, h('div.pane', { style: 'flex:1' }, box)),
    h('div.side-buttons', btnAdd, btnRegister, btnUnregister, btnUp, btnDown, btnRescan)),
  autoRow,
  h('div.footer', progress, h('span.spacer'), h('button.button', { onclick: () => post({ type: 'close' }) }, 'Close'))));

/** The rows in the order they are shown: registered ones, then the unregistered ones. */
const rows = () => [...entries.filter(e => e.registered), ...entries.filter(e => !e.registered)];
const picked = () => entries.filter(e => selected.has(e.root));
/** Automatic registration registers it again: the scan finds it. */
const kept = (e: Entry) => auto && e.registered && e.valid && e.scanned;
/**
 * A registered root can go while automatic registration is off, when there is no repository in it, or when
 * scanning does not find it (it was added by hand).
 */
const removable = (e: Entry) => !gitMissing && e.registered && !kept(e);

/** Shown at once, like the other changes below; the answer of the extension confirms it. */
function toggleAuto(): void {
  auto = !auto;
  render();
  post({ type: 'setAuto', value: auto });
}

function register(): void {
  const added = picked().filter(e => !e.registered);
  if (!added.length) {
    return;
  }

  // registered at the end, and read by the extension in the background
  const roots = added.map(e => e.root);
  entries = [
    ...entries.filter(e => !added.includes(e)),
    ...added.map(e => ({ ...e, registered: true, valid: true, ignored: false, loading: true })),
  ];
  render();
  post({ type: 'register', roots });
}

function unregister(): void {
  const roots = picked().filter(removable).map(e => e.root);
  if (roots.length) {
    post({ type: 'unregister', roots });
  }
}

/** The registered roots after the selected ones moved a row up (-1) or down (1); undefined when none can. */
function moved(delta: -1 | 1): string[] | undefined {
  const roots = entries.filter(e => e.registered).map(e => e.root);
  let changed = false;

  // from the end they move towards, so that neighbours move together and stop at the end one after the other
  for (let n = 0; n < roots.length; n++) {
    const i = delta < 0 ? n : roots.length - 1 - n;
    const j = i + delta;
    if (j < 0 || j >= roots.length || !selected.has(roots[i]) || selected.has(roots[j])) {
      continue;
    }

    [roots[i], roots[j]] = [roots[j], roots[i]];
    changed = true;
  }

  return changed ? roots : undefined;
}

function move(delta: -1 | 1): void {
  const roots = moved(delta);
  if (!roots) {
    return;
  }

  // shown at once; the answer of the extension confirms it
  entries = [...roots.map(r => entries.find(e => e.root === r)!), ...entries.filter(e => !e.registered)];
  render();
  tbody.querySelector('tr.selected')?.scrollIntoView({ block: 'nearest' });
  post({ type: 'reorder', roots });
}

let popup: HTMLElement | undefined;
/** The colour dialog of the system is open: it takes the focus from the window. */
let pickingCustom = false;

function closePopup(): void {
  popup?.remove();
  popup = undefined;
  pickingCustom = false;
}

/** The colours to pick from for a repository; for all the selected ones when it is one of them. */
function pickColor(e: Entry, anchor: HTMLElement): void {
  closePopup();
  const targets = selected.has(e.root) ? picked().filter(x => x.registered && x.valid) : [e];
  const roots = targets.map(x => x.root);

  const set = (color: string | null) => {
    closePopup();
    post({ type: 'setColor', roots, color });
  };

  const custom = h('input', { type: 'color', value: e.color ?? '#808080', tabindex: -1 }) as HTMLInputElement;
  custom.addEventListener('change', () => set(custom.value));

  const reset = linkButton('Default', () => set(null), { title: 'The colour of the position in the list' });
  reset.disabled = !targets.some(x => x.customColor);

  const el = popup = h('div.color-popup', { role: 'dialog', 'aria-label': 'Color of the repository' },
    h('div.color-grid', ...REPO_PALETTE.map(c => h('button', {
      type: 'button',
      title: c,
      'aria-label': c,
      className: c === e.color ? 'current' : '',
      style: `background:${c}`,
      onclick: () => set(c),
    }))),
    h('div.color-links', linkButton('Custom…', () => {
      pickingCustom = true;
      custom.click();
    }), reset), custom);
  document.body.append(el);

  const r = anchor.getBoundingClientRect();
  el.style.left = Math.max(2, Math.min(r.left, document.documentElement.clientWidth - el.offsetWidth - 2)) + 'px';
  el.style.top = (
    r.bottom + el.offsetHeight + 4 > document.documentElement.clientHeight
      ? Math.max(2, r.top - el.offsetHeight - 2)
      : r.bottom + 2
  ) + 'px';

  (el.querySelector<HTMLElement>('button.current') ?? el.querySelector<HTMLElement>('button'))?.focus();
}

document.addEventListener('mousedown', ev => {
  if (popup && !popup.contains(ev.target as Node) && !(ev.target as HTMLElement).closest?.('.repo-swatch')) {
    closePopup();
  }
}, true);

window.addEventListener('blur', () => {
  if (!pickingCustom) {
    closePopup();
  }
});

window.addEventListener('focus', () => { pickingCustom = false; });

function render(): void {
  clear(tbody);
  const list = rows();
  const group = (label: string) => tbody.append(h('tr.repo-group', h('td', { colspan: 3 }, label)));

  if (!list.length) {
    tbody.append(h('tr.repo-group',
      h('td', { colspan: 3 }, scanning ? 'Looking for repositories…' : 'No repositories found. Use Add… to register one.')));
  }

  list.forEach((e, i) => {
    if (!e.registered && (i === 0 || list[i - 1].registered)) {
      group('Unregistered repositories:');
    }

    // without Git a registered folder is not known to be broken
    const invalid = e.registered && !e.valid && !gitMissing;
    const note = !e.registered
      ? (e.ignored ? 'ignored by the repository around it' : '')
      : e.valid || gitMissing ? '' : 'no Git repository found';
    const tr = h('tr', {
      className: (selected.has(e.root) ? 'selected' : '') + (invalid ? ' repo-invalid' : '') + (e.registered ? '' : ' repo-unregistered'),
      title: e.root,
    },
      h('td', icon(invalid ? 'warning' : 'repo'), ' ', h('span', e.name),
        h('span.muted', { style: 'margin-left:6px;font-size:.92em' }, e.path)),
      h('td', e.registered && e.valid && !e.loading ? e.branch ?? '' : h('span.muted', e.loading ? 'Loading…' : note)),
      h('td', e.registered && e.valid && e.color ? swatch(e) : ''));

    tr.dataset.root = e.root;

    tr.addEventListener('mousedown', ev => {
      // the colour of a selection is picked for all of it
      if ((ev.target as HTMLElement).closest('.repo-swatch') && selected.has(e.root)) {
        return;
      }

      ({ selected, anchor } = selectionAfterClick({ selected, anchor }, i, ev, k => list[k]?.root));

      for (const row of tbody.querySelectorAll<HTMLElement>('tr[data-root]')) {
        row.classList.toggle('selected', selected.has(row.dataset.root!));
      }

      updateButtons();
    });

    tr.addEventListener('dblclick', () => {
      if (!e.registered) {
        register();
      }
    });

    tbody.append(tr);
  });

  autoBox.classList.toggle('checked', auto);
  clear(autoBox);
  if (auto) {
    autoBox.append(icon('check'));
  }
  autoRow.setAttribute('aria-checked', String(auto));

  clear(banner);
  banner.classList.toggle('hidden', !gitMissing);
  if (gitMissing) {
    const link = (text: string, id: string) => linkButton(text, () => post({ type: 'setup', id }));
    banner.append(
      icon('warning'),
      h('span.banner-text', 'Git is not installed, so the repositories cannot be read. Install Git and add it to the PATH, or point the git.path setting to its executable.'),
      link('Download Git', 'downloadGit'), link('Open Setting', 'gitPath'), link('Retry', 'retry'));
  }

  clear(progress);
  if (scanning) {
    progress.append(icon('loading', 'codicon-modifier-spin'), 'Looking for repositories…');
  }

  updateButtons();
}

function swatch(e: Entry): HTMLElement {
  const title = `${e.customColor ? 'Color' : 'Default color'} of ${e.name} in the Git Log: ${e.color}. Click to change.`;
  const el = h('button.repo-swatch', { type: 'button', title, 'aria-label': title, style: `background:${e.color}` });

  el.addEventListener('click', () => {
    if (popup) {
      closePopup();
    } else {
      pickColor(e, el);
    }
  });

  el.addEventListener('dblclick', ev => ev.stopPropagation());

  // the keys of the list are not meant here
  el.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.stopPropagation();
    }
  });

  return el;
}

function updateButtons(): void {
  const sel = picked();
  btnRegister.disabled = !sel.some(e => !e.registered);
  btnUnregister.disabled = !sel.some(removable);
  btnUnregister.title = gitMissing ? 'Git is not installed: the repositories cannot be checked'
    : sel.some(kept) ? 'Switch off automatic registration to unregister a repository that scanning finds' : '';
  btnUp.disabled = !moved(-1);
  btnDown.disabled = !moved(1);
  btnRescan.disabled = scanning;
  btnAdd.disabled = gitMissing;
}

autoRow.addEventListener('keydown', e => {
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    e.stopPropagation();
    toggleAuto();
  }
});

box.addEventListener('keydown', e => {
  const list = rows();
  const idx = list.findIndex(x => selected.has(x.root));

  const sel = (i: number) => {
    const next = selectionAfterMove({ selected, anchor }, i, list.length, false, k => list[k]?.root);
    if (next) {
      ({ selected, anchor } = next);
      render();
    }
  };

  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    move(e.key === 'ArrowUp' ? -1 : 1);
  } else if (e.key === 'ArrowDown') {
    sel(idx + 1);
  } else if (e.key === 'ArrowUp') {
    sel(idx - 1);
  } else if (e.key === 'Delete') {
    unregister();
  } else if (e.key === 'Enter') {
    register();
  } else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
    selected = new Set(list.map(x => x.root));
    render();
  } else {
    return;
  }

  e.preventDefault();
});

window.addEventListener('keydown', e => {
  if (e.key !== 'Escape') {
    return;
  }

  if (popup) {
    closePopup();
    box.focus();
  } else {
    post({ type: 'close' });
  }
});

onMessage(m => {
  if (m.type === 'select') {
    selected = new Set([m.root]);
    render();
    return;
  }

  entries = m.entries;
  auto = m.auto;
  scanning = m.scanning;
  gitMissing = m.gitMissing;

  selected = new Set([...selected].filter(r => entries.some(x => x.root === r)));
  render();
});

box.focus();
post({ type: 'ready' });
