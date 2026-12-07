# Idem Git for VS Code

A VS Code extension for Git: a Commit view, a Git Log with a commit graph, Branches popup, Push dialog, interactive
rebase, merge editor, blame and stash. It looks like VS Code: theme colours, codicons, Quick Picks.

- `src/` — the extension host side. `extension.ts` is the entry and builds `Ctx` (`ctx.ts`: what the commands and
  the views share), `commands.ts` registers the commands, `run.ts` runs a Git operation with progress and reports
  how it went. The folders: `git/` (running Git and reading its output, free of the VS Code API), `repos/` (which
  repositories there are), `actions/` (what the commands do), `views/` (the webview views; `views/dialogs/` has a
  file per dialog), `merge/` (the merge editor and resolving conflicts), `features/` (what is registered once and
  works by itself: blame, change markers, partial commits, askpass, …).
- `src/common/` — what the extension host and the webviews share: `protocol.ts` (the state and the messages
  between the two sides, typed per page as `…ToHost` and `…ToWebview`), `types.ts` (the Git types),
  `repoColor.ts`. Nothing in it may import `vscode` or Node modules: it is bundled into the webviews.
- `webview/` — the webview UIs, one folder per bundle (`commit`, `log`, `push`, `rebase`, `conflicts`, `paths`,
  `repositories`, `remotes`, plus `shared`). The Git Log is a module per pane around `log/state.ts`; a module
  imports only what is below it (state, layout, commits, menu, details, columns, table, toolbar, branches, tabs,
  main), and the few calls upwards go through `panes` of `state.ts`.
- `test/` — `node:test` suites that activate the real extension against a stand-in for the VS Code API
  (`test/stub/vscode.ts`, helpers in `test/harness.ts` and `test/scenarios.ts`) and temporary Git repositories.
- `README.md` (a brief overview for the Marketplace), `CHANGELOG.md` (per version, user-facing wording). Keep
  them in step with a change that users can see. A changelog entry goes under `## Unreleased` at the top (add the
  heading when it is missing), never under a version that has its number already; the heading gets the number
  when the version is made.
- `scratch/` (ignored by Git) — `taskboard` (test repository), `make-taskboard.py`.

## Workflow

1. When asked for a change, make it in a **new worktree** (`git worktree add .claude/worktrees/<name> -b <name>`)
   and test it there.
2. **Commit the changes on the worktree's branch** before asking for feedback. A change made after
   feedback that belongs to an earlier commit of the branch goes **into that commit**: `git commit --amend`
   for the last one, `git commit --fixup <commit>` and `git rebase --autosquash main` for an older one. Only
   a change that stands on its own is a further commit. Keep the commits few: what was asked for together
   is **one commit**, including its tests and its README and changelog entries. Do not split a request into a
   commit per part.
3. Report to the user. For a change with a visual impact, include **screenshots** showing it (see below).
4. When told to commit to `main`, and only then, **rebase the branch's commits onto `main`** (`git rebase main`
   in the worktree) and fast-forward `main` to them (`git merge --ff-only <name>` in `/workdir`). The history
   stays linear: no merge commits, no pull requests. The repository is hosted on GitHub (`origin`); push
   only when asked.
5. After that, remove the worktree and its branch without being asked.

- If the user writes in German, keep responding in English.

## Code style

- The body of an `if`, `else` or loop is always in braces and on its own lines: no `if (x) return;`, no
  `if (a) b(); else c();`. One statement per line.
- Longer functions and tests are grouped into logical blocks with one empty line in between (guards, gathering
  the inputs, the operation, reporting; arrange, act, assert). No empty line after `{` or before `}`.
- Code lines stay under about 140 characters: wrap argument lists, object literals, conditions and chains. A
  line that is long because of a single string or template literal stays.

## Build and test

Node 22 is installed system-wide. From the repository root or a worktree:

```sh
npm run build       # esbuild: dist/extension.js, dist/askpass.js, media/dist/*.js
npm run typecheck   # tsc for the extension and for the webviews
npm test            # builds test/*.test.ts into dist-test/ and runs them with node --test
TEST_ONLY=logView npm test   # only the test files whose name starts with the prefix
npm run package     # production build and .vsix
```

GitHub Actions (`.github/workflows/ci.yml`) runs the typecheck and the tests for every pushed commit and pull
request. A pushed tag `v<version>` (`git tag v0.6.0 && git push origin v0.6.0`, on the commit that gives the
version its number) is packaged after the same checks and becomes a GitHub release with the `.vsix` and the
changelog section of the version. The tag must equal the `version` of `package.json`, and `CHANGELOG.md` needs
a `## <version>` section, or the release job fails.

A worktree has no `node_modules`: symlink it (`ln -s /workdir/node_modules node_modules`) and **add
`node_modules` to the worktree's exclude file** (`echo node_modules >> "$(git rev-parse --git-common-dir)/info/exclude"`).
`.gitignore` has `node_modules/`, which matches directories only, so `git add -A` would commit the symlink,
and merging that into `main` replaces the real `node_modules` of `/workdir` with a symlink to itself
(repair: `git rm --cached node_modules`, `rm node_modules`, `npm ci`). Check `git status` before committing.

## End-to-end testing and screenshots

The extension is run in a real VS Code (the web server build) and driven by headless Chromium through
`playwright-core`. Keep everything of a run in the session scratchpad (`$S` below).

What is installed where:

