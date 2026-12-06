import { spawn } from 'node:child_process';

export interface ExecOptions {
  input?: string | Buffer;
  env?: NodeJS.ProcessEnv;
  /** Exit codes that do not throw (0 always OK). */
  okCodes?: number[];
  /** Do not write the command to the console log. */
  silent?: boolean;
  /** Aborting it kills the git process: the call rejects with an error that `isCancelled` tells. */
  signal?: AbortSignal;
  /**
   * Gets what git writes to stderr while it runs, line by line (a progress line that git keeps rewriting
   * comes with each rewrite). Such a command is also written to the console log as it goes, not when it is over.
   */
  onProgress?: (line: string) => void;
}

/** What a caller hands down to a git command that may take long: the way to stop it and to follow it. */
export type ExecIo = Pick<ExecOptions, 'signal' | 'onProgress'>;

/** The error of a git process that was stopped through its `signal`. */
export function isCancelled(e: unknown): boolean {
  return e instanceof Error && (e.name === 'AbortError' || (e as NodeJS.ErrnoException).code === 'ABORT_ERR');
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {
  constructor(
    public readonly args: string[],
    public readonly code: number,
    public readonly stdout: string,
    public readonly stderr: string,
  ) {
    super(GitError.describe(stdout, stderr, code));
  }

  private static describe(stdout: string, stderr: string, code: number): string {
    const text = failureText(stderr) || failureText(stdout) || stderr.trim() || stdout.trim() || `git exited with code ${code}`;
    return text.replace(/^(error|fatal): /gm, '');
  }
}

/** What git reports while it transfers objects: "remote: Counting objects: 20% (1/5)", "Receiving objects: …", "Rebasing (2/5)". */
const PROGRESS_LINE = /^(remote: )?(Enumerating|Counting|Compressing|Receiving|Resolving|Writing|Unpacking|Checking out|Updating) [\w ]+: +\d+|^(remote: )?Total \d+ \(delta \d+\)|^Delta compression using|^Rebasing \(\d+\/\d+\)|^remote:\s*$/;
/** The list of refs a fetch or push updated (" * [new branch] a -> origin/a", "   1a2b3c4..5d6e7f8  main -> origin/main"), not the rejected ones (" ! "). */
const REF_UPDATE_LINE = /^ [ *+\-t=] .* -> /;

/**
 * What a failed command says about its failure: its output without the hints, the progress of a transfer
 * (`--progress` rewrites one line over and over) and the refs that were updated before it failed. All of that
 * is in the console.
 */
export function failureText(output: string): string {
  return output.split('\n')
    // a line that was rewritten in place counts as what it was last
    .map(l => l.replace(/\r$/, '').split('\r').pop()!.trimEnd())
    .filter(l => l.trim() && !/^hint:/.test(l) && !PROGRESS_LINE.test(l) && !REF_UPDATE_LINE.test(l) && !/^From \S+$/.test(l))
    .join('\n')
    .trim();
}

export type GitLogger = (line: string) => void;

let gitPath = 'git';
let logger: GitLogger | undefined;
let baseEnv: NodeJS.ProcessEnv = {};

export function configureGit(opts: { path?: string | null; logger?: GitLogger; env?: NodeJS.ProcessEnv }): void {
  // null: back to the `git` of the PATH
  if (opts.path !== undefined) {
    gitPath = opts.path || 'git';
  }

  if (opts.logger) {
    logger = opts.logger;
  }

  if (opts.env) {
    baseEnv = opts.env;
  }
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function quote(arg: string): string {
  return /[\s"'\\$]/.test(arg) ? `"${arg.replace(/(["\\$])/g, '\\$1')}"` : arg;
}

/** The version of the Git executable ("2.43.0"); undefined when Git cannot be run at all. */
export function gitVersion(): Promise<string | undefined> {
  return new Promise(resolve => {
    let out = '';
    try {
      const child = spawn(gitPath, ['--version'], { env: { ...process.env, ...baseEnv }, windowsHide: true });
      child.stdout.on('data', d => { out += d; });
      child.on('error', () => resolve(undefined));
      child.on('close', code => resolve(code === 0 ? /(\d+(\.\d+)+)/.exec(out)?.[1] ?? out.trim() : undefined));
    } catch {
      resolve(undefined);
    }
  });
}

/** Runs git and resolves with the result; rejects with GitError on a non-zero exit code. */
export function git(cwd: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const fullArgs = ['-c', 'core.quotepath=false', '-c', 'log.showSignature=false', ...args];
    const started = Date.now();
    const child = spawn(gitPath, fullArgs, {
      cwd,
      env: { ...process.env, ...baseEnv, LC_ALL: 'C', LANG: 'C', GIT_OPTIONAL_LOCKS: '0', ...options.env },
      signal: options.signal,
      windowsHide: true,
      // a command that can be cancelled leads its own process group, so that its helpers can be stopped with it
      detached: !!options.signal && process.platform !== 'win32',
    });

    if (options.signal && process.platform !== 'win32') {
      // git hands a transfer to a helper (git-remote-http, ssh): stopping git alone leaves that one running
      // until the server gives up
      const stopGroup = () => {
        try {
          if (child.pid) {
            process.kill(-child.pid, 'SIGTERM');
          }
        } catch { /* gone already */ }
      };
      options.signal.addEventListener('abort', stopGroup, { once: true });
      child.on('close', () => options.signal?.removeEventListener('abort', stopGroup));
    }

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const command = `[${cwd}] git ${args.map(quote).join(' ')}`;

    // a command that reports its progress is logged while it runs: its lines follow the command
    const live = !!options.onProgress && !options.silent;
    if (live) {
      logger?.(`${timestamp()} ${command}`);
    }

    let pending = '';
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', (d: Buffer) => {
      err.push(d);
      if (!options.onProgress) {
        return;
      }

      // "\r" ends a state of a progress line that git rewrites, "\n" ends a line for good
      const parts = (pending + d.toString('utf8')).split(/(\r\n|\r|\n)/);
      pending = parts.pop() ?? '';
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const text = parts[i].trim();
        if (!text) {
          continue;
        }

        options.onProgress(text);
        if (live && parts[i + 1] !== '\r') {
          logger?.('  ' + text);
        }
      }
    });

    let failed = false;
    child.on('error', e => {
      if (failed) {
        return;
      }

      failed = true;
      if (!options.silent) {
        logger?.(live ? `  ${isCancelled(e) ? 'cancelled' : e.message}` : `${timestamp()} ${command}\n  ${e.message}`);
      }

      reject(e);
    });

    child.on('close', code => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      const exit = code ?? -1;

      if (failed) {
        return; // stopped, or not started: reported already
      }

      if (live) {
        if (pending.trim()) {
          logger?.('  ' + pending.trim());
        }
        logger?.(`  (${Date.now() - started} ms${exit !== 0 && !options.okCodes?.includes(exit) ? `, exit code ${exit}` : ''})`);
      } else if (!options.silent) {
        let line = `${timestamp()} [${cwd}] git ${args.map(quote).join(' ')}  (${Date.now() - started} ms)`;
        const failed = exit !== 0 && !options.okCodes?.includes(exit);
        if (stderr.trim() && (failed || !/^\s*$/.test(stderr))) {
          line += '\n' + stderr.trimEnd().split('\n').map(l => '  ' + l).join('\n');
        }

        logger?.(line);
      }

      if (exit === 0 || options.okCodes?.includes(exit)) {
        resolve({ code: exit, stdout, stderr });
      } else {
        reject(new GitError(args, exit, stdout, stderr));
      }
    });

    if (options.input !== undefined) {
      child.stdin.end(options.input);
    } else {
      child.stdin.end();
    }
  });
}

/** Like git() but returns raw bytes of stdout (for binary file content). */
export function gitBuffer(cwd: string, args: string[], options: Pick<ExecOptions, 'input' | 'env'> = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(gitPath, args, { cwd, env: { ...process.env, ...baseEnv, ...options.env }, windowsHide: true });

    // git may not read all of it (it failed before): that is told by its exit code
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', reject);

    child.on('close', code => {
      if (code === 0) {
        resolve(Buffer.concat(out));
      } else {
        reject(new GitError(args, code ?? -1, '', Buffer.concat(err).toString('utf8')));
      }
    });
  });
}
