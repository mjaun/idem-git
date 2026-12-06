// Partial commits: individual changed blocks (hunks) of a file can be left out of the next commit.
// The state is "hunks excluded per file"; everything else of a checked file is committed.
// A block can be split: single new lines of it are left out ("<hunk key>#<line>" instead of the hunk key).
// The checkboxes, the hover and the toolbar button are offered where the file is compared with HEAD
// (Show Diff): the blocks of that diff are exactly the ones that can be left out. A file of which something
// is left out shows its checkboxes in the editor as well.
import * as vscode from 'vscode';
import { Hunk } from '../common/types';
import { Repository } from '../git/repository';
import { RepoManager } from '../repos/repoManager';
import { FileRef, PartialInfo } from '../common/protocol';
import { debounce } from '../util';
import { SCHEME } from '../content';

const key = (root: string, path: string) => `${root}\n${path}`;
const STATE_KEY = 'idemGit.partialCommit';
const CHECKED_KEY = 'idemGit.checkedFiles';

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
  if (h.newLines === 0) {
    return [Math.max(0, h.newStart - 1), Math.max(0, h.newStart)]; // deletion: the lines around it
  }
  return [h.newStart - 1, h.newStart + h.newLines - 2];
}

/** Whether a diff tab compares the working tree file `uri` (right) with its HEAD revision (left). */
function isHeadDiff(tab: vscode.Tab | undefined, uri: string): boolean {
  const input = tab?.input;
  if (!(input instanceof vscode.TabInputTextDiff) || input.modified.toString() !== uri) {
    return false;
  }

  const left = input.original;
  try {
    // our own Show Diff, or the built-in Git extension's diff against HEAD
    if (left.scheme === SCHEME) {
      return (JSON.parse(left.query) as { rev?: string }).rev === 'HEAD';
    }
    if (left.scheme === 'git') {
      return (JSON.parse(left.query) as { ref?: string }).ref === 'HEAD';
    }
  } catch { /* not a revision URI */ }

  return false;
}

/** Whether the editor is the right-hand side of a diff of its file against HEAD. */
function inHeadDiff(e: vscode.TextEditor): boolean {
  if (e.document.uri.scheme !== 'file') {
    return false;
  }

  const uri = e.document.uri.toString();
  const groups = vscode.window.tabGroups.all.filter(g => isHeadDiff(g.activeTab, uri));
  if (!groups.length) {
    return false;
  }

  // an editor without a column is not a group's own editor but one embedded in it: the side of a diff
  return e.viewColumn === undefined || groups.some(g => g.viewColumn === e.viewColumn);
}

/** Whether the editor is the file's own one, not a side of a diff. */
function isPlain(e: vscode.TextEditor): boolean {
  if (e.document.uri.scheme !== 'file' || e.viewColumn === undefined) {
    return false;
  }

  const uri = e.document.uri.toString();
  return vscode.window.tabGroups.all.some(g =>
    g.viewColumn === e.viewColumn
    && g.activeTab?.input instanceof vscode.TabInputText
    && g.activeTab.input.uri.toString() === uri);
}

/**
 * What an editor holds of a file and has not saved yet. The blocks are those of this text: a change that is
 * reverted in the diff is gone at once, not when the file is saved. Undefined: the file on disk is what there
 * is (or the text is in an encoding that is not known here, then the blocks follow with the save).
 */
function unsaved(repo: Repository, path: string): Buffer | undefined {
  const doc = vscode.workspace.textDocuments.find(d =>
    d.isDirty && !d.isClosed && d.uri.scheme === 'file' && repo.rel(d.uri.fsPath) === path);
  if (!doc) {
    return undefined;
  }

  const encoding = (doc as { encoding?: string }).encoding ?? 'utf8'; // since VS Code 1.100
  const text = Buffer.from(doc.getText(), 'utf8');

  if (encoding === 'utf8') {
    return text;
  }
  if (encoding === 'utf8bom') {
    return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), text]);
  }

  return undefined;
}

