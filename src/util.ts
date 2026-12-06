import * as vscode from 'vscode';
import * as crypto from 'node:crypto';

export function nonce(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Truncates a branch name for use inside menu labels (40 chars). */
export function q(name: string): string {
  return `'${name.length > 40 ? name.slice(0, 39) + '…' : name}'`;
}

/**
 * VS Code's *Workbench › List: Open Mode*: whether a click on a file in a list opens it, or only a double
 * click. The views VS Code draws follow it by themselves; our pages are told (see webview/shared/tree.ts).
 */
export function listOpenMode(): 'singleClick' | 'doubleClick' {
  return vscode.workspace.getConfiguration('workbench.list').get<string>('openMode') === 'doubleClick' ? 'doubleClick' : 'singleClick';
}

export function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, script: string, title: string, iconTheme?: unknown): string {
  const n = nonce();
  const media = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', ...p));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${n}'; img-src ${webview.cspSource} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${media('codicons', 'codicon.css')}" rel="stylesheet">
<link href="${media('main.css')}" rel="stylesheet">
<title>${title}</title>
</head>
<body>
<div id="root"></div>
<script nonce="${n}">window.__openMode = ${JSON.stringify(listOpenMode())};</script>
${iconTheme ? `<script nonce="${n}">window.__iconTheme = ${JSON.stringify(iconTheme).replace(/</g, '\\u003c')};</script>\n` : ''}<script nonce="${n}" src="${media('dist', script + '.js')}"></script>
</body>
</html>`;
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let t: NodeJS.Timeout | undefined;

  return (...args: A) => {
    if (t) {
      clearTimeout(t);
    }

    t = setTimeout(() => {
      t = undefined;
      fn(...args);
    }, ms);
  };
}

/** Sanitises user input into a valid branch name (spaces become dashes). */
export function sanitizeBranchName(s: string): string {
  return s.trim().replace(/\s+/g, '-');
}

export function validateRefName(name: string): string | undefined {
  if (!name) {
    return undefined;
  }
  if (name === 'HEAD') {
    return 'HEAD is a reserved keyword';
  }

  // `@` alone is Git's short form of HEAD; no part of the name starts with a dot or ends with ".lock"
  if (name === '@' || /[\s~^:?*\[\\]|\.\.|@\{|^[-/.]|[/.]$|\/\/|\/\.|\.lock(\/|$)/.test(name)) {
    return `Branch name ${name} is not valid`;
  }

  return undefined;
}

/**
 * Merges the logs of several repositories into one list, newest commit first. Every log keeps its own
 * order. The result ends where a log that has more commits runs out: what comes next in it is not known
 * yet, so later commits of the other logs are left for the next page.
 */
export function mergeLogs<T extends { commitDate: number }>(
  logs: { commits: T[]; hasMore: boolean }[],
): { commits: T[]; hasMore: boolean } {
  if (logs.length === 1) {
    return logs[0];
  }

  const pos = logs.map(() => 0);
  const out: T[] = [];
  for (;;) {
    let best = -1;
    for (let i = 0; i < logs.length; i++) {
      const l = logs[i];
      if (pos[i] >= l.commits.length) {
        if (l.hasMore) {
          return { commits: out, hasMore: true };
        }

        continue;
      }

      if (best < 0 || l.commits[pos[i]].commitDate > logs[best].commits[pos[best]].commitDate) {
        best = i;
      }
    }

    if (best < 0) {
      return { commits: out, hasMore: false };
    }

    out.push(logs[best].commits[pos[best]++]);
  }
}

/** The two directions of the messages of a page, with their types (see `protocol.ts`). */
export interface Channel<ToWebview, ToHost> {
  post(m: ToWebview): Thenable<boolean>;
  onMessage(handle: (m: ToHost) => unknown): vscode.Disposable;
}

export function channel<ToWebview, ToHost>(webview: vscode.Webview): Channel<ToWebview, ToHost> {
  return {
    post: m => webview.postMessage(m),
    onMessage: handle => webview.onDidReceiveMessage(handle),
  };
}

/** A message in the status bar that goes away by itself. */
export function status(text: string): void {
  vscode.window.setStatusBarMessage(text, 6000);
}

/** A setting of the extension. */
export function cfg<T>(key: string, def: T): T {
  return vscode.workspace.getConfiguration('idemGit').get<T>(key, def);
}
