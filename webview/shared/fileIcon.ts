// File and folder icons from the active VS Code file icon theme (see src/views/iconTheme.ts).
// Falls back to codicons when no icon theme is active.
import type { IconAssociations, IconThemeData } from '../../src/common/protocol';
import { STATUS_BADGES, type FileStatus } from '../../src/common/types';
import { h, icon } from './dom';

const theme: IconThemeData | undefined = (window as any).__iconTheme;

/** Theme sections in order of precedence for the current colour theme kind. */
function sections(): IconAssociations[] {
  if (!theme) {
    return [];
  }

  const cl = document.body.classList;
  const out: IconAssociations[] = [];
  if (cl.contains('vscode-high-contrast') && theme.highContrast) {
    out.push(theme.highContrast);
  }
  if ((cl.contains('vscode-light') || cl.contains('vscode-high-contrast-light')) && theme.light) {
    out.push(theme.light);
  }

  out.push(theme);
  return out;
}

function render(id: string | undefined): HTMLElement | undefined {
  const def = id !== undefined ? theme?.defs[id] : undefined;
  if (!def) {
    return undefined;
  }

  const el = h('span.file-icon');
  if (def.img && theme!.mask) {
    el.classList.add('mask');
    el.style.setProperty('--icon', `url("${def.img}")`);
  } else if (def.img) {
    el.style.backgroundImage = `url("${def.img}")`;
  } else {
    el.textContent = def.char ?? '';
    if (def.font) {
      el.style.fontFamily = `'${def.font}'`;
    }
    if (def.color) {
      el.style.color = def.color;
    }
    if (def.size) {
      el.style.fontSize = def.size;
    }
  }

  return el;
}

/** An icon id only counts when the theme defines it: themes like vscode-icons point the light
 *  variant of the default icons at empty definitions, and the Explorer then uses the regular one. */
const known = (id: string | undefined): string | undefined => (id !== undefined && theme?.defs[id] ? id : undefined);

function first<S, T>(list: S[], pick: (s: S) => T | undefined): T | undefined {
  for (const s of list) {
    const v = pick(s);
    if (v !== undefined) {
      return v;
    }
  }

  return undefined;
}

/** The letter of the status of a file, at the right of its row as in the Explorer; in the colour of the row. */
export function statusBadge(status: FileStatus): HTMLElement | string {
  const b = STATUS_BADGES[status];
  if (!b.badge) {
    return '';
  }
  return h('span.badge', { title: b.tooltip }, b.badge);
}

/** Icon for a file path, resolved like the Explorer: file name, then extensions (longest first), then language. */
export function fileIcon(path: string): HTMLElement {
  if (!theme) {
    return icon('file');
  }

  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const exts: string[] = [];
  for (let i = name.indexOf('.'); i >= 0; i = name.indexOf('.', i + 1)) {
    if (i < name.length - 1) {
      exts.push(name.slice(i + 1));
    }
  }

  const lang = theme.langByName[name] ?? first(exts, e => theme.langByExt[e]);
  const list = sections();
  const id = first(list, s => known(s.fileNames?.[name])
      ?? first(exts, e => known(s.fileExtensions?.[e]))
      ?? (lang !== undefined ? known(s.languageIds?.[lang]) : undefined))
    ?? first(list, s => known(s.file));

  return render(id) ?? h('span.file-icon');
}

/** Icon for a folder; null when the theme (like Seti) shows no folder icons, as in the Explorer. */
export function folderIcon(name: string, expanded: boolean): HTMLElement | null {
  if (!theme) {
    return icon('folder');
  }

  const key = name.slice(name.lastIndexOf('/') + 1).toLowerCase();
  const list = sections();
  const id = (expanded ? first(list, s => known(s.folderNamesExpanded?.[key])) : undefined)
    ?? first(list, s => known(s.folderNames?.[key]))
    ?? (expanded ? first(list, s => known(s.folderExpanded)) : undefined)
    ?? first(list, s => known(s.folder));

  return render(id) ?? null;
}

if (theme?.css) {
  document.head.append(h('style', theme.css));
}
