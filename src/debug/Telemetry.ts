import type { Vehicle } from '../vehicle/Vehicle';

const RAD = 180 / Math.PI;

/** Live readouts: per-tyre load and slip, rpm, gear, inputs, g-force. You can't tune what you can't see. */
export class Telemetry {
  readonly root: HTMLDivElement;
  private text: HTMLPreElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private timer = 0;
  visible = false;
  private trail: [number, number][] = [];

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'telemetry';
    this.text = document.createElement('pre');
    this.text.style.margin = '0';
    this.canvas = document.createElement('canvas');
    this.canvas.width = 332;
    this.canvas.height = 150;
    this.ctx = this.canvas.getContext('2d')!;
    this.root.append(this.text, this.canvas);
    parent.appendChild(this.root);
  }

  toggle(): void {
    this.visible = !this.visible;
    this.root.classList.toggle('show', this.visible);
  }

  update(v: Vehicle, dt: number, droppedSteps: number): void {
    if (!this.visible) return;
    this.trail.push([v.gLat, v.gLong]);
    if (this.trail.length > 90) this.trail.shift();
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 1 / 15;

    const w = v.wheels;
    const f = (n: number, d = 2, p = 6) => n.toFixed(d).padStart(p);
    const row = (label: string, fn: (i: number) => string) => `${label.padEnd(9)}${[0, 1, 2, 3].map(fn).join(' ')}`;
    const gb = v.gearbox;
    this.text.textContent = [
      `rpm ${f(v.engine.rpm, 0, 5)}  gear ${gb.gear}${gb.shifting ? '*' : ' '}  ${gb.manual ? 'M' : 'A'}  clutch ${f(v.clutchEngage, 2, 4)}${v.clutchSlipping ? ' slip' : '     '}`,
      `thr ${f(v.inputs.throttle, 2, 4)} eff ${f(v.engine.throttleEff, 2, 4)}  brk ${f(v.inputs.brake, 2, 4)}  hb ${f(v.inputs.handbrake, 1, 3)}  boost ${f(v.engine.boost, 2, 4)}`,
      `steer in ${f(v.inputs.steer, 2, 5)}  wheel ${f(v.steerAngle * RAD, 1, 5)}°  body slip ${f(v.bodySlip * RAD, 1, 5)}°`,
      `g lat ${f(v.gLat, 2, 5)}  long ${f(v.gLong, 2, 5)}   TC ${f(v.tcCut, 2, 4)} ESC ${f(v.escCut, 2, 4)}`,
      ``,
      `           FL     FR     RL     RR`,
      row('load kN', (i) => f(w[i].load / 1000, 2)),
      row('slip %', (i) => f(w[i].slipRatio * 100, 1)),
      row('angle °', (i) => f(w[i].slipAngle * RAD, 1)),
      row('combined', (i) => f(w[i].combined, 2)),
      row('slip m/s', (i) => f(w[i].slipVel, 1)),
      row('susp mm', (i) => f(w[i].compression * 1000, 0)),
      droppedSteps ? `dropped physics steps: ${droppedSteps}` : '',
    ].join('\n');

    // g-circle + per-wheel combined slip bars
    const c = this.ctx;
    c.clearRect(0, 0, 332, 150);
    const cx = 75;
    const cy = 75;
    const R = 62; // 1.5 g
    c.strokeStyle = 'rgba(255,255,255,0.18)';
    c.lineWidth = 1;
    for (const g of [0.5, 1, 1.5]) {
      c.beginPath();
      c.arc(cx, cy, (g / 1.5) * R, 0, Math.PI * 2);
      c.stroke();
    }
    c.beginPath();
    c.moveTo(cx - R, cy);
    c.lineTo(cx + R, cy);
    c.moveTo(cx, cy - R);
    c.lineTo(cx, cy + R);
    c.stroke();
    c.fillStyle = 'rgba(255,176,32,0.35)';
    for (const [x, y] of this.trail) c.fillRect(cx + (x / 1.5) * R - 1, cy - (y / 1.5) * R - 1, 2, 2);
    c.fillStyle = '#ffb020';
    c.beginPath();
    c.arc(cx + (v.gLat / 1.5) * R, cy - (v.gLong / 1.5) * R, 4, 0, Math.PI * 2);
    c.fill();

    const names = ['FL', 'FR', 'RL', 'RR'];
    for (let i = 0; i < 4; i++) {
      const x = 170 + (i % 2) * 80;
      const y = 14 + Math.floor(i / 2) * 68;
      const s = Math.min(2.5, w[i].combined);
      c.fillStyle = 'rgba(255,255,255,0.08)';
      c.fillRect(x, y, 66, 46);
      c.fillStyle = s < 0.9 ? '#34d399' : s < 1.15 ? '#ffb020' : '#ff3b30';
      c.fillRect(x, y + 46 - (s / 2.5) * 46, 66, (s / 2.5) * 46);
      c.strokeStyle = 'rgba(255,255,255,0.5)';
      c.beginPath();
      c.moveTo(x, y + 46 - (1 / 2.5) * 46);
      c.lineTo(x + 66, y + 46 - (1 / 2.5) * 46);
      c.stroke();
      c.fillStyle = '#fff';
      c.font = '10px monospace';
      c.fillText(`${names[i]} ${w[i].onGround ? '' : 'air'}`, x + 3, y + 11);
    }
  }
}
