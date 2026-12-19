// A stand-in for the `vscode` module so the extension can be activated in plain Node (see test/harness.ts).
// Prompts (quick picks, input boxes, message buttons, file dialogs) are answered from a queue the test fills
// with `ui.answer(...)`; a prompt without an answer is cancelled. Everything shown is recorded in `ui.log`.
/* eslint-disable @typescript-eslint/no-explicit-any */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';

// ------------------------------------------------------------------ basics

export class FileSystemError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export class Disposable {
  constructor(private readonly fn: () => unknown) {}
  static from(...items: { dispose(): unknown }[]): Disposable { return new Disposable(() => items.forEach(i => i.dispose())); }
  dispose(): void { this.fn(); }
}

export class EventEmitter<T> {
  private listeners: ((e: T) => unknown)[] = [];

  readonly event = (listener: (e: T) => unknown, thisArg?: unknown, disposables?: { dispose(): unknown }[]): Disposable => {
    const l = thisArg ? listener.bind(thisArg) : listener;
    this.listeners.push(l);
    const d = new Disposable(() => { this.listeners = this.listeners.filter(x => x !== l); });
    disposables?.push(d);
    return d;
  };

  fire(e: T): void {
    for (const l of [...this.listeners]) {
      l(e);
    }
  }

  /** Like fire, but resolves when the listeners' promises have settled. */
  async fireAsync(e: T): Promise<void> { await Promise.all([...this.listeners].map(l => l(e))); }
  dispose(): void { this.listeners = []; }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
    readonly query: string,
    readonly fragment: string,
  ) {}

  static file(p: string): Uri { return new Uri('file', '', p.replace(/\\/g, '/'), '', ''); }

  static from(c: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri {
    return new Uri(c.scheme, c.authority ?? '', c.path ?? '', c.query ?? '', c.fragment ?? '');
  }

  static parse(value: string): Uri {
    const m = /^([a-zA-Z][\w+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(value);
    if (!m) {
      throw new Error(`Invalid URI: ${value}`);
    }

    return new Uri(
      m[1],
      decodeURIComponent(m[2] ?? ''),
      decodeURIComponent(m[3] ?? ''),
      decodeURIComponent(m[4] ?? ''),
      decodeURIComponent(m[5] ?? ''),
    );
  }

  static joinPath(base: Uri, ...parts: string[]): Uri { return base.with({ path: nodePath.posix.join(base.path, ...parts) }); }
  get fsPath(): string { return this.path; }

  with(c: { scheme?: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri {
    return new Uri(
      c.scheme ?? this.scheme,
      c.authority ?? this.authority,
      c.path ?? this.path,
      c.query ?? this.query,
      c.fragment ?? this.fragment,
    );
  }

  toString(): string {
    const enc = (s: string) => encodeURIComponent(s).replace(/%2F/g, '/');
    return `${this.scheme}:${this.authority || this.scheme === 'file' ? '//' + this.authority : ''}${enc(this.path)}` +
      (this.query ? '?' + encodeURIComponent(this.query) : '') + (this.fragment ? '#' + encodeURIComponent(this.fragment) : '');
  }

  toJSON(): unknown { return { scheme: this.scheme, path: this.path, query: this.query }; }
}

export class Position {
  constructor(readonly line: number, readonly character: number) {}
  isEqual(o: Position): boolean { return o.line === this.line && o.character === this.character; }
  translate(dl = 0, dc = 0): Position { return new Position(this.line + dl, this.character + dc); }
}

export class Range {
  readonly start: Position; readonly end: Position;

  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    if (typeof a === 'number') {
      this.start = new Position(a, b as number);
      this.end = new Position(c!, d!);
    } else {
      this.start = a;
      this.end = b as Position;
    }
  }

  get isEmpty(): boolean { return this.start.isEqual(this.end); }

  contains(p: Position | Range): boolean {
    const s = p instanceof Range ? p.start : p, e = p instanceof Range ? p.end : p;
    return (s.line > this.start.line || (s.line === this.start.line && s.character >= this.start.character))
      && (e.line < this.end.line || (e.line === this.end.line && e.character <= this.end.character));
  }
}

export class Selection extends Range {
  get anchor(): Position { return this.start; }
  get active(): Position { return this.end; }
}

export class ThemeIcon {
  constructor(readonly id: string, readonly color?: ThemeColor) {}
  static File = new ThemeIcon('file');
  static Folder = new ThemeIcon('folder');
}

export class ThemeColor { constructor(readonly id: string) {} }

export class MarkdownString {
  isTrusted?: unknown; supportThemeIcons?: boolean; supportHtml?: boolean;
  constructor(public value = '', supportThemeIcons = false) { this.supportThemeIcons = supportThemeIcons; }

  appendMarkdown(v: string): this {
    this.value += v;
    return this;
  }

  appendText(v: string): this {
    this.value += v;
    return this;
  }

  appendCodeblock(v: string): this {
    this.value += '\n```\n' + v + '\n```\n';
    return this;
  }
}

export class Hover { constructor(readonly contents: unknown, readonly range?: Range) {} }

export class TreeItem {
  id?: string; description?: unknown; tooltip?: unknown; iconPath?: unknown; contextValue?: string; command?: unknown; resourceUri?: Uri;
  constructor(readonly label: unknown, public collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None) {}
}

export class RelativePattern { constructor(readonly base: unknown, readonly pattern: string) {} }
export class TabInputText { constructor(readonly uri: Uri) {} }
export class TabInputTextDiff { constructor(readonly original: Uri, readonly modified: Uri) {} }

export class CodeLens {
  constructor(readonly range: Range, readonly command?: { title: string; command: string; arguments?: unknown[] }) {}
}

export class WorkspaceEdit {
  readonly edits: { uri: Uri; range: Range; text: string }[] = [];
  replace(uri: Uri, range: Range, text: string): void { this.edits.push({ uri, range, text }); }
}

export enum TreeItemCollapsibleState { None = 0, Collapsed = 1, Expanded = 2 }
export enum QuickPickItemKind { Separator = -1, Default = 0 }
export enum ProgressLocation { SourceControl = 1, Window = 10, Notification = 15 }
export enum ConfigurationTarget { Global = 1, Workspace = 2, WorkspaceFolder = 3 }
export enum ViewColumn { Active = -1, Beside = -2, One = 1, Two = 2, Three = 3 }
export enum EndOfLine { LF = 1, CRLF = 2 }
export enum TextDocumentChangeReason { Undo = 1, Redo = 2 }
export enum StatusBarAlignment { Left = 1, Right = 2 }
export enum InputBoxValidationSeverity { Info = 1, Warning = 2, Error = 3 }
export enum FileType { Unknown = 0, File = 1, Directory = 2, SymbolicLink = 64 }
export enum TextEditorRevealType { Default = 0, InCenter = 1, InCenterIfOutsideViewport = 2, AtTop = 3 }
export enum OverviewRulerLane { Left = 1, Center = 2, Right = 4, Full = 7 }
export enum DecorationRangeBehavior { OpenOpen = 0, ClosedClosed = 1, OpenClosed = 2, ClosedOpen = 3 }
export enum ExtensionMode { Production = 1, Development = 2, Test = 3 }
export const QuickInputButtons = { Back: { iconPath: new ThemeIcon('arrow-left'), tooltip: 'Back' } };

// ------------------------------------------------------------------ scripted UI

/** string / RegExp: the label of the item or button to choose, or the text to enter. */
export type Answer =
  | string | RegExp | string[] | Uri | undefined
  /** type into a quick pick or input box, optionally press its buttons first, then pick an item or accept */
  | { value?: string; pick?: string | RegExp; buttons?: number[]; itemButton?: [string | RegExp, number] }
  | ((prompt: any) => unknown);

export interface Shown {
  kind: 'quickPick' | 'input' | 'message' | 'openDialog' | 'saveDialog';
  title: string;
  items: string[];
  detail?: string;
  modal?: boolean;
  severity?: string;
  answer?: unknown;
  value?: string;
  /** Text of an input box below its title */
  prompt?: string;
  /** "2/3" for a numbered step */
  step?: string;
}

const plain = (label: unknown) => String(label ?? '').replace(/\$\([^)]*\)\s*/g, '').trim();
const matches = (label: unknown, a: string | RegExp) => (typeof a === 'string'
  ? plain(label) === a || String(label) === a
  : a.test(plain(label)));
const tick = (ms = 0) => new Promise<void>(r => setTimeout(r, ms));

export const ui = {
  answers: [] as Answer[],
  log: [] as Shown[],
  /** Queues answers for the next prompts, in order. */
  answer(...a: Answer[]): void { ui.answers.push(...a); },
  /** Messages shown so far (notifications and dialogs), as plain text. */
  messages(): string[] { return ui.log.filter(l => l.kind === 'message').map(l => l.title); },
  /** The last prompt of a kind. */
  last(kind?: Shown['kind']): Shown | undefined { return [...ui.log].reverse().find(l => !kind || l.kind === kind); },
};

function record(s: Shown): Shown {
  ui.log.push(s);
  return s;
}

async function message(severity: string, text: string, rest: unknown[]): Promise<unknown> {
  const opts = rest.length && typeof rest[0] === 'object' && rest[0] !== null && !('title' in (rest[0] as object))
    ? rest.shift() as { modal?: boolean; detail?: string }
    : {};
  const items = rest as (string | { title: string })[];
  const title = (i: string | { title: string }) => (typeof i === 'string' ? i : i.title);
  const shown = record({ kind: 'message', severity, title: text, detail: opts.detail, modal: opts.modal, items: items.map(title) });

  if (!items.length) {
    return undefined;
  }

  const next = ui.answers[0];
  if (typeof next === 'function') {
    ui.answers.shift();
    return (shown.answer = next(shown));
  }

  if ((typeof next === 'string' || next instanceof RegExp) && items.some(i => matches(title(i), next))) {
    ui.answers.shift();
    return (shown.answer = items.find(i => matches(title(i), next)));
  }

  if (opts.modal && next === undefined && ui.answers.length) {
    ui.answers.shift(); // explicit cancel
  }

  return undefined;
}

function validationText(v: unknown): string | undefined {
  if (!v) {
    return undefined;
  }
  if (typeof v === 'string') {
    return v;
  }

  const o = v as { message: string; severity?: number };
  return o.severity === undefined || o.severity === InputBoxValidationSeverity.Error ? o.message : undefined;
}

class QuickInput {
  title?: string; placeholder?: string; prompt?: string;
  busy = false; enabled = true; ignoreFocusOut = false;
  step?: number; totalSteps?: number;
  buttons: any[] = [];
  validationMessage: unknown;
  protected visible = false;
  private _value = '';
  readonly accept = new EventEmitter<void>();
  readonly hideEmitter = new EventEmitter<void>();
  readonly valueEmitter = new EventEmitter<string>();
  readonly buttonEmitter = new EventEmitter<any>();
  readonly onDidAccept = this.accept.event;
  readonly onDidHide = this.hideEmitter.event;
  readonly onDidChangeValue = this.valueEmitter.event;
  readonly onDidTriggerButton = this.buttonEmitter.event;

  get value(): string { return this._value; }
  set value(v: string) { this._value = v; }

  protected type(v: string): void {
    this._value = v;
    this.valueEmitter.fire(v);
  }

  protected stepText(): string | undefined { return this.step ? `${this.step}/${this.totalSteps}` : undefined; }

  hide(): void {
    if (this.visible) {
      this.visible = false;
      this.hideEmitter.fire();
    }
  }

  dispose(): void { this.hide(); }
}

class QuickPick extends QuickInput {
  items: any[] = []; activeItems: any[] = []; selectedItems: any[] = [];
  canSelectMany = false; matchOnDescription = false; matchOnDetail = false; keepScrollPosition = false; sortByLabel = true;
  readonly selection = new EventEmitter<any[]>();
  readonly active = new EventEmitter<any[]>();
  readonly itemButton = new EventEmitter<any>();
  readonly onDidChangeSelection = this.selection.event;
  readonly onDidChangeActive = this.active.event;
  readonly onDidTriggerItemButton = this.itemButton.event;

  private async find(a: string | RegExp): Promise<any> {
    for (let i = 0; i < 200; i++) {
      const it = this.items.find(x => x.kind !== QuickPickItemKind.Separator && matches(x.label, a));
      if (it) {
        return it;
      }
      await tick(10);
    }

    throw new Error(`Quick pick "${this.title ?? this.placeholder}" has no item ${a}; items: ${this.items.map(i => plain(i.label)).join(' | ')}`);
  }

  show(): void {
    this.visible = true;
    const shown = record({ kind: 'quickPick', title: this.title ?? this.placeholder ?? '', items: [], step: this.stepText() });

    void (async () => {
      await tick();
      shown.items = this.items.filter(i => i.kind !== QuickPickItemKind.Separator).map(i => plain(i.label));

      if (!this.visible) {
        return;
      }
      if (!ui.answers.length) {
        this.hide();
        return;
      }

      const a = ui.answers.shift();
      shown.answer = a;
      try {
        if (a === undefined) {
          this.hide();
          return;
        }
        if (typeof a === 'function') {
          await a(this);
          return;
        }

        let pick: string | RegExp | undefined;
        if (typeof a === 'string' || a instanceof RegExp) {
          pick = a;
        } else if (Array.isArray(a)) {
          this.selectedItems = await Promise.all(a.map(x => this.find(x)));
          this.selection.fire(this.selectedItems);
          this.accept.fire();
          return;
        } else if (!(a instanceof Uri)) {
          for (const b of a.buttons ?? []) {
            this.buttonEmitter.fire(this.buttons[b]);
            await tick();
          }

          if (a.value !== undefined) {
            this.type(a.value);
            await tick(20);
          }

          if (a.itemButton) {
            const item = await this.find(a.itemButton[0]);
            this.itemButton.fire({ item, button: item.buttons[a.itemButton[1]] });
            return;
          }

          pick = a.pick;
        }

        if (pick !== undefined) {
          const it = await this.find(pick);
          this.activeItems = [it];
          this.selectedItems = [it];
          this.active.fire([it]);
          this.selection.fire([it]);
        } else if (!this.canSelectMany) {
          this.selectedItems = this.activeItems.length ? this.activeItems : [];
        }

        shown.items = this.items.filter(i => i.kind !== QuickPickItemKind.Separator).map(i => plain(i.label));
        if (this.visible) {
          this.accept.fire();
        }
      } catch (e) {
        ui.log.push({ kind: 'message', severity: 'stub-error', title: String((e as Error).message), items: [] });
        this.hide();
      }
    })();
  }
}

class InputBox extends QuickInput {
  password = false;

  show(): void {
    this.visible = true;
    const shown = record({ kind: 'input', title: this.title ?? this.prompt ?? '', items: [], value: this.value, step: this.stepText() });

    void (async () => {
      await tick();
      if (!this.visible) {
        return;
      }
      if (!ui.answers.length) {
        this.hide();
        return;
      }

      const a = ui.answers.shift();
      shown.answer = a;
      if (a === undefined) {
        this.hide();
        return;
      }
      if (typeof a === 'function') {
        await a(this);
        return;
      }

      if (typeof a === 'object' && !(a instanceof RegExp) && !Array.isArray(a) && !(a instanceof Uri)) {
        for (const b of a.buttons ?? []) {
          this.buttonEmitter.fire(this.buttons[b]);
          await tick();
        }
        if (a.value !== undefined) {
          this.type(a.value);
        }
      } else {
        this.type(String(a));
      }

      await tick();
      if (this.visible) {
        this.accept.fire();
      }

      // an input that is not accepted shows why; nobody corrects it here
      for (let i = 0; i < 200 && this.visible; i++) {
        const invalid = validationText(this.validationMessage);
        if (invalid) {
          shown.detail = `invalid: ${invalid}`;
          this.hide();
        } else {
          await tick(10);
        }
      }
    })();
  }
}

// ------------------------------------------------------------------ documents and editors

export interface StubDocument {
  uri: Uri; fileName: string; languageId: string; version: number;
  isDirty: boolean; isUntitled: boolean; isClosed: boolean; lineCount: number;
  getText(range?: Range): string;
  lineAt(line: number | Position): { text: string; range: Range; lineNumber: number };
  save(): Promise<boolean>;
  positionAt(offset: number): Position; offsetAt(p: Position): number;
  eol: EndOfLine;
  /** Replaces the content (stub only). */
  setText(text: string): void;
}

function makeDocument(uri: Uri, text: string, languageId = 'plaintext'): StubDocument {
  const lines = () => text.split('\n');
  const doc: StubDocument = {
    uri, fileName: uri.fsPath, languageId, version: 1, isDirty: false, isUntitled: uri.scheme === 'untitled', isClosed: false,
    get lineCount() { return lines().length; },
    getText: () => text,
    eol: EndOfLine.LF,
    setText: (t: string) => {
      text = t;
      doc.version++;
    },
    lineAt: (l: number | Position) => {
      const n = typeof l === 'number' ? l : l.line;
      const t = lines()[n] ?? '';
      return { text: t, range: new Range(n, 0, n, t.length), lineNumber: n };
    },
    save: async () => {
      if (doc.isDirty && uri.scheme === 'file') {
        fs.writeFileSync(uri.fsPath, text);
        doc.isDirty = false;
        events.save.fire(doc);
      }
      return true;
    },
    positionAt: (offset: number) => {
      const before = text.slice(0, offset).split('\n');
      return new Position(before.length - 1, before[before.length - 1].length);
    },
    offsetAt: (p: Position) => lines().slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character,
  };

  return doc;
}

export interface StubEditor {
  document: StubDocument; selection: Selection; selections: Selection[];
  visibleRanges: Range[]; viewColumn: number; options: Record<string, unknown>;
  /** Left-hand side, when the editor is the right-hand side of a diff editor. */
  diffOriginal?: Uri;
  /** Decorations per decoration type key, as set by the extension. */
  decorations: Map<string, unknown[]>;
  /** The last range the extension revealed without saying where (the editor scrolls as little as needed). */
  revealed?: Range;
  setDecorations(type: { key: string }, ranges: unknown[]): void;
  revealRange(r: Range, type?: TextEditorRevealType): void;
}

function makeEditor(document: StubDocument): StubEditor {
  const sel = new Selection(new Position(0, 0), new Position(0, 0));
  const e: StubEditor = {
    document, selection: sel, selections: [sel],
    visibleRanges: [new Range(0, 0, Math.max(0, document.lineCount - 1), 0)],
    viewColumn: 1, options: {},
    decorations: new Map(),
    setDecorations(type, ranges) { e.decorations.set(type.key, ranges); },
    revealRange(r, type) {
      // only "at top" says where the editor scrolls to
      if (type !== TextEditorRevealType.AtTop) {
        e.revealed = r;
        return;
      }

      // as VS Code does, it keeps lines free above the line: room for sticky scroll (five lines unless configured)
      const height = e.visibleRanges[e.visibleRanges.length - 1].end.line - e.visibleRanges[0].start.line + 1;
      const sticky = state.config.get('editor.stickyScroll.enabled') === false
        ? 0
        : state.config.get('editor.stickyScroll.maxLineCount') as number ?? 5;
      const top = Math.max(0, r.start.line - Math.floor(Math.min(height / 2, sticky)));
      if (e.visibleRanges[0]?.start.line === top) {
        return;
      }

      e.visibleRanges = [new Range(top, 0, top + 30, 0)];
      events.visibleRanges.fire({ textEditor: e, visibleRanges: e.visibleRanges });
    },
  };

  return e;
}

// ------------------------------------------------------------------ webviews

export class StubWebview {
  options: unknown = {};
  html = '';
  cspSource = 'stub:';
  /** Messages the extension posted to the page. */
  posted: any[] = [];
  readonly received = new EventEmitter<any>();
  readonly onDidReceiveMessage = this.received.event;

  asWebviewUri(u: Uri): Uri { return u; }

  postMessage(m: unknown): Promise<boolean> {
    this.posted.push(JSON.parse(JSON.stringify(m ?? null)));
    return Promise.resolve(true);
  }

  /** The last message of a type the extension posted. */
  last(type: string): any { return [...this.posted].reverse().find(m => m?.type === type); }
}

export class StubPanel {
  readonly webview = new StubWebview();
  iconPath: unknown; visible = true; active = true; viewColumn = 1; disposed = false;
  readonly disposeEmitter = new EventEmitter<void>();
  readonly viewState = new EventEmitter<unknown>();
  readonly onDidDispose = this.disposeEmitter.event;
  readonly onDidChangeViewState = this.viewState.event;

  constructor(readonly viewType: string, public title: string) {}
  reveal(): void { this.visible = true; }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.disposeEmitter.fire();
    }
  }
}

