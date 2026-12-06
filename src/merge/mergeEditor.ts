// The three-pane merge editor: Yours | Result | Theirs as three regular text editors side by side.
// The result pane is the working tree file itself, so everything that works in an editor (Vim, language
// features, other extensions) works while merging. The changes of both sides are highlighted with
// decorations and are accepted or ignored through CodeLens actions, the hover of a change, commands and
// the editor title bar.
import * as vscode from 'vscode';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { Chunk, ChunkKind, InnerRange, MergeModel, ModelSnapshot, Pane, Side, splitLines, toTextReplace } from './model';

const SCHEMES: Record<Side, string> = { left: 'idem-git-merge-left', right: 'idem-git-merge-right' };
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
  /** The panes are in a window of their own. */
  ownWindow?: boolean;
  /** Editor layout to restore (when merging in the main window). */
  layout?: unknown;
  /** Set while the extension itself edits the result. */
  applying: boolean;
  /** Set while the session closes its own tabs. */
  closing: boolean;
  announced: boolean;
  /**
   * The state of the merge for texts the result had (by their digest): after undo or redo the result is
   * one of these texts again, and the chunks are pending or resolved as they were then.
   */
  readonly history: { text: string; model: ModelSnapshot }[];
  /** Digest of the text the result had before the merge: undo does not go back to it. */
  floor?: string;
  scrollMaster?: Pane;
  scrollAt: number;
  /** The first line a pane is being scrolled to, until the pane reports that it is there. */
  readonly scrollingTo: Partial<Record<Pane, { top: number; at: number }>>;
  /** Where the caret was last, in the pane that had the focus. */
  caret?: { pane: Pane; line: number; column: number };
}

const COLORS: Record<ChunkKind, [number, number, number]> = {
  modified: [66, 133, 214],
  inserted: [84, 168, 96],
  deleted: [142, 142, 142],
  conflict: [224, 86, 72],
};

const BACKUP_KEY = 'idemGit.merge.interrupted';
/** How the editor area was before the merges that are open, for a window that is reloaded during a merge. */
const LAYOUT_KEY = 'idemGit.merge.layoutBefore';
/** Larger files are not kept for `recover`. */
const MAX_BACKUP = 2 * 1024 * 1024;
const plural = (n: number) => `${n} ${n === 1 ? 'change' : 'changes'}`;

const digest = (text: string) => createHash('sha1').update(text).digest('base64');

/** Which way a change of a side pane goes. A gutter icon cannot be clicked: the actions are in the hover of the lines. */
type Arrow = 'right' | 'left' | 'down';
const ARROWS: Arrow[] = ['right', 'left', 'down'];
const ARROW_PATHS: Record<Arrow, string> = {
  right: 'M3 4l4 4-4 4M9 4l4 4-4 4',
  left: 'M13 4L9 8l4 4M7 4L3 8l4 4',
  down: 'M4 3l4 4 4-4M4 9l4 4 4-4',
};

interface KindDecorations {
  block: vscode.TextEditorDecorationType; above: vscode.TextEditorDecorationType; below: vscode.TextEditorDecorationType;
  /** The changed words within the lines of a change. */
  inner: vscode.TextEditorDecorationType;
  /** A change that is done: only a dotted line above its first and below its last line. */
  doneTop: vscode.TextEditorDecorationType; doneBottom: vscode.TextEditorDecorationType;
  arrow: Record<Arrow, vscode.TextEditorDecorationType>;
}

