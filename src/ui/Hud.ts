import type { Vehicle } from '../vehicle/Vehicle';
import { NEUTRAL, REVERSE } from '../vehicle/Gearbox';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, parent?: HTMLElement) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  parent?.appendChild(e);
  return e;
};

const W = 300;
const H = 270;

/**
 * Driving HUD: gauge cluster (rev counter or power reserve, speed, gear, auto/manual, boost),
 * shift lights, driver-aid lamps, thruster fuel, hints, performance toasts, controls overlay.
 * Scales with the window so it reads the same on a laptop and a big monitor.
 */
export class Hud {
  readonly root: HTMLDivElement;
  private br: HTMLDivElement;
  private tach: HTMLCanvasElement;
  private tctx: CanvasRenderingContext2D;
  private speedV: HTMLDivElement;
  private speedU: HTMLDivElement;
  private gearBox: HTMLDivElement;
  private gearV: HTMLDivElement;
  private gearM: HTMLDivElement;
  private lights: HTMLElement[] = [];
  private aids: Record<'tc' | 'abs' | 'esc', HTMLSpanElement>;
  private thrust: HTMLDivElement;
  private thrustFill: HTMLDivElement;
  private top: HTMLDivElement;
  private hint: HTMLDivElement;
  private help: HTMLDivElement;
  private toasts: HTMLDivElement;
  private hintTimer = 0;
  private flashT = 0;
  private topTimer = 0;
  private lastSpeed = '';
  private lastGear = '';
  private lastMode = '';
  private reserve = 100;
  private boostShown = 0;
  mph = false;
  showFps = false;
  /** Called when the on-screen Garage button is clicked. */
  onGarage: (() => void) | null = null;
  private dpr = Math.min(2, window.devicePixelRatio || 1);

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud', parent);

    // Bottom-right cluster, scaled as one block.
    this.br = el('div', 'hud-br', this.root);
    const lights = el('div', 'hud-lights', this.br);
    for (let i = 0; i < 10; i++) this.lights.push(el('i', '', lights));
    const cluster = el('div', 'hud-cluster', this.br);
    this.tach = el('canvas', '', cluster);
    this.tach.width = W * this.dpr;
    this.tach.height = H * this.dpr;
    this.tach.style.width = `${W}px`;
    this.tach.style.height = `${H}px`;
    this.tctx = this.tach.getContext('2d')!;
    const sp = el('div', 'hud-speed', cluster);
    this.speedV = el('div', 'v num', sp);
    this.speedU = el('div', 'u', sp);
    this.gearBox = el('div', 'hud-gear', cluster);
    this.gearV = el('div', 'g', this.gearBox);
    this.gearM = el('div', 'm', this.gearBox);
    const aids = el('div', 'hud-aids', this.br);
    this.aids = { tc: el('span', '', aids), abs: el('span', '', aids), esc: el('span', '', aids) };
    this.aids.tc.textContent = 'TC';
    this.aids.abs.textContent = 'ABS';
    this.aids.esc.textContent = 'ESC';
    this.thrust = el('div', 'hud-thrust', this.br);
    this.thrustFill = el('div', '', this.thrust);
    el('label', '', this.thrust).textContent = 'BOOST';

    this.top = el('div', 'hud-top', this.root);
    const menu = el('button', 'hud-menu', this.root);
    menu.innerHTML = '‹ Garage <kbd>Esc</kbd>';
    menu.addEventListener('click', () => this.onGarage?.());
    this.hint = el('div', 'hud-hint', this.root);
    this.toasts = el('div', 'hud-toasts', this.root);
    this.help = el('div', 'help', this.root);
    this.help.innerHTML = `
      <table>
        <tr><td><kbd>W</kbd> <kbd>S</kbd></td><td>Throttle / brake (hold S when stopped to reverse in auto)</td></tr>
        <tr><td><kbd>A</kbd> <kbd>D</kbd></td><td>Steer</td></tr>
        <tr><td><kbd>Space</kbd></td><td>Handbrake</td></tr>
        <tr><td><kbd>M</kbd></td><td>Automatic / manual</td></tr>
        <tr><td><kbd>E</kbd> <kbd>Q</kbd></td><td>Upshift / downshift (manual). Q from 1st → N → R</td></tr>
        <tr><td><kbd>Shift</kbd></td><td>Rocket thrusters (Roadster)</td></tr>
        <tr><td><kbd>C</kbd></td><td>Camera: chase, far, hood, bumper</td></tr>
        <tr><td>Right-drag</td><td>Look around · <b>Scroll</b> zoom</td></tr>
        <tr><td><kbd>R</kbd></td><td>Put the car back on its wheels</td></tr>
        <tr><td><kbd>T</kbd></td><td>Driver aids on / off (TC, ABS, ESC)</td></tr>
        <tr><td><kbd>Esc</kbd> / <kbd>G</kbd></td><td>Back to the garage (car select)</td></tr>
        <tr><td><kbd>\`</kbd> / <kbd>P</kbd></td><td>Telemetry / tuning panel</td></tr>
        <tr><td><kbd>H</kbd></td><td>Hide this</td></tr>
      </table>`;

