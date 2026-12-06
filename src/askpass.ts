import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

let dismissedAt = 0;

/** Whether a credential prompt was dismissed since `since` (Date.now()): git then fails, which is a cancel and not an error. */
export function credentialPromptDismissedSince(since: number): boolean {
  return dismissedAt >= since;
}

/** Starts the credential prompt server and returns the environment git needs to use it. */
export async function setupAskpass(context: vscode.ExtensionContext): Promise<NodeJS.ProcessEnv> {
  const id = crypto.randomBytes(8).toString('hex');
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\idem-git-askpass-${id}` : path.join(os.tmpdir(), `idem-git-askpass-${id}.sock`);

  const server = net.createServer(socket => {
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', async d => {
      data += d;
      if (!data.includes('\n')) {
        return;
      }

      let request = '';
      try {
        request = (JSON.parse(data) as { request: string }).request;
      } catch { /* ignore */ }

      if (/continue connecting/i.test(request)) {
        const c = await vscode.window.showWarningMessage('Git: host authenticity', { modal: true, detail: request }, 'Yes');
        if (!c) {
          dismissedAt = Date.now();
        }

        socket.end(JSON.stringify({ value: c ? 'yes' : 'no' }));
        return;
      }

      const value = await vscode.window.showInputBox({
        title: 'Git Login', prompt: request, ignoreFocusOut: true,
        password: /password|passphrase|token/i.test(request),
      });
      if (value === undefined) {
        dismissedAt = Date.now();
      }

      socket.end(JSON.stringify({ value }));
    });

    socket.on('error', () => undefined);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, resolve);
  });

  context.subscriptions.push({
    dispose: () => {
      server.close();
      if (process.platform !== 'win32') {
        fs.rmSync(pipe, { force: true });
      }
    },
  });

  const dir = context.globalStorageUri.fsPath;
  await fs.promises.mkdir(dir, { recursive: true });
  const main = path.join(context.extensionUri.fsPath, 'dist', 'askpass.js');
  let script: string;
  if (process.platform === 'win32') {
    script = path.join(dir, 'askpass.bat');
    await fs.promises.writeFile(script, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${main}" %*\r\n`);
  } else {
    script = path.join(dir, 'askpass.sh');
    await fs.promises.writeFile(script, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${main}" "$@"\n`, { mode: 0o755 });
  }

  return {
    GIT_ASKPASS: script,
    SSH_ASKPASS: script,
    SSH_ASKPASS_REQUIRE: 'prefer',
    IDEM_GIT_ASKPASS_PIPE: pipe,
    GIT_TERMINAL_PROMPT: '0',
  };
}
