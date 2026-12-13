// Parts of this file are derived from the IntelliJ Platform (https://github.com/JetBrains/intellij-community),
// Copyright 2000-2026 JetBrains s.r.o. and contributors, licensed under the Apache License, Version 2.0:
// the grouping of the references into labels, their shortening and the label icons.
//   plugins/git4idea/backend/src/log/GitRefManager.kt
//   platform/vcs-log/impl/src/com/intellij/vcs/log/impl/SimpleRefGroup.kt
//   platform/vcs-log/impl/src/com/intellij/vcs/log/ui/render/LabelPainter.java
//   platform/vcs-log/impl/src/com/intellij/vcs/log/ui/render/LabelIcon.java
//   platform/vcs-log/impl/src/com/intellij/vcs/log/ui/render/TagPainter.kt
// Rewritten in TypeScript and modified for Idem Git.

import { h } from '../shared/dom';
import type { Ref } from '../../src/common/types';

export type LabelKind = 'head' | 'local' | 'remote' | 'tag';

export interface RefGroup {
  name: string;
  kinds: LabelKind[];
  refs: Ref[];
  detached?: boolean;
}

const COLORS: Record<LabelKind, string> = {
  head: 'var(--vscode-charts-yellow, #cca700)',
  local: 'var(--vscode-charts-green, #388a34)',
  remote: 'var(--vscode-charts-purple, #b180d7)',
  tag: 'var(--vscode-descriptionForeground, #888)',
};

const TAG_PATH = 'M13.4495,7.5001 L7.01028,13.9394 C6.81502,14.1347 6.49843,14.1347 6.30317,13.9394 L2.06053,9.69679 C1.86527,9.50152 1.86527,9.18494 2.06053,8.98968 L8.49978,2.55035 C8.61106,2.43907 8.76824,2.38667 8.92404,2.40893 L12.6363,2.93926 C12.8563,2.97069 13.0292,3.14354 13.0606,3.36352 L13.5909,7.07584 C13.6132,7.23163 13.5608,7.38882 13.4495,7.5001 Z';

/** Stacked tag icon: one outline per colour, the first colour in front. */
export function labelIcon(kinds: LabelKind[], size = 14): string {
  const s = size / 16;
  const step = 5 * s;
  const n = kinds.length;
  const width = size + step * (n - 1);
  let out = `<svg width="${width.toFixed(1)}" height="${size}" viewBox="0 0 ${width.toFixed(1)} ${size}">`;

  for (let i = 0; i < n; i++) {
    const kind = kinds[n - 1 - i];
    const front = i === n - 1;
    out += `<g transform="translate(${(step * i).toFixed(2)},0) scale(${s})">` +
      `<path d="${TAG_PATH}" fill="var(--label-bg, var(--vscode-panel-background, var(--vscode-editor-background)))" stroke="${COLORS[kind]}" stroke-width="1.1" stroke-linejoin="round"/>` +
      (front ? `<circle cx="10.5" cy="5.5" r="1" fill="${COLORS[kind]}"/>` : '') + '</g>';
  }

  return out + '</svg>';
}

function typeOrder(r: Ref, current: string | undefined): number {
  if (r.type === 'local') {
    return r.name === current ? 1 : r.name === 'master' || r.name === 'main' ? 2 : 4;
  }
  if (r.type === 'remote') {
    return /^origin\/(master|main)$/.test(r.name) ? 3 : 5;
  }
  return 6;
}

function kindsOf(refs: Ref[], withHead: boolean): LabelKind[] {
  const out: LabelKind[] = [];
  if (withHead) {
    out.push('head');
  }

  for (const kind of ['local', 'remote', 'tag'] as const) {
    const n = refs.filter(r => r.type === kind).length;
    if (n > 0) {
      out.push(kind);
    }
    if (n > 1) {
      out.push(kind);
    }
  }

  return out;
}

/**
 * Groups the refs of one commit into labels.
 * In compact mode everything collapses into a single label named after the first group.
 */
