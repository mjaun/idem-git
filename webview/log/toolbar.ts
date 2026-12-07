// The toolbar of the Git Log and its filters.
import type { Ref } from '../../src/common/types';
import { LogRepoInfo, RECENT_USERS } from '../../src/common/protocol';
import { clear, h, icon, iconButton, kb } from '../shared/dom';
import { MenuItem, showDropdown } from '../shared/menu';
import { ROOT } from '../shared/pathTree';
import { renderHead } from './columns';
import { comparisonText } from './commits';
import { showDatePopup } from './datePopup';
import { cherryPickButton, updateCherryPickButton } from './menu';
import {
  active, panes, pathRoots, post, repoInfo, repos, saveFilters, saveUi,
  shownRepos, shownRoots, TabState, ui, UserFilter,
} from './state';
import { load, table } from './table';
import { toolbar } from './layout';

export function setFilter(patch: Partial<UserFilter>): void {
  if (!active) {
    return;
  }

  Object.assign(active.filter, patch);
  saveFilters();
  active.selected.clear();
  renderToolbar();

  if ('repos' in patch || 'paths' in patch) {
    panes.renderBranches(); // the panel lists the shown repositories
  }

  load(active, true, undefined, true);
}

/** `menu` gives the entries of the dropdown, or shows a dropdown of its own below `anchor`. */
function filterButton(
  label: string,
  value: string | undefined,
  menu: (anchor: HTMLElement) => MenuItem[] | void,
  onClear: () => void,
): HTMLElement {
  // two buttons, so that the keyboard reaches both the dropdown and the ✕
  const open = h(
    'button',
    { type: 'button', title: `Filter by ${label}`, 'aria-haspopup': 'menu' },
    h('span', value ? `${label}:` : label),
  );
  const el = h('span.filter', open);
  if (value) {
    open.append(h('span.value', value));
    el.append(h(
      'button.clear',
      { type: 'button', title: `Clear ${label} filter`, 'aria-label': `Clear ${label} filter`, onclick: () => onClear() },
      icon('close'),
    ));
  } else {
    open.append(icon('chevron-down'));
  }

  const show = () => {
    const items = menu(el);
    if (items) {
      showDropdown(el, items);
    }
  };

  open.addEventListener('click', show);
  open.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      show();
    }
  });

  return el;
}

/** The list with the value added, or removed when it is in the list. */
/**
 * The users of the User menu: "me", the other authors of the newest commits of the current branch (of every
 * repository the tab shows, the most recent first), and what else the filter has, so that it can be unticked.
 */
function userChoices(t: TabState): string[] {
  const newest = new Map<string, number>();
  for (const info of shownRepos(t)) {
    for (const u of info.recentUsers) {
      if (u.name !== info.userName && u.name !== 'me') {
        newest.set(u.name, Math.max(u.time, newest.get(u.name) ?? 0));
      }
    }
  }

  const recent = [...newest].sort((a, b) => b[1] - a[1]).slice(0, RECENT_USERS).map(([name]) => name);
  return [...new Set(['me', ...recent, ...t.filter.users])];
}

const toggled = <T>(list: T[], v: T): T[] => (list.includes(v) ? list.filter(x => x !== v) : [...list, v]);

const joinValues = (v: string[]) => {
  const s = v.join('|');
  return s.length > 20 ? s.slice(0, 19) + '…' : s;
};

/** Has the host ask for a filter (`current`: what it is now), or for the commit to go to. */
function pick(t: TabState, pickKey: 'users' | 'branches' | 'goto', current?: string[]): void {
  const roots = shownRoots(t);
  const from = { type: 'pick' as const, tab: t.tab.id, repo: roots[0], repos: roots };
  post(pickKey === 'goto' ? { ...from, key: pickKey } : { ...from, key: pickKey, current });
}

