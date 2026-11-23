// The three-pane merge editor: Yours | Result | Theirs as three regular text editors side by side.
// The result pane is the working tree file itself, so everything that works in an editor (Vim, language
// features, other extensions) works while merging. The changes of both sides are highlighted with
// decorations and are accepted or ignored through CodeLens actions, commands and the editor title bar.
import * as vscode from 'vscode';
import * as path from 'node:path';
import { Chunk, ChunkKind, MergeModel, ModelSnapshot, Pane, Side, splitLines, toTextReplace } from './model';

const SCHEMES: Record<Side, string> = { left: 'idea-git-merge-left', right: 'idea-git-merge-right' };
const SIDES: Side[] = ['left', 'right'];
const PANES: Pane[] = ['left', 'result', 'right'];
const NAME: Record<Side, string> = { left: 'Yours', right: 'Theirs' };

export interface MergeRequest {
  /** The conflicting file in the working tree. */
  result: vscode.Uri;
  base: string;
  left: string;
  right: string;
  /** Pane titles, e.g. "Yours (main)". */
  leftTitle: string;
  rightTitle: string;
  /** Open the three panes in a window of their own. */
  newWindow: boolean;
  /** The merged file has been saved: mark it as resolved. */
  onApply(): Promise<void>;
}

/** Keep this many states of a merge for undo and redo. */
const MAX_HISTORY = 200;

interface Session {
  readonly key: string;
  readonly req: MergeRequest;
  readonly model: MergeModel;
  readonly doc: vscode.TextDocument;
  readonly uris: Record<Pane, vscode.Uri>;
  /** The file as it was on disk (with conflict markers), restored when the merge is cancelled. */
  readonly original: Uint8Array;
  /** The file had a tab before the merge started: it stays open afterwards. */
  readonly wasOpen: boolean;
  /** Editor layout to restore (when merging in the main window). */
  layout?: unknown;
  /** Set while the extension itself edits the result. */
  applying: boolean;
  /** Set while the session closes its own tabs. */
  closing: boolean;
  announced: boolean;
  /**
   * The state of the merge for texts the result had: after undo or redo the result is one of these
   * texts again, and the chunks are pending or resolved as they were then.
   */
  readonly history: { text: string; model: ModelSnapshot }[];
  scrollMaster?: Pane;
  scrollAt: number;
}

const COLORS: Record<ChunkKind, [number, number, number]> = {
  modified: [66, 133, 214],
  inserted: [84, 168, 96],
  deleted: [142, 142, 142],
  conflict: [224, 86, 72],
};

const BACKUP_KEY = 'ideaGit.merge.interrupted';
/** Larger files are not kept for `recover`. */
const MAX_BACKUP = 2 * 1024 * 1024;
const plural = (n: number) => `${n} ${n === 1 ? 'change' : 'changes'}`;

interface KindDecorations { block: vscode.TextEditorDecorationType; above: vscode.TextEditorDecorationType; below: vscode.TextEditorDecorationType; }

function decorations(kind: ChunkKind): KindDecorations {
  const [r, g, b] = COLORS[kind];
  const fill = (a: number) => `rgba(${r},${g},${b},${a})`;
  const marker = (width: string) => vscode.window.createTextEditorDecorationType({
    isWholeLine: true, borderStyle: 'solid', borderWidth: width, borderColor: fill(0.9),
    overviewRulerColor: fill(0.8), overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  return {
    block: vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      dark: { backgroundColor: fill(0.24) },
      light: { backgroundColor: fill(0.2) },
      overviewRulerColor: fill(0.8), overviewRulerLane: vscode.OverviewRulerLane.Full,
    }),
    // where a side has no lines for a chunk: a line between the neighbouring lines
    above: marker('2px 0 0 0'),
    below: marker('0 0 2px 0'),
  };
}

