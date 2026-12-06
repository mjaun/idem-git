// The tabs of the Git Log, and showing one of them.
import { clear, h, icon, iconButton } from '../shared/dom';
import { renderBranches } from './branches';
import { renderHead } from './columns';
import { comparisonText } from './commits';
import { renderDetails } from './details';
import { branchesPane, detailsPane, splitL, splitR, tabsBar } from './layout';
import { active, initialized, post, rowCount, saveFilters, saveUi, setActive, tabs, TabState, ui } from './state';
import { renderEmpty, renderLoading, table } from './table';
import { renderToolbar } from './toolbar';

export function renderTabs(): void {
  clear(tabsBar);
  tabsBar.classList.toggle('hidden', tabs.length <= 1);

  for (const t of tabs) {
    // one tab stop for the bar: the arrow keys go from tab to tab
    const el = h(
      'div.tab',
      {
        role: 'tab',
        'aria-selected': String(t === active),
        tabindex: t === active ? 0 : -1,
        className: t === active ? 'active' : '',
        title: t.tab.swap ? comparisonText(t.tab.filter) : t.tab.tooltip ?? t.tab.title,
        onclick: () => activate(t),
      },
      icon(t.tab.kind === 'history' ? 'history' : t.tab.kind === 'compare' ? 'git-compare' : 'git-commit'),
      h('span', t.tab.title),
    );

    if (t.tab.closable) {
      const close = iconButton('close', 'Close Tab', e => {
        e.stopPropagation();
        closeTab(t);
      });
      close.tabIndex = -1; // Delete closes the tab
      el.append(close);

      el.addEventListener('auxclick', e => {
        if (e.button === 1) {
          closeTab(t);
        }
      });
    }

    el.addEventListener('keydown', e => {
      const i = tabs.indexOf(t);
      const to = e.key === 'ArrowRight' ? tabs[i + 1]
        : e.key === 'ArrowLeft' ? tabs[i - 1]
        : e.key === 'Home' ? tabs[0]
        : e.key === 'End' ? tabs[tabs.length - 1]
        : undefined;
      if (to) {
        activate(to);
      } else if (e.key === 'Enter' || e.key === ' ') {
        activate(t);
      } else if (e.key === 'Delete' && t.tab.closable) {
        closeTab(t);
      } else {
        return;
      }

      e.preventDefault();
      (tabsBar.querySelector('.tab.active') as HTMLElement | null)?.focus();
    });

    tabsBar.append(el);
  }
}

function closeTab(t: TabState): void {
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  post({ type: 'closeTab', id: t.tab.id });
  saveFilters();

  if (active === t) {
    activate(tabs[Math.max(0, i - 1)]);
  } else {
    renderTabs();
  }
}

export function activate(t: TabState | undefined): void {
  if (active) {
    active.scrollTop = table.el.scrollTop;
  }

  setActive(t);
  if (initialized && ui.activeTab !== t?.tab.id) {
    ui.activeTab = t?.tab.id;
    saveUi();
  }

  renderTabs();
  if (!t) {
    return;
  }

  const isMain = t.tab.kind === 'log';
  branchesPane.classList.toggle('hidden', !isMain || !ui.showBranches);
  splitL.classList.toggle('hidden', !isMain || !ui.showBranches);
  detailsPane.classList.toggle('hidden', !ui.showDetails);
  splitR.classList.toggle('hidden', !ui.showDetails);

  renderToolbar();
  renderHead();
  renderBranches();
  renderLoading();
  table.setCount(rowCount(t));
  table.el.scrollTop = t.scrollTop;
  renderEmpty();
  renderDetails();
}
