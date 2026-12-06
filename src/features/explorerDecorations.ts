// The status of the files in the Explorer, on the editor tabs and wherever else VS Code shows a file: colour
// and badge of a changed file, and the colour of the folders it is in. The built-in Git extension does that
// while it is on, and this does it while it is off.
import * as vscode from 'vscode';
import { Repository } from '../git/repository';
import { Change, FileStatus, STATUS_BADGES } from '../common/types';
import { RepoManager } from '../repos/repoManager';
import { builtinGitEnabled } from './builtinGit';

/** In the colours of the lists of changes. */
const COLORS: Record<FileStatus, string> = {
  modified: 'idemGit.modifiedFileForeground',
  added: 'idemGit.addedFileForeground',
  deleted: 'gitDecoration.deletedResourceForeground',
  renamed: 'idemGit.renamedFileForeground',
  copied: 'idemGit.addedFileForeground',
  untracked: 'idemGit.untrackedFileForeground',
  conflict: 'gitDecoration.conflictingResourceForeground',
  ignored: 'gitDecoration.ignoredResourceForeground',
};

/** What was last told about a repository; both lists are replaced, never changed, when the status is read. */
interface Shown { changes: Change[]; ignored: string[]; byPath: Map<string, Change>; }

export class ExplorerDecorations implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri[] | undefined>();
  readonly onDidChangeFileDecorations = this.emitter.event;
  private readonly shown = new Map<Repository, Shown>();
  private readonly disposables: vscode.Disposable[] = [];
  private on = false;

  constructor(private readonly repos: RepoManager) {
    this.disposables.push(
      this.emitter,
      vscode.window.registerFileDecorationProvider(this),
      repos.onDidChange(() => this.sync()),
      vscode.extensions.onDidChange(() => this.sync()),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('git.enabled')) {
          this.sync();
        }
      }),
    );

    this.sync();
  }

  dispose(): void {
    this.disposables.forEach(d => d.dispose());
  }

  /** Tells VS Code which files to ask for again: the ones whose status is another now. */
  private sync(): void {
    // two sources would give every changed file two badges
    const on = !builtinGitEnabled();
    let all = on !== this.on;
    this.on = on;
    const changed: vscode.Uri[] = [];

    for (const repo of [...this.shown.keys()]) {
      if (on && this.repos.repositories.includes(repo)) {
        continue;
      }

      this.shown.delete(repo);
      all = true;
    }

    for (const repo of on ? this.repos.repositories : []) {
      const was = this.shown.get(repo);
      if (was?.changes === repo.changes && was.ignored === repo.ignored) {
        continue;
      }

      const byPath = new Map(repo.changes.map(c => [c.path, c]));
      this.shown.set(repo, { changes: repo.changes, ignored: repo.ignored, byPath });

      // what is ignored is not listed file by file
      if (!was || was.ignored !== repo.ignored) {
        all ||= !!was?.ignored.length || repo.ignored.length > 0;
      }

      for (const p of new Set([...(was?.byPath.keys() ?? []), ...byPath.keys()])) {
        if (was?.byPath.get(p)?.status !== byPath.get(p)?.status) {
          changed.push(vscode.Uri.file(repo.abs(p)));
        }
      }
    }

    if (all) {
      this.emitter.fire(undefined);
      changed.length = 0;
      for (const [repo, { byPath }] of this.shown) {
        for (const p of byPath.keys()) {
          changed.push(vscode.Uri.file(repo.abs(p)));
        }
      }
    }

    // VS Code asks for the files it is told of, shown or not: that is how it knows of the changes in a closed folder
    if (changed.length) {
      this.emitter.fire(changed);
    }
  }

  /** VS Code asks this for every file and folder it shows: it must not cost more than a lookup. */
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (!this.on || uri.scheme !== 'file') {
      return undefined;
    }

    // a file of a repository inside this one is that repository's
    const repo = this.repos.forUri(uri);
    const rel = repo?.rel(uri.fsPath);
    if (!repo || !rel || rel === '.git' || rel.startsWith('.git/')) {
      return undefined;
    }

    const status = this.shown.get(repo)?.byPath.get(rel)?.status ?? (repo.isIgnored(rel) ? 'ignored' : undefined);
    if (!status) {
      return undefined;
    }

    const d = STATUS_BADGES[status];
    // the folders of a changed file take its colour; a folder is not ignored because a file in it is
    return { badge: d.badge, tooltip: d.tooltip, color: new vscode.ThemeColor(COLORS[status]), propagate: status !== 'ignored' };
  }
}