function decorations(kind: ChunkKind): KindDecorations {
  const [r, g, b] = COLORS[kind];
  const fill = (a: number) => `rgba(${r},${g},${b},${a})`;

  const marker = (width: string) => vscode.window.createTextEditorDecorationType({
    isWholeLine: true, borderStyle: 'solid', borderWidth: width, borderColor: fill(0.9),
    overviewRulerColor: fill(0.8), overviewRulerLane: vscode.OverviewRulerLane.Full,
  });

  const done = (width: string) => vscode.window.createTextEditorDecorationType({
    isWholeLine: true, borderStyle: 'dotted', borderWidth: width, borderColor: fill(0.9),
  });

  const arrow = (a: Arrow) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="${ARROW_PATHS[a]}" fill="none" stroke="rgb(${r},${g},${b})" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    return vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.parse(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`), gutterIconSize: 'contain',
    });
  };

  return {
    inner: vscode.window.createTextEditorDecorationType({
      dark: { backgroundColor: fill(0.34) },
      light: { backgroundColor: fill(0.3) },
    }),
    doneTop: done('1px 0 0 0'),
    doneBottom: done('0 0 1px 0'),
    arrow: { right: arrow('right'), left: arrow('left'), down: arrow('down') },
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

    const cmd = (id: string, fn: (...args: any[]) => unknown) =>
      vscode.commands.registerCommand(`idemGit.mergeEditor.${id}`, async (...args: unknown[]) => {
        try {
          await fn(...args);
        } catch (e) {
          void vscode.window.showErrorMessage(`Merge failed: ${e instanceof Error ? e.message : e}`);
        }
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
      vscode.workspace.onDidOpenTextDocument(doc => {
        if (this.unsavedResults.has(doc.uri.toString())) {
          setTimeout(() => void this.resultOpened(doc), 200);
        }
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges(e => this.scrolled(e)),
      vscode.window.onDidChangeTextEditorSelection(e => this.caretMoved(e)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateStatus()),
      vscode.window.tabGroups.onDidChangeTabs(e => this.tabsChanged(e)),
      cmd('chunk', (key: string, index: number, action: 'accept' | 'ignore', sides: Side[]) => {
        const s = this.sessions.get(key);
        const c = s?.model.chunks[index];
        if (s && c) {
          return action === 'accept' ? this.accept(s, sides.map(side => ({ chunk: c, side }))) : this.ignore(s, c, sides);
        }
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
      history: [], scrollAt: 0, scrollingTo: {},
    };

    this.sessions.set(key, session);
    for (const p of PANES) {
      this.byUri.set(session.uris[p].toString(), { session, pane: p });
    }
    this.backup(key, original);

    try {
      for (const side of SIDES) {
        const sideDoc = await vscode.workspace.openTextDocument(session.uris[side]);
        // the name of the pane is not the file name any more: take the language from the file
        if (sideDoc.languageId !== doc.languageId) {
          await vscode.languages.setTextDocumentLanguage(sideDoc, doc.languageId);
        }
      }

      await this.arrange(session, req.newWindow);

      // the result starts as the common ancestor; the changes of both sides are applied to it
      session.applying = true;
      const before = doc.getText();
      if (before !== this.baseText(session)) {
        session.floor = digest(before);
        await this.replaceAll(doc, this.baseText(session));
      }
    } catch (e) {
      this.end(session);
      throw e;
    } finally {
      session.applying = false;
    }

    this.remember(session);
    this.changed(session);

    const first = session.model.unresolved[0];
    if (first) {
      this.reveal(session, first);
    }
  }

  /** Three editor groups side by side, in a window of their own or instead of the current layout. */
  private async arrange(s: Session, newWindow: boolean): Promise<void> {
    s.ownWindow = newWindow && await this.openInNewWindow(s);
    if (s.ownWindow) {
      if (!this.memento?.get(LAYOUT_KEY)) {
        void this.memento?.update(LAYOUT_KEY, { ownWindow: true });
      }
      return;
    }

    const show = (pane: Pane, viewColumn: number, preserveFocus = false) =>
      this.show(s, pane, { viewColumn, preview: false, preserveFocus });
    s.layout ??= await vscode.commands.executeCommand('vscode.getEditorLayout');

    // the layout of the first merge is the one from before the merges
    if (!this.memento?.get<{ layout?: unknown }>(LAYOUT_KEY)?.layout) {
      void this.memento?.update(LAYOUT_KEY, { layout: s.layout });
    }

    await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 0, groups: [{}, {}, {}] });
    await show('left', 1, true);
    await show('right', 3, true);
    await show('result', 2);
  }

  /**
   * Opens the three panes in an editor window of their own. Extensions cannot address a window: a new
   * editor group opens beside the active one, which is in the new window only if that window got the
   * focus. When a pane ends up in the wrong window, everything opened is closed again and false is returned.
   */
  private async openInNewWindow(s: Session): Promise<boolean> {
    const groups = vscode.window.tabGroups;
    const before = new Set(groups.all);

    // the result may be open already (and unsaved, when its merge goes on): those tabs are not touched
    const tabsBefore = new Set(groups.all.flatMap(g => g.tabs));
    const added = () => groups.all.filter(g => !before.has(g));

    const waitFor = async (test: () => boolean) => {
      for (let i = 0; i < 40 && !test(); i++) {
        await new Promise(r => setTimeout(r, 50));
      }
      return test();
    };

    const show = (pane: Pane, viewColumn: number) => this.show(s, pane, { viewColumn, preview: false });

    await vscode.commands.executeCommand('workbench.action.newEmptyEditorWindow');
    // the extension host learns about the new group a moment later
    if (!await waitFor(() => added().length === 1)) {
      return false;
    }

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
      const mine = new Set(PANES.map(p => s.uris[p].toString()));
      await groups.close(groups.all.flatMap(g => g.tabs).filter(t => mine.has(this.tabUri(t) ?? '') && !tabsBefore.has(t)));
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
      if (t?.session === s) {
        out.push({ editor, pane: t.pane });
      }
    }

    return out;
  }

  // ------------------------------------------------------------------ display

  /** The model changed: refresh everything that shows it. */
  private changed(s: Session): void {
    this.decorate();
    this.lenses.fire();
    this.updateStatus();
    void vscode.commands.executeCommand(
      'setContext',
      'idemGit.mergeEditor.results',
      [...this.sessions.values()].map(x => x.doc.uri.fsPath),
    );

    if (!s.model.unresolved.length && !s.announced && this.sessions.has(s.key)) {
      s.announced = true;
      void vscode.window.showInformationMessage('All changes have been processed. Save the result and mark the file as resolved?', 'Apply')
        .then(c => {
          if (!c) {
            return undefined;
          }

          // the notification outlives the merge (and a later merge of the same file is another one)
          if (this.sessions.get(s.key) === s) {
            return this.apply(s);
          }

          vscode.window.setStatusBarMessage(`The merge of ${path.posix.basename(s.req.result.path)} is over already`, 5000);
          return undefined;
        });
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
      if (!t) {
        continue;
      }

      const { session: s, pane } = t;
      const doc = editor.document;
      const ranges = new Map<vscode.TextEditorDecorationType, vscode.DecorationOptions[]>(this.decorationTypes().map(type => [type, []]));
      const last = doc.lineCount - 1;
      const lineEnd = (line: number) => doc.lineAt(line).text.length;

      for (const c of s.model.chunks) {
        const kind = s.model.kind(c, pane);
        if (!kind) {
          continue;
        }

        const r = c[pane];
        const d = this.deco[kind];
        const from = Math.min(r.start, last), to = Math.min(Math.max(r.end - 1, r.start), last);

        if (!this.shown(s, c, pane)) {
          // done: the change stays visible as an outline
          if (r.end > r.start || r.start <= last) {
            ranges.get(d.doneTop)!.push({ range: new vscode.Range(from, 0, from, 0) });
          }

          if (r.end > r.start || r.start > last) {
            ranges.get(d.doneBottom)!.push({ range: new vscode.Range(to, 0, to, 0) });
          }

          continue;
        }

        const hoverMessage = this.hover(s, c, pane);
        // the whole text of the lines, so that the hover shows anywhere on them
        const range = new vscode.Range(from, 0, to, lineEnd(to));
        ranges.get(r.end > r.start ? d.block : r.start <= last ? d.above : d.below)!.push({ range, hoverMessage });

        if (pane !== 'result') {
          ranges.get(d.arrow[c.applied ? 'down' : pane === 'left' ? 'right' : 'left'])!.push({ range: new vscode.Range(from, 0, from, 0) });
        }

        const inner = (list: InnerRange[]) => {
          for (const w of list) {
            ranges.get(d.inner)!.push({ range: new vscode.Range(r.start + w.line, w.start, r.start + w.line, w.end) });
          }
        };

        if (pane !== 'result') {
          inner(s.model.inner(c, pane).side);
        } else if (s.model.untouched(c, l => l <= last ? doc.lineAt(l).text : undefined)) {
          for (const side of SIDES) {
            if (c.pending[side]) {
              inner(s.model.inner(c, side).base);
            }
          }
        }
      }

      for (const [type, list] of ranges) {
        editor.setDecorations(type, list);
      }
    }
  }

  private decorationTypes(): vscode.TextEditorDecorationType[] {
    return Object.values(this.deco).flatMap(d => [
      d.block, d.above, d.below, d.inner, d.doneTop, d.doneBottom,
      ...ARROWS.map(a => d.arrow[a]),
    ]);
  }

  /** What can be done with a change in a pane (the CodeLens actions and the links of the hover). */
  private actions(
    s: Session,
    c: Chunk,
    pane: Pane,
  ): { title: string; tooltip: string; action: 'accept' | 'ignore'; sides: Side[] }[] {
    // a second accepted side of a conflict goes below the first one
    const verb = c.applied ? 'Append' : 'Accept';

    if (pane !== 'result') {
      return [
        {
          title: pane === 'left' ? `${verb} »` : `« ${verb}`,
          tooltip: `${verb} this change in the result`,
          action: 'accept',
          sides: [pane],
        },
        { title: 'Ignore', tooltip: 'Do not take this change', action: 'ignore', sides: [pane] },
      ];
    }

    const pending = SIDES.filter(side => c.pending[side]);
    return [
      // the same change on both sides is accepted once
      ...(c.conflict ? pending : pending.slice(0, 1)).map(side => ({
        title: `${verb} ${c.conflict || pending.length === 1 ? NAME[side] : 'Both'}`,
        tooltip: `${verb} the lines of the ${side} pane`,
        action: 'accept' as const,
        sides: [side],
      })),
      { title: 'Ignore', tooltip: c.conflict ? 'Keep the result as it is' : 'Do not take this change', action: 'ignore', sides: pending },
    ];
  }

  /** The actions of a change as links: they work without CodeLens too. */
  private hover(s: Session, c: Chunk, pane: Pane): vscode.MarkdownString {
    const links = this.actions(s, c, pane).map(a =>
      `[${a.title}](command:idemGit.mergeEditor.chunk?${encodeURIComponent(JSON.stringify([s.key, c.index, a.action, a.sides]))} "${a.tooltip}")`);

    const md = new vscode.MarkdownString(links.join('&nbsp;&nbsp;|&nbsp;&nbsp;'));
    md.isTrusted = { enabledCommands: ['idemGit.mergeEditor.chunk'] };
    return md;
  }

  private updateStatus(): void {
    const a = this.active();
    void vscode.commands.executeCommand('setContext', 'idemGit.inMergeEditor', !!a);
    if (!a) {
      this.statusItem.hide();
      return;
    }

    const { changes, conflicts } = a.session.model.counts();
    const part = (n: number, word: string) => `${n === 0 ? 'No' : n} ${word}${n === 1 ? '' : 's'}`;
    const done = changes + conflicts === 0;

    this.statusItem.text = done
      ? '$(check) Merge: all changes processed'
      : `$(git-merge) Merge: ${part(changes, 'change')}, ${part(conflicts, 'conflict')}`;
    this.statusItem.tooltip = done ? 'Save the result and mark the file as resolved' : 'Go to the next change';
    this.statusItem.command = done ? 'idemGit.mergeEditor.apply' : 'idemGit.mergeEditor.next';
    this.statusItem.show();
  }

  private codeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    const t = this.byUri.get(doc.uri.toString());
    if (!t) {
      return [];
    }

    const { session: s, pane } = t;
    const out: vscode.CodeLens[] = [];
    const last = doc.lineCount - 1;

    for (const c of s.model.chunks) {
      if (!this.shown(s, c, pane)) {
        continue;
      }

      const line = Math.min(c[pane].start, last);
      const range = new vscode.Range(line, 0, line, 0);
      for (const a of this.actions(s, c, pane)) {
        out.push(new vscode.CodeLens(range, {
          title: a.title,
          tooltip: a.tooltip,
          command: 'idemGit.mergeEditor.chunk',
          arguments: [s.key, c.index, a.action, a.sides],
        }));
      }
    }

    return out;
  }

  // ------------------------------------------------------------------ actions

  private remember(s: Session): void {
    s.history.push({ text: digest(s.doc.getText()), model: s.model.snapshot() });
    if (s.history.length > MAX_HISTORY) {
      s.history.splice(1, 1); // the first entry is the start of the merge
    }
  }

  /** Puts the lines of the given sides into the result as one (undoable) edit. */
  private async accept(s: Session, actions: { chunk: Chunk; side: Side }[]): Promise<void> {
    actions = actions.filter(a => a.chunk.pending[a.side]);
    if (!actions.length) {
      return;
    }

    const doc = s.doc;
    const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const backup = s.model.snapshot();

    // the text the result has now (after typing) is one undo comes back to
    if (s.history[s.history.length - 1]?.text !== digest(doc.getText())) {
      this.remember(s);
    }

    const edit = new vscode.WorkspaceEdit();
    // later chunks first: every edit is then in the coordinates of the document as it is now
    for (const { chunk, side } of [...actions].sort((a, b) => b.chunk.index - a.chunk.index)) {
      const e = s.model.accept(chunk, side);
      if (!e) {
        continue;
      }

      const r = toTextReplace(e, doc.lineCount, l => doc.lineAt(l).text.length, eol);
      edit.replace(doc.uri, new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character), r.text);
    }

    s.applying = true;
    let ok = false;
    try {
      ok = await vscode.workspace.applyEdit(edit);
    } finally {
      s.applying = false;
    }

    if (!ok) {
      s.model.restore(backup);
      throw new Error('the result could not be edited');
    }

    this.remember(s);
    this.changed(s);
  }

  private ignore(s: Session, c: Chunk, sides: Side[]): void {
    let any = false;
    for (const side of sides) {
      any = s.model.ignore(c, side) || any;
    }

    if (!any) {
      return;
    }

    this.remember(s);
    this.changed(s);
  }

  private chunkAt(s: Session, pane: Pane, line: number): Chunk | undefined {
    return s.model.chunks.find(c => this.shown(s, c, pane) && line >= c[pane].start && line < Math.max(c[pane].end, c[pane].start + 1));
  }

  /** Accept / ignore for the change at the caret of the active pane. */
  private async atCaret(action: 'accept' | 'ignore', side?: Side): Promise<void> {
    const a = this.active();
    if (!a) {
      return;
    }

    const c = this.chunkAt(a.session, a.pane, a.editor.selection.active.line);
    if (!c) {
      vscode.window.setStatusBarMessage('No unresolved change at the caret', 4000);
      return;
    }

    if (action === 'accept') {
      await this.accept(a.session, [{ chunk: c, side: side! }]);
    } else {
      this.ignore(a.session, c, a.pane === 'result' ? SIDES : [a.pane]);
    }
  }

  private reveal(s: Session, c: Chunk, pane?: Pane): void {
    const eds = this.editors(s);
    const target = eds.find(e => e.pane === pane) ?? eds.find(e => e.pane === 'result') ?? eds[0];
    if (!target) {
      return;
    }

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
    const next = dir > 0
      ? list.find(c => c[pane].start > line)
      : [...list].reverse().find(c => Math.max(c[pane].end, c[pane].start + 1) <= line);
    if (next) {
      this.reveal(s, next, pane);
    } else {
      vscode.window.setStatusBarMessage(
        list.length ? `No more changes ${dir > 0 ? 'below' : 'above'}` : 'All changes have been processed',
        4000,
      );
    }
  }

  // ------------------------------------------------------------------ following the result document

  private documentChanged(e: vscode.TextDocumentChangeEvent): void {
    const s = this.sessions.get(e.document.uri.toString());
    if (!s || s.applying || !e.contentChanges.length) {
      return;
    }

    const undo = e.reason === vscode.TextDocumentChangeReason.Undo;
    const text = undo || e.reason === vscode.TextDocumentChangeReason.Redo ? digest(e.document.getText()) : undefined;
    if (undo && text === s.floor) {
      void this.undoneTooFar(s);
      return;
    }

    // bottom-up, so that a change does not move the ones still to come
    for (const c of [...e.contentChanges].sort((a, b) => b.range.start.compareTo(a.range.start))) {
      s.model.track(c.range.start, c.range.end, c.text.replace(/\r\n/g, '\n'));
    }

    if (text) {
      // back at a text the merge has been at: accepted changes are pending (or resolved) again
      for (let i = s.history.length - 1; i >= 0; i--) {
        if (s.history[i].text === text) {
          s.model.restore(s.history[i].model);
          break;
        }
      }
    }

    this.changed(s);
  }

  /**
   * Undo went past the start of the merge: the result is the file with its conflict markers again, which the
   * changes do not belong to. The start of the merge (the common ancestor) is brought back.
   */
  private async undoneTooFar(s: Session): Promise<void> {
    const doc = s.doc;
    s.applying = true;
    try {
      // redo keeps what else was undone on the way redoable; it acts on the editor that has the focus
      if (vscode.window.activeTextEditor?.document === doc) {
        await vscode.commands.executeCommand('redo');
      }

      if (digest(doc.getText()) === s.floor) {
        await this.replaceAll(doc, this.baseText(s));
      }
    } finally {
      s.applying = false;
    }

    vscode.window.setStatusBarMessage('The merge starts here: there is nothing more to undo', 4000);
  }

  private baseText(s: Session): string {
    return s.model.base.join(s.doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
  }

  private replaceAll(doc: vscode.TextDocument, text: string): Thenable<boolean> {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount - 1, doc.lineAt(doc.lineCount - 1).text.length), text);
    return vscode.workspace.applyEdit(edit);
  }

  private scrolled(e: vscode.TextEditorVisibleRangesChangeEvent): void {
    const t = this.byUri.get(e.textEditor.document.uri.toString());
    if (!t) {
      return;
    }

    const s = t.session;
    if (s.scrollingTo[t.pane]?.top === e.visibleRanges[0]?.start.line) {
      delete s.scrollingTo[t.pane];
    }

    const now = Date.now();
    // the panes scrolled by the extension report back: only the pane the user scrolls leads
    if (s.scrollMaster && s.scrollMaster !== t.pane && now - s.scrollAt < 250) {
      return;
    }

    s.scrollMaster = t.pane;
    s.scrollAt = now;
    this.follow(s, t.pane, e.textEditor);
  }

  /** Scrolls the other panes to the lines shown in `editor`. */
  private follow(s: Session, pane: Pane, editor: vscode.TextEditor): void {
    const top = editor.visibleRanges[0]?.start.line;
    if (top === undefined) {
      return;
    }

    const height = this.paneHeight(s);
    for (const other of this.editors(s)) {
      if (other.editor === editor || other.pane === pane) {
        continue;
      }

      const doc = other.editor.document;
      const line = Math.max(0, Math.min(s.model.mapLine(pane, other.pane, top), doc.lineCount - 1));
      if (other.editor.visibleRanges[0]?.start.line === line) {
        continue;
      }

      const at = this.lineToRevealAtTop(doc, line, height);
      s.scrollingTo[other.pane] = { top: line, at: Date.now() };
      other.editor.revealRange(new vscode.Range(at, 0, at, 0), vscode.TextEditorRevealType.AtTop);
      // revealing a line scrolls to its start as well
      this.showCaretColumn(s, other, line, height);
    }
  }

  /**
   * The line to reveal "at top" for `line` to be the first one: VS Code keeps lines free above a revealed
   * line, and the rows of the actions (CodeLens) in between take the place of lines.
   */
  private lineToRevealAtTop(doc: vscode.TextDocument, line: number, height: number): number {
    if (line === 0) {
      return 0;
    }

    let at = line + this.revealMargin(doc, height);
    if (vscode.workspace.getConfiguration('editor', doc).get('codeLens', true)) {
      at -= new Set(this.codeLenses(doc).map(l => l.range.start.line).filter(l => l > line && l <= at)).size;
    }

    return Math.max(line, Math.min(at, doc.lineCount - 1));
  }

  /** How many lines the panes show (they are equally high; one at the end of its file shows fewer). */
  private paneHeight(s: Session): number {
    return Math.max(1, ...this.editors(s).map(e => {
      const v = e.editor.visibleRanges;
      return v.length ? v[v.length - 1].end.line - v[0].start.line + 1 : 1;
    }));
  }

  /**
   * The lines VS Code keeps free above a line it reveals: room for sticky scroll (also where nothing
   * sticks) and `editor.cursorSurroundingLines`.
   */
  private revealMargin(doc: vscode.TextDocument, height: number): number {
    const cfg = vscode.workspace.getConfiguration('editor', doc);
    const sticky = cfg.get('stickyScroll.enabled', true) ? cfg.get('stickyScroll.maxLineCount', 5) : 0;
    return Math.max(0, Math.floor(Math.min(height / 2, Math.max(sticky, cfg.get('cursorSurroundingLines', 0)))));
  }

  /**
   * Horizontal scrolling: VS Code does not tell where an editor is scrolled to horizontally, only where its
   * caret is. So the other panes show the column the caret of the active pane is at.
   */
  private caretMoved(e: vscode.TextEditorSelectionChangeEvent): void {
    if (e.textEditor !== vscode.window.activeTextEditor) {
      return;
    }

    const t = this.byUri.get(e.textEditor.document.uri.toString());
    if (!t) {
      return;
    }

    const s = t.session;
    const caret = e.selections[0].active;
    s.caret = { pane: t.pane, line: caret.line, column: caret.character };

    const now = Date.now();
    const height = this.paneHeight(s);
    for (const other of this.editors(s)) {
      if (other.editor === e.textEditor || other.pane === t.pane) {
        continue;
      }

      // a pane that is just following vertically has not arrived yet
      const to = s.scrollingTo[other.pane];
      const top = to && now - to.at < 400 ? to.top : other.editor.visibleRanges[0]?.start.line;
      if (top !== undefined) {
        this.showCaretColumn(s, other, top, height);
      }
    }

    // should a pane scroll vertically after all, it does not take the lead
    s.scrollMaster = t.pane;
    s.scrollAt = now;
  }

  /** Scrolls a pane, whose first line is `top`, horizontally to the column of the caret. */
  private showCaretColumn(s: Session, other: { editor: vscode.TextEditor; pane: Pane }, top: number, height: number): void {
    if (!s.caret || s.caret.pane === other.pane) {
      return;
    }

    const doc = other.editor.document;
    // a line in the middle: one near the top or the bottom would scroll the pane vertically, to keep lines free there
    const margin = this.revealMargin(doc, height);
    let first = top + margin + 1, last = top + height - margin - 3;
    if (last < first) {
      first = last = top + Math.floor(height / 2);
    }

    if (first > doc.lineCount - 1) {
      return;
    }

    last = Math.min(last, doc.lineCount - 1);
    const length = (l: number) => doc.lineAt(l).text.length;
    let line = Math.max(first, Math.min(s.model.mapLine(s.caret.pane, other.pane, s.caret.line), last));

    // the corresponding line may be shorter than the column: the longest line reaches furthest
    for (let l = first; l <= last && length(line) < s.caret.column; l++) {
      if (length(l) > length(line)) {
        line = l;
      }
    }

    const pos = new vscode.Position(line, Math.min(s.caret.column, length(line)));
    other.editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.Default);
  }

  // ------------------------------------------------------------------ finishing

  private async apply(s: Session): Promise<void> {
    const { changes, conflicts } = s.model.counts();
    if (changes + conflicts > 0) {
      const what = [
        changes && `${changes} unprocessed change${changes === 1 ? '' : 's'}`,
        conflicts && `${conflicts} unresolved conflict${conflicts === 1 ? '' : 's'}`,
      ].filter(Boolean).join(' and ');
      const c = await vscode.window.showWarningMessage(`There ${changes + conflicts === 1 ? 'is' : 'are'} ${what} left.`,
        { modal: true, detail: 'Apply the result as it is and mark the file as resolved?' }, 'Apply');
      if (c !== 'Apply') {
        return;
      }
    }

    await this.finish(s);
  }

  /** Saves the result as it is and marks the file as resolved. */
  private async finish(s: Session): Promise<void> {
    if (!await s.doc.save() && s.doc.isDirty) {
      throw new Error('the result could not be saved');
    }

    await this.close(s);
    await s.req.onApply();
  }

  private async cancel(s: Session): Promise<void> {
    if (s.doc.isDirty || s.model.chunks.some(c => s.model.resolved(c))) {
      const c = await vscode.window.showWarningMessage('Cancel the merge of this file?',
        { modal: true, detail: 'What you resolved so far is discarded; the file stays in conflict.' }, 'Cancel Merge');
      if (c !== 'Cancel Merge') {
        return;
      }
    }

    await this.discard(s);
  }

  /** Back to the file with the conflict markers. */
  private async discard(s: Session): Promise<void> {
    s.applying = true;
    try {
      await vscode.workspace.fs.writeFile(s.req.result, s.original);
      await vscode.window.showTextDocument(s.doc, {
        viewColumn: vscode.window.visibleTextEditors.find(e => e.document === s.doc)?.viewColumn,
        preview: false,
      });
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
    if (!s || s.closing) {
      return;
    }

    s.closing = true;
    s.applying = true;
    try {
      if (s.doc.isDirty) {
        await vscode.window.showTextDocument(s.doc, {
          viewColumn: vscode.window.visibleTextEditors.find(e => e.document === s.doc)?.viewColumn,
          preview: false,
        });
        const exists = await vscode.workspace.fs.stat(result).then(() => true, () => false);
        // a file that is gone cannot be read again: its editor is closed without saving
        await vscode.commands.executeCommand(exists ? 'workbench.action.files.revert' : 'workbench.action.revertAndCloseActiveEditor');
      }
    } catch { /* the panes are closed all the same */ } finally {
      s.applying = false;
    }

    await this.close(s);
    vscode.window.setStatusBarMessage(
      `The merge of ${path.posix.basename(result.path)} was closed: the file is no longer in conflict`,
      6000,
    );
  }

  /** Closes the panes and forgets the session. */
  private async close(s: Session): Promise<void> {
    s.closing = true;
    const mine = new Set([s.uris.left.toString(), s.uris.right.toString(), ...(s.wasOpen ? [] : [s.key])]);
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => mine.has(this.tabUri(t) ?? ''));
    this.end(s);

    try {
      await vscode.window.tabGroups.close(tabs);
    } catch { /* already closed */ }

    if (s.layout) {
      try {
        await vscode.commands.executeCommand('vscode.setEditorLayout', s.layout);
      } catch { /* keep the layout */ }
    }
  }

  private backup(key: string, original: Uint8Array | undefined): void {
    if (!this.memento) {
      return;
    }

    const all = { ...this.memento.get<Record<string, string>>(BACKUP_KEY, {}) };
    if (original && original.length <= MAX_BACKUP) {
      all[key] = Buffer.from(original).toString('base64');
    } else {
      delete all[key];
    }

    void this.memento.update(BACKUP_KEY, all);
  }

  /**
   * Merges that were open when the window was closed or reloaded: their files may have been saved half
   * merged, without conflict markers. A file that is still in conflict is put back as it was before its merge.
   */
  async recover(inConflict: (uri: vscode.Uri) => boolean): Promise<void> {
    const all = this.memento?.get<Record<string, string>>(BACKUP_KEY, {}) ?? {};
    const restored: string[] = [];
    let interrupted = false;
    for (const [key, text] of Object.entries(all)) {
      if (this.sessions.has(key)) {
        continue;
      }

      interrupted = true;
      this.backup(key, undefined);

      try {
        const uri = vscode.Uri.parse(key);
        const name = path.posix.basename(uri.path);
        if (!inConflict(uri)) {
          continue;
        }

        const original = Buffer.from(text, 'base64');
        if (!original.equals(Buffer.from(await vscode.workspace.fs.readFile(uri)))) {
          await vscode.workspace.fs.writeFile(uri, original);
          restored.push(name);
        }

        // The result that was not saved comes back with the window (hot exit) as an unsaved editor: the common
        // ancestor with what was accepted so far. Saving it would replace the conflict markers by that.
        const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === key);
        if (open) {
          if (await this.discardUnsaved(open) && !restored.includes(name)) {
            restored.push(name);
          }
        } else {
          this.unsavedResults.add(key);
        }
      } catch { /* the file is gone */ }
    }

    if (interrupted) {
      await this.restoreLayout();
    }

    if (restored.length) {
      void vscode.window.showInformationMessage(
        `The merge of ${restored.join(', ')} was interrupted: ${restored.length === 1 ? 'the file is' : 'the files are'} in conflict as before, with ${restored.length === 1 ? 'its' : 'their'} conflict markers.`,
      );
    }
  }

  /** Results of interrupted merges whose editors have not been loaded since the window came back. */
  private readonly unsavedResults = new Set<string>();

  /** An editor of an interrupted merge is loaded (its tab is shown for the first time after the reload). */
  private async resultOpened(doc: vscode.TextDocument): Promise<void> {
    if (!this.unsavedResults.delete(doc.uri.toString())) {
      return;
    }

    if (await this.discardUnsaved(doc)) {
      vscode.window.setStatusBarMessage(
        `The merge of ${path.posix.basename(doc.uri.path)} was interrupted: the file is in conflict as before, with its conflict markers`,
        8000,
      );
    }
  }

  /** Throws away what an editor holds unsaved, so that it shows the file on disk. Returns whether there was something. */
  private async discardUnsaved(doc: vscode.TextDocument): Promise<boolean> {
    if (!doc.isDirty) {
      return false;
    }

    try {
      await vscode.window.showTextDocument(doc, { preview: false });
      await vscode.commands.executeCommand('workbench.action.files.revert');
    } catch {
      return false;
    }

    return true;
  }

  /** The window was reloaded during a merge: the panes are gone, their editor groups (or their window) are not. */
  private async restoreLayout(): Promise<void> {
    const before = this.memento?.get<{ layout?: unknown; ownWindow?: boolean }>(LAYOUT_KEY);
    if (!before || this.sessions.size) {
      return;
    }

    void this.memento?.update(LAYOUT_KEY, undefined);
    try {
      if (before.layout) {
        await vscode.commands.executeCommand('vscode.setEditorLayout', before.layout);
      }

      // the window of the merge comes back with empty groups: closing them closes it
      const empty = vscode.window.tabGroups.all.filter(g => g.tabs.length === 0);
      if (before.ownWindow && empty.length && empty.length < vscode.window.tabGroups.all.length) {
        await vscode.window.tabGroups.close(empty);
      }
    } catch { /* keep the layout */ }
  }

  /**
   * The result pane was closed by hand, which is neither Apply nor Cancel. When the file was saved meanwhile
   * it is no longer the file with the conflict markers, yet still in conflict for git: it is asked what
   * is meant, and without an answer the file is put back as it was.
   */
  private async closedByUser(s: Session): Promise<void> {
    s.closing = true;

    let saved = false;
    try {
      saved = !Buffer.from(await vscode.workspace.fs.readFile(s.req.result)).equals(Buffer.from(s.original));
    } catch { /* the file is gone */ }

    const name = path.posix.basename(s.req.result.path);
    let apply = false;
    if (saved) {
      const { changes, conflicts } = s.model.counts();
      const left = changes + conflicts
        ? ` ${plural(changes + conflicts)} of it ${changes + conflicts === 1 ? 'is' : 'are'} not resolved.`
        : '';
      apply = await vscode.window.showWarningMessage(`The merge of ${name} was closed`, {
        modal: true,
        detail: `The result was saved, but the file is still in conflict.${left}\nApply marks the file as resolved; Cancel Merge puts it back as it was, with its conflict markers.`,
      }, 'Apply', 'Cancel Merge') === 'Apply';
      if (!apply) {
        try {
          await vscode.workspace.fs.writeFile(s.req.result, s.original);
        } catch { /* the file is gone */ }
      }
    }

    await this.close(s);
    if (apply) {
      await s.req.onApply();
    } else if (saved) {
      vscode.window.setStatusBarMessage(`The merge of ${name} was cancelled: the file is in conflict as before`, 6000);
    }
  }

  /**
   * The merge is not shown any more, yet not over: both side panes are gone and the result is still open.
   * That is what closing the window of the merge leaves behind: VS Code closes the side panes and moves
   * the result, which has unsaved changes, into the main window. A merge nothing was done in ends quietly;
   * otherwise it is asked what is meant, and without an answer the merge goes on where it was.
   */
  private async paneClosed(s: Session): Promise<void> {
    s.closing = true;
    let goesOn = false;
    try {
      // the tabs of a closed window go one after the other
      await new Promise(r => setTimeout(r, 250));
      if (!this.sessions.has(s.key)) {
        return;
      }
      if (!this.hasTab(s.key)) {
        await this.closedByUser(s);
        return;
      }

      const name = path.posix.basename(s.req.result.path);
      const worked = s.doc.getText() !== this.baseText(s)
        || s.model.chunks.some(c => SIDES.some(side => c.pending[side] !== c.changed[side]));
      if (!worked) {
        await this.discard(s);
        vscode.window.setStatusBarMessage(`The merge of ${name} was cancelled: the file is in conflict as before`, 6000);
        return;
      }

      const { changes, conflicts } = s.model.counts();
      const left = changes + conflicts ? `${plural(changes + conflicts)} ${changes + conflicts === 1 ? 'is' : 'are'} not resolved. ` : '';
      const answer = await vscode.window.showWarningMessage(`The merge of ${name} was closed`, {
        modal: true,
        detail: `${left}Apply saves the result and marks the file as resolved; Cancel Merge puts the file back as it was, with its conflict markers.`,
      }, 'Apply', 'Continue Merging', 'Cancel Merge');

      if (!this.sessions.has(s.key)) {
        return;
      }

      if (answer === 'Apply') {
        await this.finish(s);
      } else if (answer === 'Cancel Merge') {
        await this.discard(s);
      } else {
        goesOn = true;

        // where it was: in a window of its own again when its window was closed
        const leftIn = new Set(this.tabsOf(s.key));
        await this.arrange(s, !!s.ownWindow);

        // the result is in its pane again: the tab it was left in is not needed (it is not the last one, so nothing is asked)
        if (!s.wasOpen && this.tabsOf(s.key).some(t => !leftIn.has(t))) {
          // the editor that shows instead (the Conflicts dialog, in the main window) must not take the focus from the merge
          await vscode.window.tabGroups.close(this.tabsOf(s.key).filter(t => leftIn.has(t)), true);
        }

        this.changed(s);
      }
    } finally {
      if (goesOn) {
        s.closing = false;
      }
    }
  }

  private tabsOf(uri: string): vscode.Tab[] {
    return vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => this.tabUri(t) === uri);
  }

  private hasTab(uri: string): boolean { return this.tabsOf(uri).length > 0; }

  private end(s: Session): void {
    this.backup(s.key, undefined);

    // the result may stay open: it is an ordinary editor again
    for (const { editor } of this.editors(s)) {
      for (const type of this.decorationTypes()) {
        editor.setDecorations(type, []);
      }
    }

    this.sessions.delete(s.key);
    if (!this.sessions.size) {
      void this.memento?.update(LAYOUT_KEY, undefined);
    }

    for (const p of PANES) {
      this.byUri.delete(s.uris[p].toString());
    }

    this.changed(s);
  }

  private tabsChanged(e: vscode.TabChangeEvent): void {
    for (const tab of e.closed) {
      const t = this.byUri.get(this.tabUri(tab) ?? '');
      if (!t || t.session.closing) {
        continue;
      }

      const s = t.session;
      const report = (p: Promise<void>) =>
        void p.catch(err => vscode.window.showErrorMessage(`Merge failed: ${err instanceof Error ? err.message : err}`));

      if (t.pane === 'result') {
        // the user closed the result pane: the merge of the file is over (the file stays in conflict)
        if (!this.hasTab(s.key)) {
          report(this.closedByUser(s));
        }
      } else if (!SIDES.some(side => this.hasTab(s.uris[side].toString()))) {
        report(this.paneClosed(s));
      }
    }
  }
}
