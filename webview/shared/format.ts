const pad = (n: number) => String(n).padStart(2, '0');

function time(d: Date): string {
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function shortDate(d: Date): string {
  return d.toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' });
}

/** "Pretty" date: "Moments ago", "12 minutes ago", "Today 10:42", "Yesterday 18:03", "11/3/26, 9:15 AM". */
export function prettyDate(seconds: number, now = Date.now()): string {
  const d = new Date(seconds * 1000);
  const diff = now - d.getTime();
  if (diff >= 0 && diff < 60_000) {
    return 'Moments ago';
  }
  if (diff >= 0 && diff < 3600_000) {
    const m = Math.floor(diff / 60_000);
    return m === 1 ? 'A minute ago' : `${m} minutes ago`;
  }

  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const t = d.getTime();
  if (t >= today.getTime() && t < today.getTime() + 86400_000) {
    return `Today ${time(d)}`;
  }
  if (t >= today.getTime() - 86400_000 && t < today.getTime()) {
    return `Yesterday ${time(d)}`;
  }

  return `${shortDate(d)}, ${time(d)}`;
}

export function fullDate(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `${shortDate(d)} at ${time(d)}`;
}

export function isoDate(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator;
export const isMac = /Mac|iPhone|iPad/i.test(nav?.platform || nav?.userAgent || '');

const MAC_KEYS: Record<string, string> = { Ctrl: '\u2318', Alt: '\u2325', Shift: '\u21e7', Enter: '\u21a9', Del: '\u2326' };
const MAC_ORDER = ['Alt', 'Shift', 'Ctrl'];

/**
 * A shortcut as the platform writes it: "Ctrl+Alt+Z" is "⌥⌘Z" on macOS, where Cmd takes the place of Ctrl
 * (the key handlers accept either).
 */
export function kb(shortcut: string, mac = isMac): string {
  if (!mac) {
    return shortcut;
  }

  const parts = shortcut.split('+');
  const key = parts.pop()!;
  const mods = parts.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
  return [...mods, key].map(p => MAC_KEYS[p] ?? p).join('');
}
