// This file is derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the layout of the commit graph, its long edges and its colours.
//   platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/permanent/GraphLayoutBuilder.kt
//   platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/permanent/GraphLayoutImpl.kt
//   platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/print/GraphElementComparatorByLayoutIndex.java
//   platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/print/PrintElementGeneratorImpl.kt
//   platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/print/GraphColorGetterByHead.kt
//   platform/vcs-log/impl/src/com/intellij/vcs/log/graph/DefaultColorGenerator.kt
//   platform/vcs-log/impl/src/com/intellij/vcs/log/graph/GraphColorManagerImpl.kt
//   platform/vcs-log/impl/src/com/intellij/vcs/log/graph/HeadCommitsComparator.java
//   platform/vcs-log/impl/src/com/intellij/vcs/log/ui/render/GraphCommitCellUtil.kt
//   plugins/git4idea/backend/src/log/GitRefManager.kt
// Rewritten in TypeScript and modified for Idem Git.

// Pure module: no DOM access, so it can be unit tested under node.

export interface GraphCommit {
  hash: string;
  parents: string[];
}

export interface GraphRef {
  name: string;
  type: 'local' | 'remote' | 'tag' | 'head';
}

export const LONG_EDGE_SIZE = 30;
const LONG_EDGE_PART_SIZE = 1;

/** A drawable half-segment inside one row. */
export interface PrintEdge {
  /** Position (column) in this row. */
  from: number;
  /** Position in the neighbouring row (same as `from` for terminal edges). */
  to: number;
  dir: 'up' | 'down';
  colorId: number;
  /** Edge ends here with an arrow; the rest is hidden. */
  terminal: boolean;
  /** Row to jump to when the arrow is clicked (-1 when the target is not loaded). */
  targetRow: number;
  edge: number;
}

export interface PrintRow {
  nodePos: number;
  nodeColorId: number;
  edges: PrintEdge[];
  /** Number of columns this row needs (may be fractional: a diagonal counts half). */
  width: number;
}

interface Edge {
  up: number;
  /** Row of the parent, or -1 when the parent commit is not loaded. */
  down: number;
}

const REF_ORDER_LAYOUT = (r: GraphRef): number => {
  if (r.type === 'remote') {
    return /^origin\/(master|main)$/.test(r.name) ? 0 : 1;
  }
  if (r.type === 'local') {
    return r.name === 'master' || r.name === 'main' ? 2 : 3;
  }
  if (r.type === 'tag') {
    return 4;
  }
  return 6; // HEAD
};

function compareRefs(a: GraphRef, b: GraphRef): number {
  const d = REF_ORDER_LAYOUT(a) - REF_ORDER_LAYOUT(b);
  return d !== 0 ? d : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function javaHashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return h;
}

export class Graph {
  readonly rowCount: number;
  /** Layout index per row. */
  readonly li: Int32Array;
  readonly edges: Edge[] = [];
  /** Edge indices going down from / coming up into each row's node. */
  private readonly downEdges: number[][];
  private readonly upEdges: number[][];
  /** Pass-through edge indices visible in each row. */
  private readonly passing: number[][];
  private readonly sortedCache = new Map<number, number[]>();
  private readonly printCache = new Map<number, PrintRow>();
  private readonly headLis: number[] = [];
  private readonly headRows: number[] = [];
  private readonly bestRef: (GraphRef | undefined)[];
  readonly recommendedWidth: number;

  constructor(commits: GraphCommit[], refsByHash: Map<string, GraphRef[]>) {
    const n = commits.length;
    this.rowCount = n;

    const rowOf = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      rowOf.set(commits[i].hash, i);
    }

    this.downEdges = Array.from({ length: n }, () => []);
    this.upEdges = Array.from({ length: n }, () => []);
    this.passing = Array.from({ length: n }, () => []);
    const parentRows: number[][] = new Array(n);
    const hasChildren = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      const rows: number[] = [];
      for (const p of commits[i].parents) {
        const pr = rowOf.get(p);
        const down = pr !== undefined && pr > i ? pr : -1;
        const idx = this.edges.length;
        this.edges.push({ up: i, down });
        this.downEdges[i].push(idx);

        if (down >= 0) {
          rows.push(down);
          hasChildren[down] = 1;
          this.upEdges[down].push(idx);

          const len = down - i;
          if (len < LONG_EDGE_SIZE) {
            for (let r = i + 1; r < down; r++) {
              this.passing[r].push(idx);
            }
          } else {
            for (let k = 1; k <= LONG_EDGE_PART_SIZE; k++) {
              this.passing[i + k].push(idx);
              this.passing[down - k].push(idx);
            }
          }
        } else if (i + 1 < n) {
          this.passing[i + 1].push(idx);
        }
      }

