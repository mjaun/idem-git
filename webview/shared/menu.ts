import { h, icon, kb } from './dom';

export interface MenuItem {
  label?: string;
  /** Right-aligned hint: a shortcut, written as on Windows and Linux ("Ctrl+D"); macOS gets its own form. */
  hint?: string;
  icon?: string;
  enabled?: boolean;
  /** Why the entry is disabled: shown next to it while the pointer is on it. */
  reason?: string;
  /** Check mark. A function is evaluated again whenever an item of the open menu is toggled. */
  checked?: boolean | (() => boolean);
  separator?: boolean;
  submenu?: MenuItem[];
  run?: () => void;
  /** Runs instead of `run` and leaves the menu open, for menus that allow multiple selections. */
  toggle?: () => void;
}

let openMenus: HTMLElement[] = [];
let rowCount = 0;

/** Marks the row the keyboard or the mouse is on, also for assistive technology (the menu keeps the focus). */
function setFocused(menu: HTMLElement, row: Element | undefined, byKey = false): void {
  menu.querySelectorAll('.menu-item.focused').forEach(e => e.classList.remove('focused'));
  row?.classList.add('focused');
  // a menu that scrolls keeps the entry the keyboard is on in sight: Enter must not run one that is not seen
  if (byKey && row) { row.scrollIntoView({ block: 'nearest' }); updateScrollCues(menu); }
  if (row) menu.setAttribute('aria-activedescendant', row.id); else menu.removeAttribute('aria-activedescendant');
}
let cleanup: (() => void) | undefined;
let tip: HTMLElement | undefined;

function hideTip(): void {
  tip?.remove();
  tip = undefined;
}

