import * as vscode from 'vscode';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

let log: ((line: string) => void) | undefined;
let known: Promise<boolean> | undefined;

/** Called when the extension is activated: what a window answered before does not count for this one. */
export function initTrash(logger: (line: string) => void): void {
  log = logger;
  known = undefined;
}

/**
 * Whether files can be moved to the trash in this window. A desktop window has one for the local disk; a
 * remote window (WSL, dev container, SSH) and VS Code in the browser have none. That depends on the window
 * alone and is asked once, when it is first needed. A single file may still fail to go there.
 */
export function hasTrash(): Promise<boolean> {
  known ??= probe();
  return known;
}

/**
 * The API does not tell, so a file that does not exist is deleted through the trash: VS Code refuses that
 * for a file system without one before it looks at the file, and says that there is no such file otherwise.
 */
async function probe(): Promise<boolean> {
  const missing = path.join(os.tmpdir(), `idem-git-trash-probe-${randomUUID()}`);
  let answer = 'no error';
  let found = true;

  try {
    await vscode.workspace.fs.delete(vscode.Uri.file(missing), { useTrash: true, recursive: false });
  } catch (e) {
    found = e instanceof vscode.FileSystemError && e.code === 'FileNotFound';
    answer = e instanceof vscode.FileSystemError ? `${e.code}: ${e.message}` : String(e);
  }

  log?.(`Trash: ${found ? 'there is one' : 'there is none'} in this window (deleting the missing file ${missing} through it answered "${answer}")`);
  return found;
}
