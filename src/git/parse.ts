// What git prints, read into the types of the extension.
import { BlameLine, Change, Commit, FileStatus, HeadInfo } from '../common/types';

/** The format of `git log` that `parseLog` reads: a record per commit. */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%s'].join('%x1f') + '%x1e';

export function parseLog(stdout: string): Commit[] {
  const commits: Commit[] = [];
  for (const rec of stdout.split('\x1e')) {
    const r = rec.replace(/^\n+/, '');
    if (!r) {
      continue;
    }

    const f = r.split('\x1f');
    if (f.length < 9) {
      continue;
    }

    commits.push({
      hash: f[0],
      parents: f[1] ? f[1].split(' ') : [],
      author: f[2],
      email: f[3],
      authorDate: Number(f[4]),
      committer: f[5],
      committerEmail: f[6],
      commitDate: Number(f[7]),
      subject: f[8],
    });
  }

  return commits;
}

export function parseNameStatus(stdout: string): Change[] {
  const parts = stdout.split('\0');
  const changes: Change[] = [];
  for (let i = 0; i < parts.length;) {
    const code = parts[i++];
    if (!code) {
      continue;
    }

    const c = code[0];
    if (c === 'R' || c === 'C') {
      const oldPath = parts[i++];
      const p = parts[i++];
      changes.push({ path: p, oldPath, status: c === 'R' ? 'renamed' : 'copied' });
    } else {
      const p = parts[i++];
      if (p === undefined) {
        break;
      }

      const status: FileStatus = c === 'A' ? 'added' : c === 'D' ? 'deleted' : c === 'U' ? 'conflict' : 'modified';
      changes.push({ path: p, status });
    }
  }

  return changes;
}

export interface StatusResult {
  head: HeadInfo;
  changes: Change[];
}

export function parseStatus(stdout: string): Omit<StatusResult, 'head'> & { head: Omit<HeadInfo, 'operation'> } {
  const parts = stdout.split('\0');
  const head: Omit<HeadInfo, 'operation'> = { ahead: 0, behind: 0 };
  const changes: Change[] = [];
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) {
      continue;
    }

    const kind = line[0];
    if (kind === '#') {
      const m = /^# branch\.(\S+) (.*)$/.exec(line);
      if (!m) {
        continue;
      }

      if (m[1] === 'oid' && m[2] !== '(initial)') {
        head.hash = m[2];
      } else if (m[1] === 'head' && m[2] !== '(detached)') {
        head.branch = m[2];
      } else if (m[1] === 'upstream') {
        head.upstream = m[2];
      } else if (m[1] === 'ab') {
        const ab = /^\+(\d+) -(\d+)$/.exec(m[2]);
        if (ab) {
          head.ahead = Number(ab[1]);
          head.behind = Number(ab[2]);
        }
      }
    } else if (kind === '1') {
      // 1 XY sub mH mI mW hH hI path
      const f = splitFields(line, 8);
      changes.push({ path: f[8], status: statusFromXY(f[1]), xy: f[1] });
    } else if (kind === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const f = splitFields(line, 9);
      const orig = parts[++i];
      const xy = f[1];
      const st = statusFromXY(xy);
      changes.push({
        path: f[9],
        oldPath: orig,
        status: st === 'deleted' ? 'deleted' : xy.includes('C') ? 'copied' : 'renamed',
        xy,
      });
    } else if (kind === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const f = splitFields(line, 10);
      changes.push({ path: f[10], status: 'conflict', xy: f[1] });
    } else if (kind === '?') {
      // Untracked files are listed one by one, so a directory ("inner/") is a repository of its own inside
      // this one. It is not a change of this repository: git has nothing to compare or to commit there.
      if (line.endsWith('/')) {
        continue;
      }

      changes.push({ path: line.slice(2), status: 'untracked' });
    }
  }

  return { head, changes };
}

function splitFields(line: string, n: number): string[] {
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < n; i++) {
    const sp = line.indexOf(' ', pos);
    out.push(line.slice(pos, sp));
    pos = sp + 1;
  }

  out.push(line.slice(pos));
  return out;
}

function statusFromXY(xy: string): FileStatus {
  const x = xy[0];
  const y = xy[1];
  if (x === 'D' || y === 'D') {
    return 'deleted';
  }
  if (x === 'A' || y === 'A') {
    return 'added';
  }

  return 'modified';
}

export function parseBlame(stdout: string): BlameLine[] {
  interface Meta { author: string; email: string; date: number; subject: string; path: string; previous?: { hash: string; path: string } }

  const metas = new Map<string, Meta>();
  const lines: BlameLine[] = [];
  const rows = stdout.split('\n');
  let cur: { hash: string; origLine: number } | undefined;
  let meta: Meta | undefined;

  for (const row of rows) {
    if (row.startsWith('\t')) {
      if (cur && meta) {
        lines.push({
          hash: cur.hash, origLine: cur.origLine, author: meta.author, email: meta.email, date: meta.date,
          subject: meta.subject, origPath: meta.path, previous: meta.previous,
        });
      }

      continue;
    }

    const h = /^([0-9a-f]{40}) (\d+) (\d+)/.exec(row);
    if (h) {
      cur = { hash: h[1], origLine: Number(h[2]) };
      meta = metas.get(h[1]);
      if (!meta) {
        meta = { author: '', email: '', date: 0, subject: '', path: '' };
        metas.set(h[1], meta);
      }

      continue;
    }

    if (!meta) {
      continue;
    }

    const sp = row.indexOf(' ');
    const key = sp < 0 ? row : row.slice(0, sp);
    const val = sp < 0 ? '' : row.slice(sp + 1);
    if (key === 'author') {
      meta.author = val;
    } else if (key === 'author-mail') {
      meta.email = val.replace(/[<>]/g, '');
    } else if (key === 'author-time') {
      meta.date = Number(val);
    } else if (key === 'summary') {
      meta.subject = val;
    } else if (key === 'filename') {
      meta.path = val;
    } else if (key === 'previous') {
      const i = val.indexOf(' ');
      meta.previous = { hash: val.slice(0, i), path: val.slice(i + 1) };
    }
  }

  return lines;
}
