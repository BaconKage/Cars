import { BINDINGS, type Action } from '../config/controls';

const codeToActions = new Map<string, Action[]>();
for (const [action, codes] of Object.entries(BINDINGS) as [Action, readonly string[]][]) {
  for (const code of codes) {
    const list = codeToActions.get(code) ?? [];
    list.push(action);
    codeToActions.set(code, list);
  }
}

/** Raw keyboard state. Held keys are polled; presses are queued and consumed once. */
export class Input {
  private held = new Set<string>();
  private presses = new Map<Action, number>();
  enabled = true;

  constructor(target: Window = window) {
    target.addEventListener('keydown', (e) => {
      const actions = codeToActions.get(e.code);
      if (!actions) return;
      // Keep the page from scrolling / browser shortcuts stealing game keys.
      if (e.code.startsWith('Arrow') || e.code === 'Space' || e.code === 'Backquote') e.preventDefault();
      if (!e.repeat) {
        for (const a of actions) this.presses.set(a, (this.presses.get(a) ?? 0) + 1);
      }
      this.held.add(e.code);
    });
    target.addEventListener('keyup', (e) => this.held.delete(e.code));
    target.addEventListener('blur', () => this.held.clear());
  }

  isDown(action: Action): boolean {
    if (!this.enabled) return false;
    for (const code of BINDINGS[action]) if (this.held.has(code)) return true;
    return false;
  }

  /** Returns how many times the action was pressed since the last call, and clears it. */
  consume(action: Action): number {
    const n = this.presses.get(action) ?? 0;
    if (n) this.presses.delete(action);
    return this.enabled ? n : 0;
  }

  clearPresses(): void {
    this.presses.clear();
  }
}
