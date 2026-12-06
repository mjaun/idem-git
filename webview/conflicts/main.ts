import { fileIcon, folderIcon } from '../shared/fileIcon';
import { clear, h, icon, vscode } from '../shared/dom';

const api = vscode();
const post = (m: unknown) => api.postMessage(m);

interface FileRow { path: string; yours: string; theirs: string; }

let files: FileRow[] = [];
let selected = new Set<string>();
let anchor = 0;

const desc = h('div.desc');
const thYours = h('th', { style: 'width:22%' }, 'Yours');
const thTheirs = h('th', { style: 'width:22%' }, 'Theirs');
const tbody = h('tbody');
const box = h('div', { style: 'flex:1;overflow:auto;outline:none', tabindex: 0 },
  h('table.grid', h('thead', h('tr', h('th', 'Name'), thYours, thTheirs)), tbody));
const btnYours = h('button.button', { onclick: () => accept('yours') }, 'Accept Yours') as HTMLButtonElement;
const btnTheirs = h('button.button', { onclick: () => accept('theirs') }, 'Accept Theirs') as HTMLButtonElement;
const btnMerge = h('button.button.primary', { onclick: () => merge() }, 'Merge…') as HTMLButtonElement;

document.getElementById('root')!.append(h('div.dialog', h('h2', 'Conflicts'), desc,
  h('div', { style: 'display:flex;gap:12px;flex:1;min-height:0' },
    h('div.panes', { style: 'flex:1' }, h('div.pane', { style: 'flex:1' }, box)),
    h('div.side-buttons', btnYours, btnTheirs, btnMerge)),
  h('div.footer', h('span.spacer'), h('button.button', { onclick: () => post({ type: 'close' }) }, 'Close'))));

function accept(side: 'yours' | 'theirs'): void {
  if (selected.size) {
    post({ type: 'accept', side, paths: [...selected] });
  }
}

function merge(): void {
  // double click and Enter are the Merge… button: they do nothing where it is disabled
  if (btnMerge.disabled) {
    return;
  }

  const p = [...selected][0];
  if (p) {
    post({ type: 'merge', path: p });
  }
}

function render(): void {
  clear(tbody);
  files.forEach((f, i) => {
    const slash = f.path.lastIndexOf('/');
    const tr = h('tr', { className: selected.has(f.path) ? 'selected' : '' },
      h('td', { title: f.path },
        fileIcon(f.path),
        ' ',
        h('span.st-conflict', f.path.slice(slash + 1)),
        slash >= 0 ? h('span.muted', { style: 'margin-left:6px;font-size:.92em' }, f.path.slice(0, slash)) : null),
      h('td', f.yours), h('td', f.theirs));

    tr.addEventListener('mousedown', e => {
      if (e.shiftKey) {
        selected = new Set(files.slice(Math.min(anchor, i), Math.max(anchor, i) + 1).map(x => x.path));
      } else if (e.ctrlKey || e.metaKey) {
        if (selected.has(f.path)) {
          selected.delete(f.path);
        } else {
          selected.add(f.path);
        }
        anchor = i;
      } else {
        selected = new Set([f.path]);
        anchor = i;
      }

      [...tbody.children].forEach((row, k) => row.classList.toggle('selected', selected.has(files[k].path)));
      updateButtons();
    });

    tr.addEventListener('dblclick', () => merge());
    tbody.append(tr);
  });

  updateButtons();
}

function updateButtons(): void {
  const none = selected.size === 0;
  btnYours.disabled = none;
  btnTheirs.disabled = none;

  const single = selected.size === 1 ? files.find(f => f.path === [...selected][0]) : undefined;
  btnMerge.disabled = !single || single.yours === 'Deleted' || single.theirs === 'Deleted';
}

box.addEventListener('keydown', e => {
  const idx = files.findIndex(f => selected.has(f.path));

  const sel = (i: number) => {
    i = Math.max(0, Math.min(files.length - 1, i));
    if (files[i]) {
      selected = new Set([files[i].path]);
      anchor = i;
      render();
    }
  };

  if (e.key === 'ArrowDown') {
    sel(idx + 1);
  } else if (e.key === 'ArrowUp') {
    sel(idx - 1);
  } else if (e.key === 'Enter') {
    merge();
  } else if (e.key === 'Escape') {
    post({ type: 'close' });
  } else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
    selected = new Set(files.map(f => f.path));
    render();
  } else {
    return;
  }

  e.preventDefault();
});

window.addEventListener('message', e => {
  const m = e.data;
  if (m.type !== 'state') {
    return;
  }

  files = m.files;
  desc.textContent = m.description;
  thYours.textContent = m.yours ? `Yours (${m.yours})` : 'Yours';
  thTheirs.textContent = m.theirs ? `Theirs (${m.theirs})` : 'Theirs';

  selected = new Set([...selected].filter(p => files.some(f => f.path === p)));
  if (!selected.size && files.length) {
    selected.add(files[0].path);
  }

  render();
  box.focus();
});

post({ type: 'ready' });