export class MergeEditor implements vscode.Disposable {
  private readonly sessions = new Map<string, Session>();
  /** Session by the URI of any of its panes. */
  private readonly byUri = new Map<string, { session: Session; pane: Pane }>();
  private readonly deco: Record<ChunkKind, KindDecorations> = {
    modified: decorations('modified'), inserted: decorations('inserted'),
    deleted: decorations('deleted'), conflict: decorations('conflict'),
  };
  private readonly lenses = new vscode.EventEmitter<void>();
  private readonly statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  private readonly disposables: vscode.Disposable[] = [];

  /**
   * `memento`: where the files as they were before their merge are kept while it is open. The result on disk
   * is not the file with its conflict markers any more once it is saved (auto save does that unasked): a merge
   * that a reload of the window interrupts is undone from here (`recover`).
   */
  constructor(private readonly memento?: vscode.Memento) {
    const content: vscode.TextDocumentContentProvider = {
      provideTextDocumentContent: uri => {
        const t = this.byUri.get(uri.toString());
        return !t || t.pane === 'result' ? '' : t.session.req[t.pane];
      },
    };
    const lensProvider: vscode.CodeLensProvider = {
      onDidChangeCodeLenses: this.lenses.event,
      provideCodeLenses: doc => this.codeLenses(doc),
    };
    const cmd = (id: string, fn: (...args: any[]) => unknown) => vscode.commands.registerCommand(`ideaGit.mergeEditor.${id}`, async (...args: unknown[]) => {
      try { await fn(...args); } catch (e) { void vscode.window.showErrorMessage(`Merge failed: ${e instanceof Error ? e.message : e}`); }
    });
    /** Runs a command on the session of the given pane (title bar button) or of the active editor. */
    const onSession = (fn: (s: Session) => unknown) => (arg?: unknown) => {
      const s = (arg instanceof vscode.Uri ? this.byUri.get(arg.toString()) : undefined)?.session ?? this.active()?.session;
      return s ? fn(s) : undefined;
    };
    this.disposables.push(
      ...this.decorationTypes(),
      this.lenses, this.statusItem,
      ...SIDES.map(s => vscode.workspace.registerTextDocumentContentProvider(SCHEMES[s], content)),
      vscode.languages.registerCodeLensProvider([{ scheme: 'file' }, ...SIDES.map(s => ({ scheme: SCHEMES[s] }))], lensProvider),
      vscode.workspace.onDidChangeTextDocument(e => this.documentChanged(e)),
      vscode.window.onDidChangeTextEditorVisibleRanges(e => this.scrolled(e)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateStatus()),
      vscode.window.tabGroups.onDidChangeTabs(e => this.tabsChanged(e)),
      cmd('chunk', (key: string, index: number, action: 'accept' | 'ignore', sides: Side[]) => {
        const s = this.sessions.get(key);
        const c = s?.model.chunks[index];
        if (s && c) return action === 'accept' ? this.accept(s, sides.map(side => ({ chunk: c, side }))) : this.ignore(s, c, sides);
      }),
      cmd('acceptLeft', () => this.atCaret('accept', 'left')),
      cmd('acceptRight', () => this.atCaret('accept', 'right')),
      cmd('ignore', () => this.atCaret('ignore')),
      cmd('next', onSession(s => this.navigate(s, 1))),
      cmd('previous', onSession(s => this.navigate(s, -1))),
      cmd('applyNonConflicting', onSession(s => this.accept(s, s.model.nonConflicting()))),
      cmd('applyNonConflictingLeft', onSession(s => this.accept(s, s.model.nonConflicting('left')))),
      cmd('applyNonConflictingRight', onSession(s => this.accept(s, s.model.nonConflicting('right')))),
      cmd('apply', onSession(s => this.apply(s))),
      cmd('cancel', onSession(s => this.cancel(s))),
    );
  }

  dispose(): void { this.disposables.forEach(d => d.dispose()); }

  // ------------------------------------------------------------------ opening