      parentRows[i] = rows;
    }

    // ---- heads, ordered by their best reference
    this.bestRef = new Array(n);
    const heads: number[] = [];
    for (let i = 0; i < n; i++) {
      const refs = refsByHash.get(commits[i].hash);
      let best: GraphRef | undefined;
      let isBranchHead = false;
      if (refs) {
        for (const r of refs) {
          if (!best || compareRefs(r, best) < 0) {
            best = r;
          }
          if (r.type !== 'tag') {
            isBranchHead = true;
          }
        }
      }

      this.bestRef[i] = best;
      if (isBranchHead || !hasChildren[i]) {
        heads.push(i);
      }
    }

    heads.sort((a, b) => {
      const r1 = this.bestRef[a];
      const r2 = this.bestRef[b];
      if (!r1 && !r2) {
        return a - b;
      }
      if (!r1) {
        return 1;
      }
      if (!r2) {
        return -1;
      }

      return compareRefs(r1, r2) || a - b;
    });

    // ---- layout index: DFS along first parents
    const li = new Int32Array(n);
    let cur = 1;
    const stack: number[] = [];
    for (const head of heads) {
      if (li[head] !== 0) {
        continue;
      }

      this.headLis.push(cur);
      this.headRows.push(head);
      stack.push(head);

      while (stack.length) {
        const node = stack[stack.length - 1];
        const first = li[node] === 0;
        if (first) {
          li[node] = cur;
        }

        let child = -1;
        for (const p of parentRows[node]) {
          if (li[p] === 0) {
            child = p;
            break;
          }
        }

        if (child >= 0) {
          stack.push(child);
        } else {
          if (first) {
            cur++;
          }
          stack.pop();
        }
      }
    }

    this.li = li;
    this.recommendedWidth = this.computeRecommendedWidth();
  }

  private computeRecommendedWidth(): number {
    const n = Math.min(20000, this.rowCount);
    if (n <= 1) {
      return n;
    }

    const K = 0.1;
    let mean = 0;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const w = (2 / (n * (K + 1))) * (1 + ((K - 1) * i) / (n - 1));
      const width = this.passing[i].length + 1;
      mean += w * width;
      sq += w * width * width;
    }

    return Math.round(mean + Math.sqrt(Math.max(0, sq - mean * mean)));
  }

  // ---- ordering of elements in a row -------------------------------------------------

  /** compare2(edge, node): negative when the edge goes to the left of the node. */
  private cmpEdgeNode(e: Edge, nodeRow: number): number {
    const li = this.li;
    if (e.down < 0) {
      return li[e.up] - li[nodeRow];
    }

    const m = Math.max(li[e.up], li[e.down]);
    return m !== li[nodeRow] ? m - li[nodeRow] : e.up - nodeRow;
  }

  private cmpEdges(a: number, b: number): number {
    const e1 = this.edges[a];
    const e2 = this.edges[b];
    let r: number;
    if (e1.down < 0) {
      r = -this.cmpEdgeNode(e2, e1.up);
    } else if (e2.down < 0) {
      r = this.cmpEdgeNode(e1, e2.up);
    } else if (e1.up === e2.up) {
      r = e1.down < e2.down ? -this.cmpEdgeNode(e2, e1.down) : this.cmpEdgeNode(e1, e2.down);
    } else if (e1.up < e2.up) {
      r = this.cmpEdgeNode(e1, e2.up);
    } else {
      r = -this.cmpEdgeNode(e2, e1.up);
    }

    return r || a - b;
  }

  /** Sorted elements of a row: -1 denotes the row's node, other values are edge indices. */
  private sorted(row: number): number[] {
    let s = this.sortedCache.get(row);
    if (s) {
      return s;
    }

    s = [-1, ...this.passing[row]];
    s.sort((a, b) => {
      if (a === b) {
        return 0;
      }
      if (a === -1) {
        return -this.cmpEdgeNode(this.edges[b], row);
      }
      if (b === -1) {
        return this.cmpEdgeNode(this.edges[a], row);
      }
      return this.cmpEdges(a, b);
    });

    if (this.sortedCache.size > 4000) {
      this.sortedCache.clear();
    }
    this.sortedCache.set(row, s);

    return s;
  }

  // ---- colors ------------------------------------------------------------------------

  private nodeColorId(row: number): number {
    const l = this.li[row];
    let lo = 0;
    let hi = this.headLis.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.headLis[mid] <= l) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    const head = this.headRows[lo];
    if (head !== undefined && this.li[head] === l) {
      const ref = this.bestRef[head];
      return ref ? javaHashCode(ref.name) : 0;
    }

    return l;
  }

  private edgeColorId(e: Edge): number {
    if (e.down < 0) {
      return this.nodeColorId(e.up);
    }

    return this.li[e.up] >= this.li[e.down] ? this.nodeColorId(e.up) : this.nodeColorId(e.down);
  }

  // ---- print elements ----------------------------------------------------------------

  row(r: number): PrintRow {
    let pr = this.printCache.get(r);
    if (pr) {
      return pr;
    }

    pr = this.buildRow(r);
    if (this.printCache.size > 2000) {
      this.printCache.clear();
    }
    this.printCache.set(r, pr);

    return pr;
  }

  private buildRow(r: number): PrintRow {
    const cur = this.sorted(r);
    const next = r + 1 < this.rowCount ? this.sorted(r + 1) : undefined;
    const prev = r > 0 ? this.sorted(r - 1) : undefined;
    const out: PrintEdge[] = [];
    let nodePos = 0;
    let width = 0;
    const note = (from: number, to: number) => { width = Math.max(width, from, (from + to) / 2); };

    for (let p = 0; p < cur.length; p++) {
      const el = cur[p];
      if (el === -1) {
        nodePos = p;
        note(p, p);

        for (const ei of this.downEdges[r]) {
          const e = this.edges[ei];
          const colorId = this.edgeColorId(e);
          let to = -1;
          if (next) {
            to = e.down === r + 1 ? next.indexOf(-1) : next.indexOf(ei);
          }

          if (to >= 0) {
            out.push({ from: p, to, dir: 'down', colorId, terminal: false, targetRow: e.down, edge: ei });
            note(p, to);
          } else if (!next) {
            out.push({ from: p, to: p, dir: 'down', colorId, terminal: false, targetRow: e.down, edge: ei });
          }
        }

        for (const ei of this.upEdges[r]) {
          const e = this.edges[ei];
          if (!prev) {
            continue;
          }

          const to = e.up === r - 1 ? prev.indexOf(-1) : prev.indexOf(ei);
          if (to >= 0) {
            out.push({ from: p, to, dir: 'up', colorId: this.edgeColorId(e), terminal: false, targetRow: e.up, edge: ei });
            note(p, to);
          }
        }
      } else {
        const e = this.edges[el];
        const colorId = this.edgeColorId(e);
        note(p, p);

        // down part
        if (e.down < 0) {
          out.push({ from: p, to: p, dir: 'down', colorId, terminal: true, targetRow: -1, edge: el });
        } else {
          let to = -1;
          if (next) {
            to = e.down === r + 1 ? next.indexOf(-1) : next.indexOf(el);
          }
          if (to >= 0) {
            out.push({ from: p, to, dir: 'down', colorId, terminal: false, targetRow: e.down, edge: el });
            note(p, to);
          } else {
            out.push({ from: p, to: p, dir: 'down', colorId, terminal: true, targetRow: e.down, edge: el });
          }
        }

        // up part
        let up = -1;
        if (prev) {
          up = e.up === r - 1 ? prev.indexOf(-1) : prev.indexOf(el);
        }

        if (up >= 0) {
          out.push({ from: p, to: up, dir: 'up', colorId, terminal: false, targetRow: e.up, edge: el });
          note(p, up);
        } else {
          out.push({ from: p, to: p, dir: 'up', colorId, terminal: true, targetRow: e.up, edge: el });
        }
      }
    }

    return { nodePos, nodeColorId: this.nodeColorId(r), edges: out, width: width + 1 };
  }

  /** Columns reserved for the graph in a row, before the commit message starts. */
  columns(r: number): number {
    return Math.max(this.row(r).width, Math.min(6, this.recommendedWidth));
  }
}