export function groupRefs(
  refs: Ref[],
  isHead: boolean,
  currentBranch: string | undefined,
  compact: boolean,
  showTagNames: boolean,
): RefGroup[] {
  const sorted = refs.slice().sort((a, b) => typeOrder(a, currentBranch) - typeOrder(b, currentBranch) || a.name.localeCompare(b.name));
  const locals = sorted.filter(r => r.type === 'local');
  const remotes = sorted.filter(r => r.type === 'remote');
  const tags = sorted.filter(r => r.type === 'tag');

  const groups: RefGroup[] = [];
  const usedRemotes = new Set<Ref>();
  const paired = new Set<Ref>();
  const tracked: RefGroup[] = [];

  for (const l of locals) {
    const remote = remotes.find(r => !usedRemotes.has(r) && (r.name === l.upstream || r.name.slice(r.name.indexOf('/') + 1) === l.name));
    if (!remote) {
      continue;
    }

    usedRemotes.add(remote);
    paired.add(l);
    tracked.push({ name: `${remote.remote ?? remote.name.split('/')[0]} & ${l.name}`, kinds: ['local', 'remote'], refs: [l, remote] });
  }

  const cur = locals.find(l => l.name === currentBranch && !paired.has(l));
  if (cur) {
    groups.push({ name: cur.name, kinds: ['local'], refs: [cur] });
  }

  // the tracked pair of the current branch goes first
  tracked.sort((a, b) => (a.refs[0].name === currentBranch ? -1 : b.refs[0].name === currentBranch ? 1 : 0));
  groups.push(...tracked);

  const restBranches = [...locals.filter(l => !paired.has(l) && l !== cur), ...remotes.filter(r => !usedRemotes.has(r))];

  let result: RefGroup[];
  if (compact) {
    if (!sorted.length && !isHead) {
      return [];
    }

    const name = groups[0]?.name ?? restBranches[0]?.name ?? (showTagNames ? tags[0]?.name ?? '' : '');
    result = sorted.length ? [{ name, kinds: kindsOf(sorted, false), refs: sorted }] : [];
  } else {
    result = [...groups, ...restBranches.map(r => ({ name: r.name, kinds: [r.type as LabelKind], refs: [r] }))];
    if (tags.length) {
      result.push({ name: showTagNames ? tags[0].name : '', kinds: kindsOf(tags, false), refs: tags });
    }
  }

  if (isHead) {
    if (!currentBranch) {
      result.unshift({ name: 'HEAD', kinds: ['head'], refs: [], detached: true });
    } else if (result.length) {
      result[0] = { ...result[0], kinds: ['head', ...result[0].kinds] };
    } else {
      result.push({ name: 'HEAD', kinds: ['head'], refs: [] });
    }
  }

  return result;
}

function shorten(name: string): string {
  if (name.length <= 22) {
    return name;
  }

  const slash = name.indexOf('/');
  if (slash > 2) {
    name = '..' + name.slice(slash);
  }

  return name.length > 22 ? name.slice(0, 21) + '…' : name;
}

export function renderLabels(groups: RefGroup[]): HTMLElement | null {
  if (!groups.length) {
    return null;
  }

  const box = h('span.refs');
  for (const g of groups) {
    const el = h('span.ref-label', { className: g.detached ? 'detached' : '' });
    el.innerHTML = labelIcon(g.kinds);
    if (g.name) {
      el.append(h('span', g.detached ? 'Detached HEAD' : shorten(g.name)));
    }

    el.title = g.detached
      ? 'New commits may be lost because the current commit is not on any branch. Check out a branch to avoid that.'
      : g.refs.map(r => r.name).join('\n');
    box.append(el);
  }

  return box;
}

export function refChip(ref: { name: string; type: LabelKind }): HTMLElement {
  const el = h('span.ref-label');
  el.innerHTML = labelIcon([ref.type]);
  el.append(h('span', ref.name));
  return el;
}
