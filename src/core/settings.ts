import type { Quality } from '../render/scene';
import type { CameraMode } from '../camera/ChaseCam';

/** Player settings, saved in localStorage. */
export interface Settings {
  mph: boolean;
  quality: Quality;
  volume: number;
  transmission: 'auto' | 'manual';
  tc: boolean;
  abs: boolean;
  esc: boolean;
  steerAssist: number;
  camera: CameraMode;
  /** Chase camera distance multiplier (mouse wheel). */
  zoom: number;
  mouseSensitivity: number;
  showFps: boolean;
  /** Chosen paint per car id. */
  paint: Record<string, number>;
  /** Best measured times per car id. */
  best: Record<string, { t100?: number; t200?: number; brake?: number; top?: number }>;
}

const DEFAULTS: Settings = {
  mph: false,
  quality: 'medium',
  volume: 0.8,
  transmission: 'auto',
  tc: true,
  abs: true,
  esc: true,
  steerAssist: 1,
  camera: 'chase',
  zoom: 1,
  mouseSensitivity: 1,
  showFps: false,
  paint: {},
  best: {},
};

const KEY = 'drive.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    // corrupt settings: fall back to defaults
  }
  return structuredClone(DEFAULTS);
}

let saveTimer = 0;
export function saveSettings(s: Settings): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => localStorage.setItem(KEY, JSON.stringify(s)), 150);
}
