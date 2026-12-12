// Ctrl+A (Cmd+A). VS Code is told of every key that is pressed in a webview and runs its own "Select All" there
// for this one, whatever the page did with the key: all the text of the page that can be selected is selected
// then, on top of the rows that the list with the focus selected. So the key ends here, and VS Code does not
// hear of it, unless it is pressed in a text field, where it selects the text as everywhere.

/** Whether the key is the one that selects all: Ctrl+A, or Cmd+A on a Mac. */
export function isSelectAll(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a';
}

function isTextField(el: Element | null): boolean {
  return el instanceof HTMLTextAreaElement
    || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(el.type))
    || (el instanceof HTMLElement && el.isContentEditable);
}

let elsewhere: ((last: Element | null) => void) | undefined;
let last: Element | null = null;

/**
 * What the key does while the focus is in none of the lists, which select their rows themselves. `last` is
 * what the user clicked or went to with the keyboard last, by which the page tells the pane that is meant.
 */
export function onSelectAllElsewhere(run: (last: Element | null) => void): void {
  elsewhere = run;
}

const note = (e: Event) => {
  if (e.target instanceof Element) {
    last = e.target;
  }
};
document.addEventListener('mousedown', note, true);
document.addEventListener('focusin', note, true);

document.addEventListener('keydown', e => {
  const target = e.target instanceof Element ? e.target : null;
  if (!isSelectAll(e) || isTextField(target)) {
    return;
  }

  // a list that had the focus has selected its rows by now; an open menu has nothing to select
  if (!e.defaultPrevented && !target?.closest('.menu')) {
    elsewhere?.(last?.isConnected ? last : null);
  }

  e.preventDefault();
  e.stopPropagation();
});