  async open(req: MergeRequest): Promise<void> {
    const key = req.result.toString();
    const existing = this.sessions.get(key);
    if (existing) {
      const column = vscode.window.visibleTextEditors.find(e => e.document === existing.doc)?.viewColumn;
      await vscode.window.showTextDocument(existing.doc, { viewColumn: column, preview: false });
      return;
    }
    const original = await vscode.workspace.fs.readFile(req.result);
    const doc = await vscode.workspace.openTextDocument(req.result);
    const name = path.posix.basename(req.result.path);
    // the title is part of the name shown on the tab; a slash (branch names) would cut it
    const sideUri = (side: Side, title: string) => vscode.Uri.from({
      scheme: SCHEMES[side], path: `/${title.replace(/[\\/]/g, '∕')} · ${name}`, query: key,
    });
    const session: Session = {
      key, req, doc, original,
      model: new MergeModel(splitLines(req.base), splitLines(req.left), splitLines(req.right)),
      uris: { left: sideUri('left', req.leftTitle), result: req.result, right: sideUri('right', req.rightTitle) },
      wasOpen: vscode.window.tabGroups.all.some(g => g.tabs.some(t => this.tabUri(t) === key)),
      applying: false, closing: false, announced: false,
      history: [], scrollAt: 0,
    };
    this.sessions.set(key, session);
    for (const p of PANES) this.byUri.set(session.uris[p].toString(), { session, pane: p });
    this.backup(key, original);

    try {
      for (const side of SIDES) {
        const sideDoc = await vscode.workspace.openTextDocument(session.uris[side]);
        // the name of the pane is not the file name any more: take the language from the file
        if (sideDoc.languageId !== doc.languageId) await vscode.languages.setTextDocumentLanguage(sideDoc, doc.languageId);
      }
      // three editor groups side by side, in a window of their own or instead of the current layout
      const show = (pane: Pane, viewColumn: number, preserveFocus = false) =>
        this.show(session, pane, { viewColumn, preview: false, preserveFocus });
      if (!req.newWindow || !await this.openInNewWindow(session)) {
        session.layout = await vscode.commands.executeCommand('vscode.getEditorLayout');
        await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 0, groups: [{}, {}, {}] });
        await show('left', 1, true);
        await show('right', 3, true);
        await show('result', 2);
      }

      // like IDEA the result starts as the common ancestor; the changes of both sides are applied to it
      session.applying = true;
      const edit = new vscode.WorkspaceEdit();
      const all = new vscode.Range(0, 0, doc.lineCount - 1, doc.lineAt(doc.lineCount - 1).text.length);
      edit.replace(doc.uri, all, session.model.base.join(doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'));
      await vscode.workspace.applyEdit(edit);
    } catch (e) {
      this.end(session);
      throw e;
    } finally {
      session.applying = false;
    }
    this.remember(session);
    this.changed(session);
    const first = session.model.unresolved[0];
    if (first) this.reveal(session, first);
  }

  /**
   * Opens the three panes in an editor window of their own. Extensions cannot address a window: a new
   * editor group opens beside the active one, which is in the new window only if that window got the
   * focus. When a pane ends up in the wrong window, everything opened is closed again and false is returned.
   */
  private async openInNewWindow(s: Session): Promise<boolean> {
    const groups = vscode.window.tabGroups;
    const before = new Set(groups.all);
    const added = () => groups.all.filter(g => !before.has(g));
    const waitFor = async (test: () => boolean) => {
      for (let i = 0; i < 40 && !test(); i++) await new Promise(r => setTimeout(r, 50));
      return test();
    };
    const show = (pane: Pane, viewColumn: number) => this.show(s, pane, { viewColumn, preview: false });
    await vscode.commands.executeCommand('workbench.action.newEmptyEditorWindow');
    // the extension host learns about the new group a moment later
    if (!await waitFor(() => added().length === 1)) return false;
    // the groups of other windows come after those of the main window
    const column = added()[0].viewColumn;
    await show('left', column);
    const result = await show('result', vscode.ViewColumn.Beside);
    const right = result.viewColumn === column + 1 ? await show('right', vscode.ViewColumn.Beside) : undefined;
    if (right?.viewColumn === column + 2) {
      await vscode.commands.executeCommand('workbench.action.evenEditorWidths');
      await show('result', column + 1);
      return true;
    }
    s.closing = true;
    try {
      const mine = new Set(PANES.map(p => s.uris[p].toString()).filter(u => u !== s.key || !s.wasOpen));
      await groups.close(groups.all.flatMap(g => g.tabs).filter(t => mine.has(this.tabUri(t) ?? '')));
      await waitFor(() => added().length === 0);
    } finally {
      s.closing = false;
    }
    return false;
  }

