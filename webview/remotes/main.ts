import { clear, h, icon, vscode } from '../shared/dom';

const api = vscode();
const post = (m: unknown) => api.postMessage(m);

interface Remote { name: string; fetchUrl: string; pushUrl: string; }

let remotes: Remote[] = [];
/** Name of the repository, when there are several. */
let repoName = '';
let selected: string | undefined;

const title = h('h2', 'Git Remotes');
const tbody = h('tbody');
const box = h('div', { style: 'flex:1;overflow:auto;outline:none', tabindex: 0 },
  h('table.grid', h('thead', h('tr', h('th', { style: 'width:30%' }, 'Name'), h('th', 'URL'))), tbody));
const btnAdd = h('button.button', { title: 'Define a remote', onclick: () => post({ type: 'add' }) }, 'Add…') as HTMLButtonElement;
const btnEdit = h('button.button', {
  title: 'Change the name or the URL of the remote',
  onclick: () => edit(),
}, 'Edit…') as HTMLButtonElement;
const btnRemove = h('button.button', { onclick: () => remove() }, 'Remove') as HTMLButtonElement;

document.getElementById('root')!.append(h('div.dialog', title,
  h('div', { style: 'display:flex;gap:12px;flex:1;min-height:0' },
    h('div.panes', { style: 'flex:1' }, h('div.pane', { style: 'flex:1' }, box)),
    h('div.side-buttons', btnAdd, btnEdit, btnRemove)),
  h('div.footer', h('span.spacer'), h('button.button', { onclick: () => post({ type: 'close' }) }, 'Close'))));

const current = () => remotes.find(r => r.name === selected);

function edit(): void {
  if (current()) {
    post({ type: 'edit', name: current()!.name });
  }
}

function remove(): void {
  if (current()) {
    post({ type: 'remove', name: current()!.name });
  }
}

function render(): void {
  title.textContent = repoName ? `Git Remotes of ${repoName}` : 'Git Remotes';

  clear(tbody);
  if (!remotes.length) {
    tbody.append(h('tr.repo-group', h('td', { colspan: 2 }, 'No remotes are defined. Use Add… to define one.')));
  }

  for (const r of remotes) {
    const pushes = r.pushUrl && r.pushUrl !== r.fetchUrl;
    const tr = h('tr', {
      className: r.name === selected ? 'selected' : '',
      title: pushes ? `${r.fetchUrl}\nPush: ${r.pushUrl}` : r.fetchUrl,
    },
      h('td', icon('cloud'), ' ', h('span', r.name)),
      h('td', r.fetchUrl, pushes && h('span.muted', { style: 'margin-left:8px' }, `push: ${r.pushUrl}`)));

    tr.dataset.name = r.name;

    tr.addEventListener('mousedown', () => {
      selected = r.name;
      markSelected();
    });

    tr.addEventListener('dblclick', () => edit());
    tbody.append(tr);
  }

  updateButtons();
}

function markSelected(): void {
  for (const row of tbody.querySelectorAll<HTMLElement>('tr[data-name]')) {
    row.classList.toggle('selected', row.dataset.name === selected);
  }

  updateButtons();
}

function updateButtons(): void {
  btnEdit.disabled = btnRemove.disabled = !current();
}

box.addEventListener('keydown', e => {
  const idx = remotes.findIndex(r => r.name === selected);

  const sel = (i: number) => {
    const r = remotes[Math.max(0, Math.min(remotes.length - 1, i))];
    if (!r) {
      return;
    }

    selected = r.name;
    markSelected();
    tbody.querySelector('tr.selected')?.scrollIntoView({ block: 'nearest' });
  };

  if (e.key === 'ArrowDown') {
    sel(idx + 1);
  } else if (e.key === 'ArrowUp') {
    sel(idx - 1);
  } else if (e.key === 'Home') {
    sel(0);
  } else if (e.key === 'End') {
    sel(remotes.length - 1);
  } else if (e.key === 'Enter' || e.key === 'F2') {
    edit();
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    remove();
  } else if (e.key === 'Insert') {
    post({ type: 'add' });
  } else {
    return;
  }

  e.preventDefault();
});

window.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    post({ type: 'close' });
  }
});

window.addEventListener('message', e => {
  const m = e.data;
  if (m.type === 'state') {
    remotes = m.remotes;
    repoName = m.repo ?? '';

    // opened for another repository
    if (m.reset) {
      selected = undefined;
    }

    if (!current()) {
      selected = remotes[0]?.name;
    }

    render();
  } else if (m.type === 'select') {
    // the remote that was added or edited; the state with it came before
    if (remotes.some(r => r.name === m.name)) {
      selected = m.name;
    }

    markSelected();
    box.focus();
  }
});

box.focus();
post({ type: 'ready' });
