// Makes the active file icon theme (the one the Explorer uses) available to the webviews.
// VS Code has no API for this, so the theme contributed by the owning extension is read directly.
import * as vscode from 'vscode';
import { IconAssociations, IconDef, IconThemeData } from './protocol';
import { webviewHtml } from './util';

interface ThemeFont { id: string; src: { path: string; format: string }[]; weight?: string; style?: string; size?: string; }
interface ThemeDoc extends RawAssociations {
  fonts?: ThemeFont[];
  iconDefinitions?: Record<string, { iconPath?: string; fontCharacter?: string; fontColor?: string; fontSize?: string; fontId?: string }>;
  light?: RawAssociations;
  highContrast?: RawAssociations;
}
interface RawAssociations {
  file?: string; folder?: string; folderExpanded?: string;
  fileExtensions?: Record<string, string>; fileNames?: Record<string, string>;
  folderNames?: Record<string, string>; folderNamesExpanded?: Record<string, string>;
  languageIds?: Record<string, string>;
}

interface Loaded { dir: vscode.Uri; doc: ThemeDoc; }

let loaded: Loaded | undefined;
let languages: { byExt: Record<string, string>; byName: Record<string, string> } | undefined;
const attached = new Set<() => void>();

/** Strips comments and trailing commas; icon theme files are JSON with comments. */
function parseJsonc(text: string): any {
  const stripped = text
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str) => str ?? '')
    .replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(stripped);
}

async function load(): Promise<Loaded | undefined> {
  const id = vscode.workspace.getConfiguration('workbench').get<string | null>('iconTheme');
  if (!id) return undefined;
  for (const ext of vscode.extensions.all) {
    const themes: { id: string; path: string }[] = ext.packageJSON?.contributes?.iconThemes ?? [];
    const theme = themes.find(t => t.id === id);
    if (!theme) continue;
    try {
      const file = vscode.Uri.joinPath(ext.extensionUri, theme.path);
      const doc = parseJsonc(new TextDecoder().decode(await vscode.workspace.fs.readFile(file)));
      return { dir: vscode.Uri.joinPath(file, '..'), doc };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function languageMap(): NonNullable<typeof languages> {
  if (languages) return languages;
  const byExt: Record<string, string> = {};
  const byName: Record<string, string> = {};
  for (const ext of vscode.extensions.all) {
    for (const lang of ext.packageJSON?.contributes?.languages ?? []) {
      if (!lang?.id) continue;
      for (const e of lang.extensions ?? []) byExt[String(e).replace(/^\./, '').toLowerCase()] ??= lang.id;
      for (const n of lang.filenames ?? []) byName[String(n).toLowerCase()] ??= lang.id;
    }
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
  if (!loaded) return undefined;
  const { dir, doc } = loaded;
  const uri = (p: string) => webview.asWebviewUri(vscode.Uri.joinPath(dir, p)).toString();
  const fonts = doc.fonts ?? [];
  const css = fonts.map(f =>
    `@font-face { font-family: 'icon-theme-${f.id}'; src: ${f.src.map(s => `url('${uri(s.path)}') format('${s.format}')`).join(', ')}; ` +
    `font-weight: ${f.weight ?? 'normal'}; font-style: ${f.style ?? 'normal'}; font-display: block; }`).join('\n');
  const sizes = new Map(fonts.map(f => [f.id, f.size]));
  const defs: Record<string, IconDef> = {};
  for (const [id, d] of Object.entries(doc.iconDefinitions ?? {})) {
    if (d.iconPath) defs[id] = { img: uri(d.iconPath) };
    else if (d.fontCharacter) {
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
    css, defs, ...associations(doc),
    light: doc.light && associations(doc.light),
    highContrast: doc.highContrast && associations(doc.highContrast),
    langByExt: langs.byExt, langByName: langs.byName,
  };
}

export async function initIconTheme(): Promise<vscode.Disposable[]> {
  loaded = await load();
  const reload = async () => {
    languages = undefined;
    loaded = await load();
    for (const refresh of attached) refresh();
  };
  return [
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('workbench.iconTheme')) void reload(); }),
    vscode.extensions.onDidChange(() => void reload()),
  ];
}

/**
 * Sets up a webview with our page and the current icon theme. The page is reloaded when the
 * icon theme changes (the webviews re-request their state on load).
 */
export function setupWebview(webview: vscode.Webview, extensionUri: vscode.Uri, script: string, title: string, extraOptions: vscode.WebviewOptions = {}): vscode.Disposable {
  let current: string | undefined;
  const apply = () => {
    const key = loaded?.dir.toString() ?? '';
    if (key === current) return;
    current = key;
    const roots = [vscode.Uri.joinPath(extensionUri, 'media')];
    if (loaded) roots.push(loaded.dir);
    webview.options = { ...extraOptions, enableScripts: true, localResourceRoots: roots };
    webview.html = webviewHtml(webview, extensionUri, script, title, dataFor(webview));
  };
  apply();
  const refresh = () => { current = undefined; apply(); };
  attached.add(refresh);
  return new vscode.Disposable(() => attached.delete(refresh));
}