function branchFilterMenu(t: TabState): MenuItem[] {
  const shown = shownRepos(t);
  if (!shown.length) {
    return [];
  }

  const item = (name: string): MenuItem => ({
    label: name,
    checked: () => t.filter.branches.includes(name),
    toggle: () => setFilter({ branches: toggled(t.filter.branches, name) }),
  });

  // branches of the shown repositories, one entry per name
  const names = (test: (r: Ref, info: LogRepoInfo) => boolean) => [
    ...new Set(shown.flatMap(info => info.refs.filter(r => test(r, info)).map(r => r.name))),
  ];
  const remotes = [...new Set(shown.flatMap(info => info.remotes))].map(remote => ({
    label: `${remote}/…`, submenu: names(r => r.type === 'remote' && r.remote === remote).map(item),
  }));
  const locals = names(r => r.type === 'local');
  const listed = new Set(['HEAD', ...locals, ...remotes.flatMap(r => r.submenu.map(i => i.label))]);

  return [
    { label: 'Select…', run: () => pick(t, 'branches', t.filter.branches) },
    item('HEAD'),
    ...names((r, info) => r.type !== 'tag' && info.favorites.includes(r.name)).map(item),
    // what the filter has besides the branches below: tags, hashes, ranges
    ...t.filter.branches.filter(b => !listed.has(b)).map(item),
    { separator: true },
    { label: 'Local', submenu: locals.map(item) },
    ...remotes,
  ];
}

