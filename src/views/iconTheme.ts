// Makes the active file icon theme (the one the Explorer uses) available to the webviews.
// VS Code has no API for this, so the theme contributed by the owning extension is read directly.
// Only extensions of this extension host are visible: in a remote window (dev container, SSH, WSL)
// a theme that is installed only on the local side cannot be reached and codicons are used instead;
// a theme that is also installed in the remote is found on disk.
import * as vscode from 'vscode';
import { IconAssociations, IconDef, IconThemeData } from '../common/protocol';
import { webviewHtml } from '../util';
import builtinLanguages from './builtinLanguages.json';

interface ThemeFont { id: string; src: { path: string; format: string }[]; weight?: string; style?: string; size?: string; }

interface ThemeDoc extends RawAssociations {
  fonts?: ThemeFont[];
  iconDefinitions?: Record<string, { iconPath?: string; fontCharacter?: string; fontColor?: string; fontSize?: string; fontId?: string }>;
  light?: RawAssociations;
  highContrast?: RawAssociations;
  usesCurrentColor?: boolean;
}

interface RawAssociations {
  file?: string; folder?: string; folderExpanded?: string;
  fileExtensions?: Record<string, string>; fileNames?: Record<string, string>;
  folderNames?: Record<string, string>; folderNamesExpanded?: Record<string, string>;
  languageIds?: Record<string, string>;
}

/** `root` is the theme's extension folder, `dir` the folder of the theme file (icon paths are relative to it). */
interface Loaded { root: vscode.Uri; dir: vscode.Uri; doc: ThemeDoc; }

let loaded: Loaded | undefined;
let extensionUri: vscode.Uri;
let globalStorageUri: vscode.Uri | undefined;
let languages: { byExt: Record<string, string>; byName: Record<string, string> } | undefined;
const attached = new Set<() => void>();

/** Strips comments and trailing commas; icon theme files are JSON with comments. */
function parseJsonc(text: string): any {
  const stripped = text
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str) => str ?? '')
    .replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(stripped);
}

async function read(root: vscode.Uri, themePath: string): Promise<Loaded> {
  const file = vscode.Uri.joinPath(root, themePath);
  const doc = parseJsonc(new TextDecoder().decode(await vscode.workspace.fs.readFile(file)));
  return { root, dir: vscode.Uri.joinPath(file, '..'), doc };
}

type ThemeContribution = { id: string; path: string };

/**
 * The folders that may hold installed extensions. Usually that is the folder this extension is in,
 * but not when it runs from its source folder (extension development host, F5). The server's
 * extensions folder is then found through the global storage folder
 * (`<server data>/data/User/globalStorage/<id>`) and through the other installed extensions.
 */
function extensionDirs(): vscode.Uri[] {
  const dirs = [vscode.Uri.joinPath(extensionUri, '..')];

  if (globalStorageUri) {
    dirs.push(vscode.Uri.joinPath(globalStorageUri, '../../../../extensions'));
  }

  for (const e of vscode.extensions.all) {
    if (!e.id.startsWith('vscode.')) {
      dirs.push(vscode.Uri.joinPath(e.extensionUri, '..'));
    }
  }

  const seen = new Set<string>();
  return dirs.filter(d => !seen.has(d.toString()) && !!seen.add(d.toString()));
}

/**
 * Extensions installed on this machine. An icon theme extension that is installed here but runs on
 * the local side of a remote window (extensionKind "ui") is not in `vscode.extensions.all`, yet its
 * files are on this machine.
 */
async function installedOnDisk(): Promise<{ root: vscode.Uri; themes: ThemeContribution[] }[]> {
  const out: { root: vscode.Uri; themes: ThemeContribution[] }[] = [];
  for (const dir of extensionDirs()) {
    try {
      for (const [name, type] of await vscode.workspace.fs.readDirectory(dir)) {
        if (!(type & vscode.FileType.Directory)) {
          continue;
        }

        const root = vscode.Uri.joinPath(dir, name);
        try {
          const pkg = JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, 'package.json'))));
          const themes = pkg?.contributes?.iconThemes;
          if (Array.isArray(themes) && themes.length) {
            out.push({ root, themes });
          }
        } catch { /* not an extension */ }
      }
    } catch { /* directory missing or not readable */ }
  }

  return out;
}

async function load(): Promise<Loaded | undefined> {
  const id = vscode.workspace.getConfiguration('workbench').get<string | null>('iconTheme');
  if (!id) {
    return undefined;
  }

  const sources = vscode.extensions.all.map(e => ({
    root: e.extensionUri,
    themes: (e.packageJSON?.contributes?.iconThemes ?? []) as ThemeContribution[],
  }));
  for (const list of [sources, undefined]) {
    for (const src of list ?? await installedOnDisk()) {
      const theme = src.themes.find(t => t.id === id);
      if (!theme) {
        continue;
      }

      try {
        return await read(src.root, theme.path);
      } catch { /* try the next source */ }
    }
  }

  return undefined;
}

