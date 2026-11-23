import { clear, h, icon, linkButton, vscode } from '../shared/dom';

const api = vscode();
const post = (m: unknown) => api.postMessage(m);

interface Entry { root: string; name: string; path: string; registered: boolean; valid: boolean; ignored: boolean; scanned: boolean; branch?: string; }
let entries: Entry[] = [];
let auto = true;
let scanning = false;
/** Git cannot be run: whether a folder holds a repository is not known then. */
let gitMissing = false;
let selected = new Set<string>();
let anchor = 0;

const tbody = h('tbody');
const box = h('div', { style: 'flex:1;overflow:auto;outline:none', tabindex: 0 },
  h('table.grid', h('thead', h('tr', h('th', 'Repository'), h('th', { style: 'width:30%' }, 'Branch'))), tbody));
const btnAdd = h('button.button', { title: 'Register a repository that scanning does not find', onclick: () => post({ type: 'add' }) }, 'Add…') as HTMLButtonElement;
const btnRegister = h('button.button', { onclick: () => register() }, 'Register') as HTMLButtonElement;
const btnUnregister = h('button.button', { onclick: () => unregister() }, 'Unregister') as HTMLButtonElement;
const btnRescan = h('button.button', { title: 'Look for repositories in the workspace again', onclick: () => post({ type: 'rescan' }) }, 'Rescan') as HTMLButtonElement;
const autoBox = h('span.checkbox');
const autoRow = h('label.repo-auto', { tabindex: 0, role: 'checkbox', onclick: () => post({ type: 'setAuto', value: !auto }) },
  autoBox, h('span', 'Enable automatic registration'),
  h('span.muted', 'Register the repositories found in the workspace as they appear'));
const progress = h('span.progress');
const banner = h('div.banner.hidden');

document.getElementById('root')!.append(h('div.dialog', h('h2', 'Repositories'), banner,
  h('div', { style: 'display:flex;gap:12px;flex:1;min-height:0' },
    h('div.panes', { style: 'flex:1' }, h('div.pane', { style: 'flex:1' }, box)),
    h('div.side-buttons', btnAdd, btnRegister, btnUnregister, btnRescan)),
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

function register(): void {
  const roots = picked().filter(e => !e.registered).map(e => e.root);
  if (roots.length) post({ type: 'register', roots });
}
function unregister(): void {
  const roots = picked().filter(removable).map(e => e.root);
  if (roots.length) post({ type: 'unregister', roots });
}

function render(): void {
  clear(tbody);
  const list = rows();
  const group = (label: string) => tbody.append(h('tr.repo-group', h('td', { colspan: 2 }, label)));
  if (!list.length) tbody.append(h('tr.repo-group', h('td', { colspan: 2 }, scanning ? 'Looking for repositories…' : 'No repositories found. Use Add… to register one.')));
  list.forEach((e, i) => {
    if (!e.registered && (i === 0 || list[i - 1].registered)) group('Unregistered repositories:');
    // without Git a registered folder is not known to be broken
    const invalid = e.registered && !e.valid && !gitMissing;
    const note = !e.registered ? (e.ignored ? 'ignored by the repository around it' : '') : e.valid || gitMissing ? '' : 'no Git repository found';
    const tr = h('tr', { className: (selected.has(e.root) ? 'selected' : '') + (invalid ? ' repo-invalid' : '') + (e.registered ? '' : ' repo-unregistered'), title: e.root },
      h('td', icon(invalid ? 'warning' : 'repo'), ' ', h('span', e.name),
        h('span.muted', { style: 'margin-left:6px;font-size:.92em' }, e.path)),
      h('td', e.registered && e.valid ? e.branch ?? '' : h('span.muted', note)));
    tr.dataset.root = e.root;
    tr.addEventListener('mousedown', ev => {
      if (ev.shiftKey) selected = new Set(list.slice(Math.min(anchor, i), Math.max(anchor, i) + 1).map(x => x.root));
      else if (ev.ctrlKey || ev.metaKey) { if (selected.has(e.root)) selected.delete(e.root); else selected.add(e.root); anchor = i; }
      else { selected = new Set([e.root]); anchor = i; }
      for (const row of tbody.querySelectorAll<HTMLElement>('tr[data-root]')) row.classList.toggle('selected', selected.has(row.dataset.root!));
      updateButtons();
    });
    tr.addEventListener('dblclick', () => { if (!e.registered) register(); });
    tbody.append(tr);
  });
  autoBox.classList.toggle('checked', auto);
  clear(autoBox);
  if (auto) autoBox.append(icon('check'));
  autoRow.setAttribute('aria-checked', String(auto));
  clear(banner);
  banner.classList.toggle('hidden', !gitMissing);
  if (gitMissing) {
    const link = (text: string, id: string) => linkButton(text, () => post({ type: 'setup', id }));
    banner.append(icon('warning'), h('span.banner-text', 'Git is not installed, so the repositories cannot be read. Install Git and add it to the PATH, or set the path of the Git executable in the git.path setting.'),
      link('Download Git', 'downloadGit'), link('Open Setting', 'gitPath'), link('Retry', 'retry'));
  }
  clear(progress);
  if (scanning) progress.append(icon('loading', 'codicon-modifier-spin'), 'Looking for repositories…');
  updateButtons();
}

function updateButtons(): void {
  const sel = picked();
  btnRegister.disabled = !sel.some(e => !e.registered);
  btnUnregister.disabled = !sel.some(removable);
  btnUnregister.title = gitMissing ? 'Git is not installed: the repositories cannot be checked'
    : sel.some(kept) ? 'Switch off automatic registration to unregister a repository that scanning finds' : '';
  btnRescan.disabled = scanning;
  btnAdd.disabled = gitMissing;
}

autoRow.addEventListener('keydown', e => {
  if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); post({ type: 'setAuto', value: !auto }); }
});

box.addEventListener('keydown', e => {
  const list = rows();
  const idx = list.findIndex(x => selected.has(x.root));
  const sel = (i: number) => { i = Math.max(0, Math.min(list.length - 1, i)); if (list[i]) { selected = new Set([list[i].root]); anchor = i; render(); } };
  if (e.key === 'ArrowDown') sel(idx + 1);
  else if (e.key === 'ArrowUp') sel(idx - 1);
  else if (e.key === 'Delete') unregister();
  else if (e.key === 'Enter') register();
  else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) { selected = new Set(list.map(x => x.root)); render(); }
  else return;
  e.preventDefault();
});
window.addEventListener('keydown', e => { if (e.key === 'Escape') post({ type: 'close' }); });

window.addEventListener('message', e => {
  const m = e.data;
  if (m.type === 'select') {
    selected = new Set([m.root]);
    render();
    return;
  }
  if (m.type !== 'state') return;
  entries = m.entries;
  auto = m.auto;
  scanning = m.scanning;
  gitMissing = !!m.gitMissing;
  selected = new Set([...selected].filter(r => entries.some(x => x.root === r)));
  render();
});
box.focus();
post({ type: 'ready' });
