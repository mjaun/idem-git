// The header of the commit table and the widths of its columns.
import { clear, h } from '../shared/dom';
import { prettyDate } from '../shared/format';
import { head, mainPane } from './layout';
import { active, repoInfo, saveUi, ui } from './state';

type SizedCol = 'author' | 'date';
/** Widest a column gets from its content alone. */
const MAX_AUTO_COL = 300;
const MIN_COL = 40;
/** Rows whose content the widths are taken from. */
const WIDTH_SAMPLE = 1000;

let measureCtx: CanvasRenderingContext2D | null | undefined;

function textWidth(text: string, bold: boolean): number {
  if (measureCtx === undefined) {
    measureCtx = document.createElement('canvas').getContext('2d');
  }
  if (!measureCtx) {
    return text.length * 7;
  }

  const cs = getComputedStyle(document.body);
  measureCtx.font = `${bold ? 600 : cs.fontWeight || 400} ${cs.fontSize} ${cs.fontFamily}`;
  return measureCtx.measureText(text).width;
}

/**
 * Author and Date are as wide as their content, unless the user has dragged them to a width; the subject
 * gets all the rest.
 */
export function applyColumnWidths(): void {
  const t = active;
  const rows = t ? t.commits.slice(0, WIDTH_SAMPLE) : [];

  const widest = (header: string, texts: Map<string, boolean>) => {
    let w = textWidth(header, false);
    for (const [text, bold] of texts) {
      w = Math.max(w, textWidth(text, bold));
    }
    return Math.min(MAX_AUTO_COL, Math.ceil(w) + 18); // the padding of the cell
  };

  const authors = new Map<string, boolean>();
  const dates = new Map<string, boolean>();
  for (const c of rows) {
    const text = c.author + (c.committer !== c.author ? '*' : '');
    const mine = !!repoInfo(c.repo)?.userEmail && c.email === repoInfo(c.repo)!.userEmail;
    authors.set(text, mine || !!authors.get(text));
    dates.set(prettyDate(c.authorDate), false);
  }

  mainPane.style.setProperty('--author-w', `${ui.colW.author ?? widest('Author', authors)}px`);
  mainPane.style.setProperty('--date-w', `${ui.colW.date ?? widest('Date', dates)}px`);
}

/**
 * The handle on the left edge of a column. Dragging moves that edge: the column to its right changes its
 * width, and so does the one to its left, unless that is the subject, which takes what is left anyway.
 * A double click returns to the width of the content.
 */
function columnHandle(cell: HTMLElement, col: SizedCol, left: { cell: HTMLElement; col: SizedCol } | undefined): HTMLElement {
  const handle = h('span.col-resize');

  handle.addEventListener('mousedown', e => {
    if (e.button !== 0) {
      return;
    }

    e.preventDefault();
    const startX = e.clientX;
    const w0 = cell.getBoundingClientRect().width;
    const l0 = left ? left.cell.getBoundingClientRect().width : 0;
    // the subject keeps its minimum width
    const room = left ? l0 - MIN_COL : Math.max(0, (head.querySelector('.c-subject') as HTMLElement).getBoundingClientRect().width - 120);
    document.body.classList.add('dragging');

    const move = (ev: MouseEvent) => {
      const d = Math.max(-room, Math.min(w0 - MIN_COL, ev.clientX - startX));
      ui.colW[col] = Math.round(w0 - d);
      if (left) {
        ui.colW[left.col] = Math.round(l0 + d);
      }
      applyColumnWidths();
    };

    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('dragging');
      saveUi();
    };

    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  handle.addEventListener('dblclick', () => {
    delete ui.colW[col];
    if (left) {
      delete ui.colW[left.col];
    }
    saveUi();
    applyColumnWidths();
  });

  return handle;
}

export function renderHead(): void {
  clear(head);
  head.append(h('span.c-subject', 'Subject'));

  let left: { cell: HTMLElement; col: SizedCol } | undefined;
  for (const col of ['author', 'date'] as const) {
    if (!ui.cols[col]) {
      continue;
    }

    const cell = h(`span.c-${col}`, col === 'author' ? 'Author' : 'Date');
    cell.prepend(columnHandle(cell, col, left));
    head.append(cell);
    left = { cell, col };
  }

  if (ui.cols.hash) {
    head.append(h('span.c-hash', 'Hash'));
  }

  applyColumnWidths();
}
