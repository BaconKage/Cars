import type { BodyStation, CabinStation } from './bodyGen';
import type { WheelLook } from './wheels';

export type PartMat = 'trim' | 'chrome' | 'carbon' | 'head' | 'drl' | 'tail' | 'paint' | 'glass' | 'plate' | 'accent';

/** A detail on the body: light, intake, wing, mirror, exhaust tip… */
export interface DetailPart {
  shape: 'box' | 'cyl';
  mat: PartMat;
  /** [x (m, + = car's left), y (m above ground), f (0 = rear bumper → 1 = front bumper)] */
  at: [number, number, number];
  /** box: [width x, height y, depth z] m. cyl: [radius, length, –] along the car's z axis. */
  size: [number, number, number];
  /** Rotation in degrees [x, y, z]. Mirrored copies flip y and z. */
  rot?: [number, number, number];
  /** Also place a copy at −x. */
  mirror?: boolean;
  /**
   * Stick the part onto the skin: 'front' / 'rear' find the bumper surface at (x, y) and ignore f,
   * 'side' finds the side at (y, f) and ignores x, 'top' sits it on the upper surface at (x, f).
   * `inset` (default 0.35) is how much of the part's depth sinks into the body.
   */
  snap?: 'front' | 'rear' | 'side' | 'top';
  inset?: number;
}

/** Optional real model (glTF/GLB) that replaces the procedural body. */
export interface ModelSpec {
  /** URL under /public, e.g. '/models/z06.glb'. */
  url: string;
  /** Node names of the four wheels [FL, FR, RL, RR]; auto-detected when omitted. */
  wheels?: [string, string, string, string];
  /** Material names to repaint with the car's colour; auto-detected ("paint", "body", "carpaint"). */
  paintMaterials?: string[];
  /** Rotation (degrees) if the model doesn't face +Z; sideways models are turned automatically. */
  rotateY?: number;
  /** Who made it (shown in the garage; required by CC Attribution licences). */
  credit?: { title: string; author: string; url: string; license: string };
}

export interface CarLook {
  body: BodyStation[];
  cabin: CabinStation[];
  /** Painted roof (true) or a glass canopy (false). */
  roofPaint: boolean;
  /** Section roundness: side (higher = flatter sides) and crown (higher = flatter top). */
  sideExp?: number;
  crownExp?: number;
  paint: { metalness: number; roughness: number; clearcoat?: number };
  accent?: number;
  glassTint?: number;
  wheel: WheelLook;
  parts: DetailPart[];
  model?: ModelSpec;
  /** Instrument: rev counter (default) or Rolls-Royce style power reserve. */
  gauge?: 'tach' | 'powerReserve';
}

/** Helper: evenly spaced copies of a part across x (grille vanes, louvres). */
export function row(part: DetailPart, count: number, spacing: number): DetailPart[] {
  const out: DetailPart[] = [];
  const x0 = part.at[0] - ((count - 1) * spacing) / 2;
  for (let i = 0; i < count; i++) out.push({ ...part, at: [x0 + i * spacing, part.at[1], part.at[2]], mirror: false });
  return out;
}
