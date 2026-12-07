// The dropdown of the Date filter: the preset periods and a range of days, typed into two fields or picked
// in a calendar. The calendar is drawn here: the one of a date input is the browser's and ignores the theme.
import { clear, h, icon, iconButton } from '../shared/dom';
import { isoDate } from '../shared/format';
import { closeMenu } from '../shared/menu';
import { DATE_PRESETS, DateRange, monthWeeks, parseDay, rangeLabel, rangeOfDays } from './dateFilter';

export interface DateFilter extends DateRange {
  dateLabel?: string;
  /** Label of the preset the period comes from. */
  datePreset?: string;
}

let close: (() => void) | undefined;

const dayString = (d: Date) => isoDate(d.getTime() / 1000);
const addDays = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** The day a week starts with in the language of VS Code, 0 for Sunday; Monday where the browser does not tell. */
function firstDayOfWeek(): number {
  try {
    const locale = new Intl.Locale(navigator.language) as any;
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    return (info?.firstDay ?? 1) % 7;
  } catch {
    return 1;
  }
}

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
  const field = (label: string, value: number | undefined) => h('input', {
    type: 'text',
    placeholder: 'YYYY-MM-DD',
    maxlength: 10,
    spellcheck: 'false',
    'aria-label': label,
    title: label,
    value: value === undefined ? '' : isoDate(value),
  }) as HTMLInputElement;
  const from = field('From', current.after);
  const to = field('To', current.before);
  const valid = (input: HTMLInputElement) => !input.value.trim() || !!parseDay(input.value);

  const applyRange = () => {
    const wrong = [from, to].find(input => !valid(input));
    if (wrong) {
      wrong.focus();
      wrong.select();
      return;
    }

    const r = rangeOfDays(from.value, to.value);
    done({ ...r, dateLabel: rangeLabel(r), datePreset: undefined });
  };

  // the calendar: a click sets the day of the field that is the target, the first click From, the next one To
  const firstDay = firstDayOfWeek();
  const today = parseDay(dayString(new Date()))!;
  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
  const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
  let target = from;
  /** The day the arrow keys start from, in the month that is shown. */
  let cursor = parseDay(from.value) ?? parseDay(to.value) ?? today;

  const title = h('span.calendar-title', { 'aria-live': 'polite' });
  const grid = h('div.calendar-grid', { role: 'grid' });

  const render = (focusDay = false) => {
    const a = parseDay(from.value);
    const b = parseDay(to.value);
    const [first, last] = a && b && a > b ? [b, a] : [a, b];

    for (const input of [from, to]) {
      input.classList.toggle('target', input === target);
      input.classList.toggle('invalid', !valid(input));
    }

    title.textContent = monthFmt.format(cursor);
    clear(grid);
    const days = monthWeeks(cursor.getFullYear(), cursor.getMonth(), firstDay);
    grid.append(...days.slice(0, 7).map(d => h('span.calendar-weekday', { 'aria-hidden': 'true' }, weekdayFmt.format(d))));

    for (const d of days) {
      const t = d.getTime();
      const isFirst = t === first?.getTime();
      const isLast = t === last?.getTime();
      const cell = h('button.calendar-day', {
        type: 'button',
        tabindex: t === cursor.getTime() ? 0 : -1,
        'aria-label': dayFmt.format(d),
        'aria-pressed': String(isFirst || isLast),
        'data-day': dayString(d),
        onclick: () => pick(d),
      }, String(d.getDate()));

      cell.classList.toggle('outside', d.getMonth() !== cursor.getMonth());
      cell.classList.toggle('today', t === today.getTime());
      cell.classList.toggle('in-range', !!first && !!last && t > first.getTime() && t < last.getTime());
      cell.classList.toggle('end', isFirst || isLast);
      cell.classList.toggle('first', isFirst);
      cell.classList.toggle('last', isLast);
      cell.classList.toggle('single', !first || !last);
      grid.append(cell);
    }

    if (focusDay) {
      grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    }
  };

  const pick = (d: Date) => {
    target.value = dayString(d);
    if (parseDay(from.value) && parseDay(to.value) && from.value > to.value) {
      [from.value, to.value] = [to.value, from.value];
    }

    target = target === from ? to : from;
    cursor = d;
    render(true);
  };

  const showMonth = (months: number) => {
    // the same day of the other month, or its last one: there is no February 31
    const last = new Date(cursor.getFullYear(), cursor.getMonth() + months + 1, 0);
    cursor = new Date(last.getFullYear(), last.getMonth(), Math.min(cursor.getDate(), last.getDate()));
    render(grid.contains(document.activeElement));
  };

  for (const input of [from, to]) {
    input.addEventListener('focus', () => {
      target = input;
      cursor = parseDay(input.value) ?? cursor;
      render();
    });
    input.addEventListener('input', () => {
      cursor = parseDay(input.value) ?? cursor;
      render();
    });
  }

  const button = h('button.button', { type: 'button' }, 'Apply');
  button.addEventListener('click', applyRange);

  popup.append(presets, h('div.date-range',
    h('div.date-fields', from, h('span', { 'aria-hidden': 'true' }, '–'), to),
    h('div.calendar-head',
      title,
      iconButton('chevron-left', 'Previous Month', () => showMonth(-1)),
      iconButton('chevron-right', 'Next Month', () => showMonth(1))),
    grid,
    h('div.date-buttons', h('span.hint', 'An empty field leaves that end open.'), button)));
  render();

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

    if (grid.contains(target)) {
      const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (days) {
        cursor = addDays(cursor, days);
        render(true);
        e.preventDefault();
      } else if (e.key === 'PageUp' || e.key === 'PageDown') {
        showMonth(e.key === 'PageUp' ? -1 : 1);
        e.preventDefault();
      }
      return; // Enter and Space click the day
    }

    if (target !== popup) {
      return; // the buttons handle their own keys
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
