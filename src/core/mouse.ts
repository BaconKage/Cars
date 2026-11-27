/**
 * Mouse camera input: drag to look around, wheel to zoom.
 * Driving: right button drags (left stays free for clicking UI). Garage: either button drags.
 * Movement accumulates until the camera consumes it once per frame.
 */
export class Mouse {
  dx = 0;
  dy = 0;
  wheel = 0;
  dragging = false;
  /** Seconds since the last drag movement (camera eases back after a while). */
  idle = 999;
  /** Which buttons may drag: 'right' while driving, 'any' in the garage. */
  mode: 'right' | 'any' = 'right';
  private down = -1;

  constructor(target: HTMLElement) {
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    target.addEventListener('pointerdown', (e) => {
      if (this.mode === 'right' && e.button !== 2) return;
      if (e.button !== 0 && e.button !== 2) return;
      this.down = e.button;
      this.dragging = true;
      target.setPointerCapture(e.pointerId);
      target.style.cursor = 'grabbing';
    });
    target.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
      this.idle = 0;
    });
    const up = (e: PointerEvent) => {
      if (e.button !== this.down) return;
      this.dragging = false;
      this.down = -1;
      target.style.cursor = '';
    };
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
    target.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        // Normalise lines/pages to pixels.
        const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
        this.wheel += e.deltaY * k;
      },
      { passive: false },
    );
  }

  /** Take the accumulated movement. */
  consume(): { dx: number; dy: number; wheel: number } {
    const out = { dx: this.dx, dy: this.dy, wheel: this.wheel };
    this.dx = this.dy = this.wheel = 0;
    return out;
  }

  tick(dt: number): void {
    if (!this.dragging) this.idle += dt;
  }
}
