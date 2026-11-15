// Partial commits: individual changed blocks (hunks) of a file can be left out of the next commit.
// The state is "hunks excluded per file"; everything else of a checked file is committed.
// The checkboxes, the hover and the toolbar button are offered only where the file is compared with HEAD
// (Show Diff): the blocks of that diff are exactly the ones that can be left out.
import * as vscode from 'vscode';
import { Hunk } from './git/types';
import { Repository } from './git/repository';
import { RepoManager } from './repoManager';
import { FileRef, PartialInfo } from './protocol';
import { debounce } from './util';
import { SCHEME } from './content';

const key = (root: string, path: string) => `${root}\n${path}`;

function checkbox(checked: boolean, color: string): vscode.Uri {
  const mark = checked ? `<path d="M4 8.2l2.6 2.6L12 5.4" fill="none" stroke="${color}" stroke-width="1.6"/>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">` +
    `<rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="none" stroke="${color}" stroke-width="1"/>${mark}</svg>`;
  return vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
}

function decoration(checked: boolean): vscode.TextEditorDecorationType {
  return vscode.window.createTextEditorDecorationType({
    gutterIconSize: 'contain',
    dark: { gutterIconPath: checkbox(checked, '#c5c5c5') },
    light: { gutterIconPath: checkbox(checked, '#424242') },
  });
}

/** Editor lines (0-based, inclusive) a hunk occupies in the working tree file. */
function span(h: Hunk): [number, number] {
  if (h.newLines === 0) return [Math.max(0, h.newStart - 1), Math.max(0, h.newStart)]; // deletion: the lines around it
  return [h.newStart - 1, h.newStart + h.newLines - 2];
}

/** Whether a diff tab compares the working tree file `uri` (right) with its HEAD revision (left). */
function isHeadDiff(tab: vscode.Tab | undefined, uri: string): boolean {
  const input = tab?.input;
  if (!(input instanceof vscode.TabInputTextDiff) || input.modified.toString() !== uri) return false;
  const left = input.original;
  try {
    // our own Show Diff, or the built-in Git extension's diff against HEAD
    if (left.scheme === SCHEME) return (JSON.parse(left.query) as { rev?: string }).rev === 'HEAD';
    if (left.scheme === 'git') return (JSON.parse(left.query) as { ref?: string }).ref === 'HEAD';
  } catch { /* not a revision URI */ }
  return false;
}

/** Whether the editor is the right-hand side of a diff of its file against HEAD. */
function inHeadDiff(e: vscode.TextEditor): boolean {
  if (e.document.uri.scheme !== 'file') return false;
  const uri = e.document.uri.toString();
  const groups = vscode.window.tabGroups.all.filter(g => isHeadDiff(g.activeTab, uri));
  if (!groups.length) return false;
  // an editor without a column is not a group's own editor but one embedded in it: the side of a diff
  return e.viewColumn === undefined || groups.some(g => g.viewColumn === e.viewColumn);
}