/** A change as the gutter of the editor knows it (1-based lines; an end of 0: nothing on that side). */
export interface LineChange {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
}

const lineKey = (h: Hunk, i: number) => `${h.key}#${i}`;

/** Per new line of a hunk (one entry for a pure deletion): whether it is committed, given the file's exclusions. */
function linesOf(ex: Set<string> | undefined, h: Hunk): boolean[] {
  const n = Math.max(1, h.newLines);
  if (ex?.has(h.key)) {
    return new Array<boolean>(n).fill(false);
  }

  return Array.from({ length: n }, (_, i) => !ex?.has(lineKey(h, i)));
}

function store(ex: Set<string>, h: Hunk, lines: boolean[]): void {
  ex.delete(h.key);
  lines.forEach((_, i) => ex.delete(lineKey(h, i)));

  if (lines.every(on => !on)) {
    ex.add(h.key);
  } else {
    lines.forEach((on, i) => {
      if (!on) {
        ex.add(lineKey(h, i));
      }
    });
  }
}

/** The pieces a hunk falls into: runs of new lines that are all committed or all left out. */
function pieces(lines: boolean[]): boolean[] {
  return lines.filter((on, i) => i === 0 || on !== lines[i - 1]);
}

/** Editor lines (0-based, inclusive) of the selection; a selection ending at the start of a line does not reach into it. */
function selectedLines(e: vscode.TextEditor): [number, number] {
  const sel = e.selection;
  return [sel.start.line, sel.end.line > sel.start.line && sel.end.character === 0 ? sel.end.line - 1 : sel.end.line];
}

/** The lines of HEAD a hunk replaces, as an interval; an insertion sits between two lines. */
function oldSpan(h: Hunk): [number, number] {
  return h.oldLines === 0 ? [h.oldStart + 0.5, h.oldStart + 0.5] : [h.oldStart - 0.5, h.oldStart + h.oldLines - 0.5];
}

/**
 * A block is known by its content, so editing it (or a line beside it) makes it another block. What was left
 * out of the commit stays left out: the exclusions of blocks that are gone (`before` has them) move to the new
 * blocks at the same place in HEAD. Excluded lines keep their position when the block still has as many
 * lines; otherwise the whole block is left out, which never commits more than was meant. Exclusions that
 * cannot be placed are dropped. Returns whether `ex` changed.
 */
export function carryOver(ex: Set<string>, before: readonly Hunk[], now: readonly Hunk[]): boolean {
  const present = new Set(now.map(h => h.key));
  const gone = new Set([...ex].map(x => x.split('#')[0]).filter(x => !present.has(x)));
  if (!gone.size) {
    return false;
  }

  const was = new Map(before.map(h => [h.key, h]));
  const fresh = now.filter(h => !was.has(h.key));
  const moved: { to: Hunk; lines: boolean[] }[] = [];

  for (const oldKey of gone) {
    const o = was.get(oldKey);
    if (!o) {
      continue;
    }

    const lines = linesOf(ex, o);
    const [a, b] = oldSpan(o);
    for (const n of fresh) {
      const [c, d] = oldSpan(n);
      if (c > b || d < a) {
        continue;
      }

      const same = Math.max(1, n.newLines) === lines.length;
      moved.push({ to: n, lines: same ? lines : new Array<boolean>(Math.max(1, n.newLines)).fill(false) });
    }
  }

  for (const x of [...ex]) {
    if (gone.has(x.split('#')[0])) {
      ex.delete(x);
    }
  }

  for (const m of moved) {
    // several old blocks can end in one new block: a line is committed only when all of them say so
    const current = linesOf(ex, m.to);
    store(ex, m.to, current.map((on, i) => on && m.lines[i]));
  }

  return true;
}

