import type { CarConfig } from '../vehicle/types';
import { phantom } from './phantom';
import { z06 } from './z06';
import { svj } from './svj';
import { jesko } from './jesko';
import { roadster } from './roadster';

export const CARS: CarConfig[] = [phantom, z06, svj, jesko, roadster];

export function cloneCar(cfg: CarConfig): CarConfig {
  return structuredClone(cfg);
}