// ---- color generator (DefaultColorGenerator) -------------------------------------------

function rgbToHue(r: number, g: number, b: number): number {
  const cmax = Math.max(r, g, b);
  const cmin = Math.min(r, g, b);
  if (cmax === cmin) {
    return 0;
  }

  const d = cmax - cmin;
  const rc = (cmax - r) / d;
  const gc = (cmax - g) / d;
  const bc = (cmax - b) / d;

  let hue = r === cmax ? bc - gc : g === cmax ? 2 + rc - bc : 4 + gc - rc;
  hue /= 6;
  if (hue < 0) {
    hue += 1;
  }

  return hue;
}

function hsbToRgb(h: number, s: number, v: number): [number, number, number] {
  const h6 = (h - Math.floor(h)) * 6;
  const f = h6 - Math.floor(h6);
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));

  let rgb: [number, number, number];
  switch (Math.floor(h6)) {
    case 0:
      rgb = [v, t, p];
      break;
    case 1:
      rgb = [q, v, p];
      break;
    case 2:
      rgb = [p, v, t];
      break;
    case 3:
      rgb = [p, q, v];
      break;
    case 4:
      rgb = [t, p, v];
      break;
    default:
      rgb = [v, p, q];
      break;
  }

  return [Math.floor(rgb[0] * 255 + 0.5), Math.floor(rgb[1] * 255 + 0.5), Math.floor(rgb[2] * 255 + 0.5)];
}

const colorCache = new Map<string, string>();

/** Color for a graph color id; `undefined` means "use the default foreground". */
export function graphColor(id: number, dark: boolean): string | undefined {
  if (id === 0) {
    return undefined;
  }

  const key = `${id}:${dark ? 1 : 0}`;
  let c = colorCache.get(key);
  if (c) {
    return c;
  }

  const fix = (n: number) => Math.abs(n % 100) + 70;
  const r = (Math.imul(id, 200) + 30) | 0;
  const g = (Math.imul(id, 130) + 50) | 0;
  const b = (Math.imul(id, 90) + 100) | 0;
  const hue = rgbToHue(fix(r), fix(g), fix(b));
  const [R, G, B] = hsbToRgb(hue, 0.6, dark ? 0.6 : 0.7);

  c = `rgb(${R},${G},${B})`;
  colorCache.set(key, c);
  return c;
}
