import { Pane } from 'tweakpane';
import type { Vehicle } from '../vehicle/Vehicle';
import type { Settings } from '../core/settings';

/**
 * Live sliders bound straight to the car's config. Every change re-derives the physics, so you
 * can feel the difference immediately. "Copy config" puts the tuned values on the clipboard.
 */
export class TuningPanel {
  private pane: Pane | null = null;
  private container: HTMLDivElement;
  visible = false;

  constructor(
    parent: HTMLElement,
    private settings: Settings,
    private onSettings: (s: Settings) => void,
    private onResetCar: () => void,
  ) {
    this.container = document.createElement('div');
    this.container.className = 'tuning';
    Object.assign(this.container.style, {
      position: 'absolute',
      right: '20px',
      top: '16px',
      width: '300px',
      maxHeight: 'calc(100vh - 300px)',
      overflowY: 'auto',
      pointerEvents: 'auto',
      display: 'none',
    });
    parent.appendChild(this.container);
  }

  toggle(): void {
    this.visible = !this.visible;
    this.container.style.display = this.visible ? '' : 'none';
  }

  bind(v: Vehicle): void {
    this.pane?.dispose();
    const pane = new Pane({ title: `Tuning — ${v.cfg.name}`, container: this.container });
    this.pane = pane;
    const apply = () => v.applyConfig();
    const cfg = v.cfg;

    const settings = pane.addFolder({ title: 'Settings' });
    settings.addBinding(this.settings, 'mph', { label: 'mph' }).on('change', () => this.onSettings(this.settings));
    settings
      .addBinding(this.settings, 'quality', { options: { Low: 'low', Medium: 'medium', High: 'high' } })
      .on('change', () => this.onSettings(this.settings));
    settings.addBinding(this.settings, 'volume', { min: 0, max: 1, step: 0.05 }).on('change', () => this.onSettings(this.settings));

    const aids = pane.addFolder({ title: 'Driver aids' });
    aids.addBinding(v.aids, 'tc', { label: 'traction ctrl' });
    aids.addBinding(v.aids, 'abs', { label: 'ABS' });
    aids.addBinding(v.aids, 'esc', { label: 'stability' });
    aids.addBinding(v.aids, 'steerAssist', { label: 'steer assist', min: 0, max: 1, step: 0.05 });

    const st = pane.addFolder({ title: 'Steering & input', expanded: false });
    st.addBinding(cfg.steering, 'maxLockDeg', { min: 15, max: 50, step: 0.5 });
    st.addBinding(cfg.steering, 'lockAllowance', { min: 0.3, max: 2, step: 0.05 });
    st.addBinding(cfg.steering, 'steerRate', { min: 0.5, max: 6, step: 0.1 });
    st.addBinding(cfg.steering, 'throttleRampS', { min: 0.02, max: 1, step: 0.01 });

    const t = pane.addFolder({ title: 'Tyres', expanded: false });
    t.addBinding(cfg.tires, 'mu', { min: 0.5, max: 2, step: 0.01 }).on('change', apply);
    t.addBinding(cfg.tires, 'rearGrip', { min: 0.7, max: 1.4, step: 0.01 }).on('change', apply);
    t.addBinding(cfg.tires, 'longGrip', { min: 0.8, max: 1.4, step: 0.01 }).on('change', apply);
    t.addBinding(cfg.tires, 'peakSlipRatio', { min: 0.04, max: 0.25, step: 0.005 }).on('change', apply);
    t.addBinding(cfg.tires, 'peakSlipAngleDeg', { min: 3, max: 15, step: 0.1 }).on('change', apply);
    t.addBinding(cfg.tires, 'shape', { min: 1.1, max: 1.9, step: 0.01 }).on('change', apply);
    t.addBinding(cfg.tires, 'loadSensitivity', { min: 0, max: 0.4, step: 0.01 }).on('change', apply);

    const s = pane.addFolder({ title: 'Suspension', expanded: false });
    s.addBinding(cfg.suspension, 'springF', { min: 10000, max: 250000, step: 500 }).on('change', apply);
    s.addBinding(cfg.suspension, 'springR', { min: 10000, max: 250000, step: 500 }).on('change', apply);
    s.addBinding(cfg.suspension, 'bumpRatio', { min: 0.05, max: 1.5, step: 0.01 }).on('change', apply);
    s.addBinding(cfg.suspension, 'reboundRatio', { min: 0.05, max: 1.5, step: 0.01 }).on('change', apply);
    s.addBinding(cfg.suspension, 'antiRollF', { min: 0, max: 60000, step: 250 }).on('change', apply);
    s.addBinding(cfg.suspension, 'antiRollR', { min: 0, max: 60000, step: 250 }).on('change', apply);
    s.addBinding(cfg.suspension, 'rollCenterF', { min: 0, max: 0.5, step: 0.01 }).on('change', apply);
    s.addBinding(cfg.suspension, 'rollCenterR', { min: 0, max: 0.5, step: 0.01 }).on('change', apply);
    s.addBinding(cfg, 'cgHeight', { min: 0.25, max: 0.9, step: 0.01 }).on('change', apply);
    s.addBinding(cfg, 'frontWeight', { min: 0.3, max: 0.65, step: 0.005 }).on('change', apply);

    const e = pane.addFolder({ title: 'Engine & drivetrain', expanded: false });
    e.addBinding(cfg.engine, 'inertia', { min: 0.03, max: 0.6, step: 0.01 }).on('change', apply);
    e.addBinding(cfg.engine, 'engineBrakeNm', { min: 0, max: 400, step: 5 }).on('change', apply);
    e.addBinding(cfg.engine, 'turboLag', { min: 0, max: 1, step: 0.01 }).on('change', apply);
    e.addBinding(cfg.gearbox, 'shiftTimeMs', { min: 0, max: 800, step: 5 }).on('change', apply);
    e.addBinding(cfg.gearbox, 'finalDrive', { min: 1.5, max: 9, step: 0.01 }).on('change', apply);
    if (cfg.drivetrain.layout === 'AWD') e.addBinding(cfg.drivetrain, 'frontSplit', { min: 0, max: 0.7, step: 0.01 }).on('change', apply);
    e.addBinding(cfg.drivetrain, 'lsdLock', { min: 0, max: 1, step: 0.01 }).on('change', apply);
    e.addBinding(cfg.drivetrain, 'lsdPreload', { min: 0, max: 800, step: 10 }).on('change', apply);

    const b = pane.addFolder({ title: 'Brakes & aero', expanded: false });
    b.addBinding(cfg.brakes, 'frontNm', { min: 500, max: 8000, step: 50 }).on('change', apply);
    b.addBinding(cfg.brakes, 'rearNm', { min: 300, max: 6000, step: 50 }).on('change', apply);
    b.addBinding(cfg.brakes, 'handbrakeNm', { min: 0, max: 8000, step: 50 }).on('change', apply);
    b.addBinding(cfg.aero, 'cdA', { min: 0.2, max: 2, step: 0.01 }).on('change', apply);
    b.addBinding(cfg.aero, 'clA', { min: -0.5, max: 4, step: 0.01 }).on('change', apply);
    b.addBinding(cfg.aero, 'balance', { min: 0.2, max: 0.7, step: 0.01 }).on('change', apply);
    b.addBinding(cfg, 'massKg', { min: 800, max: 3500, step: 10 }).on('change', apply);

    pane.addButton({ title: 'Copy config JSON' }).on('click', () => {
      void navigator.clipboard?.writeText(JSON.stringify(cfg, null, 2));
    });
    pane.addButton({ title: 'Reset to stock' }).on('click', () => this.onResetCar());
  }
}