export class PartialCommit implements vscode.Disposable {
  private readonly excluded = new Map<string, Set<string>>();
  private readonly hunks = new Map<string, Hunk[]>();
  /**
   * Files checked in the Commit view, as it reported them last. The view reports only once it has been shown
   * in this window, so they are kept across a reload: an unchecked file is not taken for a checked one until
   * then. Undefined: the view has never reported, everything counts as checked.
   */
  private checked: Set<string> | undefined;
  private readonly included = decoration(true);
  private readonly excludedDeco = decoration(false);
  private readonly emitter = new vscode.EventEmitter<void>();
  /** Fired when the partial state shown in the Commit view changes. */
  readonly onDidChange = this.emitter.event;
  /** Asks the Commit view to check or uncheck files. */
  setFilesChecked: (files: FileRef[], value: boolean) => void = () => undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /** Lines (1-based) of the active editor where the Include / Exclude Current Line commands would change something. */
  private includable: number[] = [];
  private excludable: number[] = [];

  /** `memento`: where the exclusions are kept, so that a window reload does not turn a partial commit into a whole one. */
  constructor(private readonly repos: RepoManager, private readonly memento?: vscode.Memento) {
    for (const [k, ex] of Object.entries(memento?.get<Record<string, string[]>>(STATE_KEY, {}) ?? {})) {
      if (Array.isArray(ex) && ex.length) {
        this.excluded.set(k, new Set(ex));
      }
    }

    const checked = memento?.get<string[]>(CHECKED_KEY);
    if (Array.isArray(checked)) {
      this.checked = new Set(checked);
    }

    this.onDidChange(() => this.save());
    const refresh = debounce(() => void this.refresh(), 250);
    this.disposables.push(
      this.included, this.excludedDeco, this.emitter,
      repos.onDidChange(e => {
        if (e.change.status) {
          refresh();
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors(refresh),
      vscode.window.onDidChangeActiveTextEditor(refresh),
      vscode.window.tabGroups.onDidChangeTabs(refresh),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (e.textEditor === vscode.window.activeTextEditor) {
          this.caretContext();
        }
      }),
      vscode.workspace.onDidSaveTextDocument(refresh),
      // the blocks of a file that is being edited are those of the editor, not of the file on disk
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.contentChanges.length && this.follows(e.document.uri)) {
          refresh();
        }
      }),
      vscode.workspace.onDidCloseTextDocument(d => {
        if (this.follows(d.uri)) {
          refresh();
        }
      }),
      // a partially included file that is changed outside the editor has other blocks: the status of the
      // repository stays the same ("modified"), so nothing else tells
      this.watchFiles(refresh),
      vscode.languages.registerHoverProvider({ scheme: 'file' }, { provideHover: (doc, pos) => this.hover(doc, pos) }),
    );

    refresh();
  }

  dispose(): void { this.disposables.forEach(d => d.dispose()); }

  private watchFiles(refresh: () => void): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher('**');

    const changed = (uri: vscode.Uri) => {
      if (uri.scheme !== 'file' || !this.excluded.size) {
        return;
      }

      const repo = this.repos.forUri(uri);
      const rel = repo?.rel(uri.fsPath);
      if (repo && rel && this.excluded.has(key(repo.root, rel))) {
        refresh();
      }
    };

    return vscode.Disposable.from(watcher, watcher.onDidChange(changed));
  }

  /** Whether the blocks of the file are shown or counted somewhere. */
  private follows(uri: vscode.Uri): boolean {
    if (uri.scheme !== 'file') {
      return false;
    }

    const repo = this.repos.forUri(uri);
    const rel = repo?.rel(uri.fsPath);
    if (!repo || !rel) {
      return false;
    }

    const k = key(repo.root, rel);
    return this.hunks.has(k) || this.excluded.has(k);
  }

  private saved = '';
  private save(): void {
    const state = Object.fromEntries([...this.excluded].filter(([, ex]) => ex.size).map(([k, ex]) => [k, [...ex]]));
    const text = JSON.stringify(state);
    if (text === this.saved) {
      return;
    }

    this.saved = text;
    void this.memento?.update(STATE_KEY, Object.keys(state).length ? state : undefined);
  }

  private savedChecked = '';
  private saveChecked(): void {
    if (!this.checked) {
      return;
    }

    const text = JSON.stringify([...this.checked]);
    if (text === this.savedChecked) {
      return;
    }

    this.savedChecked = text;
    void this.memento?.update(CHECKED_KEY, [...this.checked]);
  }

  private target(uri: vscode.Uri | undefined): { repo: Repository; path: string; k: string } | undefined {
    if (!uri || uri.scheme !== 'file') {
      return undefined;
    }

    const repo = this.repos.forUri(uri);
    const path = repo?.rel(uri.fsPath);
    if (!repo || !path) {
      return undefined;
    }

    const change = repo.changes.find(c => c.path === path);
    if (!change || change.status !== 'modified') {
      return undefined;
    }

    return { repo, path, k: key(repo.root, path) };
  }

  /** Whether the editor shows what is committed of its file: a diff against HEAD, or the editor of a partially included file. */
  private offered(e: vscode.TextEditor): boolean {
    if (inHeadDiff(e)) {
      return true;
    }

    const t = isPlain(e) ? this.target(e.document.uri) : undefined;
    return !!t && this.excluded.has(t.k);
  }

  private isChecked(k: string): boolean {
    return this.checked ? this.checked.has(k) : true;
  }

  /** Per new line of a hunk whether it is committed. */
  private lines(k: string, h: Hunk): boolean[] {
    return this.isChecked(k) ? linesOf(this.excluded.get(k), h) : linesOf(new Set([h.key]), h);
  }

  /** Hunk keys and "<hunk key>#<line>" entries to leave out when committing the file. */
  excludedFor(repo: Repository, path: string): string[] {
    return [...this.excluded.get(key(repo.root, path)) ?? []];
  }

  /** Files that are only partially included, for the Commit view. */
  summary(): PartialInfo[] {
    const out: PartialInfo[] = [];
    for (const [k, ex] of this.excluded) {
      const parts = (this.hunks.get(k) ?? []).flatMap(h => pieces(linesOf(ex, h)));
      if (!parts.length || !ex.size) {
        continue;
      }

      const [repo, path] = k.split('\n');
      out.push({ repo, path, included: parts.filter(Boolean).length, total: parts.length });
    }

    return out;
  }

  /** The Commit view reports which files are checked. */
  setChecked(files: FileRef[]): void {
    this.checked = new Set(files.map(f => key(f.repo, f.path)));
    this.saveChecked();
    this.decorate();
  }

  /** The user (un)checked whole files in the Commit view: they are no longer partial. */
  clear(files: FileRef[]): void {
    let changed = false;
    for (const f of files) {
      changed = this.excluded.delete(key(f.repo, f.path)) || changed;
    }

    if (changed) {
      this.emitter.fire();
      this.decorate();
    }
  }

  /**
   * A commit took the included part of these files. What is left of them is what was left out, so they are
   * unchecked as a whole: the blocks are others now (HEAD moved), and nothing of them was meant to be committed.
   */
  committed(repo: Repository, paths: string[]): void {
    const uncheck: FileRef[] = [];
    for (const path of paths) {
      const k = key(repo.root, path);
      if (!this.excluded.delete(k)) {
        continue;
      }

      this.hunks.delete(k);
      this.checked?.delete(k);
      uncheck.push({ repo: repo.root, path });
    }

    if (!uncheck.length) {
      return;
    }

    this.saveChecked();
    this.setFilesChecked(uncheck, false);
    this.emitter.fire();
    this.decorate();
  }

  /** Brings the blocks up to date with the files as they are now (a commit that follows a save does not wait for the debounce). */
  sync(): Promise<void> { return this.refresh(); }

  private queue: Promise<void> = Promise.resolve();
  /** One after the other: an editor that is typed in asks often, and an older answer must not replace a newer one. */
  private refresh(): Promise<void> {
    const run = this.queue.then(() => this.read());
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Re-reads the hunks of partially included and visible files and drops stale state. */
  private async read(): Promise<void> {
    const wanted = new Map<string, { repo: Repository; path: string }>();

    // what was restored after a reload is not judged before its repository and the status of it are there
    const unknown = new Set<string>();
    for (const k of this.excluded.keys()) {
      const [root, path] = k.split('\n');
      const repo = this.repos.byRoot(root);
      if (!repo?.statusLoaded) {
        unknown.add(k);
        continue;
      }

      if (repo.changes.some(c => c.path === path && c.status === 'modified')) {
        wanted.set(k, { repo, path });
      }
    }

    for (const e of vscode.window.visibleTextEditors) {
      const t = inHeadDiff(e) ? this.target(e.document.uri) : undefined;
      if (t) {
        wanted.set(t.k, t);
      }
    }

    let changed = false;

    for (const k of [...this.hunks.keys()]) {
      if (!wanted.has(k)) {
        this.hunks.delete(k);
      }
    }

    for (const k of [...this.excluded.keys()]) {
      if (!wanted.has(k) && !unknown.has(k)) {
        this.excluded.delete(k);
        changed = true;
      }
    }

    const uncheck: FileRef[] = [];
    await Promise.all([...wanted].map(async ([k, t]) => {
      const before = this.hunks.get(k) ?? [];
      const hunks = await t.repo.hunks(t.path, unsaved(t.repo, t.path));
      this.hunks.set(k, hunks);

      const ex = this.excluded.get(k);
      if (!ex) {
        return;
      }

      // "1 of 2 changes" is about the blocks there are now
      if (before.length && before.map(h => h.key).join('\n') !== hunks.map(h => h.key).join('\n')) {
        changed = true;
      }

      if (carryOver(ex, before, hunks)) {
        changed = true;
      }

      if (ex.size === 0) {
        this.excluded.delete(k);
        changed = true;
      } else if (hunks.every(h => ex.has(h.key))) {
        // nothing of the file is included any more: it is simply unchecked
        this.excluded.delete(k);
        uncheck.push({ repo: t.repo.root, path: t.path });
        changed = true;
      }
    }));

    if (uncheck.length) {
      for (const f of uncheck) {
        this.checked?.delete(key(f.repo, f.path));
      }
      this.saveChecked();
      this.setFilesChecked(uncheck, false);
    }

    if (changed) {
      this.emitter.fire();
    }

    this.decorate();
  }

  private decorate(): void {
    let any = false;
    this.includable = [];
    this.excludable = [];

    for (const e of vscode.window.visibleTextEditors) {
      const t = this.offered(e) ? this.target(e.document.uri) : undefined;
      const hunks = t ? this.hunks.get(t.k) ?? [] : [];

      const on: vscode.Range[] = [];
      const off: vscode.Range[] = [];
      for (const h of hunks) {
        const lines = this.lines(t!.k, h);
        // a split block shows a checkbox on each of its lines
        const shown = lines.every(x => x === lines[0]) ? lines.slice(0, 1) : lines;
        shown.forEach((included, i) => {
          const line = Math.min(span(h)[0] + i, e.document.lineCount - 1);
          (included ? on : off).push(new vscode.Range(line, 0, line, 0));
        });
      }

      e.setDecorations(this.included, on);
      e.setDecorations(this.excludedDeco, off);

      if (!hunks.length || e !== vscode.window.activeTextEditor) {
        continue;
      }

      any = true;
      for (const h of hunks) {
        const lines = this.lines(t!.k, h);
        const [from, to] = span(h);
        for (let l = from; l <= to; l++) {
          // what the line commands act on: the line itself in a block that can be split, else the whole block
          const mine = h.splittable ? [lines[l - from]] : lines;
          if (mine.some(x => !x)) {
            this.includable.push(l + 1);
          }

          if (mine.some(Boolean)) {
            this.excludable.push(l + 1);
          }
        }
      }
    }

    const set = (key: string, value: unknown) => void vscode.commands.executeCommand('setContext', key, value);
    set('idemGit.editorHasChanges', any);
    // the menu of the line numbers knows the line it was opened on: its entry is enabled on the lines of a change
    set('idemGit.changeLines', [...new Set([...this.includable, ...this.excludable])].sort((x, y) => x - y));

    this.caretContext();
  }

  /** Tells the menus whether the lines at the caret / in the selection can be included or excluded. */
  private caretContext(): void {
    const e = vscode.window.activeTextEditor;
    const [from, to] = e ? selectedLines(e) : [0, -1];
    const hit = (lines: number[]) => lines.some(l => l - 1 >= from && l - 1 <= to);
    void vscode.commands.executeCommand('setContext', 'idemGit.canIncludeLines', hit(this.includable));
    void vscode.commands.executeCommand('setContext', 'idemGit.canExcludeLines', hit(this.excludable));
  }

  private hunksAt(k: string, from: number, to: number): Hunk[] {
    return (this.hunks.get(k) ?? []).filter(h => {
      const [a, b] = span(h);
      return a <= to && b >= from;
    });
  }

  private hover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    if (!vscode.window.visibleTextEditors.some(e => e.document === doc && this.offered(e))) {
      return undefined;
    }

    const t = this.target(doc.uri);
    if (!t) {
      return undefined;
    }

    const h = this.hunksAt(t.k, pos.line, pos.line)[0];
    if (!h) {
      return undefined;
    }

    const lines = this.lines(t.k, h);
    const on = lines.every(Boolean);
    const state = on ? 'Included in commit' : lines.some(Boolean) ? 'Partially included in commit' : 'Not included in commit';

    const link = (command: string, args: unknown[], label: string, title: string) =>
      `[${label}](command:${command}?${encodeURIComponent(JSON.stringify(args))} "${title}")`;

    // where the hover is shown: a click on one of its links shows it again there, with the new state
    const at = [pos.line, pos.character];
    let text = `$(${on ? 'pass-filled' : 'circle-large-outline'}) ${state} — ` +
      link(
        'idemGit.toggleHunk',
        [doc.uri.toString(), h.key, null, at],
        on ? 'Exclude' : 'Include',
        on ? 'Exclude these changes from the commit' : 'Include these changes into the commit',
      );

    const n = pos.line - (h.newStart - 1);
    if (h.splittable && n >= 0 && n < h.newLines) {
      text += ' · ' + link(
        lines[n] ? 'idemGit.excludeLines' : 'idemGit.includeLines',
        [doc.uri.toString(), h.key, n, at],
        lines[n] ? 'Exclude Line' : 'Include Line',
        lines[n] ? 'Split hunk and exclude the current line from the commit' : 'Split hunk and include the current line into the commit',
      );
    }

    const md = new vscode.MarkdownString(text, true);
    md.isTrusted = { enabledCommands: ['idemGit.toggleHunk', 'idemGit.includeLines', 'idemGit.excludeLines'] };
    return new vscode.Hover(md);
  }

  /**
   * Includes or excludes the changes at the caret / selection (or the given hunk or line).
   * Accepts: nothing (active editor), (uriString, hunkKey, line of the hunk or null, [line, character] of the
   * hover) from the hover, or {uri, lineNumber}
   * from the gutter menu. 'toggle' switches whole blocks; 'include' and 'exclude' set only the lines at the
   * caret / in the selection, which splits their block (a block that cannot be split is set as a whole).
   */
  async toggle(how: 'toggle' | 'include' | 'exclude', a?: unknown, b?: unknown, c?: unknown, d?: unknown): Promise<void> {
    const byLine = how !== 'toggle';
    let uri: vscode.Uri | undefined;
    let hunkKey: string | undefined;
    let lines: [number, number] | undefined;

    if (typeof a === 'string') {
      uri = vscode.Uri.parse(a);
      hunkKey = typeof b === 'string' ? b : undefined;
    } else if (a && typeof a === 'object' && 'lineNumber' in a) {
      const g = a as { uri: vscode.Uri; lineNumber: number };
      uri = g.uri;
      lines = [g.lineNumber - 1, g.lineNumber - 1];
    } else {
      const e = vscode.window.activeTextEditor;
      uri = e?.document.uri;
      if (e) {
        lines = selectedLines(e);
      }
    }

    const shown = !!uri && vscode.window.visibleTextEditors.some(e => e.document.uri.toString() === uri!.toString() && this.offered(e));
    const t = shown ? this.target(uri) : undefined;
    if (!t) {
      void vscode.window.showInformationMessage('Changes can be included or excluded in the diff of a modified file against HEAD (Git → Show Diff)');
      return;
    }

    const all = await t.repo.hunks(t.path, unsaved(t.repo, t.path));
    this.hunks.set(t.k, all);
    const hunks = hunkKey ? all.filter(h => h.key === hunkKey) : lines ? this.hunksAt(t.k, lines[0], lines[1]) : [];

    // per hunk the new lines to toggle
    const picked = hunks.map(h => {
      const n = Math.max(1, h.newLines);
      let from = 0, to = n - 1;

      if (byLine && h.splittable) {
        if (hunkKey && typeof c === 'number') {
          from = to = c;
        } else if (lines) {
          from = Math.max(0, lines[0] - (h.newStart - 1));
          to = Math.min(n - 1, lines[1] - (h.newStart - 1));
        }
      }

      return { h, from, to };
    }).filter(p => p.from <= p.to && p.to < Math.max(1, p.h.newLines));
    if (!picked.length) {
      void vscode.window.showInformationMessage('No changes at the caret');
      return;
    }

    this.apply(t, all, picked, how);

    if (hunkKey && Array.isArray(d)) {
      await this.showHoverAgain(uri!, d[0], d[1]);
    }
  }

  /**
   * The hover whose link was clicked stays open and VS Code does not ask for its text again: it would go on
   * telling the state before the click. It is shown again at the same place, which is where the caret goes.
   */
  private async showHoverAgain(uri: vscode.Uri, line: unknown, character: unknown): Promise<void> {
    const e = vscode.window.activeTextEditor;
    if (!e || e.document.uri.toString() !== uri.toString() || typeof line !== 'number' || typeof character !== 'number') {
      return;
    }

    const pos = new vscode.Position(line, character);
    e.selection = new vscode.Selection(pos, pos);

    try {
      await vscode.commands.executeCommand('editor.action.hideHover');
      await vscode.commands.executeCommand('editor.action.showHover', { focus: 'noAutoFocus' });
    } catch { /* the hover just closes */ }
  }

  /** Sets the picked lines of blocks; returns whether they are included now. */
  private apply(
    t: { repo: Repository; path: string; k: string },
    all: Hunk[],
    picked: { h: Hunk; from: number; to: number }[],
    how: 'toggle' | 'include' | 'exclude',
  ): boolean {
    const byLine = how !== 'toggle';
    const ref: FileRef = { repo: t.repo.root, path: t.path };

    // an unchecked file has nothing included: start from "everything excluded"
    const ex = this.isChecked(t.k) ? this.excluded.get(t.k) ?? new Set<string>() : new Set(all.map(h => h.key));
    const include = byLine ? how === 'include' : !picked.every(p => linesOf(ex, p.h).slice(p.from, p.to + 1).every(Boolean));

    for (const p of picked) {
      const state = linesOf(ex, p.h);
      for (let i = p.from; i <= p.to; i++) {
        state[i] = include;
      }
      store(ex, p.h, state);
    }

    if (all.every(h => ex.has(h.key))) {
      this.excluded.delete(t.k);
      this.checked?.delete(t.k);
      this.setFilesChecked([ref], false);
    } else {
      if (ex.size) {
        this.excluded.set(t.k, ex);
      } else {
        this.excluded.delete(t.k);
      }

      if (!this.isChecked(t.k)) {
        this.checked?.add(t.k);
        this.setFilesChecked([ref], true);
      }
    }

    this.saveChecked();
    this.emitter.fire();
    this.decorate();

    return include;
  }
}