/** Tells beside a disabled entry why it is disabled: at once, a native tooltip takes its time. */
function showTip(row: HTMLElement, text: string): void {
  hideTip();
  tip = h('div.menu-tip', { role: 'tooltip' }, text);
  document.body.append(tip);
  const r = row.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const w = tip.offsetWidth;
  // to the right of the menu, else to its left, else below the entry
  const menu = row.parentElement!.getBoundingClientRect();
  let left = menu.right + 4;
  let top = r.top;
  if (left + w > vw) left = menu.left - w - 4;
  if (left < 0) { left = Math.max(0, Math.min(r.left + 20, vw - w - 2)); top = r.bottom + 2; }
  if (top + tip.offsetHeight > vh) top = Math.max(0, (left >= menu.right || left + w <= menu.left ? vh : r.top) - tip.offsetHeight - 2);
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

export function closeMenu(): void {
  hideTip();
  for (const m of openMenus) m.remove();
  openMenus = [];
  cleanup?.();
  cleanup = undefined;
}

function normalize(items: (MenuItem | undefined | false)[]): MenuItem[] {
  // drop falsy entries, leading/trailing/double separators
  const out: MenuItem[] = [];
  for (const it of items) {
    if (!it) continue;
    if (it.separator && (out.length === 0 || out[out.length - 1].separator)) continue;
    if (it.submenu && normalize(it.submenu).length === 0) continue;
    out.push(it);
  }
  while (out.length && out[out.length - 1].separator) out.pop();
  return out;
}

function build(items: MenuItem[], level: number): HTMLElement {
  const menu = h('div.menu', { role: 'menu', tabindex: -1 });
  const hasChecks = items.some(i => i.checked !== undefined || i.icon);
  let openSub: { el: HTMLElement; row: HTMLElement } | undefined;
  const closeSub = () => {
    if (!openSub) return;
    const idx = openMenus.indexOf(openSub.el);
    if (idx >= 0) for (const m of openMenus.splice(idx)) m.remove();
    openSub.row.classList.remove('open');
    openSub = undefined;
  };
  for (const item of items) {
    if (item.separator) { menu.append(h('div.menu-separator')); continue; }
    const enabled = item.enabled !== false;
    const check = hasChecks ? h('span.menu-check') : null;
    const updateCheck = () => {
      const on = typeof item.checked === 'function' ? item.checked() : item.checked;
      check?.replaceChildren(...(on ? [icon('check')] : item.icon ? [icon(item.icon)] : []));
      if (item.checked !== undefined) row.setAttribute('aria-checked', String(!!on));
    };
    const row = h('div.menu-item', {
      id: `menu-item-${++rowCount}`,
      role: item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem', className: enabled ? '' : 'disabled',
      'aria-disabled': enabled ? undefined : 'true', 'aria-haspopup': item.submenu ? 'menu' : undefined,
    },
      check,
      h('span.menu-label', item.label ?? ''),
      item.hint ? h('span.menu-hint', kb(item.hint)) : null,
      item.submenu ? icon('chevron-right', 'menu-arrow') : null,
    );
    updateCheck();
    const showSub = () => {
      if (!item.submenu || !enabled || openSub?.row === row) return;
      closeSub();
      const sub = build(normalize(item.submenu), level + 1);
      document.body.append(sub);
      openMenus.push(sub);
      const r = row.getBoundingClientRect();
      place(sub, r.right - 2, r.top - 4, r.left + 2);
      row.classList.add('open');
      openSub = { el: sub, row };
    };
    const reason = enabled ? undefined : item.reason;
    if (reason) { row.setAttribute('aria-description', reason); row.setAttribute('aria-disabled', 'true'); }
    row.addEventListener('mouseleave', hideTip);
    row.addEventListener('mouseenter', () => {
      setFocused(menu, row);
      if (reason) showTip(row, reason); else hideTip();
      if (item.submenu) showSub(); else closeSub();
    });
    row.addEventListener('click', e => {
      e.stopPropagation();
      if (!enabled) return;
      if (item.submenu) { showSub(); return; }
      if (item.toggle) {
        item.toggle();
        for (const m of openMenus) for (const r of m.querySelectorAll('.menu-item')) (r as any)._updateCheck();
        return;
      }
      closeMenu();
      item.run?.();
    });
    (row as any)._item = item;
    (row as any)._showSub = showSub;
    (row as any)._updateCheck = updateCheck;
    menu.append(row);
  }
  menu.addEventListener('keydown', e => {
    const rows = [...menu.querySelectorAll<HTMLElement>('.menu-item:not(.disabled)')];
    const cur = rows.findIndex(r => r.classList.contains('focused'));
    const focus = (i: number) => setFocused(menu, rows[(i + rows.length) % rows.length], true);
    if (e.key === 'Home' || e.key === 'PageUp') { focus(0); e.preventDefault(); }
    else if (e.key === 'End' || e.key === 'PageDown') { focus(rows.length - 1); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { focus(cur + 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { focus(cur < 0 ? rows.length - 1 : cur - 1); e.preventDefault(); }
    else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
      const row = rows[cur] as any;
      if (!row) return;
      if (row._item.submenu) {
        row._showSub();
        const sub = openMenus[openMenus.length - 1];
        sub.focus();
        setFocused(sub, sub.querySelector('.menu-item:not(.disabled)') ?? undefined);
      } else if (e.key !== 'ArrowRight') row.click();
      e.preventDefault();
    } else if (e.key === 'ArrowLeft' && level > 0) {
      const parent = openMenus[openMenus.indexOf(menu) - 1];
      const idx = openMenus.indexOf(menu);
      for (const m of openMenus.splice(idx)) m.remove();
      parent?.querySelector('.menu-item.open')?.classList.remove('open');
      parent?.focus();
      e.preventDefault();
    } else if (e.key === 'Escape') { closeMenu(); e.preventDefault(); }
    e.stopPropagation();
  });
  return menu;
}

function place(menu: HTMLElement, x: number, y: number, flipX?: number): void {
  const w = menu.offsetWidth;
  const hgt = menu.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  let left = x;
  if (left + w > vw) left = flipX !== undefined ? flipX - w : vw - w - 2;
  if (left < 0) left = Math.max(0, vw - w - 2);
  let top = y;
  if (top + hgt > vh) top = Math.max(0, vh - hgt - 2);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  if (hgt <= vh) return;
  // The menu is higher than the view (the Git Log is a panel of little height, and a menu cannot leave its
  // webview). It is laid out in columns then, so that every entry is in sight at once…
  for (let n = 2; n <= 4; n++) {
    menu.classList.add('columns');
    menu.style.columnCount = String(n);
    if (menu.offsetHeight <= vh - 2) {
      if (menu.offsetWidth > vw - 2) break;
      const mw = menu.offsetWidth;
      left = x;
      if (left + mw > vw) left = flipX !== undefined && flipX - mw >= 0 ? flipX - mw : Math.max(0, vw - mw - 2);
      menu.style.left = left + 'px';
      menu.style.top = Math.max(0, Math.min(y, vh - menu.offsetHeight - 2)) + 'px';
      return;
    }
  }
  // …and where there is no room for that either, it scrolls, and shows that there is more above or below.
  menu.classList.remove('columns');
  menu.style.columnCount = '';
  menu.style.left = left + 'px';
  menu.style.top = '2px';
  menu.style.maxHeight = vh - 4 + 'px';
  menu.classList.add('scrolls');
  const cue = (dir: 'up' | 'down') => {
    const el = h(`div.menu-more.${dir}`, { 'aria-hidden': 'true' }, icon(dir === 'up' ? 'chevron-up' : 'chevron-down'));
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => { clearInterval(timer); timer = undefined; };
    // the pointer on it scrolls, as on the arrows of a native menu
    el.addEventListener('mouseenter', () => { stop(); timer = setInterval(() => { menu.scrollTop += dir === 'up' ? -12 : 12; }, 30); });
    el.addEventListener('mouseleave', stop);
    el.addEventListener('click', e => e.stopPropagation());
    return el;
  };
  menu.prepend(cue('up'));
  menu.append(cue('down'));
  menu.addEventListener('scroll', () => updateScrollCues(menu));
  updateScrollCues(menu);
}

/** Shows the arrows of a scrolling menu at the ends that have more entries. */
function updateScrollCues(menu: HTMLElement): void {
  if (!menu.classList.contains('scrolls')) return;
  menu.querySelector('.menu-more.up')?.classList.toggle('on', menu.scrollTop > 1);
  menu.querySelector('.menu-more.down')?.classList.toggle('on', menu.scrollTop + menu.clientHeight < menu.scrollHeight - 1);
}

export function showMenu(items: (MenuItem | undefined | false)[], x: number, y: number): void {
  closeMenu();
  const list = normalize(items);
  if (!list.length) return;
  const prevFocus = document.activeElement as HTMLElement | null;
  const menu = build(list, 0);
  document.body.append(menu);
  openMenus.push(menu);
  place(menu, x, y);
  menu.focus();
  const onDown = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest?.('.menu')) closeMenu();
  };
  const onBlur = () => closeMenu();
  setTimeout(() => {
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onBlur);
  });
  cleanup = () => {
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('blur', onBlur);
    prevFocus?.focus?.();
  };
}

/** Shows a menu anchored below an element (dropdown). */
export function showDropdown(anchor: HTMLElement, items: (MenuItem | undefined | false)[]): void {
  const r = anchor.getBoundingClientRect();
  showMenu(items, r.left, r.bottom + 2);
}