export function renderToolbar(): void {
  // The toolbar is built anew whenever the repositories change (a file is saved, a fetch ends, …): what is
  // being typed into the text filter, with the caret and the focus, stays.
  const before = document.getElementById('text-filter') as HTMLInputElement | null;
  const hadFocus = !!before && document.activeElement === before;
  const caret = before ? { start: before.selectionStart, end: before.selectionEnd } : undefined;

  clear(toolbar);
  const t = active;
  if (!t) {
    return;
  }

  const f = t.filter;
  const isMain = t.tab.kind === 'log';

  if (isMain && !ui.showBranches) {
    toolbar.append(iconButton('git-branch', 'Show Git Branches', () => {
      ui.showBranches = true;
      saveUi();
      panes.activate(t);
    }));
  }

  // text filter
  const input = h('input', {
    type: 'text',
    placeholder: 'Text or hash',
    value: f.text,
    title: `Filter by Commit Message or Hash (${kb('Ctrl+L')})`,
    'aria-label': 'Filter by commit message or hash',
  }) as HTMLInputElement;
  input.id = 'text-filter';
  input.dataset.applied = f.text;
  input.dataset.tab = t.tab.id;

  const sameTab = before?.dataset.tab === t.tab.id;
  if (before && sameTab && before.value !== before.dataset.applied && f.text === before.dataset.applied) {
    input.value = before.value;
  }

  if (hadFocus && sameTab) {
    queueMicrotask(() => {
      if (!input.isConnected) {
        return;
      }

      input.focus();
      try {
        input.setSelectionRange(caret!.start, caret!.end);
      } catch { /* not a text selection */ }
    });
  }

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      setFilter({ text: input.value.trim() });
    }

    if (e.key === 'Escape') {
      if (input.value) {
        input.value = '';
        setFilter({ text: '' });
      }
      table.el.focus();
    }

    e.stopPropagation();
  });

  const opt = (name: string, title: string, on: boolean, toggle: () => void) => iconButton(name, title, toggle, on ? 'toggled' : '');
  toolbar.append(h('span.search-box', icon('search'), input, h('span.opts',
    opt('regex', 'Regex', f.regex, () => setFilter({ regex: !f.regex, text: input.value.trim() })),
    opt('case-sensitive', 'Match Case', f.matchCase, () => setFilter({ matchCase: !f.matchCase, text: input.value.trim() })))));

  if (repos.length > 1 && isMain) {
    // no value = all repositories
    const picked = repos.filter(r => f.repos.includes(r.root));
    toolbar.append(filterButton('Repository', picked.length ? joinValues(picked.map(r => r.name)) : undefined, () => repos.map(r => ({
      label: r.name, checked: () => f.repos.includes(r.root),
      // ticking every repository keeps them ticked: the filter is cleared with its ✕ only
      toggle: () => setFilter({ repos: repos.filter(x => (x.root === r.root) !== f.repos.includes(x.root)).map(x => x.root) }),
    })), () => setFilter({ repos: [] })));
  }

  if (!t.tab.filter.range) {
    toolbar.append(filterButton(
      'Branch',
      f.branches.length ? joinValues(f.branches) : undefined,
      () => branchFilterMenu(t),
      () => setFilter({ branches: [] }),
    ));
  }

  const swap = t.tab.swap;
  if (swap) {
    toolbar.append(iconButton(
      'arrow-swap',
      `Swap Branches (show the ${comparisonText(swap.filter).replace('C', 'c')})`,
      () => post({ type: 'swapTab', id: t.tab.id }),
    ));
  }

  if (t.tab.kind !== 'history') {
    toolbar.append(
      filterButton('User', f.users.length ? joinValues(f.users) : undefined, () => [
        { label: 'Select…', run: () => pick(t, 'users', f.users) },
        ...userChoices(t).map(u => ({
          label: u,
          checked: () => f.users.includes(u),
          toggle: () => setFilter({ users: toggled(f.users, u) }),
        })),
      ], () => setFilter({ users: [] })),
      filterButton(
        'Date',
        f.dateLabel,
        anchor => showDatePopup(anchor, f, setFilter),
        () => setFilter({ after: undefined, before: undefined, dateLabel: undefined, datePreset: undefined }),
      ),
      filterButton(
        'Paths',
        f.paths.length
          ? joinValues(f.paths.flatMap(s => s.paths.map(p => (p === ROOT ? repoInfo(s.repo)?.name : p.split('/').pop()) || p)))
          : undefined,
        () => [
          // every repository the log could show: a path filter narrows the log to the repositories of its paths
          { label: 'Select in Tree…', run: () => {
            const roots = pathRoots(t);
            post({ type: 'pick', key: 'paths', tab: t.tab.id, repo: roots[0], repos: roots, current: f.paths });
          } },
        ],
        () => setFilter({ paths: [] }),
      ),
    );
  }

  toolbar.append(h('span.spacer'),
    iconButton('refresh', 'Refresh', () => {
      for (const repo of shownRoots(t)) {
        post({ type: 'action', id: 'refresh', repo });
      }
      load(t, true);
    }),
    cherryPickButton,
    iconButton('eye', 'View Options', e => showDropdown(e.currentTarget as HTMLElement, [
      { label: 'Show', enabled: false },
      { label: 'Compact References View', checked: ui.compactRefs, run: () => {
        ui.compactRefs = !ui.compactRefs;
        saveUi();
        table.invalidate();
      } },
      { label: 'Tag Names', checked: ui.tagNames, run: () => {
        ui.tagNames = !ui.tagNames;
        saveUi();
        table.invalidate();
      } },
      { label: 'Show Details', checked: ui.showDetails, run: () => {
        ui.showDetails = !ui.showDetails;
        saveUi();
        panes.activate(t);
      } },
      { separator: true },
      { label: 'Columns', enabled: false },
      ...(['author', 'date', 'hash'] as const).map(c => ({
        label: c[0].toUpperCase() + c.slice(1), checked: ui.cols[c], run: () => {
          ui.cols[c] = !ui.cols[c];
          saveUi();
          renderHead();
          table.invalidate();
        },
      })),
    ])),
    iconButton('search', `Go to Hash/Branch/Tag (${kb('Ctrl+F')})`, () => pick(t, 'goto')),
  );

  updateCherryPickButton();
}

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
    (document.getElementById('text-filter') as HTMLInputElement | null)?.focus();
    e.preventDefault();
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && active) {
    pick(active, 'goto');
    e.preventDefault();
  }
});
