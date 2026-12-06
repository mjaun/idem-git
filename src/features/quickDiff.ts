// The change markers in the gutter of the editor (VS Code's "quick diff") and the view that opens from them.
// VS Code draws them for whoever names the original of a file; the built-in Git extension does that while it
// is on, and this does it while it is off. The original is the file in HEAD: there is no staging area here.
import * as vscode from 'vscode';
import { Repository } from '../git/repository';
import { RepoManager } from '../repos/repoManager';
import { RevisionContentProvider, revUri } from '../content';
import { builtinGitEnabled } from './builtinGit';

export class QuickDiff implements vscode.Disposable {
  /** A quick diff can only be offered by a source control: one per repository, with nothing else in it. */
  private readonly controls = new Map<Repository, vscode.SourceControl>();
  /** The commit the originals that were handed out are of. */
  private readonly heads = new Map<Repository, string | undefined>();
  private readonly originals = new Map<Repository, Map<string, vscode.Uri>>();
  /** Per path whether HEAD has the file. */
  private readonly inHead = new Map<Repository, Map<string, Promise<boolean>>>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly repos: RepoManager, private readonly content: RevisionContentProvider) {
    this.disposables.push(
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
    for (const repo of [...this.controls.keys()]) {
      this.drop(repo);
    }
  }

  private drop(repo: Repository): void {
    this.controls.get(repo)?.dispose();
    for (const m of [this.controls, this.heads, this.originals, this.inHead]) {
      m.delete(repo);
    }
  }

  private sync(): void {
    // two sources would mark every change twice (against the index and against HEAD)
    const on = !builtinGitEnabled();
    for (const repo of [...this.controls.keys()]) {
      if (!on || !this.repos.repositories.includes(repo)) {
        this.drop(repo);
      }
    }

    if (!on) {
      return;
    }

    for (const repo of this.repos.repositories) {
      // not before the status is there: what is asked then (is the file new, was it renamed) could not be answered
      if (!this.controls.has(repo) && repo.statusLoaded) {
        this.add(repo);
      }

      if (this.controls.has(repo) && this.heads.get(repo) !== repo.head.hash) {
        this.headMoved(repo);
      }
    }
  }

  private add(repo: Repository): void {
    const control = vscode.scm.createSourceControl('idem-git', 'Idem Git', vscode.Uri.file(repo.root));
    control.inputBox.visible = false;
    control.count = 0;
    control.quickDiffProvider = { provideOriginalResource: uri => this.original(repo, uri) };
    this.controls.set(repo, control);
    this.heads.set(repo, repo.head.hash);
  }

  /** The files in HEAD are others now: the originals VS Code holds are read again. */
  private headMoved(repo: Repository): void {
    this.heads.set(repo, repo.head.hash);
    this.inHead.delete(repo);
    for (const uri of this.originals.get(repo)?.values() ?? []) {
      this.content.refresh(uri);
    }
  }

  /** VS Code asks this again whenever it compares, that is on every edit: it must not cost a git process each time. */
  private async original(repo: Repository, uri: vscode.Uri): Promise<vscode.Uri | undefined> {
    // a file of a repository inside this one is that repository's
    if (uri.scheme !== 'file' || this.repos.forUri(uri) !== repo) {
      return undefined;
    }

    const rel = repo.rel(uri.fsPath);
    if (!rel || repo.isIgnored(rel)) {
      return undefined;
    }

    const change = repo.changes.find(c => c.path === rel);
    if (change?.status === 'untracked' || change?.status === 'added') {
      return undefined;
    }

    const path = change?.oldPath ?? rel;
    // an untracked file the status does not list yet would be marked as added from top to bottom
    const known = this.inHead.get(repo) ?? new Map<string, Promise<boolean>>();
    this.inHead.set(repo, known);
    let has = known.get(path);
    if (!has) {
      known.set(path, has = repo.run(['cat-file', '-e', `HEAD:${path}`], { silent: true }).then(() => true, () => false));
    }

    if (!await has) {
      return undefined;
    }

    const original = revUri(repo, 'HEAD', path);
    const handed = this.originals.get(repo) ?? new Map<string, vscode.Uri>();
    this.originals.set(repo, handed);
    handed.set(original.toString(), original);

    return original;
  }
}
