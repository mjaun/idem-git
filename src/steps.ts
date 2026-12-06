import * as vscode from 'vscode';

// Prompts that follow one another are shown as numbered steps ("Title (2/3)") with a Back button, so that a
// wrong answer to an earlier one can be corrected without starting over.

/** What a step answers when its Back button is pressed. */
export const BACK = Symbol('back');
export type Back = typeof BACK;

export interface StepPos { step: number; totalSteps: number; }

function position(q: vscode.QuickInput, pos?: StepPos): void {
  if (!pos || pos.totalSteps < 2) {
    return;
  }

  q.step = pos.step;
  q.totalSteps = pos.totalSteps;

  if (pos.step > 1) {
    (q as vscode.QuickPick<vscode.QuickPickItem> | vscode.InputBox).buttons = [vscode.QuickInputButtons.Back];
  }
}

interface PickOptions<T> {
  title: string; placeholder?: string; items: readonly T[];
  /**
   * Makes an item of typed text that names none of the items (a commit hash, say), or tells that there is none.
   * It is listed after the items while the text is typed, and can be chosen like them.
   */
  custom?: (text: string) => Promise<T | undefined>;
}

function pick<T extends vscode.QuickPickItem, R>(
  pos: StepPos | undefined,
  o: PickOptions<T>,
  setup: (qp: vscode.QuickPick<T>) => void,
  result: (qp: vscode.QuickPick<T>) => R | undefined,
): Promise<R | Back | undefined> {
  const qp = vscode.window.createQuickPick<T>();
  qp.title = o.title;
  qp.placeholder = o.placeholder;
  qp.items = o.items;
  position(qp, pos);
  setup(qp);

  const custom = async (text: string): Promise<T | undefined> => {
    const t = text.trim();
    return t && o.custom && !o.items.some(i => i.label === t) ? o.custom(t) : undefined;
  };

  let typed = 0, extra: T | undefined;
  if (o.custom) {
    qp.onDidChangeValue(async v => {
      const n = ++typed;
      const item = await custom(v);
      if (n !== typed || item?.label === extra?.label) {
        return;
      }

      extra = item;
      qp.items = item ? [...o.items, item] : o.items;
    });
  }

  return new Promise(resolve => {
    qp.onDidAccept(async () => {
      let r = result(qp);
      // Enter came before the typed text was looked up, so that nothing is listed (and selected) yet
      if (r === undefined && o.custom && !qp.canSelectMany && !qp.selectedItems.length) {
        r = await custom(qp.value) as R | undefined;
      }

      if (r === undefined) {
        return;
      }

      resolve(r);
      qp.hide();
    });

    qp.onDidTriggerButton(b => {
      if (b === vscode.QuickInputButtons.Back) {
        resolve(BACK);
        qp.hide();
      }
    });

    qp.onDidHide(() => {
      resolve(undefined);
      qp.dispose();
    });

    qp.show();
  });
}

/** A quick pick of one item; `active` is the item Enter alone chooses. */
export function pickStep<T extends vscode.QuickPickItem>(
  pos: StepPos | undefined,
  o: PickOptions<T> & { active?: T },
): Promise<T | Back | undefined> {
  return pick(pos, o, qp => {
    if (o.active) {
      qp.activeItems = [o.active];
    }
  }, qp => qp.selectedItems[0]);
}

/** A quick pick of any number of items; `selected` are the ones ticked at first. */
export function pickManyStep<T extends vscode.QuickPickItem>(
  pos: StepPos | undefined,
  o: PickOptions<T> & { selected?: readonly T[] },
): Promise<T[] | Back | undefined> {
  return pick(pos, o, qp => {
    qp.canSelectMany = true;
    qp.selectedItems = o.selected ?? o.items.filter(i => i.picked);
  }, qp => [...qp.selectedItems]);
}

export function inputStep(
  pos: StepPos | undefined,
  o: {
    title: string;
    prompt?: string;
    placeholder?: string;
    value?: string;
    validate?: (v: string) => string | undefined | Promise<string | undefined>;
  },
): Promise<string | Back | undefined> {
  const input = vscode.window.createInputBox();
  input.title = o.title;
  input.prompt = o.prompt;
  input.placeholder = o.placeholder;
  input.value = o.value ?? '';
  position(input, pos);

  return new Promise(resolve => {
    let check = 0;
    const validate = async (): Promise<boolean> => {
      const n = ++check, v = input.value;
      const invalid = await o.validate?.(v);

      if (n === check) {
        input.validationMessage = invalid;
      }

      return !invalid && v === input.value;
    };

    input.onDidChangeValue(() => void validate());

    input.onDidAccept(async () => {
      if (!(await validate())) {
        return;
      }

      resolve(input.value);
      input.hide();
    });

    input.onDidTriggerButton(b => {
      if (b === vscode.QuickInputButtons.Back) {
        resolve(BACK);
        input.hide();
      }
    });

    input.onDidHide(() => {
      resolve(undefined);
      input.dispose();
    });

    input.show();
  });
}

/**
 * Runs the steps of a prompt in order. A step stores its answer in the state it shares with the others and
 * returns true to go on, BACK to return to the step before it, and anything else to cancel. The steps are
 * planned anew after each answer, since an answer may add or remove later steps.
 */
export async function runSteps(plan: () => ((pos: StepPos) => Promise<boolean | Back | undefined>)[]): Promise<boolean> {
  let i = 0;
  for (;;) {
    const steps = plan();
    if (i >= steps.length) {
      return true;
    }

    const r = await steps[i]({ step: i + 1, totalSteps: steps.length });
    if (r === BACK) {
      i = Math.max(0, i - 1);
    } else if (r === true) {
      i++;
    } else {
      return false;
    }
  }
}