export class StubView {
  readonly webview = new StubWebview();
  visible = true; title?: string; description?: string; badge?: unknown;
  readonly disposeEmitter = new EventEmitter<void>();
  readonly visibility = new EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;
  readonly onDidChangeVisibility = this.visibility.event;

  constructor(readonly viewType: string) {}
  show(): void { this.visible = true; }
}

// ------------------------------------------------------------------ state

interface State {
  config: Map<string, unknown>;
  /** the target of the last `update` of a setting (full key) */
  configTargets: Map<string, unknown>;
  commands: Map<string, (...args: any[]) => unknown>;
  /** Built-in commands the extension ran (vscode.diff, setContext, …) with their arguments. */
  executed: { command: string; args: any[] }[];
  viewProviders: Map<string, { resolveWebviewView(view: StubView, context: unknown, token: unknown): unknown }>;
  treeProviders: Map<string, any>;
  /** Views made with createTreeView, with the description and message the extension set. */
  treeViews: Map<string, any>;
  decorationProviders: { provideFileDecoration(uri: Uri): unknown }[];
  contentProviders: Map<string, { provideTextDocumentContent(uri: Uri): unknown }>;
  hoverProviders: { provideHover(doc: StubDocument, pos: Position): unknown }[];
  codeLensProviders: { provideCodeLenses(doc: StubDocument): unknown }[];
  panels: StubPanel[];
  statusBarItems: any[];
  statusMessages: string[];
  /** The files that were deleted through the trash. */
  trashed: string[];
  /** A window without a trash, as a remote one. */
  noTrash: boolean;
  /** The files that fail to go to the trash although there is one. */
  untrashable: string[];
  clipboard: string;
  output: string[];
  progress: ShownProgress[];
  folders: { uri: Uri; name: string; index: number }[];
  sourceControls: StubSourceControl[];
}

