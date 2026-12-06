// The colour that marks a repository where several are shown together (the Git Log). Shared with the pages.

function hslHex(hue: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
  };

  return `#${f(0)}${f(8)}${f(4)}`;
}

/** The colour of the repository at a position of the list, unless one is assigned: neighbours are set apart. */
export function defaultRepoColor(index: number): string {
  return hslHex((Math.max(0, index) * 137 + 210) % 360, 0.65, 0.55);
}

/** The colours offered for a repository. */
export const REPO_PALETTE: string[] = [0, 30, 50, 90, 140, 175, 200, 225, 260, 290, 320]
  .map(hue => hslHex(hue, 0.65, 0.55))
  .concat('#8c8c8c');

/** A colour as `#rrggbb`, or undefined when it is not written as `#rgb` or `#rrggbb`. */
export function normalizeColor(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) {
    return v;
  }
  if (/^#[0-9a-f]{3}$/.test(v)) {
    return '#' + [...v.slice(1)].map(c => c + c).join('');
  }

  return undefined;
}