function languageMap(): NonNullable<typeof languages> {
  if (languages) {
    return languages;
  }

  const byExt: Record<string, string> = {};
  const byName: Record<string, string> = {};

  for (const ext of vscode.extensions.all) {
    for (const lang of ext.packageJSON?.contributes?.languages ?? []) {
      if (!lang?.id) {
        continue;
      }

      for (const e of lang.extensions ?? []) {
        byExt[String(e).replace(/^\./, '').toLowerCase()] ??= lang.id;
      }

      for (const n of lang.filenames ?? []) {
        byName[String(n).toLowerCase()] ??= lang.id;
      }
    }
  }

  // Built-in languages are missing from a remote extension host; fill the gaps.
  for (const [k, v] of Object.entries(builtinLanguages.byExt)) {
    byExt[k] ??= v;
  }
  for (const [k, v] of Object.entries(builtinLanguages.byName)) {
    byName[k] ??= v;
  }

  return (languages = { byExt, byName });
}

const lower = (m?: Record<string, string>) => m && Object.fromEntries(Object.entries(m).map(([k, v]) => [k.toLowerCase(), v]));

function associations(a: RawAssociations): IconAssociations {
  return {
    file: a.file, folder: a.folder, folderExpanded: a.folderExpanded,
    fileExtensions: lower(a.fileExtensions), fileNames: lower(a.fileNames),
    folderNames: lower(a.folderNames), folderNamesExpanded: lower(a.folderNamesExpanded),
    languageIds: a.languageIds,
  };
}

/** The theme with all resource paths rewritten for the given webview. */
function dataFor(webview: vscode.Webview): IconThemeData | undefined {
  if (!loaded) {
    return undefined;
  }
  const { dir, doc } = loaded;
  const uri = (p: string) => webview.asWebviewUri(vscode.Uri.joinPath(dir, p)).toString();

  const fonts = doc.fonts ?? [];
  const css = fonts.map(f =>
    `@font-face { font-family: 'icon-theme-${f.id}'; src: ${f.src.map(s => `url('${uri(s.path)}') format('${s.format}')`).join(', ')}; ` +
    `font-weight: ${f.weight ?? 'normal'}; font-style: ${f.style ?? 'normal'}; font-display: block; }`).join('\n');
  const sizes = new Map(fonts.map(f => [f.id, f.size]));

  const defs: Record<string, IconDef> = {};
  for (const [id, d] of Object.entries(doc.iconDefinitions ?? {})) {
    if (d.iconPath) {
      defs[id] = { img: uri(d.iconPath) };
    } else if (d.fontCharacter) {
      const fontId = d.fontId ?? fonts[0]?.id;
      defs[id] = {
        char: d.fontCharacter.replace(/\\([0-9a-fA-F]{1,6})/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))),
        color: d.fontColor,
        font: fontId && `icon-theme-${fontId}`,
        size: d.fontSize ?? (fontId ? sizes.get(fontId) : undefined),
      };
    }
  }

  const langs = languageMap();
  return {
    css, defs, mask: doc.usesCurrentColor === true, ...associations(doc),
    light: doc.light && associations(doc.light),
    highContrast: doc.highContrast && associations(doc.highContrast),
    langByExt: langs.byExt, langByName: langs.byName,
  };
}

export async function initIconTheme(extUri: vscode.Uri, storageUri?: vscode.Uri): Promise<vscode.Disposable[]> {
  extensionUri = extUri;
  globalStorageUri = storageUri;
  loaded = await load();

  const reload = async () => {
    languages = undefined;
    loaded = await load();
    for (const refresh of attached) {
      refresh();
    }
  };

  return [
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('workbench.iconTheme')) {
        void reload();
      } else if (e.affectsConfiguration('workbench.list.openMode')) {
        // the pages carry the open mode of lists (see webviewHtml)
        for (const refresh of attached) {
          refresh();
        }
      }
    }),
    vscode.extensions.onDidChange(() => void reload()),
  ];
}

/**
 * Sets up a webview with our page and the current icon theme. The page is reloaded when the
 * icon theme or the open mode of lists changes (the webviews re-request their state on load).
 */
export function setupWebview(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  script: string,
  title: string,
  extraOptions: vscode.WebviewOptions = {},
): vscode.Disposable {
  let current: string | undefined;

  const apply = () => {
    const key = loaded?.dir.toString() ?? '';
    if (key === current) {
      return;
    }

    current = key;
    const roots = [vscode.Uri.joinPath(extensionUri, 'media')];
    if (loaded) {
      roots.push(loaded.root);
    }

    webview.options = { ...extraOptions, enableScripts: true, localResourceRoots: roots };
    webview.html = webviewHtml(webview, extensionUri, script, title, dataFor(webview));
  };

  apply();

  const refresh = () => {
    current = undefined;
    apply();
  };

  attached.add(refresh);
  return new vscode.Disposable(() => attached.delete(refresh));
}
