const pad = (n: number) => String(n).padStart(2, '0');

function time(d: Date): string {
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function shortDate(d: Date): string {
  return d.toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' });
}

/** IDEA-style "pretty" date: "Moments ago", "12 minutes ago", "Today 10:42", "Yesterday 18:03", "11/3/26, 9:15 AM". */
export function prettyDate(seconds: number, now = Date.now()): string {
  const d = new Date(seconds * 1000);
  const diff = now - d.getTime();
  if (diff >= 0 && diff < 60_000) return 'Moments ago';
  if (diff >= 0 && diff < 3600_000) {
    const m = Math.floor(diff / 60_000);
    return m === 1 ? 'A minute ago' : `${m} minutes ago`;
  }
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const t = d.getTime();
  if (t >= today.getTime() && t < today.getTime() + 86400_000) return `Today ${time(d)}`;
  if (t >= today.getTime() - 86400_000 && t < today.getTime()) return `Yesterday ${time(d)}`;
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
