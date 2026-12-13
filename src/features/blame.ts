// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the colours of the annotations and the options for names and colours.
//   platform/vcs-impl/src/com/intellij/openapi/vcs/actions/AnnotateToggleAction.java
//   platform/vcs-impl/src/com/intellij/openapi/vcs/actions/AnnotationsSettings.java
//   platform/vcs-impl/src/com/intellij/openapi/vcs/actions/ShortNameType.kt
//   platform/vcs-impl/src/com/intellij/openapi/vcs/actions/ColorMode.java
//   platform/vcs-impl/src/com/intellij/openapi/vcs/actions/AnnotationPresentation.java
// Rewritten in TypeScript and modified for Idem Git.

import * as vscode from 'vscode';
import * as path from 'node:path';
import { Repository } from '../git/repository';
import { BlameLine } from '../common/types';
import { Ctx } from '../ctx';
import { showError } from '../run';
import { openChangeDiff, revTabUri, revUri, SCHEME } from '../content';
import { debounce, shortHash, cfg, status } from '../util';

interface Annotation {
  repo: Repository;
  path: string;
  rev?: string;
  lines: BlameLine[];
}

const ZERO = /^0+$/;

function prettyDate(sec: number): string {
  const d = new Date(sec * 1000);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const t = d.getTime();
  if (t >= today.getTime()) {
    return 'Today';
  }
  if (t >= today.getTime() - 86400_000) {
    return 'Yesterday';
  }

  return d.toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' });
}

function shortenName(name: string, mode: string): string {
  const parts = name.trim().split(/\s+/);
  switch (mode) {
    case 'initials': return parts.map(p => p[0]?.toUpperCase() ?? '').join('');
    case 'firstName': return parts[0];
    case 'lastName': return parts[parts.length - 1];
    default: return name; // fullName (the default)
  }
}

/**
 * A Blame setting. The settings were named `idemGit.annotate.*` once: a value the user has set under the
 * old name counts as long as the new one is not set.
 */
function blameCfg<T>(key: string, def: T): T {
  const conf = vscode.workspace.getConfiguration('idemGit');
  const isSet = (k: string) => {
    const i = conf.inspect(k);
    return !!i && [i.globalValue, i.workspaceValue, i.workspaceFolderValue].some(v => v !== undefined);
  };

  return !isSet(`blame.${key}`) && isSet(`annotate.${key}`) ? conf.get<T>(`annotate.${key}`, def) : conf.get<T>(`blame.${key}`, def);
}

/**
 * The gutter colours, newest to oldest: five theme colours (idemGit.blame.color1 … color5). A decoration can only
 * name a theme colour, so there are no shades between the five.
 */
const PALETTE = [1, 2, 3, 4, 5].map(n => new vscode.ThemeColor(`idemGit.blame.color${n}`));
/** The same colours in an order that sets neighbours apart, for the authors. */
const AUTHOR_PALETTE = [0, 2, 4, 1, 3].map(i => PALETTE[i]);

