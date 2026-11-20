type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | undefined | ((e: any) => void)>;

/** Tiny hyperscript helper: h('div.cls#id', {title: 'x', onclick: fn}, child, ...). */
export function h<K extends keyof HTMLElementTagNameMap>(spec: K | string, attrs?: Attrs | Child, ...children: Child[]): HTMLElement {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(spec)!;
  const el = document.createElement(m[1] || 'div');
  for (const part of m[2].match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  let rest = children;
  if (attrs !== undefined && attrs !== null && attrs !== false && typeof attrs === 'object' && !(attrs instanceof Node)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (typeof v === 'function') (el as any)[k] = v;
      else if (k === 'className') el.className += ' ' + v;
      else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'indeterminate') (el as any)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  } else {
    rest = [attrs as Child, ...children];
  }
  for (const c of rest) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c);
  }
  return el;
}

export function icon(name: string, extraClass = ''): HTMLElement {
  return h('span', { className: `codicon codicon-${name} ${extraClass}` });
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function iconButton(name: string, title: string, onclick: (e: MouseEvent) => void, extraClass = ''): HTMLButtonElement {
  return h('button.icon-button', { title, 'aria-label': title, onclick, className: extraClass }, icon(name)) as HTMLButtonElement;
}

export interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): any;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;
let api: VsCodeApi | undefined;
export function vscode(): VsCodeApi {
  if (!api) {
    api = typeof acquireVsCodeApi === 'function'
      ? acquireVsCodeApi()
      : { postMessage: m => console.log('postMessage', m), getState: () => undefined, setState: () => undefined };
  }
  return api;
}

export function isDark(): boolean {
  return document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
}

/** Makes `first` resizable against its sibling by dragging `handle`. */
export function splitter(handle: HTMLElement, target: HTMLElement, opts: { vertical?: boolean; invert?: boolean; min?: number; onDone?: (size: number) => void }): void {
  handle.addEventListener('mousedown', e => {
    e.preventDefault();
    const start = opts.vertical ? e.clientY : e.clientX;
    const rect = target.getBoundingClientRect();
    const startSize = opts.vertical ? rect.height : rect.width;
    document.body.classList.add('dragging');
    let size = startSize;
    const move = (ev: MouseEvent) => {
      const delta = (opts.vertical ? ev.clientY : ev.clientX) - start;
      size = Math.max(opts.min ?? 60, startSize + (opts.invert ? -delta : delta));
      target.style.flexBasis = size + 'px';
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('dragging');
      opts.onDone?.(size);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}