    const scale = () => {
      const s = Math.min(1.35, Math.max(0.68, Math.min(window.innerHeight / 900, window.innerWidth / 1500)));
      this.root.style.setProperty('--hud-scale', s.toFixed(3));
    };
    scale();
    window.addEventListener('resize', scale);
  }

  toggleHelp(force?: boolean): void {
    this.help.classList.toggle('show', force);
  }

  show(on: boolean): void {
    this.root.style.display = on ? '' : 'none';
  }

  flashHint(text: string, seconds = 1.6): void {
    this.hint.textContent = text;
    this.hint.classList.add('show');
    this.hintTimer = seconds;
  }

  /** Performance result card (0–100, braking, top speed). */
  toast(label: string, value: string, best: boolean): void {
    const t = el('div', 'hud-toast' + (best ? ' best' : ''), this.toasts);
    t.innerHTML = `<span>${label}</span><b>${value}</b>${best ? '<em>NEW BEST</em>' : ''}`;
    requestAnimationFrame(() => t.classList.add('in'));
    setTimeout(() => t.classList.remove('in'), 4200);
    setTimeout(() => t.remove(), 4700);
  }

  update(v: Vehicle, dt: number, info: { fps: number; camera: string }): void {
    const e = v.cfg.engine;
    const gb = v.gearbox;

    // Speed
    const speed = this.mph ? v.speedKmh * 0.621371 : v.speedKmh;
    const s = Math.round(speed).toString();
    if (s !== this.lastSpeed) {
      this.speedV.textContent = s;
      this.lastSpeed = s;
    }
    this.speedU.textContent = this.mph ? 'MPH' : 'KM/H';

    // Gear
    let g: string;
    if (gb.isDirect) g = gb.gear === REVERSE ? 'R' : 'D';
    else if (gb.gear === REVERSE) g = 'R';
    else if (gb.gear === NEUTRAL) g = 'N';
    else g = String(gb.gear);
    if (gb.shifting && gb.to !== gb.gear) g = gb.to === REVERSE ? 'R' : gb.to === NEUTRAL ? 'N' : String(gb.to);
    if (g !== this.lastGear) {
      this.gearV.textContent = g;
      this.lastGear = g;
      // Little pop on every gear change.
      this.gearV.classList.remove('pop');
      void this.gearV.offsetWidth;
      this.gearV.classList.add('pop');
    }
    const mode = gb.isDirect ? 'SINGLE SPEED' : gb.manual ? 'MANUAL' : 'AUTO';
    if (mode !== this.lastMode) {
      this.gearM.textContent = mode;
      this.gearM.classList.toggle('manual', gb.manual);
      this.lastMode = mode;
    }
    this.gearBox.classList.toggle('refused', gb.refusedFlash > 0);

    if (gb.skipped) {
      this.flashHint(`LST ${gb.skipped}`, 1.0);
      gb.skipped = '';
    }

    // Shift lights
    this.flashT += dt;
    const frac = v.engine.rpm / e.redlineRpm;
    const lit = Math.max(0, Math.min(10, Math.floor(((frac - 0.62) / (0.96 - 0.62)) * 10)));
    const shiftNow = frac > 0.965 && !gb.isDirect;
    for (let i = 0; i < 10; i++) {
      let c = '';
      if (shiftNow) c = Math.floor(this.flashT * 12) % 2 ? 'b' : '';
      else if (i < lit) c = i < 4 ? 'g' : i < 7 ? 'y' : 'r';
      if (this.lights[i].className !== c) this.lights[i].className = c;
    }

    // Aids
    const set = (k: 'tc' | 'abs' | 'esc', enabled: boolean, active: boolean) => {
      const c = !enabled ? 'off' : active ? 'on' : '';
      if (this.aids[k].className !== c) this.aids[k].className = c;
    };
    set('tc', v.aids.tc, v.tcActive);
    set('abs', v.aids.abs, v.absActive);
    set('esc', v.aids.esc, v.escActive);

    // Thrusters
    const th = !!v.cfg.thrusters;
    this.thrust.style.display = th ? '' : 'none';
    if (th) {
      this.thrustFill.style.height = `${(v.thrusterFuel * 100).toFixed(1)}%`;
      this.thrust.classList.toggle('burn', v.thrusting);
    }

    // Top-left info (4×/s is plenty)
    this.topTimer -= dt;
    if (this.topTimer <= 0) {
      this.topTimer = 0.25;
      const fps = this.showFps ? `${info.fps.toFixed(0)} fps · ` : '';
      this.top.innerHTML = `<b>${v.cfg.name}</b><br>${fps}camera: ${info.camera} · <kbd>H</kbd> controls`;
    }

    // Hint
    if (this.hintTimer > 0) {
      this.hintTimer -= dt;
      if (this.hintTimer <= 0) this.hint.classList.remove('show');
    }

    if (v.cfg.look?.gauge === 'powerReserve') this.drawPowerReserve(v);
    else this.drawTach(v);
  }

  /** Dark glass disc behind the dial so it reads over a bright sky. */
  private face(c: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
    const g = c.createRadialGradient(cx, cy, r * 0.2, cx, cy, r + 18);
    g.addColorStop(0, 'rgba(8,10,14,0.62)');
    g.addColorStop(0.85, 'rgba(8,10,14,0.5)');
    g.addColorStop(1, 'rgba(8,10,14,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, r + 18, 0, Math.PI * 2);
    c.fill();
  }

  private drawTach(v: Vehicle): void {
    const c = this.tctx;
    const d = this.dpr;
    const e = v.cfg.engine;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, W, H);
    const cx = W / 2;
    const cy = 140;
    const r = 112;
    const a0 = Math.PI * 0.75;
    const a1 = Math.PI * 2.25;
    const maxRpm = Math.ceil((e.limiterRpm * 1.04) / 1000) * 1000;
    const ang = (rpm: number) => a0 + (a1 - a0) * Math.min(1, Math.max(0, rpm / maxRpm));
    this.face(c, cx, cy, r);

    // Track and redline zone.
    c.lineCap = 'round';
    c.lineWidth = 7;
    c.strokeStyle = 'rgba(255,255,255,0.09)';
    c.beginPath();
    c.arc(cx, cy, r, a0, a1);
    c.stroke();
    c.lineCap = 'butt';
    c.lineWidth = 4;
    c.strokeStyle = 'rgba(255,59,48,0.8)';
    c.beginPath();
    c.arc(cx, cy, r + 8, ang(e.redlineRpm), a1);
    c.stroke();

    // Ticks: major with numbers, minor between.
    const step = maxRpm > 12000 ? 3000 : 1000;
    c.font = '600 12px Inter, Segoe UI, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let rpm = 0; rpm <= maxRpm; rpm += step / 4) {
      const major = rpm % step === 0;
      const a = ang(rpm);
      const x = Math.cos(a);
      const y = Math.sin(a);
      const red = rpm >= e.redlineRpm;
      c.strokeStyle = red ? 'rgba(255,90,80,0.95)' : major ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.28)';
      c.lineWidth = major ? 2.5 : 1.2;
      c.beginPath();
      c.moveTo(cx + x * (r - 10), cy + y * (r - 10));
      c.lineTo(cx + x * (r - (major ? 22 : 16)), cy + y * (r - (major ? 22 : 16)));
      c.stroke();
      if (major) {
        c.fillStyle = red ? 'rgba(255,110,100,0.95)' : 'rgba(255,255,255,0.7)';
        c.fillText(String(rpm / 1000), cx + x * (r - 35), cy + y * (r - 35));
      }
    }

    // Live rpm arc with glow.
    const rpm = v.engine.rpm;
    const nearRed = rpm > e.redlineRpm * 0.93;
    const col = nearRed ? '#ff3b30' : '#ffb020';
    c.lineCap = 'round';
    c.lineWidth = 7;
    c.shadowColor = col;
    c.shadowBlur = 14;
    const grad = c.createLinearGradient(cx - r, cy + r, cx + r, cy - r);
    grad.addColorStop(0, 'rgba(255,255,255,0.85)');
    grad.addColorStop(1, col);
    c.strokeStyle = grad;
    c.beginPath();
    c.arc(cx, cy, r, a0, Math.max(a0 + 0.001, ang(rpm)));
    c.stroke();
    c.shadowBlur = 0;
    // Needle
    const a = ang(rpm);
    c.strokeStyle = nearRed ? '#ff5a50' : '#ffffff';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(cx + Math.cos(a) * (r - 28), cy + Math.sin(a) * (r - 28));
    c.lineTo(cx + Math.cos(a) * (r + 6), cy + Math.sin(a) * (r + 6));
    c.stroke();

    c.fillStyle = 'rgba(255,255,255,0.45)';
    c.font = '600 9px Inter, Segoe UI, sans-serif';
    c.fillText(e.electric ? 'MOTOR ×1000 RPM' : '×1000 RPM', cx, cy + 86);

    // Boost (turbo) or power (electric) bar along the bottom.
    let bar = -1;
    let label = '';
    if (e.turboLag > 0) {
      bar = v.engine.boost;
      label = 'BOOST';
    } else if (e.electric) {
      bar = Math.max(0, v.engine.lastTorque * v.engine.omega) / 1.0e6;
      label = 'POWER';
    }
    if (bar >= 0) this.drawBar(c, cx, cy + 100, label, bar);
  }

  private drawBar(c: CanvasRenderingContext2D, cx: number, y: number, label: string, value: number): void {
    this.boostShown += (Math.min(1, value) - this.boostShown) * 0.25;
    const w = 84;
    c.fillStyle = 'rgba(255,255,255,0.12)';
    c.fillRect(cx - w / 2, y, w, 4);
    c.fillStyle = '#5ab0ff';
    c.fillRect(cx - w / 2, y, w * this.boostShown, 4);
    c.fillStyle = 'rgba(255,255,255,0.5)';
    c.font = '600 8px Inter, Segoe UI, sans-serif';
    c.fillText(label, cx, y + 13);
  }

  /** Rolls-Royce style: no rev counter, a "power reserve" needle that drops as you use the engine. */
  private drawPowerReserve(v: Vehicle): void {
    const c = this.tctx;
    const d = this.dpr;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, W, H);
    const cx = W / 2;
    const cy = 140;
    const r = 112;
    const a0 = Math.PI * 0.75;
    const a1 = Math.PI * 2.25;
    this.face(c, cx, cy, r);
    const used = Math.max(0, (v.engine.lastTorque * v.engine.omega) / 420000);
    this.reserve += (100 * (1 - Math.min(1, used)) - this.reserve) * 0.15;
    const ang = (pct: number) => a0 + (a1 - a0) * (pct / 100);
    c.lineCap = 'round';
    c.lineWidth = 2;
    c.strokeStyle = 'rgba(245,241,230,0.5)';
    c.beginPath();
    c.arc(cx, cy, r, a0, a1);
    c.stroke();
    c.font = '500 12px Georgia, serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let pct = 0; pct <= 100; pct += 5) {
      const a = ang(pct);
      const major = pct % 25 === 0;
      c.strokeStyle = 'rgba(245,241,230,0.6)';
      c.lineWidth = major ? 2 : 1;
      c.beginPath();
      c.moveTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
      c.lineTo(cx + Math.cos(a) * (r - (major ? 16 : 11)), cy + Math.sin(a) * (r - (major ? 16 : 11)));
      c.stroke();
      if (major) {
        c.fillStyle = 'rgba(245,241,230,0.8)';
        c.fillText(String(pct), cx + Math.cos(a) * (r - 30), cy + Math.sin(a) * (r - 30));
      }
    }
    const a = ang(this.reserve);
    c.strokeStyle = '#f5f1e6';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(cx + Math.cos(a) * (r - 42), cy + Math.sin(a) * (r - 42));
    c.lineTo(cx + Math.cos(a) * (r + 4), cy + Math.sin(a) * (r + 4));
    c.stroke();
    c.fillStyle = 'rgba(245,241,230,0.6)';
    c.font = 'italic 500 10px Georgia, serif';
    c.fillText('Power Reserve', cx, cy + 86);
  }
}