export interface ShownProgress {
  title: string;
  location?: number;
  cancellable: boolean;
  reports: string[];
  done: boolean;
  cancel(): void;
}

function freshState(): State {
  return {
    config: new Map(),
    configTargets: new Map(),
    commands: new Map(),
    executed: [],
    viewProviders: new Map(),
    treeProviders: new Map(),
    treeViews: new Map(),
    decorationProviders: [],
    contentProviders: new Map(),
    hoverProviders: [],
    codeLensProviders: [],
    panels: [],
    statusBarItems: [],
    statusMessages: [],
    trashed: [],
    noTrash: false,
    untrashable: [],
    clipboard: '',
    output: [],
    progress: [],
    folders: [],
    sourceControls: [],
  };
}

export let state: State = freshState();

const events = {
  folders: new EventEmitter<unknown>(),
  config: new EventEmitter<{ affectsConfiguration(s: string): boolean }>(),
  save: new EventEmitter<StubDocument>(),
  open: new EventEmitter<StubDocument>(),
  close: new EventEmitter<StubDocument>(),
  change: new EventEmitter<unknown>(),
  activeEditor: new EventEmitter<StubEditor | undefined>(),
  visibleEditors: new EventEmitter<StubEditor[]>(),
  windowState: new EventEmitter<{ focused: boolean }>(),
  tabs: new EventEmitter<{ opened: unknown[]; closed: { input: unknown }[]; changed: unknown[] }>(),
  extensions: new EventEmitter<void>(),
  selection: new EventEmitter<unknown>(),
  visibleRanges: new EventEmitter<{ textEditor: StubEditor; visibleRanges: Range[] }>(),
};