  private show(s: Session, pane: Pane, options: vscode.TextDocumentShowOptions): Thenable<vscode.TextEditor> {
    return pane === 'result' ? vscode.window.showTextDocument(s.doc, options) : vscode.window.showTextDocument(s.uris[pane], options);
  }

  private tabUri(tab: vscode.Tab): string | undefined {
    return tab.input instanceof vscode.TabInputText ? tab.input.uri.toString() : undefined;
  }

  private active(): { session: Session; pane: Pane; editor: vscode.TextEditor } | undefined {
    const editor = vscode.window.activeTextEditor;
    const t = editor && this.byUri.get(editor.document.uri.toString());
    return t && editor ? { ...t, editor } : undefined;
  }

  private editors(s: Session): { editor: vscode.TextEditor; pane: Pane }[] {
    const out: { editor: vscode.TextEditor; pane: Pane }[] = [];
    for (const editor of vscode.window.visibleTextEditors) {
      const t = this.byUri.get(editor.document.uri.toString());
      if (t?.session === s) out.push({ editor, pane: t.pane });
    }
    return out;
  }

  // ------------------------------------------------------------------ display

  /** The model changed: refresh everything that shows it. */
  private changed(s: Session): void {
    this.decorate();
    this.lenses.fire();
    this.updateStatus();
    void vscode.commands.executeCommand('setContext', 'ideaGit.mergeEditor.results', [...this.sessions.values()].map(x => x.doc.uri.fsPath));
    if (!s.model.unresolved.length && !s.announced && this.sessions.has(s.key)) {
      s.announced = true;
      void vscode.window.showInformationMessage('All changes have been processed. Save the result and mark the file as resolved?', 'Apply')
        .then(c => { if (c && this.sessions.has(s.key)) return this.apply(s); });
    } else if (s.model.unresolved.length) {
      s.announced = false;
    }
  }

  /** Whether a pane still shows the chunk. */
  private shown(s: Session, c: Chunk, pane: Pane): boolean {
    return pane === 'result' ? !s.model.resolved(c) : c.pending[pane];
  }

