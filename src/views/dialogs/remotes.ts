// The Git Remotes dialog.
import * as vscode from 'vscode';
import { Ctx } from '../../ctx';
import { run, showError } from '../../run';
import { Repository } from '../../git/repository';
import { channel, status } from '../../util';
import { RemotesToHost, RemotesToWebview } from '../../common/protocol';
import { createPanel } from './panel';

let remotesPanel: { panel: vscode.WebviewPanel; show(repo: Repository): void } | undefined;

/** Why a remote cannot be named so, if it cannot. */
function remoteNameError(name: string, others: string[]): string | undefined {
  if (!name) {
    return 'Enter the name of the remote';
  }
  if (!/^[\w.-]+$/.test(name) || name.startsWith('.') || name.startsWith('-') || name.endsWith('.')
    || name.includes('..') || name.endsWith('.lock')) {
    return 'Invalid remote name';
  }

  return others.includes(name) ? `Remote '${name}' already exists` : undefined;
}

/**
 * "Git Remotes": the remotes of a repository with their URLs, to add, edit and remove them. There is one
 * such window: opened for another repository it shows that one.
 */
export function showRemotesDialog(ctx: Ctx, repo: Repository): void {
  if (remotesPanel) {
    remotesPanel.show(repo);
    return;
  }

  const several = () => ctx.repos.repositories.length > 1;
  const titleOf = () => (several() ? `Git Remotes of ${repo.name}` : 'Git Remotes');
  const panel = createPanel(ctx, 'idemGit.remotes', titleOf(), 'remotes');
  const page = channel<RemotesToWebview, RemotesToHost>(panel.webview);
  let disposed = false;
  let ready = false;
  let sent = 0;

  /** `reset`: the page starts anew, for the repository it is opened for. */
  const send = async (reset = false) => {
    const n = ++sent;
    const remotes = await repo.remoteUrls().catch(() => []);

    // a later request has the newer list
    if (disposed || n !== sent) {
      return;
    }

    panel.title = titleOf();
    await page.post({ type: 'state', reset, repo: several() ? repo.name : undefined, remotes });
  };

  const self = remotesPanel = {
    panel,
    show(other: Repository) {
      const changed = other !== repo;
      repo = other;
      panel.reveal();
      if (changed && ready) {
        void open().catch(() => undefined);
      }
    },
  };

  const sub = ctx.repos.onDidChange(e => {
    // the repository of the window is no longer one of the extension's
    if (!ctx.repos.repositories.includes(repo)) {
      panel.dispose();
    } else if (ready && (!e.repo || e.repo === repo)) {
      void send();
    }
  });

  panel.onDidDispose(() => {
    disposed = true;
    sub.dispose();
    if (remotesPanel === self) {
      remotesPanel = undefined;
    }
  });

  /** Asks for name and URL, one after the other; `cur` is the remote that is edited. */
  const ask = async (cur?: { name: string; fetchUrl: string }) => {
    const remotes = await repo.remoteUrls();
    const others = remotes.map(r => r.name).filter(n => n !== cur?.name);
    const title = cur ? `Edit Remote '${cur.name}'` : 'Define Remote';

    // the first remote of a repository is "origin" by convention
    const name = (await vscode.window.showInputBox({
      title,
      prompt: 'Name',
      value: cur?.name ?? (remotes.length ? '' : 'origin'),
      validateInput: v => remoteNameError(v.trim(), others),
    }))?.trim();
    if (!name) {
      return;
    }

    const url = (await vscode.window.showInputBox({
      title,
      prompt: 'URL',
      value: cur?.fetchUrl,
      placeHolder: 'https://example.com/repository.git',
      validateInput: v => (v.trim() ? undefined : 'Enter the URL of the remote'),
    }))?.trim();
    if (!url) {
      return;
    }

    if (!cur) {
      const r = await run(ctx, repo, 'Adding remote…', () => repo.run(['remote', 'add', name, url]), {
        failTitle: 'Could not add remote',
      });
      if (r.ok) {
        status(`Added remote ${name}`);
      }
    } else if (name !== cur.name || url !== cur.fetchUrl) {
      await run(ctx, repo, 'Changing remote…', async () => {
        if (name !== cur.name) {
          await repo.run(['remote', 'rename', cur.name, name]);
        }

        if (url !== cur.fetchUrl) {
          await repo.run(['remote', 'set-url', name, url]);
        }
      }, { failTitle: 'Could not change remote' });
    }

    await send();
    if (!disposed) {
      await page.post({ type: 'select', name });
    }
  };

  /** Shows the remotes of the repository. Nothing to list: what is left to do is to define the first remote. */
  const open = async () => {
    await send(true);
    if (!disposed && !(await repo.remoteUrls()).length) {
      await ask();
    }
  };

  page.onMessage(async m => {
    try {
      switch (m.type) {
        case 'ready':
          ready = true;
          await open();
          break;
        case 'add':
          await ask();
          break;
        case 'edit': {
          const cur = (await repo.remoteUrls()).find(r => r.name === m.name);
          if (cur) {
            await ask(cur);
          } else {
            await send();
          }
          break;
        }
        case 'remove': {
          const name = m.name;
          const ok = await vscode.window.showWarningMessage(
            'Remove Remote',
            { modal: true, detail: `Remove remote ${name}?\n\nIts remote branches go with it.` },
            'Remove',
          );
          if (!ok) {
            break;
          }

          const r = await run(ctx, repo, 'Removing remote…', () => repo.run(['remote', 'remove', name]), {
            failTitle: 'Could not remove remote',
          });
          if (r.ok) {
            status(`Removed remote ${name}`);
          }

          await send();
          break;
        }
        case 'close':
          panel.dispose();
          break;
      }
    } catch (e) {
      void send();
      void showError(ctx, 'Could not change the remotes', e);
    }
  });
}