/** Replaces ranges of a document and tells the listeners, as an edit in an editor does. */
function editDocument(doc: StubDocument, changes: { range: Range; text: string }[], reason?: TextDocumentChangeReason): void {
  let text = doc.getText();
  const ordered = [...changes].sort((a, b) => doc.offsetAt(b.range.start) - doc.offsetAt(a.range.start));
  for (const c of ordered) {
    text = text.slice(0, doc.offsetAt(c.range.start)) + c.text + text.slice(doc.offsetAt(c.range.end));
  }

  doc.setText(text);
  doc.isDirty = true;
  events.change.fire({ document: doc, contentChanges: ordered, reason });
}

const tabOf = (e: StubEditor) => ({
  label: nodePath.basename(e.document.uri.path), group: { viewColumn: e.viewColumn },
  input: e.diffOriginal ? new TabInputTextDiff(e.diffOriginal, e.document.uri) : new TabInputText(e.document.uri),
});

function closeEditors(uris: string[]): void {
  const closed = window.visibleTextEditors.filter(e => uris.includes(e.document.uri.toString()));
  if (!closed.length) {
    return;
  }

  window.visibleTextEditors = window.visibleTextEditors.filter(e => !closed.includes(e));
  if (window.activeTextEditor && closed.includes(window.activeTextEditor)) {
    window.activeTextEditor = window.visibleTextEditors[0];
  }

  events.tabs.fire({ opened: [], closed: closed.map(e => ({ input: new TabInputText(e.document.uri) })), changed: [] });
  events.visibleEditors.fire(window.visibleTextEditors);
  events.activeEditor.fire(window.activeTextEditor);
}

