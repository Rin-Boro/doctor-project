import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, type PackageJson } from './context.js';

export type Kind = 'page' | 'component' | 'hook';
export type NamingCase = 'PascalCase' | 'camelCase' | 'kebab-case';

export type Rule =
  // files of this kind must live in one of these layers
  | { kind: Kind; in: string[] }
  // a layer may not import from these layers
  | { from: string; deny: string[] }
  // slices of a layer (features/auth, features/cart) may not import each other
  | { slices: string }
  | { files: string; naming: NamingCase };

export interface StructureConfig {
  preset?: string;
  // layer name -> globs; a file belongs to the first layer that matches
  layers?: Record<string, string | string[]>;
  // which files are route entry points (pages, layouts, route handlers)
  routes?: string[];
  rules?: Rule[];
  // report folders that don't belong to any layer
  unknownDirs?: boolean;
  ignoreDirs?: string[];
}

export interface Config {
  structure?: StructureConfig;
}

export const CONFIG_FILE = 'repodoctor.config.json';

export function loadConfig(root: string): { config: Config; file: string } | null {
  const file = join(root, CONFIG_FILE);
  if (existsSync(file)) {
    const config = readJson<Config>(file);
    if (!config) throw new Error(`${CONFIG_FILE} is not valid JSON`);
    return { config, file: CONFIG_FILE };
  }
  const pkg = readJson<PackageJson>(join(root, 'package.json'));
  if (pkg?.repodoctor && typeof pkg.repodoctor === 'object') return { config: pkg.repodoctor as Config, file: 'package.json' };
  return null;
}