export class Annotator implements vscode.Disposable {
  private readonly annotations = new Map<string, Annotation>();
  private readonly decoration = vscode.window.createTextEditorDecorationType({});
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly ctx: Ctx) {
    const reblame = debounce((doc: vscode.TextDocument) => void this.reload(doc), 600);
    this.disposables.push(
      this.decoration,
      vscode.window.onDidChangeVisibleTextEditors(eds => eds.forEach(e => this.apply(e))),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (this.annotations.has(e.document.uri.toString())) {
          reblame(e.document);
        }
      }),
      vscode.workspace.onDidCloseTextDocument(d => {
        if (this.annotations.delete(d.uri.toString())) {
          this.updateContext();
        }
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('idemGit.blame') || e.affectsConfiguration('idemGit.annotate')) {
          for (const ed of vscode.window.visibleTextEditors) {
            if (this.annotations.has(ed.document.uri.toString())) {
              void this.reload(ed.document);
            }
          }
        }
      }),
      vscode.languages.registerHoverProvider(
        [{ scheme: 'file' }, { scheme: SCHEME }],
        { provideHover: (doc, pos) => this.hover(doc, pos) },
      ),
    );
  }

  private updateContext(): void {
    const ed = vscode.window.activeTextEditor;
    const lines = (ed && this.annotations.get(ed.document.uri.toString()))?.lines;
    const set = (key: string, value: unknown) => void vscode.commands.executeCommand('setContext', key, value);
    set('idemGit.annotated', !!lines);

    // for the menus of the Explorer and of the tabs, which are about a file that need not be the one in the editor
    set('idemGit.annotatedPaths', [...this.annotations.keys()].map(k => vscode.Uri.parse(k).fsPath));

    // for the gutter menu, which knows the line (1-based) it was opened on: lines without a commit, or without an earlier one
    const numbers = (test: (l: BlameLine) => boolean) => (lines ?? []).flatMap((l, i) => (test(l) ? [i + 1] : []));
    set('idemGit.annotate.uncommittedLines', numbers(l => ZERO.test(l.hash)));
    set('idemGit.annotate.firstRevisionLines', numbers(l => ZERO.test(l.hash) || !l.previous));
  }

  isAnnotated(doc: vscode.TextDocument): boolean { return this.annotations.has(doc.uri.toString()); }

  private locate(doc: vscode.TextDocument): { repo: Repository; path: string; rev?: string } | undefined {
    if (doc.uri.scheme === SCHEME) {
      const q = JSON.parse(doc.uri.query) as { repo: string; rev: string; path: string };
      const repo = this.ctx.repos.byRoot(q.repo);
      return repo && q.rev !== 'empty' ? { repo, path: q.path, rev: q.rev } : undefined;
    }

    if (doc.uri.scheme !== 'file') {
      return undefined;
    }

    const repo = this.ctx.repos.forUri(doc.uri);
    const rel = repo?.rel(doc.uri.fsPath);
    return repo && rel !== undefined ? { repo, path: rel } : undefined;
  }

  async toggle(editor = vscode.window.activeTextEditor): Promise<void> {
    if (!editor) {
      return;
    }

    if (this.isAnnotated(editor.document)) {
      this.close(editor.document.uri);
    } else {
      await this.annotate(editor);
    }
  }

  async annotate(editor = vscode.window.activeTextEditor): Promise<void> {
    if (!editor) {
      return;
    }

    const loc = this.locate(editor.document);
    if (!loc) {
      void vscode.window.showWarningMessage('Blame is not available: the file is not under Git version control');
      return;
    }

    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Loading blame…' },
        () => this.load(editor.document, loc),
      );
    } catch (e) {
      void showError(this.ctx, 'Cannot blame', e);
      return;
    }

    for (const ed of vscode.window.visibleTextEditors) {
      this.apply(ed);
    }

    this.updateContext();
  }

  private async load(doc: vscode.TextDocument, loc: { repo: Repository; path: string; rev?: string }): Promise<void> {
    const moves = blameCfg<'none' | 'file' | 'all'>('detectMovements', 'file');
    const lines = await loc.repo.blame(loc.path, {
      rev: loc.rev,
      contents: loc.rev ? undefined : doc.getText(),
      ignoreWhitespace: blameCfg('ignoreWhitespaces', true),
      detectMoves: moves,
    });

    this.annotations.set(doc.uri.toString(), { ...loc, lines });
  }

  private async reload(doc: vscode.TextDocument): Promise<void> {
    const a = this.annotations.get(doc.uri.toString());
    if (!a) {
      return;
    }

    try {
      await this.load(doc, a);
    } catch {
      return;
    }

    for (const ed of vscode.window.visibleTextEditors) {
      this.apply(ed);
    }

    this.updateContext();
  }

  /** Closes the blame of a document, in every editor that shows it. */
  close(doc = vscode.window.activeTextEditor?.document.uri): void {
    if (!doc) {
      return;
    }

    const key = doc.toString();
    this.annotations.delete(key);

    for (const ed of vscode.window.visibleTextEditors) {
      if (ed.document.uri.toString() === key) {
        ed.setDecorations(this.decoration, []);
      }
    }

    this.updateContext();
  }

  private apply(editor: vscode.TextEditor): void {
    const a = this.annotations.get(editor.document.uri.toString());
    if (!a) {
      return;
    }

    const showDate = blameCfg('showDate', true);
    const showAuthor = blameCfg('showAuthor', true);
    const showRev = blameCfg('showRevision', false);
    const names = blameCfg('names', 'fullName');
    const colors = blameCfg<'order' | 'author' | 'hide'>('colors', 'order');

    // The colours: the commits, newest first, spread over the palette ("Order"), or a colour per
    // author, in the order of their names ("Author"). A file of one commit, or of one author, gets none.
    const committed = a.lines.filter(l => !ZERO.test(l.hash));
    const commits = [...new Map(committed.map(l => [l.hash, l.date]))].sort((x, y) => y[1] - x[1]).map(c => c[0]);
    const authors = [...new Set(committed.map(l => l.author))].sort((x, y) => x.localeCompare(y));
    const newest = commits[0];

    const background = (l: BlameLine): vscode.ThemeColor | undefined => {
      if (colors === 'order' && commits.length > 1) {
        return PALETTE[Math.floor(PALETTE.length * commits.indexOf(l.hash) / commits.length)];
      }
      if (colors === 'author' && authors.length > 1) {
        return AUTHOR_PALETTE[authors.indexOf(l.author) % AUTHOR_PALETTE.length];
      }
      return undefined;
    };

    const texts = a.lines.map(l => {
      if (ZERO.test(l.hash)) {
        return '';
      }

      const parts: string[] = [];
      if (showRev) {
        parts.push(shortHash(l.hash));
      }
      if (showDate) {
        parts.push(prettyDate(l.date));
      }
      if (showAuthor) {
        parts.push(shortenName(l.author, names));
      }

      return parts.join('  ');
    });

    const width = Math.min(40, Math.max(4, ...texts.map(t => t.length)));
    const decos: vscode.DecorationOptions[] = [];
    const n = Math.min(a.lines.length, editor.document.lineCount);
    for (let i = 0; i < n; i++) {
      const l = a.lines[i];
      const uncommitted = ZERO.test(l.hash);
      const bg = uncommitted ? undefined : background(l);
      // the lines of the newest commit stand out
      const last = !uncommitted && l.hash === newest && commits.length > 1;
      const text = texts[i].length > width ? texts[i].slice(0, width - 1) + '…' : texts[i].padEnd(width, ' ');

      decos.push({
        range: new vscode.Range(i, 0, i, 0),
        renderOptions: {
          before: {
            contentText: text.replace(/ /g, ' '),
            color: new vscode.ThemeColor(last ? 'idemGit.blame.lastCommitForeground' : 'idemGit.blame.foreground'),
            backgroundColor: bg,
            margin: '0 1.2em 0 0',
            textDecoration: `none; padding: 0 0.6em; display: inline-block; font-style: normal; font-weight: ${last ? 'bold' : 'normal'}`,
          },
        },
      });
    }

    editor.setDecorations(this.decoration, decos);
  }

  lineInfo(doc: vscode.TextDocument, line: number): { a: Annotation; l: BlameLine } | undefined {
    const a = this.annotations.get(doc.uri.toString());
    const l = a?.lines[line];
    return a && l ? { a, l } : undefined;
  }

  private hover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    if (pos.character !== 0) {
      return undefined;
    }

    const info = this.lineInfo(doc, pos.line);
    if (!info) {
      return undefined;
    }

    const { a, l } = info;
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = true;

    if (ZERO.test(l.hash)) {
      md.appendMarkdown('Not committed yet');
      return new vscode.Hover(md);
    }

    const arg = encodeURIComponent(JSON.stringify([{ repo: a.repo.root, hash: l.hash, path: l.origPath, line: pos.line }]));
    md.appendMarkdown(`commit [${l.hash}](command:idemGit.annotate.showInLog?${arg})\n\n`);
    md.appendMarkdown(`Author: ${escapeMd(l.author)} <${escapeMd(l.email)}>\n\n`);
    md.appendMarkdown(`Date: ${new Date(l.date * 1000).toLocaleString()}\n\n`);
    if (l.origPath !== a.path) {
      md.appendMarkdown(`Path: ${escapeMd(l.origPath)}\n\n`);
    }
    md.appendMarkdown(`${escapeMd(l.subject)}\n\n---\n\n`);
    md.appendMarkdown([
      `[Show Diff](command:idemGit.annotate.showDiff?${arg})`,
      `[Copy Commit Hash](command:idemGit.annotate.copyRevision?${arg})`,
      `[Blame Commit](command:idemGit.annotate.annotateRevision?${arg})`,
      l.previous ? `[Blame Previous Commit](command:idemGit.annotate.annotatePrevious?${arg})` : '',
    ].filter(Boolean).join(' &nbsp;|&nbsp; '));

    return new vscode.Hover(md);
  }

  private async openRevision(repo: Repository, rev: string, relPath: string, line: number): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(revTabUri(repo, rev, relPath));
    const editor = await vscode.window.showTextDocument(doc, { preview: true });
    const pos = new vscode.Position(Math.min(line, doc.lineCount - 1), 0);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    await this.annotate(editor);
  }

  register(): vscode.Disposable[] {
    interface Arg { repo: string; hash: string; path: string; line: number }

    /** Resolves the argument from a hover link, or from the cursor line when invoked from a menu. */
    const resolve = (arg?: Arg): { repo: Repository; l: BlameLine; line: number } | undefined => {
      const ed = vscode.window.activeTextEditor;

      if (arg && typeof arg === 'object' && 'hash' in arg) {
        const repo = this.ctx.repos.byRoot(arg.repo);
        const info = ed && this.lineInfo(ed.document, arg.line);
        if (repo && info) {
          return { repo, l: info.l, line: arg.line };
        }
      }

      if (!ed) {
        return undefined;
      }

      const line = typeof (arg as any)?.lineNumber === 'number' ? (arg as any).lineNumber - 1 : ed.selection.active.line;
      const info = this.lineInfo(ed.document, line);
      if (!info) {
        return undefined;
      }

      // the editor's own context menu does not know the line when it opens, so its entries cannot be disabled
      if (ZERO.test(info.l.hash)) {
        status('This line is not committed yet');
        return undefined;
      }

      return { repo: info.a.repo, l: info.l, line };
    };

    const reg = (id: string, fn: (...a: any[]) => unknown) => vscode.commands.registerCommand(id, fn);

    return [
      reg('idemGit.annotate', async (arg?: unknown) => {
        // from the Explorer: the file the menu was opened on, which need not be the one in the editor
        const active = vscode.window.activeTextEditor;
        const other = arg instanceof vscode.Uri && arg.toString() !== active?.document.uri.toString();
        await this.toggle(other ? await vscode.window.showTextDocument(arg, { preview: false }) : active);
      }),
      // from the Explorer or a tab: the blame of the file the menu was opened on
      reg('idemGit.closeAnnotations', (arg?: unknown) =>
        this.close(arg instanceof vscode.Uri && this.annotations.has(arg.toString()) ? arg : undefined)),
      reg('idemGit.annotate.copyRevision', async (arg?: Arg) => {
        const r = resolve(arg);
        if (r) {
          await vscode.env.clipboard.writeText(r.l.hash);
          status(`Copied ${shortHash(r.l.hash)}`);
        }
      }),
      reg('idemGit.annotate.showInLog', (arg?: Arg) => {
        const r = resolve(arg);
        if (r) {
          this.ctx.revealInLog(r.repo, r.l.hash);
        }
      }),
      reg('idemGit.annotate.showDiff', async (arg?: Arg) => {
        const r = resolve(arg);
        if (!r) {
          return;
        }
        const prev = r.l.previous;
        await openChangeDiff(
          r.repo,
          {
            path: r.l.origPath,
            oldPath: prev && prev.path !== r.l.origPath ? prev.path : undefined,
            status: prev ? 'modified' : 'added',
          },
          prev?.hash,
          r.l.hash,
          { title: `${path.posix.basename(r.l.origPath)} (${prev ? shortHash(prev.hash) : 'added'} ↔ ${shortHash(r.l.hash)})` },
        );
      }),
      reg('idemGit.annotate.annotateRevision', async (arg?: Arg) => {
        const r = resolve(arg);
        if (r) {
          await this.openRevision(r.repo, r.l.hash, r.l.origPath, r.l.origLine - 1);
        }
      }),
      reg('idemGit.annotate.annotatePrevious', async (arg?: Arg) => {
        const r = resolve(arg);
        if (r?.l.previous) {
          await this.openRevision(r.repo, r.l.previous.hash, r.l.previous.path, r.l.origLine - 1);
        } else if (r) {
          void vscode.window.showInformationMessage('This line was added in the first commit of the file');
        }
      }),
    ];
  }

  dispose(): void { this.disposables.forEach(d => d.dispose()); }
}

function escapeMd(s: string): string {
  return s.replace(/[\\`*_{}[\]()#+\-.!<>|]/g, '\\$&');
}