/** Forgets everything between tests. */
export function reset(): void {
  state = freshState();
  ui.answers = [];
  ui.log = [];

  for (const e of Object.values(events)) {
    e.dispose();
  }

  window.activeTextEditor = undefined;
  window.visibleTextEditors = [];
  workspace.textDocuments = [];
  extensions.all = [];
}

/** Test-side controls that have no counterpart in the real API. */
export const control = {
  /** Moves the caret of an editor to a line and tells the listeners, as a click does. */
  caret(editor: StubEditor, line: number): void {
    editor.selection = new Selection(new Position(line, 0), new Position(line, 0));
    editor.selections = [editor.selection];
    events.selection.fire({ textEditor: editor, selections: editor.selections });
  },

  /** Selects text in an editor and tells the listeners, as dragging the mouse does. */
  select(editor: StubEditor, selection: Selection): void {
    editor.selection = selection;
    editor.selections = [selection];
    events.selection.fire({ textEditor: editor, selections: editor.selections });
  },

  /** Sets a configuration value (full key, e.g. "idemGit.updateMethod") and notifies listeners. */
  setConfig(key: string, value: unknown): void {
    state.config.set(key, value);
    events.config.fire({ affectsConfiguration: s => key === s || key.startsWith(s + '.') });
  },

  setFolders(paths: string[]): void {
    const before = state.folders;
    state.folders = paths.map((p, index) => ({ uri: Uri.file(p), name: nodePath.basename(p), index }));
    events.folders.fire({
      added: state.folders.filter(f => !before.some(b => b.uri.fsPath === f.uri.fsPath)),
      removed: before.filter(b => !paths.includes(b.uri.fsPath)),
    });
  },

  /** Creates the webview view the extension registered under the id and hands it to the provider. */
  resolveView(id: string): StubView {
    const provider = state.viewProviders.get(id);
    if (!provider) {
      throw new Error(`No webview view provider for ${id}`);
    }

    const view = new StubView(id);
    void provider.resolveWebviewView(view, {}, {});
    return view;
  },

  /** Closes the tab of a document, as the user would. */
  closeTab(uri: Uri): void {
    if (window.visibleTextEditors.some(e => e.document.uri.toString() === uri.toString())) {
      closeEditors([uri.toString()]);
      return;
    }

    // a tab that is not a text editor of the stub (a diff or merge editor)
    events.tabs.fire({ opened: [], closed: [{ input: new TabInputText(uri) }], changed: [] });
    events.visibleEditors.fire(window.visibleTextEditors);
    events.activeEditor.fire(window.activeTextEditor);
  },

  /** Types into a document: replaces `range` by `text`. Pass a reason for undo / redo. */
  edit(doc: StubDocument, range: Range, text: string, reason?: TextDocumentChangeReason): void {
    editDocument(doc, [{ range, text }], reason);
  },

  /** Makes an editor the active one, as a click into it does. */
  focus(editor: StubEditor, line?: number): void {
    if (line !== undefined) {
      editor.selection = new Selection(new Position(line, 0), new Position(line, 0));
      editor.selections = [editor.selection];
    }

    window.activeTextEditor = editor;
    events.activeEditor.fire(editor);
  },

  /** Scrolls an editor so that `line` is the first visible one. */
  scroll(editor: StubEditor, line: number): void {
    editor.visibleRanges = [new Range(line, 0, line + 30, 0)];
    events.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
  },

  /** The CodeLens actions shown in a document: [line, title, run]. */
  async codeLenses(doc: StubDocument): Promise<{ line: number; title: string; run(): Promise<unknown> }[]> {
    const out: { line: number; title: string; run(): Promise<unknown> }[] = [];

    for (const p of state.codeLensProviders) {
      for (const l of (await p.provideCodeLenses(doc) ?? []) as CodeLens[]) {
        out.push({
          line: l.range.start.line,
          title: l.command!.title,
          run: () => commands.executeCommand(l.command!.command, ...l.command!.arguments ?? []),
        });
      }
    }

    return out;
  },

  saved(doc: StubDocument): void { events.save.fire(doc); },

  /** Built-in commands the extension ran, filtered by id. */
  executed(command: string): any[][] { return state.executed.filter(e => e.command === command).map(e => e.args); },
};

// ------------------------------------------------------------------ namespaces

class Memento {
  private readonly data = new Map<string, unknown>();

  get<T>(key: string, def?: T): T | undefined { return this.data.has(key) ? this.data.get(key) as T : def; }

  update(key: string, value: unknown): Promise<void> {
    if (value === undefined) {
      this.data.delete(key);
    } else {
      this.data.set(key, JSON.parse(JSON.stringify(value)));
    }

    return Promise.resolve();
  }

  keys(): string[] { return [...this.data.keys()]; }
  setKeysForSync(): void { /* not synced */ }
}

