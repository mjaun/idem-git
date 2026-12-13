// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the presentation of the push target and the tag modes.
//   plugins/git4idea/backend/src/push/GitPushTargetPanel.java
//   plugins/git4idea/shared/src/git4idea/push/GitPushTagMode.kt
// Rewritten in TypeScript and modified for Idem Git.

import { fileIcon, folderIcon, statusBadge } from '../shared/fileIcon';
import { channel, checkBox, clear, h, icon, kb } from '../shared/dom';
import { showDropdown } from '../shared/menu';
import { buildPathTree, Tree, TreeNode } from '../shared/tree';
import { plural, prettyDate, shortHash } from '../shared/format';
import type { Change, Commit, CommitDetails } from '../../src/common/types';
import type { PushState, PushToHost, PushToWebview } from '../../src/common/protocol';

const { post, onMessage } = channel<PushToHost, PushToWebview>();

let state: PushState | undefined;
const details = new Map<string, CommitDetails>();
let pushTags = false;
let tagsMode: 'all' | 'follow' = 'all';
let runHooks = true;
/** Set while the extension pushes or fetches: what it is doing. Nothing else can be started meanwhile. */
let busy: string | undefined;

type Node = { kind: 'repo' } | { kind: 'commit'; commit: Commit };
type FNode = { kind: 'dir'; name: string } | { kind: 'file'; change: Change; hash: string };

const commitTree = new Tree<Node>({
  rowHeight: 24,
  label: 'Commits to push',
  render: (n, el) => {
    if (n.data.kind === 'repo') {
      const s = state!;

      const target = h('span.push-target', {
        title: 'Click to edit the target branch',
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          if (!busy) {
            post({ type: 'editTarget' });
          }
        },
      }, s.target);

      const remote = h('span.push-target', {
        title: 'Click to select another remote',
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          if (!busy) {
            post({ type: 'editRemote' });
          }
        },
      }, s.remote);

      el.append(h('span.name', s.source), h('span.muted', '→'), remote, h('span.muted', ':'), target);

      const mark = s.isNew ? (s.setUpstream ? 'New & Upstream' : 'New') : s.setUpstream ? 'Upstream' : '';
      if (mark) {
        el.append(h('span.push-new', mark));
      }

      return;
    }

    const c = n.data.commit;
    el.title = `${shortHash(c.hash)}  ${prettyDate(c.authorDate)}  by ${c.author}\n\n${c.subject}`;
    el.append(icon('git-commit'), h('span.name', c.subject), h('span.desc', `${c.author}, ${prettyDate(c.authorDate)}`));
  },
  onSelectionChange: () => renderRight(),
});

const filesTree = new Tree<FNode>({
  render: (n, el, expanded) => {
    if (n.data.kind === 'dir') {
      el.append(folderIcon(n.data.name, expanded) ?? '', h('span.name', n.data.name));
      return;
    }

    const c = n.data.change;
    el.classList.add(`st-${c.status}`, 'st');
    el.title = c.path;
    el.append(fileIcon(c.path), h('span.name', c.path.split('/').pop()!), statusBadge(c.status));
  },
  label: 'Changed files',
  // a click (where VS Code's lists open on a click), double click and Enter show the diff
  onPreview: n => {
    if (n.data.kind === 'file') {
      post({ type: 'diff', hash: n.data.hash, change: n.data.change });
    }
  },
  onActivate: n => {
    if (n.data.kind === 'file') {
      post({ type: 'diff', hash: n.data.hash, change: n.data.change });
    }
  },
});

const title = h('h2', 'Push Commits');
const banner = h('div.banner.hidden');
const filesEmpty = h('div.empty', 'No commits selected');
const infoBox = h('div.info', { style: 'flex:0 0 32%;overflow:auto;padding:8px 12px;border-top:1px solid var(--border);user-select:text' });
const tagsSelect = h('select', { disabled: true },
  h('option', { value: 'all' }, 'All'),
  h('option', { value: 'follow' }, 'Current Branch')) as HTMLSelectElement;
const tagsCheck = checkBox('Push tags', pushTags, on => {
  pushTags = on;
  tagsSelect.disabled = !on;
});
const hooksCheck = checkBox('Run Git hooks', runHooks, on => { runHooks = on; },
  { style: 'margin-left:12px', title: "When unchecked, Git hooks are skipped (--no-verify)" });
const pushBtn = h('button.button.primary', { title: `Push (${kb('Ctrl+Enter')})` }, 'Push') as HTMLButtonElement;
const pushMore = h('button.button.primary', { title: 'More push actions' }, icon('chevron-down')) as HTMLButtonElement;
const progress = h('span.progress.hidden');
const cancelBtn = h('button.button', { onclick: () => post({ type: 'cancel' }) }, 'Cancel') as HTMLButtonElement;

