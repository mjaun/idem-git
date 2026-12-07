// The periods of the Date filter of the Git Log: the presets and a range of days chosen by the user.

/** A period in seconds since the epoch, both ends inclusive; a missing end is open. */
export interface DateRange { after?: number; before?: number; }

export interface DatePreset {
  label: string;
  range(now: Date): DateRange;
}

const seconds = (d: Date) => Math.floor(d.getTime() / 1000);
/** Midnight of the day `days` after the day of `d`, in local time. */
const dayStart = (d: Date, days = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const monthStart = (d: Date, months = 0) => new Date(d.getFullYear(), d.getMonth() + months, 1);
const rolling = (days: number) => (now: Date): DateRange => ({ after: seconds(now) - days * 86400 });

/** In the order of the dropdown. */
export const DATE_PRESETS: DatePreset[] = [
  { label: 'Today', range: now => ({ after: seconds(dayStart(now)) }) },
  { label: 'Yesterday', range: now => ({ after: seconds(dayStart(now, -1)), before: seconds(dayStart(now)) - 1 }) },
  { label: 'Last 24 hours', range: rolling(1) },
  { label: 'Last 7 days', range: rolling(7) },
  { label: 'Last 30 days', range: rolling(30) },
  { label: 'This month', range: now => ({ after: seconds(monthStart(now)) }) },
  { label: 'Last month', range: now => ({ after: seconds(monthStart(now, -1)), before: seconds(monthStart(now)) - 1 }) },
  { label: 'This year', range: now => ({ after: seconds(new Date(now.getFullYear(), 0, 1)) }) },
];

/** A day as the fields of the range hold it (`YYYY-MM-DD`), in local time; undefined for anything else. */
export function parseDay(value: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) {
    return undefined;
  }

  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  // "2024-02-31" is no day
  return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : undefined;
}

/**
 * The period from the start of the day `from` to the end of the day `to` (`YYYY-MM-DD`). Either may be
 * empty for an open end; days given in the wrong order are swapped.
 */
export function rangeOfDays(from: string, to: string): DateRange {
  let a = parseDay(from);
  let b = parseDay(to);
  if (a && b && a > b) {
    [a, b] = [b, a];
  }

  return { after: a && seconds(a), before: b && seconds(dayStart(b, 1)) - 1 };
}

/**
 * The six weeks a calendar shows for a month (`month` from 0), as midnights in local time: the month and the
 * days around it that fill its first and last week. `firstDay` is the day a week starts with (0 for Sunday).
 */
export function monthWeeks(year: number, month: number, firstDay: number): Date[] {
  const lead = (new Date(year, month, 1).getDay() - firstDay + 7) % 7;

  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - lead + i));
}

/** What the filter button shows for a range of days: "Jan 2 – 31, 2024", "Since Jan 2, 2024", "Until Jan 31, 2024". */
export function rangeLabel(r: DateRange, locale?: string): string | undefined {
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const day = (s: number) => new Date(s * 1000);

  if (r.after !== undefined && r.before !== undefined) {
    return fmt.formatRange(day(r.after), day(r.before));
  }
  if (r.after !== undefined) {
    return `Since ${fmt.format(day(r.after))}`;
  }
  if (r.before !== undefined) {
    return `Until ${fmt.format(day(r.before))}`;
  }
  return undefined;
}