export function createContext(extensionPath: string, storagePath: string): any {
  return {
    subscriptions: [] as { dispose(): unknown }[],
    extensionUri: Uri.file(extensionPath), extensionPath,
    globalStorageUri: Uri.file(nodePath.join(storagePath, 'global')), storageUri: Uri.file(nodePath.join(storagePath, 'workspace')),
    logUri: Uri.file(nodePath.join(storagePath, 'log')),
    workspaceState: new Memento(), globalState: new Memento(),
    extensionMode: ExtensionMode.Test,
    asAbsolutePath: (p: string) => nodePath.join(extensionPath, p),
    extension: { id: 'mjaun.idem-git', packageJSON: {} },
  };
}

async function openDocument(arg: unknown): Promise<StubDocument> {
  if (typeof arg === 'string') {
    arg = Uri.file(arg);
  }

  if (arg instanceof Uri) {
    const existing = workspace.textDocuments.find(d => d.uri.toString() === (arg as Uri).toString());
    // a file is read again (tests change files behind the editor's back) unless it has unsaved changes
    if (existing && (arg.scheme !== 'file' || existing.isDirty)) {
      return existing;
    }

    let text: string;
    if (arg.scheme === 'file') {
      text = fs.readFileSync(arg.fsPath, 'utf8');
    } else {
      const p = state.contentProviders.get(arg.scheme);
      if (!p) {
        throw new Error(`No content provider for ${arg.scheme}`);
      }
      text = String(await p.provideTextDocumentContent(arg) ?? '');
    }

    const doc = makeDocument(arg, text);
    workspace.textDocuments = workspace.textDocuments.filter(d => d.uri.toString() !== doc.uri.toString()).concat(doc);
    events.open.fire(doc);
    return doc;
  }

  const o = (arg ?? {}) as { content?: string; language?: string };
  const doc = makeDocument(
    Uri.from({ scheme: 'untitled', path: `Untitled-${workspace.textDocuments.length + 1}` }),
    o.content ?? '',
    o.language,
  );
  workspace.textDocuments.push(doc);
  return doc;
}

export const workspace = {
  textDocuments: [] as StubDocument[],
  get workspaceFolders() { return state.folders.length ? state.folders : undefined; },
  getWorkspaceFolder: (uri: Uri) => state.folders.find(f => uri.fsPath === f.uri.fsPath || uri.fsPath.startsWith(f.uri.fsPath + '/')),

  asRelativePath: (p: string | Uri) => {
    const s = typeof p === 'string' ? p : p.fsPath;
    const f = state.folders.find(x => s.startsWith(x.uri.fsPath + '/'));
    return f ? s.slice(f.uri.fsPath.length + 1) : s;
  },

  getConfiguration(section?: string) {
    const full = (k: string) => (section ? `${section}.${k}` : k);
    return {
      get: <T>(key: string, def?: T): T | undefined => (state.config.has(full(key)) ? state.config.get(full(key)) as T : def),
      has: (key: string) => state.config.has(full(key)),
      inspect: (key: string) => ({ key: full(key), globalValue: state.config.get(full(key)) }),
      update: (key: string, value: unknown, target?: unknown) => {
        state.configTargets.set(full(key), target);
        control.setConfig(full(key), value);
        return Promise.resolve();
      },
    };
  },

  fs: {
    readFile: async (u: Uri) => new Uint8Array(await fs.promises.readFile(u.fsPath)),
    writeFile: async (u: Uri, data: Uint8Array) => {
      await fs.promises.mkdir(nodePath.dirname(u.fsPath), { recursive: true });
      await fs.promises.writeFile(u.fsPath, data);
    },
    readDirectory: async (u: Uri) => (await fs.promises.readdir(u.fsPath, { withFileTypes: true }))
      .map(d => [d.name, d.isDirectory() ? FileType.Directory : FileType.File] as [string, FileType]),
    stat: async (u: Uri) => {
      const s = await fs.promises.stat(u.fsPath);
      return { type: s.isDirectory() ? FileType.Directory : FileType.File, size: s.size, mtime: s.mtimeMs, ctime: s.ctimeMs };
    },
    delete: async (u: Uri, o?: { recursive?: boolean; useTrash?: boolean }) => {
      if (o?.useTrash) {
        // the order of VS Code: the file system is asked for its trash before the file is looked at
        if (state.noTrash) {
          throw new FileSystemError(`Unable to delete file '${u.fsPath}' via trash because provider does not support it.`, 'Unknown');
        }
        if (!fs.existsSync(u.fsPath)) {
          throw new FileSystemError(`Unable to delete nonexistent file '${u.fsPath}'`, 'FileNotFound');
        }
        if (state.untrashable.includes(u.fsPath)) {
          throw new FileSystemError(`Failed to move '${u.fsPath}' to the trash`, 'Unknown');
        }

        state.trashed.push(u.fsPath);
      }
      await fs.promises.rm(u.fsPath, { recursive: o?.recursive, force: true });
    },
    createDirectory: async (u: Uri) => { await fs.promises.mkdir(u.fsPath, { recursive: true }); },
  },

  // File watching is not simulated: tests refresh explicitly (command idemGit.refresh).
  createFileSystemWatcher: () => {
    const e = new EventEmitter<Uri>();
    return { onDidChange: e.event, onDidCreate: e.event, onDidDelete: e.event, dispose: () => e.dispose() };
  },

  registerTextDocumentContentProvider(scheme: string, provider: { provideTextDocumentContent(uri: Uri): unknown }) {
    state.contentProviders.set(scheme, provider);
    return new Disposable(() => state.contentProviders.delete(scheme));
  },

  openTextDocument: openDocument,
  onDidChangeWorkspaceFolders: events.folders.event,
  onDidChangeConfiguration: events.config.event,
  onDidSaveTextDocument: events.save.event,
  onDidOpenTextDocument: events.open.event,
  onDidCloseTextDocument: events.close.event,
  onDidChangeTextDocument: events.change.event,

  async applyEdit(edit: WorkspaceEdit): Promise<boolean> {
    for (const uri of new Set(edit.edits.map(e => e.uri.toString()))) {
      const doc = workspace.textDocuments.find(d => d.uri.toString() === uri);
      if (!doc) {
        return false;
      }

      editDocument(doc, edit.edits.filter(e => e.uri.toString() === uri));
    }

    return true;
  },
};