export class PartialCommit implements vscode.Disposable {
  private readonly excluded = new Map<string, Set<string>>();
  private readonly hunks = new Map<string, Hunk[]>();
  /** Files checked in the Commit view; undefined until the view has reported. */
  private checked: Set<string> | undefined;
  private readonly included = decoration(true);
  private readonly excludedDeco = decoration(false);
  private readonly emitter = new vscode.EventEmitter<void>();
  /** Fired when the partial state shown in the Commit view changes. */
  readonly onDidChange = this.emitter.event;
  /** Asks the Commit view to check or uncheck files. */
  setFilesChecked: (files: FileRef[], value: boolean) => void = () => undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly repos: RepoManager) {
    const refresh = debounce(() => void this.refresh(), 250);
    this.disposables.push(
      this.included, this.excludedDeco, this.emitter,
      repos.onDidChange(e => { if (e.change.status) refresh(); }),
      vscode.window.onDidChangeVisibleTextEditors(refresh),
      vscode.window.onDidChangeActiveTextEditor(refresh),
      vscode.window.tabGroups.onDidChangeTabs(refresh),
      vscode.workspace.onDidSaveTextDocument(refresh),
      vscode.languages.registerHoverProvider({ scheme: 'file' }, { provideHover: (doc, pos) => this.hover(doc, pos) }),
    );
    refresh();
  }

  dispose(): void { this.disposables.forEach(d => d.dispose()); }

  private target(uri: vscode.Uri | undefined): { repo: Repository; path: string; k: string } | undefined {
    if (!uri || uri.scheme !== 'file') return undefined;
    const repo = this.repos.forUri(uri);
    const path = repo?.rel(uri.fsPath);
    if (!repo || !path) return undefined;
    const change = repo.changes.find(c => c.path === path);
    if (!change || change.status !== 'modified') return undefined;
    return { repo, path, k: key(repo.root, path) };
  }

  private isChecked(k: string): boolean {
    return this.checked ? this.checked.has(k) : true;
  }

  private isIncluded(k: string, h: Hunk): boolean {
    return this.isChecked(k) && !this.excluded.get(k)?.has(h.key);
  }

  /** Hunk keys to leave out when committing the file. */
  excludedFor(repo: Repository, path: string): string[] {
    return [...this.excluded.get(key(repo.root, path)) ?? []];
  }

  /** Files that are only partially included, for the Commit view. */
  summary(): PartialInfo[] {
    const out: PartialInfo[] = [];
    for (const [k, ex] of this.excluded) {
      const total = this.hunks.get(k)?.length ?? 0;
      if (!total || !ex.size) continue;
      const [repo, path] = k.split('\n');
      out.push({ repo, path, included: total - ex.size, total });
    }
    return out;
  }

  /** The Commit view reports which files are checked. */
  setChecked(files: FileRef[]): void {
    this.checked = new Set(files.map(f => key(f.repo, f.path)));
    this.decorate();
  }

  /** The user (un)checked whole files in the Commit view: they are no longer partial. */
  clear(files: FileRef[]): void {
    let changed = false;
    for (const f of files) changed = this.excluded.delete(key(f.repo, f.path)) || changed;
    if (changed) { this.emitter.fire(); this.decorate(); }
  }

  /** Re-reads the hunks of partially included and visible files and drops stale state. */
  private async refresh(): Promise<void> {
    const wanted = new Map<string, { repo: Repository; path: string }>();
    for (const k of this.excluded.keys()) {
      const [root, path] = k.split('\n');
      const repo = this.repos.byRoot(root);
      if (repo?.changes.some(c => c.path === path && c.status === 'modified')) wanted.set(k, { repo, path });
    }
    for (const e of vscode.window.visibleTextEditors) {
      const t = inHeadDiff(e) ? this.target(e.document.uri) : undefined;
      if (t) wanted.set(t.k, t);
    }
    let changed = false;
    for (const k of [...this.hunks.keys()]) if (!wanted.has(k)) this.hunks.delete(k);
    for (const k of [...this.excluded.keys()]) if (!wanted.has(k)) { this.excluded.delete(k); changed = true; }
    const uncheck: FileRef[] = [];
    await Promise.all([...wanted].map(async ([k, t]) => {
      const hunks = await t.repo.hunks(t.path);
      this.hunks.set(k, hunks);
      const ex = this.excluded.get(k);
      if (!ex) return;
      const present = new Set(hunks.map(h => h.key));
      for (const x of [...ex]) if (!present.has(x)) { ex.delete(x); changed = true; }
      if (ex.size === 0) { this.excluded.delete(k); changed = true; }
      else if (ex.size === hunks.length) {
        // nothing of the file is included any more: it is simply unchecked
        this.excluded.delete(k);
        uncheck.push({ repo: t.repo.root, path: t.path });
        changed = true;
      }
    }));
    if (uncheck.length) {
      for (const f of uncheck) this.checked?.delete(key(f.repo, f.path));
      this.setFilesChecked(uncheck, false);
    }
    if (changed) this.emitter.fire();
    this.decorate();
  }

  private decorate(): void {
    let any = false;
    for (const e of vscode.window.visibleTextEditors) {
      const t = inHeadDiff(e) ? this.target(e.document.uri) : undefined;
      const hunks = t ? this.hunks.get(t.k) ?? [] : [];
      const on: vscode.Range[] = [];
      const off: vscode.Range[] = [];
      for (const h of hunks) {
        const line = Math.min(span(h)[0], e.document.lineCount - 1);
        (this.isIncluded(t!.k, h) ? on : off).push(new vscode.Range(line, 0, line, 0));
      }
      e.setDecorations(this.included, on);
      e.setDecorations(this.excludedDeco, off);
      if (hunks.length && e === vscode.window.activeTextEditor) any = true;
    }
    void vscode.commands.executeCommand('setContext', 'ideaGit.editorHasChanges', any);
  }

  private hunksAt(k: string, from: number, to: number): Hunk[] {
    return (this.hunks.get(k) ?? []).filter(h => { const [a, b] = span(h); return a <= to && b >= from; });
  }

  private hover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    if (!vscode.window.visibleTextEditors.some(e => e.document === doc && inHeadDiff(e))) return undefined;
    const t = this.target(doc.uri);
    if (!t) return undefined;
    const h = this.hunksAt(t.k, pos.line, pos.line)[0];
    if (!h) return undefined;
    const on = this.isIncluded(t.k, h);
    const args = encodeURIComponent(JSON.stringify([doc.uri.toString(), h.key]));
    const md = new vscode.MarkdownString(
      `$(${on ? 'pass-filled' : 'circle-large-outline'}) ${on ? 'Included in commit' : 'Not included in commit'} — ` +
      `[${on ? 'Exclude' : 'Include'}](command:ideaGit.toggleHunk?${args} "${on ? 'Exclude these changes from the commit' : 'Include these changes into the commit'}")`, true);
    md.isTrusted = { enabledCommands: ['ideaGit.toggleHunk'] };
    return new vscode.Hover(md);
  }

  /**
   * Includes or excludes the changes at the caret / selection (or the given hunk or line).
   * Accepts: nothing (active editor), (uriString, hunkKey) from the hover, or {uri, lineNumber} from the gutter menu.
   */
  async toggle(a?: unknown, b?: unknown): Promise<void> {
    let uri: vscode.Uri | undefined;
    let hunkKey: string | undefined;
    let lines: [number, number] | undefined;
    if (typeof a === 'string') { uri = vscode.Uri.parse(a); hunkKey = typeof b === 'string' ? b : undefined; }
    else if (a && typeof a === 'object' && 'lineNumber' in a) {
      const g = a as { uri: vscode.Uri; lineNumber: number };
      uri = g.uri;
      lines = [g.lineNumber - 1, g.lineNumber - 1];
    } else {
      const e = vscode.window.activeTextEditor;
      uri = e?.document.uri;
      if (e) lines = [e.selection.start.line, e.selection.end.line];
    }
    const shown = !!uri && vscode.window.visibleTextEditors.some(e => e.document.uri.toString() === uri!.toString() && inHeadDiff(e));
    const t = shown ? this.target(uri) : undefined;
    if (!t) {
      void vscode.window.showInformationMessage('Changes can be included or excluded in the diff of a modified file against HEAD (Git → Show Diff).');
      return;
    }
    const all = await t.repo.hunks(t.path);
    this.hunks.set(t.k, all);
    const picked = hunkKey ? all.filter(h => h.key === hunkKey) : lines ? this.hunksAt(t.k, lines[0], lines[1]) : [];
    if (!picked.length) {
      void vscode.window.showInformationMessage('No changes at the caret.');
      return;
    }
    const ref: FileRef = { repo: t.repo.root, path: t.path };
    const include = !picked.every(h => this.isIncluded(t.k, h));
    // an unchecked file has nothing included: start from "everything excluded"
    let ex = this.excluded.get(t.k) ?? new Set(this.isChecked(t.k) ? [] : all.map(h => h.key));
    for (const h of picked) { if (include) ex.delete(h.key); else ex.add(h.key); }
    if (ex.size === all.length) {
      this.excluded.delete(t.k);
      this.checked?.delete(t.k);
      this.setFilesChecked([ref], false);
    } else {
      if (ex.size) this.excluded.set(t.k, ex); else this.excluded.delete(t.k);
      if (!this.isChecked(t.k)) {
        this.checked?.add(t.k);
        this.setFilesChecked([ref], true);
      }
    }
    this.emitter.fire();
    this.decorate();
  }
}
