import { h } from './dom';

/** Fixed-row-height virtualized list. */
export class VirtualList {
  readonly el: HTMLElement;
  private readonly spacer: HTMLElement;
  private readonly rows = new Map<number, HTMLElement>();
  private count = 0;
  private raf = 0;
  /**
   * The height the ResizeObserver saw last. The rows are laid out for at least this one, whatever the height of
   * the moment: a hidden webview is shrunk by VS Code and its frames stop, so what is rendered meanwhile (a
   * refresh of the repository) would fit the shrunk height, and no resize is reported when the old size is back.
   */
  private observed = 0;

  constructor(
    readonly rowHeight: number,
    private readonly renderRow: (index: number) => HTMLElement,
    className = '',
  ) {
    this.spacer = h('div.vlist-spacer');
    this.el = h('div.vlist', { tabindex: 0, className }, this.spacer);

    this.el.addEventListener('scroll', () => this.schedule());
    new ResizeObserver(() => {
      this.observed = this.el.clientHeight;
      this.schedule();
    }).observe(this.el);
  }

  setCount(n: number): void {
    this.count = n;
    this.spacer.style.height = n * this.rowHeight + 'px';
    this.invalidate();
  }

  /** Re-renders all visible rows. */
  invalidate(): void {
    for (const r of this.rows.values()) {
      r.remove();
    }

    this.rows.clear();
    this.update();
  }

  private schedule(): void {
    if (this.raf) {
      return;
    }

    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.update();
    });
  }

  eachRow(cb: (index: number, el: HTMLElement) => void): void {
    for (const [i, el] of this.rows) {
      cb(i, el);
    }
  }

  private viewHeight(): number {
    return Math.max(this.observed, this.el.clientHeight);
  }

  visibleRange(): [number, number] {
    const top = this.el.scrollTop;
    const first = Math.max(0, Math.floor(top / this.rowHeight) - 5);
    const last = Math.min(this.count - 1, Math.ceil((top + (this.viewHeight() || 600)) / this.rowHeight) + 5);
    return [first, last];
  }

  onRangeChange?: (first: number, last: number) => void;

  private update(): void {
    const [first, last] = this.visibleRange();

    for (const [i, r] of this.rows) {
      if (i < first || i > last) {
        r.remove();
        this.rows.delete(i);
      }
    }

    for (let i = first; i <= last; i++) {
      if (this.rows.has(i)) {
        continue;
      }

      const row = this.renderRow(i);
      row.style.position = 'absolute';
      row.style.top = i * this.rowHeight + 'px';
      row.style.height = this.rowHeight + 'px';
      row.style.left = '0';
      row.style.right = '0';

      this.rows.set(i, row);
      this.spacer.append(row);
    }

    this.onRangeChange?.(first, last);
  }

  scrollToIndex(i: number, center = false): void {
    const top = i * this.rowHeight;
    const view = this.viewHeight();
    if (center) {
      this.el.scrollTop = Math.max(0, top - view / 2 + this.rowHeight / 2);
    } else if (top < this.el.scrollTop) {
      this.el.scrollTop = top;
    } else if (top + this.rowHeight > this.el.scrollTop + view) {
      this.el.scrollTop = top + this.rowHeight - view;
    }

    this.update();
  }

  pageSize(): number {
    return Math.max(1, Math.floor(this.viewHeight() / this.rowHeight) - 1);
  }
}
