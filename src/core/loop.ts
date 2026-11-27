/**
 * Fixed-timestep loop. Physics always advances in steps of exactly `dt`, no matter the frame rate,
 * so the car handles the same at 30, 60 or 144 fps. Rendering gets an interpolation factor
 * (0..1) between the last two physics states so motion stays smooth.
 */
export class FixedLoop {
  readonly dt: number;
  private acc = 0;
  private last = 0;
  private running = false;
  /** Physics steps that had to be dropped because a frame took too long (debug). */
  droppedSteps = 0;
  fps = 0;
  private fpsFrames = 0;
  private fpsTime = 0;

  constructor(
    hz: number,
    private step: (dt: number) => void,
    private render: (alpha: number, frameDt: number) => void,
    private maxStepsPerFrame = 8,
  ) {
    this.dt = 1 / hz;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    if (!this.running) return;
    let frameDt = (now - this.last) / 1000;
    this.last = now;
    // A backgrounded tab can return after seconds; don't try to catch that up.
    if (frameDt > 0.25) frameDt = 0.25;

    this.fpsFrames++;
    this.fpsTime += frameDt;
    if (this.fpsTime >= 0.5) {
      this.fps = this.fpsFrames / this.fpsTime;
      this.fpsFrames = 0;
      this.fpsTime = 0;
    }

    this.acc += frameDt;
    let steps = 0;
    while (this.acc >= this.dt) {
      if (steps >= this.maxStepsPerFrame) {
        this.droppedSteps += Math.floor(this.acc / this.dt);
        this.acc = 0;
        break;
      }
      this.step(this.dt);
      this.acc -= this.dt;
      steps++;
    }
    this.render(this.acc / this.dt, frameDt);
    requestAnimationFrame(this.frame);
  };
}
