// The dropdown of the Date filter: the preset periods and a range of days picked in two date fields.
import { h, icon } from '../shared/dom';
import { isoDate } from '../shared/format';
import { closeMenu } from '../shared/menu';
import { DATE_PRESETS, DateRange, rangeLabel, rangeOfDays } from './dateFilter';

export interface DateFilter extends DateRange {
  dateLabel?: string;
  /** Label of the preset the period comes from. */
  datePreset?: string;
}

let close: (() => void) | undefined;

export function showDatePopup(anchor: HTMLElement, current: DateFilter, apply: (f: DateFilter) => void): void {
  closeMenu();
  close?.();

  const prevFocus = document.activeElement as HTMLElement | null;
  const popup = h('div.menu.date-popup', { role: 'dialog', tabindex: -1 });

  const done = (f: DateFilter) => {
    close?.();
    apply(f);
  };

  // side by side: the Git Log is a panel of little height
  const presets = h('div.date-presets');
  for (const p of DATE_PRESETS) {
    const row = h('div.menu-item', { role: 'menuitem' },
      h('span.menu-check', current.dateLabel === p.label ? icon('check') : null),
      h('span.menu-label', p.label));

    row.addEventListener('mouseenter', () => focusRow(row));
    row.addEventListener('click', () => done({
      after: undefined,
      before: undefined,
      ...p.range(new Date()),
      dateLabel: p.label,
      datePreset: p.label,
    }));
    presets.append(row);
  }

  // the range starts from the period the log shows now
  const field = (value: number | undefined) => h('input', {
    type: 'date',
    max: '9999-12-31',
    value: value === undefined ? '' : isoDate(value),
  }) as HTMLInputElement;
  const from = field(current.after);
  const to = field(current.before);

  const applyRange = () => {
    const r = rangeOfDays(from.value, to.value);
    done({ ...r, dateLabel: rangeLabel(r), datePreset: undefined });
  };

  const button = h('button.button', { type: 'button' }, 'Apply');
  button.addEventListener('click', applyRange);

  popup.append(presets, h('div.date-range',
    h('label', h('span', 'From'), from),
    h('label', h('span', 'To'), to),
    h('span.hint', 'An empty field leaves that end open.'),
    h('div.date-buttons', button)));

  const rows = [...popup.querySelectorAll<HTMLElement>('.menu-item')];

  function focusRow(row: HTMLElement | undefined): void {
    for (const r of rows) {
      r.classList.toggle('focused', r === row);
    }
  }

  popup.addEventListener('mouseleave', () => focusRow(undefined));
  popup.addEventListener('keydown', e => {
    e.stopPropagation();

    if (e.key === 'Escape') {
      close?.();
      e.preventDefault();
      return;
    }

    const target = e.target as HTMLElement;
    if (target === from || target === to) {
      if (e.key === 'Enter') {
        applyRange();
        e.preventDefault();
      }
      return;
    }

    if (target !== popup) {
      return; // the button handles its own keys
    }

    const cur = rows.findIndex(r => r.classList.contains('focused'));
    if (e.key === 'ArrowDown') {
      focusRow(rows[(cur + 1) % rows.length]);
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      focusRow(rows[(cur < 0 ? rows.length : cur + rows.length) - 1]);
      e.preventDefault();
    } else if (e.key === 'Enter' || e.key === ' ') {
      rows[cur]?.click();
      e.preventDefault();
    }
  });

  document.body.append(popup);
  const r = anchor.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  popup.style.left = Math.max(0, Math.min(r.left, vw - popup.offsetWidth - 2)) + 'px';
  popup.style.maxHeight = vh - 4 + 'px';
  popup.style.top = Math.max(0, Math.min(r.bottom + 2, vh - popup.offsetHeight - 2)) + 'px';
  popup.focus();

  const onDown = (e: MouseEvent) => {
    if (!popup.contains(e.target as Node)) {
      close?.();
    }
  };

  const onBlur = () => close?.();

  // after the click that opened the popup
  const timer = setTimeout(() => {
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onBlur);
  });

  close = () => {
    close = undefined;
    clearTimeout(timer);
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('blur', onBlur);
    popup.remove();
    prevFocus?.focus?.();
  };
}