document.getElementById('root')!.append(h('div.dialog',
  title, banner,
  h('div.panes',
    h('div.pane', { style: 'flex:1 1 50%;border-right:1px solid var(--border)' }, commitTree.el),
    h('div.pane', { style: 'flex:1 1 50%' }, filesEmpty, filesTree.el, infoBox)),
  h('div.footer',
    tagsCheck.el,
    tagsSelect,
    hooksCheck.el,
    h('span.spacer'),
    progress,
    h('span.button-group', pushBtn, pushMore),
    cancelBtn)));

tagsSelect.addEventListener('change', () => { tagsMode = tagsSelect.value as 'all' | 'follow'; });

const push = (force: boolean) => {
  if (!busy) {
    post({ type: 'push', force, tags: pushTags ? tagsMode : undefined, noVerify: !runHooks });
  }
};

function renderBusy(): void {
  pushBtn.disabled = pushMore.disabled = !!busy;

  // while git runs, Cancel (and Escape) stops it and the dialog stays
  cancelBtn.title = busy ? `Stop ${busy.replace(/…$/, '').toLowerCase()}` : '';

  document.body.classList.toggle('busy', !!busy);
  progress.classList.toggle('hidden', !busy);
  clear(progress);
  if (busy) {
    progress.append(icon('loading', 'codicon-modifier-spin'), busy);
  }
}

pushBtn.addEventListener('click', () => push(false));
pushMore.addEventListener('click', () => showDropdown(pushMore, [
  { label: 'Force Push', run: () => push(true) },
  { label: 'Fetch', run: () => post({ type: 'fetch' }) },
]));

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    post({ type: 'cancel' });
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    push(false);
  }
});

function render(): void {
  const s = state!;
  title.textContent = `Push Commits to ${s.repo}`;

  const children: TreeNode<Node>[] = s.commits.map(c => ({ id: c.hash, data: { kind: 'commit', commit: c } }));
  commitTree.setRoots([{ id: 'repo', data: { kind: 'repo' }, children }]);

  banner.classList.toggle('hidden', s.behind === 0);
  if (s.behind) {
    clear(banner);
    banner.append(
      icon('warning'),
      h('span.banner-text', `The push will be rejected: ${plural(s.behind, 'remote commit')} ${s.behind === 1 ? 'is' : 'are'} not in '${s.source}'. Pull to keep ${s.behind === 1 ? 'it' : 'them'}, or use Force Push to replace ${s.behind === 1 ? 'it' : 'them'}.`),
    );
  }

  renderRight();
}

function renderRight(): void {
  const sel = commitTree.selectedNodes().filter(n => n.data.kind === 'commit').map(n => (n.data as any).commit as Commit);
  const s = state;
  const commits = sel.length ? sel : commitTree.selected.has('repo') && s ? s.commits.slice(0, 30) : [];

  clear(infoBox);
  if (!commits.length) {
    filesTree.setRoots([]);
    filesEmpty.classList.remove('hidden');
    filesEmpty.textContent = s && !s.commits.length ? 'No commits to push' : 'No commits selected';
    return;
  }

  const missing = commits.filter(c => !details.has(c.hash));
  for (const c of missing) {
    post({ type: 'details', hash: c.hash });
  }

  const byPath = new Map<string, { path: string; change: Change; hash: string }>();
  for (const c of commits) {
    for (const ch of details.get(c.hash)?.changes ?? []) {
      if (!byPath.has(ch.path)) {
        byPath.set(ch.path, { path: ch.path, change: ch, hash: c.hash });
      }
    }
  }

  const items = [...byPath.values()];
  filesTree.setRoots(buildPathTree<(typeof items)[number], FNode>(
    items,
    'd:',
    name => ({ kind: 'dir', name }),
    it => ({ kind: 'file', change: it.change, hash: it.hash }),
    it => `f:${it.hash}:${it.path}`,
  ));
  filesEmpty.classList.toggle('hidden', items.length > 0);
  filesEmpty.textContent = missing.length ? 'Loading…' : 'No differences';

  if (commits.length === 1) {
    const c = commits[0];
    const d = details.get(c.hash);
    infoBox.append(
      h('div.subject', { style: 'font-weight:600;white-space:pre-wrap' }, d?.body ?? c.subject),
      h('div.meta.muted', { style: 'margin-top:6px' },
        `${shortHash(c.hash)} ${c.author} <${c.email}> on ${new Date(c.authorDate * 1000).toLocaleString()}`),
    );
  } else {
    infoBox.append(h('div.muted', 'Select to show commit details'));
  }
}

onMessage(m => {
  if (m.type === 'state') {
    state = m;
    render();
    if (!commitTree.selected.size) {
      commitTree.select(['repo'], false);
    }
  } else if (m.type === 'details') {
    details.set(m.details.hash, m.details);
    renderRight();
  } else if (m.type === 'busy') {
    busy = m.label;
    renderBusy();
  }
});

post({ type: 'ready' });