let decorationKey = 0;
/** The options of the decoration types, by the key the decorations of an editor are listed under. */
export const decorationTypes = new Map<string, Record<string, any>>();

export const window = {
  activeTextEditor: undefined as StubEditor | undefined,
  visibleTextEditors: [] as StubEditor[],
  state: { focused: true },
  // one editor group; every shown document has a tab
  tabGroups: {
    get all() { return [window.tabGroups.activeTabGroup]; },
    get activeTabGroup() {
      return {
        viewColumn: 1, isActive: true, tabs: window.visibleTextEditors.map(tabOf),
        activeTab: window.activeTextEditor && tabOf(window.activeTextEditor),
      };
    },
    onDidChangeTabs: events.tabs.event,
    close: async (tabs: { input: unknown } | { input: unknown }[]) => {
      closeEditors((Array.isArray(tabs) ? tabs : [tabs]).map(t => (
        t.input instanceof TabInputText
          ? t.input.uri.toString()
          : t.input instanceof TabInputTextDiff ? t.input.modified.toString() : ''
      )));
      return true;
    },
  },
  onDidChangeTextEditorVisibleRanges: events.visibleRanges.event,
  onDidChangeActiveTextEditor: events.activeEditor.event,
  onDidChangeVisibleTextEditors: events.visibleEditors.event,
  onDidChangeWindowState: events.windowState.event,
  onDidChangeTextEditorSelection: events.selection.event,

  createOutputChannel: (_name: string) => ({
    append: (s: string) => { state.output.push(s); },
    appendLine: (s: string) => { state.output.push(s); },
    show: () => { state.executed.push({ command: 'output.show', args: [] }); },
    hide: () => undefined,
    clear: () => undefined,
    dispose: () => undefined,
  }),

  createStatusBarItem: () => {
    const item = {
      text: '',
      tooltip: undefined as unknown,
      command: undefined as unknown,
      name: '',
      visible: false,
      show() { item.visible = true; },
      hide() { item.visible = false; },
      dispose() { item.visible = false; },
    };
    state.statusBarItems.push(item);
    return item;
  },

  setStatusBarMessage: (text: string) => {
    state.statusMessages.push(text);
    return new Disposable(() => undefined);
  },

  createTextEditorDecorationType: (options: unknown) => {
    const type = { key: `decoration-${++decorationKey}`, options, dispose: () => undefined };
    decorationTypes.set(type.key, options as Record<string, any>);
    return type;
  },

  // every progress is recorded, with what it reported; `cancel()` presses the Cancel button of a notification
  withProgress: <T>(
    o: { location?: number; title?: string; cancellable?: boolean },
    fn: (
      progress: { report(v: { message?: string }): void },
      token: { isCancellationRequested: boolean; onCancellationRequested: (l: () => void) => Disposable },
    ) => Promise<T>,
  ) => {
    const listeners: (() => void)[] = [];

    const token = {
      isCancellationRequested: false,
      onCancellationRequested: (l: () => void) => {
        listeners.push(l);
        return new Disposable(() => undefined);
      },
    };

    const shown: ShownProgress = {
      title: o.title ?? '',
      location: o.location,
      cancellable: !!o.cancellable,
      reports: [],
      done: false,
      cancel: () => {
        token.isCancellationRequested = true;
        for (const l of listeners) {
          l();
        }
      },
    };

    state.progress.push(shown);

    return fn({
      report: v => {
        if (v?.message) {
          shown.reports.push(v.message);
        }
      },
    }, token).finally(() => { shown.done = true; });
  },

  showInformationMessage: (text: string, ...rest: unknown[]) => message('info', text, rest),
  showWarningMessage: (text: string, ...rest: unknown[]) => message('warning', text, rest),
  showErrorMessage: (text: string, ...rest: unknown[]) => message('error', text, rest),

  async showQuickPick(
    itemsOrPromise: unknown,
    options: { title?: string; placeHolder?: string; canPickMany?: boolean } = {},
  ): Promise<unknown> {
    const items = (await itemsOrPromise) as (string | { label: string; kind?: number })[];
    const label = (i: string | { label: string }) => (typeof i === 'string' ? i : i.label);
    const pickable = items.filter(i => typeof i === 'string' || i.kind !== QuickPickItemKind.Separator);
    const shown = record({
      kind: 'quickPick',
      title: options.title ?? options.placeHolder ?? '',
      items: pickable.map(i => plain(label(i))),
    });

    if (!ui.answers.length) {
      return undefined;
    }

    const a = ui.answers.shift();
    shown.answer = a;
    if (a === undefined) {
      return undefined;
    }
    if (typeof a === 'function') {
      return a({ items: pickable, options });
    }

    const find = (x: string | RegExp) => {
      const it = pickable.find(i => matches(label(i), x));
      if (!it) {
        throw new Error(`Quick pick "${shown.title}" has no item ${x}; items: ${shown.items.join(' | ')}`);
      }
      return it;
    };

    if (Array.isArray(a)) {
      return a.map(find);
    }
    if (typeof a === 'string' || a instanceof RegExp) {
      return options.canPickMany ? [find(a)] : find(a);
    }
    if (!(a instanceof Uri) && a.pick !== undefined) {
      return find(a.pick);
    }

    return undefined;
  },

  async showInputBox(
    options: { title?: string; prompt?: string; value?: string; placeHolder?: string; validateInput?: (s: string) => unknown } = {},
  ): Promise<string | undefined> {
    const shown = record({
      kind: 'input',
      title: options.title ?? options.prompt ?? options.placeHolder ?? '',
      items: [],
      value: options.value,
      ...(options.title && options.prompt ? { prompt: options.prompt } : {}),
    });

    if (!ui.answers.length) {
      return undefined;
    }

    const a = ui.answers.shift();
    shown.answer = a;
    if (a === undefined) {
      return undefined;
    }

    const value = typeof a === 'function'
      ? String(a(options))
      : typeof a === 'string'
        ? a
        : typeof a === 'object' && !Array.isArray(a) && !(a instanceof RegExp) && !(a instanceof Uri)
          ? a.value ?? ''
          : String(a);

    const invalid = validationText(await options.validateInput?.(value));
    if (invalid) {
      shown.detail = `invalid: ${invalid}`;
      return undefined;
    }

    return value;
  },

  createQuickPick: () => new QuickPick(),
  createInputBox: () => new InputBox(),

  async showOpenDialog(options: { title?: string } = {}): Promise<Uri[] | undefined> {
    const shown = record({ kind: 'openDialog', title: options.title ?? '', items: [] });
    const a = ui.answers.shift();
    shown.answer = a;
    return a instanceof Uri ? [a] : typeof a === 'string' ? [Uri.file(a)] : undefined;
  },

  async showSaveDialog(options: { title?: string; defaultUri?: Uri } = {}): Promise<Uri | undefined> {
    const shown = record({ kind: 'saveDialog', title: options.title ?? '', items: [], value: options.defaultUri?.fsPath });
    const a = ui.answers.shift();
    shown.answer = a;
    return a instanceof Uri ? a : typeof a === 'string' ? Uri.file(a) : undefined;
  },

  async showTextDocument(
    docOrUri: StubDocument | Uri,
    options: { selection?: Range; viewColumn?: number; preserveFocus?: boolean; diffOriginal?: Uri } = {},
  ): Promise<StubEditor> {
    const doc = docOrUri instanceof Uri ? await openDocument(docOrUri) : docOrUri;
    const editor = makeEditor(doc);
    editor.diffOriginal = options.diffOriginal;

    if (options.viewColumn && options.viewColumn > 0) {
      editor.viewColumn = options.viewColumn;
    }

    if (options.selection) {
      editor.selection = new Selection(options.selection.start, options.selection.end);
      editor.selections = [editor.selection];
    }

    window.visibleTextEditors = window.visibleTextEditors.filter(e => e.document.uri.toString() !== doc.uri.toString()).concat(editor);
    if (!options.preserveFocus || !window.activeTextEditor) {
      window.activeTextEditor = editor;
    }

    events.visibleEditors.fire(window.visibleTextEditors);
    events.activeEditor.fire(window.activeTextEditor);

    return editor;
  },

  registerWebviewViewProvider(id: string, provider: State['viewProviders'] extends Map<string, infer P> ? P : never) {
    state.viewProviders.set(id, provider);
    return new Disposable(() => state.viewProviders.delete(id));
  },

  registerTreeDataProvider(id: string, provider: unknown) {
    state.treeProviders.set(id, provider);
    return new Disposable(() => state.treeProviders.delete(id));
  },

  createTreeView(id: string, o: { treeDataProvider: unknown }) {
    state.treeProviders.set(id, o.treeDataProvider);
    const view = {
      dispose: () => undefined,
      reveal: async () => undefined,
      onDidChangeSelection: new EventEmitter().event,
      selection: [],
      visible: true,
      badge: undefined as unknown,
    };
    state.treeViews.set(id, view);
    return view;
  },

  registerFileDecorationProvider(provider: { provideFileDecoration(uri: Uri): unknown }) {
    state.decorationProviders.push(provider);
    return new Disposable(() => { state.decorationProviders = state.decorationProviders.filter(p => p !== provider); });
  },

  createWebviewPanel(viewType: string, title: string): StubPanel {
    const panel = new StubPanel(viewType, title);
    state.panels.push(panel);
    return panel;
  },
};

