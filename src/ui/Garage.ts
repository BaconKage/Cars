import type { CarConfig } from '../vehicle/types';
import type { Settings } from '../core/settings';
import { PAINTS } from './paints';

const GEARBOX: Record<string, string> = {
  torqueConverter: 'automatic',
  dct: 'dual-clutch',
  singleClutch: 'single-clutch',
  multiClutch: 'multi-clutch LST',
  direct: 'single speed',
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Ratings out of 10, from the car's real figures (the same numbers the physics is tuned to). */
function ratings(c: CarConfig): [string, number][] {
  const t = c.targets;
  return [
    ['Speed', clamp01((t.topSpeedKmh - 180) / (500 - 180))],
    ['Acceleration', clamp01((6.5 - t.zeroTo100) / (6.5 - 1.9))],
    ['Handling', clamp01((t.latG - 0.7) / (1.3 - 0.7))],
    ['Braking', clamp01((46 - t.brake100M) / (46 - 26))],
    ['Power', clamp01(t.powerHp / 1650)],
  ];
}

export interface GarageCallbacks {
  onSelect(i: number): void;
  onDrive(): void;
  onPaint(color: number): void;
  onSettings(s: Settings): void;
  onResetBest(): void;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  parent?.appendChild(e);
  return e;
};

/** Car select screen over the studio showroom. */
export class Garage {
  readonly root: HTMLDivElement;
  private catEl: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private blurbEl: HTMLDivElement;
  private barsEl: HTMLDivElement;
  private specsEl: HTMLDivElement;
  private bestEl: HTMLDivElement;
  private creditEl: HTMLDivElement;
  private paintEl: HTMLDivElement;
  private paintName: HTMLDivElement;
  private cards: HTMLDivElement[] = [];
  private driveBtn: HTMLButtonElement;
  private settingsModal: HTMLDivElement;
  private controlsModal: HTMLDivElement;
  index = 0;
  visible = true;

  constructor(
    parent: HTMLElement,
    private cars: CarConfig[],
    private settings: Settings,
    private cb: GarageCallbacks,
  ) {
    this.root = h('div', 'garage', parent);
    const top = h('div', 'g-top', this.root);
    h('div', 'g-brand', top, 'GARAGE');
    h('div', 'g-hint', top, 'Drag to look around · Scroll to zoom');
    const topBtns = h('div', 'g-topbtns', top);
    const setBtn = h('button', 'g-btn', topBtns, 'Settings');
    const ctlBtn = h('button', 'g-btn', topBtns, 'Controls');

    const info = h('div', 'g-info', this.root);
    this.catEl = h('div', 'g-cat', info);
    this.titleEl = h('div', 'g-title', info);
    this.blurbEl = h('div', 'g-blurb', info);
    this.barsEl = h('div', 'g-bars', info);
    this.specsEl = h('div', 'g-specs', info);
    this.bestEl = h('div', 'g-best', info);
    this.creditEl = h('div', 'g-credit', info);

    const paint = h('div', 'g-paint', this.root);
    h('div', 'g-label', paint, 'PAINT');
    this.paintEl = h('div', 'g-swatches', paint);
    this.paintName = h('div', 'g-paintname', paint);

    const bottom = h('div', 'g-bottom', this.root);
    const cards = h('div', 'g-cards', bottom);
    cars.forEach((c, i) => {
      const card = h('div', 'g-card', cards);
      card.innerHTML = `<div class="k">${i + 1}</div><div class="n">${c.name}</div><div class="c">${c.category.toUpperCase()} · ${c.targets.powerHp.toLocaleString()} HP</div><span class="sw"></span>`;
      card.addEventListener('click', () => this.select(i));
      card.addEventListener('dblclick', () => this.cb.onDrive());
      this.cards.push(card);
    });
    const go = h('div', 'g-go', bottom);
    this.driveBtn = h('button', 'g-drive', go, 'DRIVE');
    this.driveBtn.addEventListener('click', () => this.cb.onDrive());
    h('div', 'g-gohint', go, '<kbd>Enter</kbd> drive · <kbd>←</kbd><kbd>→</kbd> choose');

    this.settingsModal = this.buildSettings();
    this.controlsModal = this.buildControls();
    setBtn.addEventListener('click', () => this.openModal(this.settingsModal));
    ctlBtn.addEventListener('click', () => this.openModal(this.controlsModal));

    window.addEventListener('keydown', (e) => {
      if (!this.visible || this.modalOpen) return;
      if (e.code === 'ArrowRight') this.select((this.index + 1) % cars.length);
      else if (e.code === 'ArrowLeft') this.select((this.index + cars.length - 1) % cars.length);
      else if (e.code === 'Enter') this.cb.onDrive();
      else if (/^Digit[1-9]$/.test(e.code)) {
        const i = Number(e.code.slice(5)) - 1;
        if (i < cars.length) this.select(i);
      }
    });
    this.render();
  }

  get modalOpen(): boolean {
    return this.settingsModal.classList.contains('open') || this.controlsModal.classList.contains('open');
  }

  /** Close an open modal; returns true if one was open (Esc goes here first). */
  closeModal(): boolean {
    const was = this.modalOpen;
    this.settingsModal.classList.remove('open');
    this.controlsModal.classList.remove('open');
    return was;
  }

  private openModal(m: HTMLDivElement): void {
    this.closeModal();
    m.classList.add('open');
  }

  select(i: number): void {
    if (i === this.index) return;
    this.index = i;
    this.render();
    this.cb.onSelect(i);
  }

  /** Highlight a car without triggering a respawn. */
  setIndex(i: number): void {
    this.index = i;
    this.render();
  }

  /** "RESUME" when returning to the car you were driving, "DRIVE" for a fresh pick. */
  setResume(resume: boolean): void {
    this.driveBtn.textContent = resume ? 'RESUME' : 'DRIVE';
  }

  show(on: boolean): void {
    this.visible = on;
    this.root.classList.toggle('hidden', !on);
    if (!on) this.closeModal();
    else this.render();
  }

  paintFor(c: CarConfig): number {
    return this.settings.paint[c.id] ?? c.body.color;
  }

  private render(): void {
    const c = this.cars[this.index];
    this.catEl.textContent = c.category.toUpperCase();
    this.titleEl.textContent = c.name;
    this.blurbEl.textContent = c.blurb;
    this.barsEl.innerHTML = ratings(c)
      .map(([k, v]) => `<div class="g-bar"><span>${k}</span><i><b style="width:${(v * 100).toFixed(0)}%"></b></i><em>${(v * 10).toFixed(1)}</em></div>`)
      .join('');
    const mph = this.settings.mph;
    const top = mph ? `${Math.round(c.targets.topSpeedKmh * 0.621)} mph` : `${c.targets.topSpeedKmh} km/h`;
    const gears = c.gearbox.style === 'direct' ? '1-speed' : `${c.gearbox.ratios.length}-speed ${GEARBOX[c.gearbox.style]}`;
    this.specsEl.innerHTML = [
      ['Power', `${c.targets.powerHp.toLocaleString()} hp`],
      ['Weight', `${c.massKg.toLocaleString()} kg`],
      ['Drive', c.drivetrain.layout],
      ['Gearbox', gears],
      [mph ? '0–62 mph' : '0–100', `${c.targets.zeroTo100} s`],
      ['Top speed', top],
    ]
      .map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`)
      .join('');

    const best = this.settings.best[c.id];
    const bits: string[] = [];
    if (best?.t100) bits.push(`${mph ? '0–62' : '0–100'} <b>${best.t100.toFixed(2)} s</b>`);
    if (best?.t200) bits.push(`${mph ? '0–124' : '0–200'} <b>${best.t200.toFixed(2)} s</b>`);
    if (best?.brake) bits.push(`${mph ? '62–0' : '100–0'} <b>${best.brake.toFixed(1)} m</b>`);
    if (best?.top) bits.push(`top <b>${mph ? Math.round(best.top * 0.621) + ' mph' : Math.round(best.top) + ' km/h'}</b>`);
    this.bestEl.innerHTML = bits.length ? `YOUR BEST · ${bits.join(' · ')}` : '';
    const cr = c.look?.model?.credit;
    this.creditEl.innerHTML = cr
      ? `3D model: <a href="${cr.url}" target="_blank" rel="noopener">${cr.title}</a> by ${cr.author} · ${cr.license} · optimised for real time`
      : '';

    const current = this.paintFor(c);
    this.paintEl.innerHTML = '';
    for (const [name, color] of PAINTS[c.id] ?? [['Factory', c.body.color] as [string, number]]) {
      const sw = h('button', 'g-swatch' + (color === current ? ' sel' : ''), this.paintEl);
      sw.style.background = '#' + color.toString(16).padStart(6, '0');
      sw.title = name;
      sw.addEventListener('click', () => {
        this.settings.paint[c.id] = color;
        this.cb.onPaint(color);
        this.render();
      });
      if (color === current) this.paintName.textContent = name;
    }
    this.cards.forEach((card, i) => {
      card.classList.toggle('sel', i === this.index);
      const sw = card.querySelector('.sw') as HTMLElement;
      sw.style.background = '#' + this.paintFor(this.cars[i]).toString(16).padStart(6, '0');
    });
  }

  // ------------------------------------------------------------------------------------------

  private buildSettings(): HTMLDivElement {
    const s = this.settings;
    const m = h('div', 'g-modal', this.root);
    const panel = h('div', 'g-panel', m);
    h('div', 'g-panel-title', panel, 'Settings');
    const body = h('div', 'g-form', panel);
    const changed = () => {
      this.cb.onSettings(s);
      this.render();
    };

    const seg = <T extends string>(label: string, options: [T, string][], get: () => T, set: (v: T) => void) => {
      const row = h('div', 'g-row', body);
      h('label', '', row, label);
      const box = h('div', 'g-seg', row);
      const draw = () => {
        box.innerHTML = '';
        for (const [v, text] of options) {
          const b = h('button', get() === v ? 'on' : '', box, text);
          b.addEventListener('click', () => {
            set(v);
            draw();
            changed();
          });
        }
      };
      draw();
    };
    const toggle = (label: string, get: () => boolean, set: (v: boolean) => void) =>
      seg<'on' | 'off'>(label, [['on', 'On'], ['off', 'Off']], () => (get() ? 'on' : 'off'), (v) => set(v === 'on'));
    const slider = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, fmt: (v: number) => string) => {
      const row = h('div', 'g-row', body);
      h('label', '', row, label);
      const wrap = h('div', 'g-slider', row);
      const input = h('input', '', wrap);
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(get());
      const out = h('span', '', wrap, fmt(get()));
      input.addEventListener('input', () => {
        set(Number(input.value));
        out.textContent = fmt(Number(input.value));
        changed();
      });
    };

    h('div', 'g-section', body, 'Driving');
    seg<'auto' | 'manual'>('Transmission', [['auto', 'Automatic'], ['manual', 'Manual']], () => s.transmission, (v) => (s.transmission = v));
    toggle('Traction control', () => s.tc, (v) => (s.tc = v));
    toggle('ABS', () => s.abs, (v) => (s.abs = v));
    toggle('Stability control', () => s.esc, (v) => (s.esc = v));
    slider('Steering assist', 0, 1, 0.05, () => s.steerAssist, (v) => (s.steerAssist = v), (v) => `${Math.round(v * 100)}%`);
    seg<'kmh' | 'mph'>('Units', [['kmh', 'km/h'], ['mph', 'mph']], () => (s.mph ? 'mph' : 'kmh'), (v) => (s.mph = v === 'mph'));

    h('div', 'g-section', body, 'Camera');
    seg<Settings['camera']>('Default view', [['chase', 'Chase'], ['far', 'Far'], ['hood', 'Hood'], ['bumper', 'Bumper']], () => s.camera, (v) => (s.camera = v));
    slider('Mouse sensitivity', 0.3, 2.5, 0.05, () => s.mouseSensitivity, (v) => (s.mouseSensitivity = v), (v) => `${v.toFixed(2)}×`);

    h('div', 'g-section', body, 'Graphics & sound');
    seg<Settings['quality']>('Quality', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], () => s.quality, (v) => (s.quality = v));
    toggle('Show FPS', () => s.showFps, (v) => (s.showFps = v));
    slider('Volume', 0, 1, 0.05, () => s.volume, (v) => (s.volume = v), (v) => `${Math.round(v * 100)}%`);

    const foot = h('div', 'g-panel-foot', panel);
    const reset = h('button', 'g-btn', foot, 'Reset best times');
    reset.addEventListener('click', () => {
      this.cb.onResetBest();
      this.render();
    });
    const close = h('button', 'g-btn primary', foot, 'Done');
    close.addEventListener('click', () => this.closeModal());
    m.addEventListener('click', (e) => {
      if (e.target === m) this.closeModal();
    });
    return m;
  }

  private buildControls(): HTMLDivElement {
    const m = h('div', 'g-modal', this.root);
    const panel = h('div', 'g-panel', m);
    h('div', 'g-panel-title', panel, 'Controls');
    const rows: [string, string][] = [
      ['<kbd>W</kbd> <kbd>S</kbd>', 'Throttle / brake (hold S at a stop to reverse in automatic)'],
      ['<kbd>A</kbd> <kbd>D</kbd>', 'Steer'],
      ['<kbd>Space</kbd>', 'Handbrake'],
      ['<kbd>M</kbd>', 'Automatic / manual'],
      ['<kbd>E</kbd> <kbd>Q</kbd>', 'Shift up / down (manual). Q from 1st → N → R'],
      ['<kbd>Shift</kbd>', 'Rocket thrusters (Roadster)'],
      ['<kbd>C</kbd>', 'Camera: chase, far, hood, bumper'],
      ['Right-drag', 'Look around the car (eases back when you drive on)'],
      ['Scroll', 'Zoom the camera in / out'],
      ['<kbd>R</kbd>', 'Put the car back on its wheels'],
      ['<kbd>T</kbd>', 'Driver aids on / off'],
      ['<kbd>Esc</kbd> / <kbd>G</kbd>', 'Garage'],
      ['<kbd>H</kbd>', 'Controls overlay while driving'],
      ['<kbd>`</kbd> / <kbd>P</kbd>', 'Telemetry / tuning sliders'],
    ];
    h('table', 'g-keys', panel, rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join(''));
    const foot = h('div', 'g-panel-foot', panel);
    const close = h('button', 'g-btn primary', foot, 'Done');
    close.addEventListener('click', () => this.closeModal());
    m.addEventListener('click', (e) => {
      if (e.target === m) this.closeModal();
    });
    return m;
  }
}
