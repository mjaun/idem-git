import './selectAll';
type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | undefined | ((e: any) => void)>;

/** Tiny hyperscript helper: h('div.cls#id', {title: 'x', onclick: fn}, child, ...). */
export function h<K extends keyof HTMLElementTagNameMap>(spec: K | string, attrs?: Attrs | Child, ...children: Child[]): HTMLElement {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(spec)!;
  const el = document.createElement(m[1] || 'div');

  for (const part of m[2].match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === '.') {
      el.classList.add(part.slice(1));
    } else {
      el.id = part.slice(1);
    }
  }

  let rest = children;
  if (attrs !== undefined && attrs !== null && attrs !== false && typeof attrs === 'object' && !(attrs instanceof Node)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) {
        continue;
      }

      if (typeof v === 'function') {
        (el as any)[k] = v;
      } else if (k === 'className') {
        el.className += ' ' + v;
      } else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'indeterminate') {
        (el as any)[k] = v;
      } else {
        el.setAttribute(k, v === true ? '' : String(v));
      }
    }
  } else {
    rest = [attrs as Child, ...children];
  }

  for (const c of rest) {
    if (c === null || c === undefined || c === false) {
      continue;
    }
    el.append(c);
  }

  return el;
}

export function icon(name: string, extraClass = ''): HTMLElement {
  return h('span', { className: `codicon codicon-${name} ${extraClass}` });
}

export function clear(el: Element): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

export function iconButton(name: string, title: string, onclick: (e: MouseEvent) => void, extraClass = ''): HTMLButtonElement {
  return h('button.icon-button', { title, 'aria-label': title, onclick, className: extraClass }, icon(name)) as HTMLButtonElement;
}

/** A link that takes part in keyboard navigation (an `<a>` without `href` does not). */
export function linkButton(text: string, onclick: (e: MouseEvent) => void, attrs: Attrs = {}): HTMLButtonElement {
  return h('button.link', { type: 'button', ...attrs, onclick }, text) as HTMLButtonElement;
}

/** A labelled checkbox that can be focused and toggled with Space. */
export function checkBox(
  label: string,
  checked: boolean,
  onChange: (value: boolean) => void,
  attrs: Attrs = {},
): { el: HTMLElement; set(value: boolean): void } {
  const box = h('span.checkbox', { 'aria-hidden': 'true' });
  const el = h('label.check', { role: 'checkbox', tabindex: 0, ...attrs }, box, label);
  let value = checked;

  const paint = () => {
    box.classList.toggle('checked', value);
    clear(box);
    if (value) {
      box.append(icon('check'));
    }
    el.setAttribute('aria-checked', String(value));
  };

  const toggle = () => {
    value = !value;
    paint();
    onChange(value);
  };

  el.addEventListener('click', toggle);
  el.addEventListener('keydown', e => {
    if (e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      toggle();
    }
  });

  paint();

  return {
    el,
    set(v: boolean) {
      value = v;
      paint();
    },
  };
}

export { isMac, kb } from './format';

/** Ctrl, or Cmd on macOS. */
export const cmdKey = (e: KeyboardEvent | MouseEvent) => e.ctrlKey || e.metaKey;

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

/** The two directions of the messages of a page, with their types (see `src/common/protocol.ts`). */
export interface Channel<ToHost, ToWebview> {
  post(m: ToHost): void;
  onMessage(handle: (m: ToWebview) => void): void;
}

export function channel<ToHost, ToWebview>(): Channel<ToHost, ToWebview> {
  return {
    post: m => vscode().postMessage(m),
    onMessage: handle => window.addEventListener('message', (e: MessageEvent<ToWebview>) => handle(e.data)),
  };
}

export function isDark(): boolean {
  return document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
}

/** Makes `first` resizable against its sibling by dragging `handle`. */
export function splitter(
  handle: HTMLElement,
  target: HTMLElement,
  opts: { vertical?: boolean; invert?: boolean; min?: number; onDone?: (size: number) => void },
): void {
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

/**
 * What a view shows while there is no repository: the ways to get one
 * ("To commit changes, Create Git repository…"), or that Git itself is missing. `run` gets the id of a link.
 */
export function setupEmptyState(
  setup: { gitMissing: boolean; hasFolder: boolean; searching?: boolean },
  purpose: string,
  run: (id: string) => void,
): HTMLElement {
  const link = (text: string, id: string, note = '') => h('div.setup-link',
    linkButton(text, () => run(id)),
    note && h('span.muted', ` ${note}`));

  if (setup.gitMissing) {
    return h('div.empty.setup',
      h('div', icon('warning'), ' Git is not installed.'),
      h('div', 'Install Git and add it to the PATH, or point the git.path setting to its executable.'),
      link('Download Git', 'downloadGit'), link('Open Setting', 'gitPath'), link('Retry', 'retry'));
  }

  // not known yet: offering to create a repository would be wrong for a project that has one
  if (setup.searching) {
    return h('div.empty.setup', { role: 'status' }, h('div', 'Looking for Git repositories in the workspace…'));
  }

  return h('div.empty.setup',
    h('div', 'No Git repository found in the workspace.'),
    h('div', `${purpose}:`),
    link('Create Git Repository…', 'init'),
    link('Clone Repository…', 'clone'),
    !setup.hasFolder && link('Open Folder…', 'openFolder'),
    setup.hasFolder && link('Repositories…', 'repositories', 'to register an existing repository'));
}