export const commands = {
  registerCommand(id: string, fn: (...args: any[]) => unknown, thisArg?: unknown) {
    state.commands.set(id, thisArg ? fn.bind(thisArg) : fn);
    return new Disposable(() => state.commands.delete(id));
  },

  async executeCommand(id: string, ...args: any[]): Promise<unknown> {
    const fn = state.commands.get(id);
    if (fn) {
      return fn(...args);
    }

    state.executed.push({ command: id, args });

    if (id === 'workbench.action.files.revert') {
      // the active document is read from disk again
      const doc = window.activeTextEditor?.document;
      if (doc?.uri.scheme === 'file') {
        const last = doc.lineCount - 1;
        editDocument(doc, [{ range: new Range(0, 0, last, doc.lineAt(last).text.length), text: fs.readFileSync(doc.uri.fsPath, 'utf8') }]);
        doc.isDirty = false;
      }
    }

    return undefined;
  },

  getCommands: async () => [...state.commands.keys()],
};

export const env = {
  clipboard: { writeText: async (s: string) => { state.clipboard = s; }, readText: async () => state.clipboard },
  openExternal: async (u: Uri) => {
    state.executed.push({ command: 'openExternal', args: [u] });
    return true;
  },
  remoteName: undefined as string | undefined, appName: 'Stub', language: 'en', machineId: 'stub', uiKind: 1,
};

/** A source control an extension registered; `original` asks its quick diff for the original of a file. */
export interface StubSourceControl {
  id: string; label: string; rootUri?: Uri; count?: number; disposed: boolean;
  inputBox: { value: string; visible: boolean };
  quickDiffProvider?: { provideOriginalResource(uri: Uri): unknown };
  dispose(): void;
}

export const scm = {
  createSourceControl(id: string, label: string, rootUri?: Uri): StubSourceControl {
    const control: StubSourceControl = {
      id, label, rootUri, disposed: false,
      inputBox: { value: '', visible: true },
      dispose: () => { control.disposed = true; },
    };
    state.sourceControls.push(control);
    return control;
  },
};

export const extensions = {
  all: [] as unknown[], onDidChange: events.extensions.event,
  getExtension: (id: string) => (extensions.all as { id?: string }[]).find(e => e.id === id),
};

export const languages = {
  registerHoverProvider(_selector: unknown, provider: State['hoverProviders'][number]) {
    state.hoverProviders.push(provider);
    return new Disposable(() => { state.hoverProviders = state.hoverProviders.filter(p => p !== provider); });
  },

  registerCodeLensProvider(_selector: unknown, provider: State['codeLensProviders'][number]) {
    state.codeLensProviders.push(provider);
    return new Disposable(() => { state.codeLensProviders = state.codeLensProviders.filter(p => p !== provider); });
  },

  setTextDocumentLanguage: async (doc: StubDocument, languageId: string) => {
    doc.languageId = languageId;
    return doc;
  },

  getLanguages: async () => [] as string[],
};

export const version = '1.90.0';
