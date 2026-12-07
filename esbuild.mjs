import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');
const test = process.argv.includes('--test');

const common = { bundle: true, minify: production, sourcemap: !production, logLevel: 'info' };

const configs = test
  ? [{
      // TEST_OUT / TEST_ONLY (a file name prefix) allow building a subset into another folder
      ...common, platform: 'node', format: 'cjs', target: 'node20', outdir: process.env.TEST_OUT ?? 'dist-test',
      entryPoints: readdirSync('test').filter(f => f.endsWith('.test.ts') && f.startsWith(process.env.TEST_ONLY ?? '')).map(f => `test/${f}`),
      // the extension runs against a stand-in for the VS Code API
      alias: { vscode: './test/stub/vscode.ts' },
    }]
  : [
      { ...common, platform: 'node', format: 'cjs', target: 'node20', external: ['vscode'],
        entryPoints: { extension: 'src/extension.ts', askpass: 'src/features/askpassMain.ts' },
        outdir: 'dist' },
      { ...common, platform: 'browser', format: 'iife', target: 'es2022',
        entryPoints: { commit: 'webview/commit/main.ts', changes: 'webview/changes/main.ts', log: 'webview/log/main.ts', push: 'webview/push/main.ts',
                       rebase: 'webview/rebase/main.ts', conflicts: 'webview/conflicts/main.ts', paths: 'webview/paths/main.ts',
                       repositories: 'webview/repositories/main.ts', remotes: 'webview/remotes/main.ts' },
        outdir: 'media/dist' },
    ];

if (!test) {
  mkdirSync('media/codicons', { recursive: true });
  cpSync('node_modules/@vscode/codicons/dist/codicon.css', 'media/codicons/codicon.css');
  cpSync('node_modules/@vscode/codicons/dist/codicon.ttf', 'media/codicons/codicon.ttf');
  // The font is CC BY 4.0 (LICENSE), the style sheet MIT (LICENSE-CODE): both texts go with the copies.
  cpSync('node_modules/@vscode/codicons/LICENSE', 'media/codicons/LICENSE');
  cpSync('node_modules/@vscode/codicons/LICENSE-CODE', 'media/codicons/LICENSE-CODE');
}

if (watch) {
  for (const c of configs) {
    (await esbuild.context(c)).watch();
  }
} else {
  await Promise.all(configs.map(c => esbuild.build(c)));
}
