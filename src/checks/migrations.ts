import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, type PackageJson } from '../context.js';

export interface Migration {
  guide?: string;
  // a tool that does most of the work
  codemod?: string;
}

// by package; {to} is the major being moved to
const KNOWN: Record<string, Migration> = {
  next: { guide: 'https://nextjs.org/docs/app/guides/upgrading', codemod: 'npx @next/codemod@latest upgrade latest' },
  react: { guide: 'https://react.dev/blog/2024/04/25/react-19-upgrade-guide', codemod: 'npx codemod@latest react/19/migration-recipe' },
  '@types/react': { codemod: 'npx types-react-codemod@latest preset-19 ./src' },
  eslint: { guide: 'https://eslint.org/docs/latest/use/migrate-to-{to}.0.0', codemod: 'npx @eslint/migrate-config .eslintrc.json' },
  tailwindcss: { guide: 'https://tailwindcss.com/docs/upgrade-guide', codemod: 'npx @tailwindcss/upgrade' },
  prisma: { guide: 'https://www.prisma.io/docs/orm/more/upgrade-guides' },
  '@prisma/client': { guide: 'https://www.prisma.io/docs/orm/more/upgrade-guides' },
  vite: { guide: 'https://vite.dev/guide/migration' },
  vitest: { guide: 'https://vitest.dev/guide/migration' },
  express: { guide: 'https://expressjs.com/en/guide/migrating-{to}.html', codemod: 'npx codemod@latest @expressjs/v5-migration-recipe' },
  mongoose: { guide: 'https://mongoosejs.com/docs/migrating_to_{to}.html' },
  '@apollo/server': { guide: 'https://www.apollographql.com/docs/apollo-server/migration' },
  '@apollo/client': { guide: 'https://www.apollographql.com/docs/react/migrating/apollo-client-{to}-migration' },
  storybook: { codemod: 'npx storybook@latest upgrade' },
  expo: { guide: 'https://docs.expo.dev/workflow/upgrading-expo-sdk-walkthrough/', codemod: 'npx expo install expo@latest --fix' },
  nuxt: { guide: 'https://nuxt.com/docs/getting-started/upgrade', codemod: 'npx nuxi upgrade' },
  '@angular/core': { guide: 'https://angular.dev/update-guide', codemod: 'npx ng update @angular/core @angular/cli' },
  'react-router': { guide: 'https://reactrouter.com/upgrading/v{prev}' },
  '@tanstack/react-query': { guide: 'https://tanstack.com/query/latest/docs/framework/react/guides/migrating-to-v{to}' },
  zod: { guide: 'https://zod.dev/v{to}/changelog' },
  typescript: { guide: 'https://devblogs.microsoft.com/typescript/' },
  jest: { guide: 'https://jestjs.io/docs/upgrading-to-jest{to}' },
  'next-auth': { guide: 'https://authjs.dev/getting-started/migrating-to-v{to}' },
  'drizzle-orm': { guide: 'https://orm.drizzle.team/docs/upgrade-v{to}' },
};

// the releases page of the package's repository, from its installed package.json
function releases(root: string, name: string): string | undefined {
  const pkg = readJson<PackageJson & { repository?: string | { url?: string } }>(join(root, 'node_modules', name, 'package.json'));
  const repo = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url;
  const m = repo?.match(/github(?:\.com[/:]|:)([\w.-]+\/[\w.-]+?)(?:\.git)?(?:#.*)?$/);
  return m ? `https://github.com/${m[1]}/releases` : undefined;
}

export function migrationFor(root: string, name: string, from: number, to: number): Migration {
  if (name.startsWith('@types/')) return {};
  const known = KNOWN[name];
  const fill = (s?: string) => s?.replace(/\{to\}/g, String(to)).replace(/\{prev\}/g, String(from + 1));
  // the config migration only matters while an old .eslintrc is around
  if (
    name === 'eslint' &&
    !['.eslintrc', '.eslintrc.json', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.yml'].some((f) => existsSync(join(root, f)))
  )
    return { guide: fill(known.guide) };
  if (known) return { guide: fill(known.guide) ?? releases(root, name), codemod: fill(known.codemod) };
  return { guide: releases(root, name) };
}
