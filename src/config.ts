import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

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

interface CheckConfig {
  // issues in these files don't count
  ignore?: string[];
}

export interface Config {
  structure?: StructureConfig;
  // files left out of every check: generated code, vendored libraries
  ignore?: string[];
  checks?: Record<string, 'off' | CheckConfig>;
}

export const CONFIG_FILE = 'repocheckup.config.json';

export function loadConfig(root: string): { config: Config; file: string } | null {
  const file = join(root, CONFIG_FILE);
  if (existsSync(file)) {
    const config = readJson<Config>(file);
    if (!config) throw new Error(`${CONFIG_FILE} is not valid JSON`);
    return { config, file: CONFIG_FILE };
  }
  const pkg = readJson<{ repocheckup?: unknown }>(join(root, 'package.json'));
  if (pkg?.repocheckup && typeof pkg.repocheckup === 'object') return { config: pkg.repocheckup as Config, file: 'package.json' };
  return null;
}
