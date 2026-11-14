import { spawn } from 'node:child_process';

export interface ExecOptions {
  input?: string | Buffer;
  env?: NodeJS.ProcessEnv;
  /** Exit codes that do not throw (0 always OK). */
  okCodes?: number[];
  /** Do not write the command to the console log. */
  silent?: boolean;
  signal?: AbortSignal;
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
    const text = (stderr.trim() || stdout.trim() || `git exited with code ${code}`)
      .split('\n')
      .filter(l => !/^hint:/.test(l))
      .join('\n');
    return text.replace(/^(error|fatal): /gm, '');
  }
}

export type GitLogger = (line: string) => void;

let gitPath = 'git';
let logger: GitLogger | undefined;
let baseEnv: NodeJS.ProcessEnv = {};

export function configureGit(opts: { path?: string; logger?: GitLogger; env?: NodeJS.ProcessEnv }): void {
  if (opts.path) gitPath = opts.path;
  if (opts.logger) logger = opts.logger;
  if (opts.env) baseEnv = opts.env;
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function quote(arg: string): string {
  return /[\s"'\\$]/.test(arg) ? `"${arg.replace(/(["\\$])/g, '\\$1')}"` : arg;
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
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', e => {
      if (!options.silent) logger?.(`${timestamp()} [${cwd}] git ${args.map(quote).join(' ')}\n  ${e.message}`);
      reject(e);
    });
    child.on('close', code => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      const exit = code ?? -1;
      if (!options.silent) {
        let line = `${timestamp()} [${cwd}] git ${args.map(quote).join(' ')}  (${Date.now() - started} ms)`;
        const failed = exit !== 0 && !options.okCodes?.includes(exit);
        if (stderr.trim() && (failed || !/^\s*$/.test(stderr))) {
          line += '\n' + stderr.trimEnd().split('\n').map(l => '  ' + l).join('\n');
        }
        logger?.(line);
      }
      if (exit === 0 || options.okCodes?.includes(exit)) resolve({ code: exit, stdout, stderr });
      else reject(new GitError(args, exit, stdout, stderr));
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

/** Like git() but returns raw bytes of stdout (for binary file content). */
export function gitBuffer(cwd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(gitPath, args, { cwd, env: { ...process.env, ...baseEnv }, windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new GitError(args, code ?? -1, '', Buffer.concat(err).toString('utf8')));
    });
  });
}
