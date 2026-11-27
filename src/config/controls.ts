// All key bindings live here. Values are KeyboardEvent.code (layout independent).
// Shifting is paddle style: Q = down, E = up. Swap the two arrays below to reverse it.

export const BINDINGS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  toggleManual: ['KeyM'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
  thrusters: ['ShiftLeft', 'ShiftRight'],
  camera: ['KeyC'],
  reset: ['KeyR'],
  toggleAids: ['KeyT'],
  garage: ['Escape', 'KeyG'],
  telemetry: ['Backquote'],
  tuning: ['KeyP'],
  help: ['KeyH'],
} as const;

export type Action = keyof typeof BINDINGS;