  private decorate(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const t = this.byUri.get(editor.document.uri.toString());
      if (!t) continue;
      const ranges = new Map<vscode.TextEditorDecorationType, vscode.Range[]>(this.decorationTypes().map(type => [type, []]));
      const last = editor.document.lineCount - 1;
      for (const c of t.session.model.chunks) {
        const kind = this.shown(t.session, c, t.pane) ? t.session.model.kind(c, t.pane) : undefined;
        if (!kind) continue;
        const r = c[t.pane];
        const d = this.deco[kind];
        if (r.end > r.start) ranges.get(d.block)!.push(new vscode.Range(Math.min(r.start, last), 0, Math.min(r.end - 1, last), 0));
        else if (r.start <= last) ranges.get(d.above)!.push(new vscode.Range(r.start, 0, r.start, 0));
        else ranges.get(d.below)!.push(new vscode.Range(last, 0, last, 0));
      }
      for (const [type, list] of ranges) editor.setDecorations(type, list);
    }
  }

  private decorationTypes(): vscode.TextEditorDecorationType[] {
    return Object.values(this.deco).flatMap(d => [d.block, d.above, d.below]);
  }

  private updateStatus(): void {
    const a = this.active();
    void vscode.commands.executeCommand('setContext', 'ideaGit.inMergeEditor', !!a);
    if (!a) { this.statusItem.hide(); return; }
    const { changes, conflicts } = a.session.model.counts();
    const part = (n: number, word: string) => `${n === 0 ? 'No' : n} ${word}${n === 1 ? '' : 's'}`;
    const done = changes + conflicts === 0;
    this.statusItem.text = done ? '$(check) Merge: all changes processed' : `$(git-merge) Merge: ${part(changes, 'change')}, ${part(conflicts, 'conflict')}`;
    this.statusItem.tooltip = done ? 'Save the result and mark the file as resolved' : 'Go to the next change';
    this.statusItem.command = done ? 'ideaGit.mergeEditor.apply' : 'ideaGit.mergeEditor.next';
    this.statusItem.show();
  }

  private codeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    const t = this.byUri.get(doc.uri.toString());
    if (!t) return [];
    const { session: s, pane } = t;
    const out: vscode.CodeLens[] = [];
    const last = doc.lineCount - 1;
    for (const c of s.model.chunks) {
      if (!this.shown(s, c, pane)) continue;
      const line = Math.min(c[pane].start, last);
      const range = new vscode.Range(line, 0, line, 0);
      const lens = (title: string, tooltip: string, action: 'accept' | 'ignore', sides: Side[]) =>
        out.push(new vscode.CodeLens(range, { title, tooltip, command: 'ideaGit.mergeEditor.chunk', arguments: [s.key, c.index, action, sides] }));
      // a second accepted side of a conflict goes below the first one
      const verb = c.applied ? 'Append' : 'Accept';
      if (pane === 'result') {
        const pending = SIDES.filter(side => c.pending[side]);
        // the same change on both sides is accepted once
        for (const side of c.conflict ? pending : pending.slice(0, 1)) {
          lens(`${verb} ${c.conflict || pending.length === 1 ? NAME[side] : 'Both'}`, `${verb} the lines of the ${side} pane`, 'accept', [side]);
        }
        lens('Ignore', c.conflict ? 'Keep the result as it is' : 'Do not take this change', 'ignore', pending);
      } else {
        lens(pane === 'left' ? `${verb} »` : `« ${verb}`, `${verb} this change in the result`, 'accept', [pane]);
        lens('Ignore', 'Do not take this change', 'ignore', [pane]);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ actions

  private remember(s: Session): void {
    s.history.push({ text: s.doc.getText(), model: s.model.snapshot() });
    if (s.history.length > MAX_HISTORY) s.history.splice(1, 1); // the first entry is the start of the merge
  }

  /** Puts the lines of the given sides into the result as one (undoable) edit. */
  private async accept(s: Session, actions: { chunk: Chunk; side: Side }[]): Promise<void> {
    actions = actions.filter(a => a.chunk.pending[a.side]);
    if (!actions.length) return;
    const doc = s.doc;
    const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const backup = s.model.snapshot();
    // the text the result has now (after typing) is one undo comes back to
    if (s.history[s.history.length - 1]?.text !== doc.getText()) this.remember(s);
    const edit = new vscode.WorkspaceEdit();
    // later chunks first: every edit is then in the coordinates of the document as it is now
    for (const { chunk, side } of [...actions].sort((a, b) => b.chunk.index - a.chunk.index)) {
      const e = s.model.accept(chunk, side);
      if (!e) continue;
      const r = toTextReplace(e, doc.lineCount, l => doc.lineAt(l).text.length, eol);
      edit.replace(doc.uri, new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character), r.text);
    }
    s.applying = true;
    let ok = false;
    try { ok = await vscode.workspace.applyEdit(edit); } finally { s.applying = false; }
    if (!ok) {
      s.model.restore(backup);
      throw new Error('the result could not be edited');
    }
    this.remember(s);
    this.changed(s);
  }

  private ignore(s: Session, c: Chunk, sides: Side[]): void {
    let any = false;
    for (const side of sides) any = s.model.ignore(c, side) || any;
    if (!any) return;
    this.remember(s);
    this.changed(s);
  }

  private chunkAt(s: Session, pane: Pane, line: number): Chunk | undefined {
    return s.model.chunks.find(c => this.shown(s, c, pane) && line >= c[pane].start && line < Math.max(c[pane].end, c[pane].start + 1));
  }

  /** Accept / ignore for the change at the caret of the active pane. */
  private async atCaret(action: 'accept' | 'ignore', side?: Side): Promise<void> {
    const a = this.active();
    if (!a) return;
    const c = this.chunkAt(a.session, a.pane, a.editor.selection.active.line);
    if (!c) { vscode.window.setStatusBarMessage('No unresolved change at the caret', 4000); return; }
    if (action === 'accept') await this.accept(a.session, [{ chunk: c, side: side! }]);
    else this.ignore(a.session, c, a.pane === 'result' ? SIDES : [a.pane]);
  }

  private reveal(s: Session, c: Chunk, pane?: Pane): void {
    const eds = this.editors(s);
    const target = eds.find(e => e.pane === pane) ?? eds.find(e => e.pane === 'result') ?? eds[0];
    if (!target) return;
    const line = Math.min(c[target.pane].start, target.editor.document.lineCount - 1);
    const pos = new vscode.Position(line, 0);
    target.editor.selection = new vscode.Selection(pos, pos);
    // the other panes follow through the scroll synchronisation
    s.scrollMaster = target.pane;
    s.scrollAt = Date.now();
    target.editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    this.follow(s, target.pane, target.editor);
  }

  private navigate(s: Session, dir: 1 | -1): void {
    const a = this.active();
    const pane = a?.session === s ? a.pane : 'result';
    const line = a?.session === s ? a.editor.selection.active.line : -1;
    const list = s.model.chunks.filter(c => this.shown(s, c, pane));
    const next = dir > 0 ? list.find(c => c[pane].start > line) : [...list].reverse().find(c => Math.max(c[pane].end, c[pane].start + 1) <= line);
    if (next) this.reveal(s, next, pane);
    else vscode.window.setStatusBarMessage(list.length ? `No more changes ${dir > 0 ? 'below' : 'above'}` : 'All changes have been processed', 4000);
  }

  // ------------------------------------------------------------------ following the result document

  private documentChanged(e: vscode.TextDocumentChangeEvent): void {
    const s = this.sessions.get(e.document.uri.toString());
    if (!s || s.applying || !e.contentChanges.length) return;
    // bottom-up, so that a change does not move the ones still to come
    for (const c of [...e.contentChanges].sort((a, b) => b.range.start.compareTo(a.range.start))) {
      s.model.track(c.range.start, c.range.end, c.text.replace(/\r\n/g, '\n'));
    }
    if (e.reason === vscode.TextDocumentChangeReason.Undo || e.reason === vscode.TextDocumentChangeReason.Redo) {
      // back at a text the merge has been at: accepted changes are pending (or resolved) again
      const text = e.document.getText();
      for (let i = s.history.length - 1; i >= 0; i--) {
        if (s.history[i].text === text) { s.model.restore(s.history[i].model); break; }
      }
    }
    this.changed(s);
  }

  private scrolled(e: vscode.TextEditorVisibleRangesChangeEvent): void {
    const t = this.byUri.get(e.textEditor.document.uri.toString());
    if (!t) return;
    const s = t.session;
    const now = Date.now();
    // the panes scrolled by the extension report back: only the pane the user scrolls leads
    if (s.scrollMaster && s.scrollMaster !== t.pane && now - s.scrollAt < 250) return;
    s.scrollMaster = t.pane;
    s.scrollAt = now;
    this.follow(s, t.pane, e.textEditor);
  }

  /** Scrolls the other panes to the lines shown in `editor`. */
  private follow(s: Session, pane: Pane, editor: vscode.TextEditor): void {
    const top = editor.visibleRanges[0]?.start.line;
    if (top === undefined) return;
    for (const other of this.editors(s)) {
      if (other.editor === editor || other.pane === pane) continue;
      const line = Math.max(0, Math.min(s.model.mapLine(pane, other.pane, top), other.editor.document.lineCount - 1));
      if (other.editor.visibleRanges[0]?.start.line === line) continue;
      other.editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
    }
  }

  // ------------------------------------------------------------------ finishing

  private async apply(s: Session): Promise<void> {
    const { changes, conflicts } = s.model.counts();
    if (changes + conflicts > 0) {
      const what = [changes && `${changes} unprocessed change${changes === 1 ? '' : 's'}`, conflicts && `${conflicts} unresolved conflict${conflicts === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
      const c = await vscode.window.showWarningMessage(`There ${changes + conflicts === 1 ? 'is' : 'are'} ${what} left.`,
        { modal: true, detail: 'Apply the result as it is and mark the file as resolved?' }, 'Apply');
      if (c !== 'Apply') return;
    }
    if (!await s.doc.save() && s.doc.isDirty) throw new Error('the result could not be saved');
    await this.close(s);
    await s.req.onApply();
  }

  private async cancel(s: Session): Promise<void> {
    if (s.doc.isDirty || s.model.chunks.some(c => s.model.resolved(c))) {
      const c = await vscode.window.showWarningMessage('Cancel the merge of this file?',
        { modal: true, detail: 'What you resolved so far is discarded; the file stays in conflict.' }, 'Cancel Merge');
      if (c !== 'Cancel Merge') return;
    }
    // back to the file with the conflict markers
    s.applying = true;
    try {
      await vscode.workspace.fs.writeFile(s.req.result, s.original);
      await vscode.window.showTextDocument(s.doc, { viewColumn: vscode.window.visibleTextEditors.find(e => e.document === s.doc)?.viewColumn, preview: false });
      await vscode.commands.executeCommand('workbench.action.files.revert');
    } finally {
      s.applying = false;
    }
    await this.close(s);
  }

  /** The files being merged. */
  results(): vscode.Uri[] {
    return [...this.sessions.values()].map(s => s.req.result);
  }

  /**
   * The file is not in conflict any more (the operation was aborted, the conflict resolved elsewhere):
   * the merge of it is over. What was done in the result is dropped, the file stays as it is on disk.
   */
  async abandon(result: vscode.Uri): Promise<void> {
    const s = this.sessions.get(result.toString());
    if (!s || s.closing) return;
    s.closing = true;
    s.applying = true;
    try {
      if (s.doc.isDirty) {
        await vscode.window.showTextDocument(s.doc, { viewColumn: vscode.window.visibleTextEditors.find(e => e.document === s.doc)?.viewColumn, preview: false });
        const exists = await vscode.workspace.fs.stat(result).then(() => true, () => false);
        // a file that is gone cannot be read again: its editor is closed without saving
        await vscode.commands.executeCommand(exists ? 'workbench.action.files.revert' : 'workbench.action.revertAndCloseActiveEditor');
      }
    } catch { /* the panes are closed all the same */ } finally {
      s.applying = false;
    }
    await this.close(s);
    vscode.window.setStatusBarMessage(`The merge of ${path.posix.basename(result.path)} was closed: the file is no longer in conflict`, 6000);
  }

  /** Closes the panes and forgets the session. */
  private async close(s: Session): Promise<void> {
    s.closing = true;
    const mine = new Set([s.uris.left.toString(), s.uris.right.toString(), ...(s.wasOpen ? [] : [s.key])]);
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => mine.has(this.tabUri(t) ?? ''));
    this.end(s);
    try { await vscode.window.tabGroups.close(tabs); } catch { /* already closed */ }
    if (s.layout) {
      try { await vscode.commands.executeCommand('vscode.setEditorLayout', s.layout); } catch { /* keep the layout */ }
    }
  }

  private backup(key: string, original: Uint8Array | undefined): void {
    if (!this.memento) return;
    const all = { ...this.memento.get<Record<string, string>>(BACKUP_KEY, {}) };
    if (original && original.length <= MAX_BACKUP) all[key] = Buffer.from(original).toString('base64');
    else delete all[key];
    void this.memento.update(BACKUP_KEY, all);
  }

  /**
   * Merges that were open when the window was closed or reloaded: their files may have been saved half
   * merged, without conflict markers. A file that is still in conflict is put back as it was before its merge.
   */
  async recover(inConflict: (uri: vscode.Uri) => boolean): Promise<void> {
    const all = this.memento?.get<Record<string, string>>(BACKUP_KEY, {}) ?? {};
    const restored: string[] = [];
    for (const [key, text] of Object.entries(all)) {
      if (this.sessions.has(key)) continue;
      this.backup(key, undefined);
      try {
        const uri = vscode.Uri.parse(key);
        const original = Buffer.from(text, 'base64');
        if (!inConflict(uri) || original.equals(Buffer.from(await vscode.workspace.fs.readFile(uri)))) continue;
        await vscode.workspace.fs.writeFile(uri, original);
        restored.push(path.posix.basename(uri.path));
      } catch { /* the file is gone */ }
    }
    if (restored.length) void vscode.window.showInformationMessage(`The merge of ${restored.join(', ')} was interrupted: ${restored.length === 1 ? 'the file is' : 'the files are'} in conflict as before, with ${restored.length === 1 ? 'its' : 'their'} conflict markers.`);
  }

  /**
   * The result pane was closed by hand, which is neither Apply nor Cancel. When the file was saved meanwhile
   * it is no longer the file with the conflict markers, yet still in conflict for git: it is asked what
   * is meant, and without an answer the file is put back as it was.
   */
  private async closedByUser(s: Session): Promise<void> {
    s.closing = true;
    let saved = false;
    try { saved = !Buffer.from(await vscode.workspace.fs.readFile(s.req.result)).equals(Buffer.from(s.original)); } catch { /* the file is gone */ }
    const name = path.posix.basename(s.req.result.path);
    let apply = false;
    if (saved) {
      const { changes, conflicts } = s.model.counts();
      const left = changes + conflicts ? ` ${plural(changes + conflicts)} of it ${changes + conflicts === 1 ? 'is' : 'are'} not resolved.` : '';
      apply = await vscode.window.showWarningMessage(`The merge of ${name} was closed`, {
        modal: true,
        detail: `The result was saved, but the file is still in conflict.${left}\nApply the result and mark the file as resolved, or cancel the merge and get the file back as it was, with its conflict markers?`,
      }, 'Apply', 'Cancel Merge') === 'Apply';
      if (!apply) {
        try { await vscode.workspace.fs.writeFile(s.req.result, s.original); } catch { /* the file is gone */ }
      }
    }
    await this.close(s);
    if (apply) await s.req.onApply();
    else if (saved) vscode.window.setStatusBarMessage(`The merge of ${name} was cancelled: the file is in conflict as before`, 6000);
  }

  private end(s: Session): void {
    this.backup(s.key, undefined);
    // the result may stay open: it is an ordinary editor again
    for (const { editor } of this.editors(s)) for (const type of this.decorationTypes()) editor.setDecorations(type, []);
    this.sessions.delete(s.key);
    for (const p of PANES) this.byUri.delete(s.uris[p].toString());
    this.changed(s);
  }

  private tabsChanged(e: vscode.TabChangeEvent): void {
    for (const tab of e.closed) {
      const s = this.sessions.get(this.tabUri(tab) ?? '');
      // the user closed the result pane: the merge of the file is over (the file stays in conflict)
      if (s && !s.closing && !vscode.window.tabGroups.all.some(g => g.tabs.some(t => this.tabUri(t) === s.key))) void this.closedByUser(s);
    }
  }
}