- **VS Code web server**: `~/.local/vscode-web/vscode-server-linux-x64-web/bin/code-server`. It does not
  survive a container rebuild; download it again (276 MB) with
  `mkdir -p ~/.local/vscode-web && curl -L https://update.code.visualstudio.com/latest/server-linux-x64-web/stable | tar xz -C ~/.local/vscode-web`.
- **Chromium** (headless shell) is in `~/.cache/ms-playwright`, its shared libraries come from the Dockerfile.
- **playwright-core** is not a dependency of the project. Install it into the scratchpad
  (`mkdir $S/pw && cd $S/pw && npm init -y && npm i playwright-core@1.65.1`, the version of the Dockerfile),
  or symlink an install of an earlier session: `ls -d /tmp/claude-1000/-workdir/*/scratchpad/pw`.
- **Test repository**: `python3 scratch/make-taskboard.py <dir>` creates a small web app repository with
  branches made for merge and rebase conflicts in `<dir>` (default `scratch/taskboard`; it deletes and
  rebuilds the folder). Make one per run in the scratchpad, since the tests change it.

Start the server (after `npm run build` in the worktree):

```sh
mkdir -p $S/ext $S/data/data/Machine
ln -sfn /workdir/.claude/worktrees/<name> $S/ext/idem-git.idem-git-0.1.0   # the folder name is arbitrary
echo '{"files.autoSave": "off"}' > $S/data/data/Machine/settings.json
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('127.0.0.1',0));print(s.getsockname()[1])")
~/.local/vscode-web/vscode-server-linux-x64-web/bin/code-server --host 127.0.0.1 --port $PORT \
  --without-connection-token --accept-server-license-terms \
  --extensions-dir $S/ext --server-data-dir $S/data --default-folder $S/repo > $S/server.log 2>&1 &
```

Run it in the background, wait until the port answers, and check `server.log` for `EADDRINUSE`.

Take the screenshots with a script like this (`node $S/shots.js`):

```js
const { chromium } = require('./pw/node_modules/playwright-core');
const S = __dirname, PORT = process.argv[2];
const cmd = async (page, text) => { await page.keyboard.press('F1'); await page.keyboard.type(text); await page.waitForTimeout(900); await page.keyboard.press('Enter'); };
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
  await page.goto(`http://127.0.0.1:${PORT}/?folder=${S}/repo`);
  await page.waitForSelector('.explorer-folders-view .monaco-list-row', { timeout: 60000 });
  await page.waitForTimeout(3000);
  // The folder opens in Restricted Mode, in which the extension is not active: trust it.
  await cmd(page, 'Workspaces: Manage Workspace Trust');
  await page.locator('.workspace-trust-editor .monaco-button', { hasText: /^Trust$/ }).first().click({ timeout: 15000 });
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  if (await page.locator('.monaco-modal-editor-block').count()) await page.keyboard.press('Control+F4');
  await page.waitForTimeout(5000);
  await cmd(page, 'Idem Git: Show Git Log');
  await page.waitForTimeout(4000);
  await cmd(page, 'View: Toggle Maximized Panel');   // the panel is only ~260 px high otherwise
  await page.waitForTimeout(2000);
  // A webview is a nested frame: find it by something it contains.
  const find = async sel => { for (const f of page.frames()) if (await f.locator(sel).count().catch(() => 0)) return f; };
  const log = await find('.log-table');
  await log.getByText('Export tasks as CSV').first().click({ button: 'right' });
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${S}/shot-1-commit-menu.png` });
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
```

Look at every screenshot (Read tool) before showing it, name the files after what they show, and take a
"before" from `main` when the comparison helps. Print what the test asserts on (`innerText()` of a menu, the
notifications in `.notification-list-item-message`, `git log`) so that the result does not rest on the picture alone.

Things that cost time before:

- **Never kill by a broad pattern** such as `code-server` or `server-main.js`: the container's own VS Code
  server matches, and so do the test servers of other Claude sessions. Stop only the own server:
  `pkill -f -- "--server-data-dir $S/data"`.
- **Never use a fixed port.** Other sessions leave test servers running. A second server on a taken port logs
  `EADDRINUSE` but keeps running, and the browser then talks to the other session's server with other code
  (symptom: no "Idem Git" commands in the palette; "Push…" hits the built-in Git and really pushes).
- Without `--host 127.0.0.1` the server may bind to `::1` only.
- Machine settings are read from `<server-data-dir>/data/Machine/settings.json`. The web server auto-saves by
  default, unlike a desktop VS Code, hence `files.autoSave: off`. `"git.path": "/nonexistent/git"` simulates
  a machine without Git.
- An empty workspace folder needs at least one file, or the Explorer selector the script waits for never appears.
- VS Code's own context menus are in the DOM: `.monaco-menu .action-item` (class `disabled`, label in
  `.action-label[aria-label]`); hover the *Git* item to open the submenu, which is the last `.monaco-menu`.
- In this web window the `when` clauses of menus see `resourceScheme == vscode-remote`, not `file`
  (`resourcePath` is still the plain path).
- `editor/title` actions are shown for the focused editor group only, and `vscode.setEditorLayout` always acts
  on the main window.
- Auxiliary editor windows are browser popups (`context.on('page', …)`). Headless Chromium reports
  `document.hasFocus()` as true for every page, so VS Code keeps treating the main window as the active one:
  set `document.hasFocus = () => false` on the main page once the popup opens. Close a popup as the user
  does with `popup.evaluate(() => window.close())`.
- The `hoverMessage` of a decoration shows on the text of its range only, not on its gutter icon.
