import { initPhysics, createWorld, PHYSICS_HZ } from './physics/world';
import { FixedLoop } from './core/loop';
import { Input } from './core/input';
import { Mouse } from './core/mouse';
import { loadSettings, saveSettings, type Settings } from './core/settings';
import { SceneManager } from './render/scene';
import { CarVisual } from './render/CarVisual';
import { Showroom } from './render/Showroom';
import { ChaseCam } from './camera/ChaseCam';
import { TestTrack } from './world/TestTrack';
import { Vehicle } from './vehicle/Vehicle';
import { VehicleControls } from './vehicle/Controls';
import { CARS, cloneCar } from './cars';
import { AudioManager } from './audio/AudioManager';
import { Hud } from './ui/Hud';
import { Garage } from './ui/Garage';
import { PerfTimer } from './ui/PerfTimer';
import { Telemetry } from './debug/Telemetry';
import { TuningPanel } from './debug/TuningPanel';
import { Skidmarks } from './fx/Skidmarks';
import { TireSmoke } from './fx/TireSmoke';
import type { CarConfig } from './vehicle/types';

async function main() {
  await initPhysics();
  const app = document.getElementById('app')!;
  const ui = document.getElementById('ui')!;
  const settings = loadSettings();

  const world = createWorld();
  const gfx = new SceneManager(app, settings.quality);
  const showroom = new Showroom(gfx.renderer);
  const track = new TestTrack(gfx.scene, world, gfx.renderer);
  const input = new Input();
  const mouse = new Mouse(gfx.renderer.domElement);
  const controls = new VehicleControls(input);
  const audio = new AudioManager();
  audio.setVolume(settings.volume);
  const cam = new ChaseCam(gfx.camera);
  cam.setMode(settings.camera);
  cam.zoom = settings.zoom;
  cam.sensitivity = settings.mouseSensitivity;
  const skids = new Skidmarks(gfx.scene);
  const smoke = new TireSmoke(gfx.scene);
  const hud = new Hud(ui);
  hud.mph = settings.mph;
  hud.showFps = settings.showFps;
  const telemetry = new Telemetry(ui);
  const perf = new PerfTimer(settings, (label, value, best) => {
    hud.toast(label, value, best);
    saveSettings(settings);
  });

  let vehicle!: Vehicle;
  let visual!: CarVisual;
  let carIndex = Number(localStorage.getItem('car') ?? 0) % CARS.length;
  let driving = false;

  /** A fresh copy of a car's config wearing the player's chosen paint. */
  const configFor = (i: number): CarConfig => {
    const cfg = cloneCar(CARS[i]);
    cfg.body.color = settings.paint[cfg.id] ?? cfg.body.color;
    return cfg;
  };

  /** Driver aids and gearbox mode come from the settings. */
  const applyDriverSettings = (v: Vehicle) => {
    v.aids = { tc: settings.tc, abs: settings.abs, esc: settings.esc, steerAssist: settings.steerAssist };
    v.gearbox.manual = settings.transmission === 'manual' && !v.gearbox.isDirect;
  };

  const applySettings = (s: Settings) => {
    hud.mph = s.mph;
    hud.showFps = s.showFps;
    if (s.quality !== gfx.currentQuality) gfx.setQuality(s.quality);
    audio.setVolume(s.volume);
    cam.sensitivity = s.mouseSensitivity;
    if (cam.mode !== s.camera) cam.setMode(s.camera);
    if (vehicle) applyDriverSettings(vehicle);
    saveSettings(s);
  };

  const tuning = new TuningPanel(ui, settings, applySettings, () => spawnCar(carIndex, true));

  function spawnCar(i: number, keepPlace = false): void {
    const pos = keepPlace && vehicle ? vehicle.pos.clone().setY(0) : track.spawn.clone();
    const yaw = keepPlace && vehicle ? Math.atan2(vehicle.fwd.x, vehicle.fwd.z) : track.spawnYaw;
    if (vehicle) {
      visual.dispose();
      vehicle.dispose();
    }
    const changed = i !== carIndex || !keepPlace;
    carIndex = i;
    localStorage.setItem('car', String(i));
    vehicle = new Vehicle(world, configFor(i), pos, yaw);
    applyDriverSettings(vehicle);
    visual = new CarVisual(vehicle, gfx.scene, (o) => gfx.prewarm(o));
    controls.reset(vehicle);
    audio.setVehicle(vehicle);
    tuning.bind(vehicle);
    perf.reset();
    cam.snap();
    if (changed) showroom.showCar(configFor(i));
    if (!keepPlace) {
      skids.clear();
      track.resetCones();
    }
  }

  const garage = new Garage(ui, CARS, settings, {
    onSelect: (i) => {
      spawnCar(i);
      garage.setResume(false);
    },
    onDrive: () => setDriving(true),
    onPaint: (color) => {
      vehicle.cfg.body.color = color;
      visual.setPaint(color);
      showroom.setPaint(color);
      saveSettings(settings);
    },
    onSettings: applySettings,
    onResetBest: () => {
      settings.best = {};
      saveSettings(settings);
    },
  });
  garage.setIndex(carIndex);
  spawnCar(carIndex);

  function setDriving(on: boolean): void {
    const wasDriving = driving;
    driving = on;
    ui.classList.toggle('in-garage', !on);
    garage.show(!on);
    hud.show(on);
    input.enabled = on;
    input.clearPresses();
    mouse.mode = on ? 'right' : 'any';
    if (!on) {
      controls.reset(vehicle);
      garage.setResume(wasDriving);
    }
    audio.setPaused(!on);
    cam.snap();
    if (on) hud.flashHint(vehicle.gearbox.isDirect ? 'W to go · Shift for thrusters · right-drag to look' : 'W to go · M for manual · right-drag to look around', 3);
  }
  setDriving(false);

  // Audio can only start after a user gesture.
  const unlock = () => audio.unlock();
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  audio.onPop = () => (visual.exhaustFlash = 1);

  // Garage: Esc toggles (closing a settings window first), G goes there, or the on-screen button.
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      e.preventDefault();
      if (!driving && garage.closeModal()) return;
      setDriving(!driving);
    } else if (e.code === 'KeyG' && driving) {
      setDriving(false);
    }
  });
  hud.onGarage = () => setDriving(false);

  const fixedStep = (dt: number) => {
    if (driving) controls.update(vehicle, dt);
    vehicle.beforeStep();
    vehicle.step(dt);
    world.step();
    vehicle.afterStep();
    if (vehicle.pos.y < -30) vehicle.reset(track.spawn, track.spawnYaw);
  };

  const loop = new FixedLoop(PHYSICS_HZ, fixedStep, (alpha, frameDt) => renderFrame(alpha, frameDt));

  function renderFrame(alpha: number, frameDt: number, adapt = true): void {
    mouse.tick(frameDt);
    const m = mouse.consume();
    audio.update(vehicle, frameDt);

    if (!driving) {
      showroom.update(frameDt, m, mouse.idle, settings.mouseSensitivity);
      showroom.render(gfx.renderer);
      return;
    }

    if (input.consume('camera')) {
      hud.flashHint(`Camera: ${cam.next()}`);
      settings.camera = cam.mode;
      saveSettings(settings);
    }
    if (input.consume('reset')) {
      vehicle.reset();
      controls.reset(vehicle);
      perf.reset();
      cam.snap();
    }
    if (input.consume('toggleAids')) {
      const on = !(vehicle.aids.tc || vehicle.aids.abs || vehicle.aids.esc);
      settings.tc = settings.abs = settings.esc = on;
      applyDriverSettings(vehicle);
      saveSettings(settings);
      hud.flashHint(on ? 'Driver aids ON' : 'Driver aids OFF — good luck');
      tuning.bind(vehicle);
    }
    if (input.consume('telemetry')) telemetry.toggle();
    if (input.consume('tuning')) tuning.toggle();
    if (input.consume('help')) hud.toggleHelp();
    if (controls.autoHint > 1.95) hud.flashHint('Automatic — press M for manual to use E / Q');
    if (vehicle.upsideDownTime > 2) hud.flashHint('Press R to reset', 0.3);

    const zoomBefore = cam.zoom;
    cam.applyMouse(m, mouse.idle, vehicle.speedKmh, frameDt);
    if (cam.zoom !== zoomBefore) {
      settings.zoom = cam.zoom;
      saveSettings(settings);
    }

    track.update();
    visual.update(alpha, frameDt);
    cam.update(vehicle, alpha, frameDt);
    gfx.followShadow(vehicle.pos);
    skids.update(vehicle);
    smoke.update(vehicle, frameDt);
    perf.update(vehicle, frameDt);
    hud.update(vehicle, frameDt, { fps: loop.fps, camera: cam.mode });
    telemetry.update(vehicle, frameDt, loop.droppedSteps);
    if (adapt && !document.hidden) gfx.adaptResolution(frameDt);
    gfx.render();
  }

  // Manual/auto announcements, and remember the choice.
  let lastManual = vehicle.gearbox.manual;
  setInterval(() => {
    if (vehicle.gearbox.manual !== lastManual) {
      lastManual = vehicle.gearbox.manual;
      hud.flashHint(lastManual ? 'MANUAL — E up, Q down' : 'AUTOMATIC');
      if (!vehicle.gearbox.isDirect) {
        settings.transmission = lastManual ? 'manual' : 'auto';
        saveSettings(settings);
      }
    }
  }, 50);

  // Compile every shader the track, effects and car need before the first frame (no mid-drive freezes).
  await gfx.prewarm(gfx.scene).catch((e) => console.warn('prewarm failed', e));
  document.getElementById('loading')?.remove();
  loop.start();

  // Handy for debugging from the console.
  (window as unknown as { game: unknown }).game = {
    get vehicle() {
      return vehicle;
    },
    world,
    input,
    mouse,
    gfx,
    loop,
    cam,
    garage,
    showroom,
    settings,
    audio,
    get visual() {
      return visual;
    },
    /** Run the simulation synchronously (tests): seconds of game time, rendering every 1/30 s. */
    advance(seconds: number) {
      const n = Math.round(seconds * PHYSICS_HZ);
      for (let i = 0; i < n; i++) {
        fixedStep(1 / PHYSICS_HZ);
        if (i % 4 === 3) renderFrame(1, 4 / PHYSICS_HZ, false);
      }
    },
  };
}

main().catch((err) => {
  console.error(err);
  const l = document.getElementById('loading');
  if (l) l.textContent = 'Failed to start: ' + (err as Error).message;
});
