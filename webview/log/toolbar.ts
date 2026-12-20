// The toolbar of the Git Log and its filters.
import type { Ref } from '../../src/common/types';
import { LogRepoInfo, RECENT_USERS } from '../../src/common/protocol';
import { clear, h, icon, iconButton, kb } from '../shared/dom';
import { MenuItem, showDropdown } from '../shared/menu';
import { ROOT } from '../shared/pathTree';
import { renderHead } from './columns';
import { showDatePopup } from './datePopup';
import {
  active, activeRepo, panes, pathRoots, post, repoInfo, repos, saveFilters, saveUi,
  shownRepos, shownRoots, TabState, ui, UserFilter,
} from './state';
import { load, table } from './table';
import { toolbar } from './layout';

export function setFilter(patch: Partial<UserFilter>): void {
  if (!active) {
    return;
  }

  // another choice of repositories, or none: the filter no longer follows the current repository
  Object.assign(active.filter, 'repos' in patch ? { followCurrent: undefined } : {}, patch);
  saveFilters();
  active.selected.clear();
  active.pendingReveal = undefined; // on its way to a commit of the log of before
  renderToolbar();

  if ('repos' in patch || 'paths' in patch) {
    panes.renderBranches(); // the panel lists the shown repositories
  }

  load(active, true, undefined, true);
}

/** Marks the Repository filter that follows the current repository: the icon of the HEAD entry of the Branches pane. */
const FOLLOW_ICON = 'target';

/** How long the text filter waits for the next letter before it searches. */
const TYPING_DELAY = 300;
let typing: ReturnType<typeof setTimeout> | undefined;

/** Filters by what the text field has now. The same text again is no new search. */
function applyText(): void {
  clearTimeout(typing);
  typing = undefined;

  const input = document.getElementById('text-filter') as HTMLInputElement | null;
  if (!input || !active || input.dataset.tab !== active.tab.id) {
    return;
  }

  const text = input.value.trim();
  if (text !== active.filter.text) {
    setFilter({ text });
  }
}

/**
 * `menu` gives the entries of the dropdown, or shows a dropdown of its own below `anchor`. `mode` is said about
 * a value that is not a fixed choice: an icon before it, and what the icon means as the tooltip.
 */
function filterButton(
  label: string,
  value: string | undefined,
  menu: (anchor: HTMLElement) => MenuItem[] | void,
  onClear: () => void,
  mode?: { icon: string; title: string },
): HTMLElement {
  // two buttons, so that the keyboard reaches both the dropdown and the ✕
  const open = h(
    'button',
    { type: 'button', title: value && mode ? mode.title : `Filter by ${label}`, 'aria-haspopup': 'menu' },
    h('span', value ? `${label}:` : label),
  );
  const el = h('span.filter', open);
  if (value) {
    if (mode) {
      open.append(icon(mode.icon, 'mode'));
    }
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
    title: `Filter by Commit Message${f.inChanges ? ', Changed Lines' : ''} or Hash (${kb('Ctrl+L')})`,
    'aria-label': `Filter by commit message${f.inChanges ? ', changed lines' : ''} or hash`,
  }) as HTMLInputElement;
  input.id = 'text-filter';
  input.dataset.applied = f.text;
  input.dataset.tab = t.tab.id;

  // what is typed stays when the filter is as before, or is what was typed (but for the spaces around it)
  const sameTab = before?.dataset.tab === t.tab.id;
  if (before && sameTab && (f.text === before.dataset.applied || f.text === before.value.trim())) {
    input.value = before.value;
  }

  if (!sameTab) {
    // typed into the field of another tab, and not searched for yet
    clearTimeout(typing);
    typing = undefined;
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

  const box = h('span.search-box', icon('search'), input);
  const showClear = () => box.classList.toggle('has-text', !!input.value);
  const clearText = () => {
    input.value = '';
    showClear();
    applyText();
  };

  // the log follows what is typed, once the typing pauses; Enter does not wait for that
  input.addEventListener('input', () => {
    showClear();
    clearTimeout(typing);
    typing = setTimeout(applyText, TYPING_DELAY);
  });

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      applyText();
    }

    if (e.key === 'Escape') {
      table.el.focus(); // first: a toolbar that is built anew keeps the focus in the field
      clearText();
    }

    e.stopPropagation();
  });

  const opt = (name: string, title: string, on: boolean, toggle: () => void) => iconButton(name, title, toggle, on ? 'toggled' : '');
  box.append(h('span.opts',
    iconButton('close', 'Clear', () => {
      clearText();
      document.getElementById('text-filter')?.focus(); // the toolbar is built anew when the filter changes
    }, 'clear'),
    opt('regex', 'Regex', f.regex, () => setFilter({ regex: !f.regex, text: input.value.trim() })),
    opt('case-sensitive', 'Match Case', f.matchCase, () => setFilter({ matchCase: !f.matchCase, text: input.value.trim() })),
    opt('diff', 'Search in Changed Lines Too', !!f.inChanges, () => setFilter({ inChanges: !f.inChanges, text: input.value.trim() }))));
  showClear();
  toolbar.append(box);

  if (repos.length > 1 && isMain) {
    // no value = all repositories
    const picked = repos.filter(r => f.repos.includes(r.root));
    toolbar.append(filterButton('Repository', picked.length ? joinValues(picked.map(r => r.name)) : undefined, () => [
      // the repository the status bar names, alone, and the one it names later; unticked, the filter stays as it is
      {
        label: 'Current',
        checkIcon: FOLLOW_ICON,
        checked: () => !!f.followCurrent,
        enabled: !!activeRepo && !!repoInfo(activeRepo),
        toggle: () => setFilter(f.followCurrent ? { followCurrent: false } : { repos: [activeRepo!], followCurrent: true }),
      },
      { separator: true },
      ...repos.map(r => ({
        label: r.name, checked: () => f.repos.includes(r.root),
        // ticking every repository keeps them ticked: the filter is cleared with its ✕ only
        toggle: () => setFilter({ repos: repos.filter(x => (x.root === r.root) !== f.repos.includes(x.root)).map(x => x.root) }),
      })),
    ], () => setFilter({ repos: [] }), f.followCurrent ? {
      icon: FOLLOW_ICON,
      title: `Filter by Repository: follows the current repository (${joinValues(picked.map(r => r.name))})`,
    } : undefined));
  }

  if (!t.tab.filter.range) {
    toolbar.append(filterButton(
      'Branch',
      f.branches.length ? joinValues(f.branches) : undefined,
      () => branchFilterMenu(t),
      () => setFilter({ branches: [] }),
    ));
  }

  if (t.tab.kind !== 'history') {
    toolbar.append(
      filterButton('User', f.users.length ? joinValues(f.users) : undefined, () => {
        const item = (u: string): MenuItem => ({
          label: u,
          checked: () => f.users.includes(u),
          toggle: () => setFilter({ users: toggled(f.users, u) }),
        });
        const [me, ...others] = userChoices(t);

        return [
          { label: 'Select…', run: () => pick(t, 'users', f.users) },
          item(me),
          { separator: true },
          ...others.map(item),
        ];
      }, () => setFilter({ users: [] })),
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
    iconButton('go-to-search', `Go to Hash/Branch/Tag (${kb('Ctrl+F')})`, () => pick(t, 'goto')),
  );

  if (!ui.showDetails) {
    toolbar.append(iconButton('layout-sidebar-right', 'Show Details', () => {
      ui.showDetails = true;
      saveUi();
      panes.activate(t);
    }));
  }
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
