import * as vscode from 'vscode';
import { Changelist } from './protocol';
import { Emitter } from './git/repository';

interface Stored {
  lists: Changelist[];
  /** key: `${repoRoot}\n${path}` -> changelist id */
  files: Record<string, string>;
  /**
   * Files of a non-active list whose changes went away without being committed or discarded here (they were
   * stashed or shelved, by hand or for a pull or checkout): when they are changed again they are back in
   * their list instead of the active one.
   */
  parked?: Record<string, string>;
}

/** More parked files than this are not remembered (the oldest go first). */
const MAX_PARKED = 2000;

const KEY = 'ideaGit.changelists';
export const DEFAULT_LIST_NAME = 'Changes';

/**
 * IDEA-style changelists: named groups of local changes. New changes land in the active list;
 * a file stays in its list for as long as it is modified.
 */
export class ChangelistManager {
  private data: Stored;
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly memento: vscode.Memento) {
    const stored = memento.get<Stored>(KEY);
    this.data = stored?.lists?.length
      ? stored
      : { lists: [{ id: 'default', name: DEFAULT_LIST_NAME, active: true }], files: {} };
    if (!this.data.lists.some(l => l.active)) this.data.lists[0].active = true;
  }

  get lists(): Changelist[] { return this.data.lists; }
  get active(): Changelist { return this.data.lists.find(l => l.active) ?? this.data.lists[0]; }

  private key(repo: string, path: string): string { return `${repo}\n${path}`; }

  private save(fire = true): void {
    void this.memento.update(KEY, this.data);
    if (fire) this.emitter.fire();
  }

  /** Returns the changelist id for a changed file, assigning it to the active list when first seen. */
  listOf(repo: string, path: string): string {
    const k = this.key(repo, path);
    const id = this.data.files[k];
    if (id && this.data.lists.some(l => l.id === id)) return id;
    const parked = this.data.parked?.[k];
    if (parked) delete this.data.parked![k];
    return (this.data.files[k] = parked && this.data.lists.some(l => l.id === parked) ? parked : this.active.id);
  }

  /** Files whose changes were committed or discarded: they are in no list any more, also when they change again. */
  private readonly settled = new Set<string>();
  forget(repo: string, paths: Iterable<string>): void {
    for (const p of paths) {
      const k = this.key(repo, p);
      this.settled.add(k);
      if (this.data.parked?.[k]) { delete this.data.parked[k]; this.save(false); }
    }
  }

  /** Forgets files of a repository that are no longer changed. */
  prune(repo: string, changedPaths: Set<string>): void {
    let dirty = false;
    const prefix = repo + '\n';
    for (const k of Object.keys(this.data.files)) {
      if (k.startsWith(prefix) && !changedPaths.has(k.slice(prefix.length))) {
        const id = this.data.files[k];
        delete this.data.files[k];
        if (id !== this.active.id && !this.settled.has(k) && this.data.lists.some(l => l.id === id)) {
          const parked = (this.data.parked ??= {});
          delete parked[k]; // the newest last
          parked[k] = id;
          const keys = Object.keys(parked);
          for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PARKED))) delete parked[old];
        }
        dirty = true;
      }
    }
    for (const k of [...this.settled]) if (k.startsWith(prefix)) this.settled.delete(k);
    if (dirty) this.save(false);
  }

  persist(): void { this.save(false); }

  create(name: string, comment?: string, makeActive = false): Changelist {
    const list: Changelist = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, comment, active: false };
    this.data.lists.push(list);
    if (makeActive) this.setActive(list.id);
    else this.save();
    return list;
  }

  edit(id: string, name: string, comment?: string): void {
    const l = this.data.lists.find(x => x.id === id);
    if (!l) return;
    l.name = name;
    l.comment = comment;
    this.save();
  }

  setActive(id: string): void {
    for (const l of this.data.lists) l.active = l.id === id;
    this.save();
  }

  /** Deletes a list; its files move to the active list (or the first remaining one). */
  remove(id: string): void {
    if (this.data.lists.length <= 1) return;
    const wasActive = this.active.id === id;
    this.data.lists = this.data.lists.filter(l => l.id !== id);
    if (wasActive) this.data.lists[0].active = true;
    const target = this.active.id;
    for (const [k, v] of Object.entries(this.data.files)) if (v === id) this.data.files[k] = target;
    for (const [k, v] of Object.entries(this.data.parked ?? {})) if (v === id) delete this.data.parked![k];
    this.save();
  }

  move(files: { repo: string; path: string }[], id: string): void {
    for (const f of files) {
      this.data.files[this.key(f.repo, f.path)] = id;
      delete this.data.parked?.[this.key(f.repo, f.path)];
    }
    this.save();
  }

  /** Removes empty non-active lists except the default one (after commit, like IDEA). */
  removeIfEmpty(id: string, isEmpty: boolean): void {
    const l = this.data.lists.find(x => x.id === id);
    if (l && isEmpty && !l.active && l.id !== 'default') this.remove(id);
  }
}
