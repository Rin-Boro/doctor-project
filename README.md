# repodoctor

One command to see what's wrong with a JS/TS project.

```bash
npx repodoctor
```

```
  🩺 RepoDoctor  my-app (next, react, typescript, pnpm)

  Health  72/100  ━━━━━━━━━━━━━━━━━━━━━━────────

  Project  68/100
    ✓ TypeScript strict mode
    ✓ ESLint configured
    ⚠ 14 outdated dependencies (3 major)
    ⚠ 8 unused dependencies
    ✗ 3 circular dependencies
    ✗ Missing environment validation
    ✗ No tests configured

  Repository  81/100
    ✓ .gitignore covers node_modules and .env
    ✗ 1 .env file committed to git
    ⚠ No CI

  Recommendations
    1. Remove server/.env from git and rotate the secrets in it  +20
       $ git rm --cached server/.env
    2. Fix circular dependency: src/auth.ts → src/users.ts → src/auth.ts  +4
    3. Remove 8 unused dependencies  +6
       $ pnpm remove lodash moment ...

  Estimated cleanup: 1 h 15 min
```

Each recommendation shows how many points it brings back, and they're sorted so the cheapest wins come first.

## What it checks

**Project**

- TypeScript strict mode (follows `extends`, checks every tsconfig in a monorepo)
- linter and formatter
- unused, undeclared and outdated dependencies
- circular imports (type-only imports are ignored, they can't cycle at runtime)
- unused files and exports
- duplicated code
- environment variables used without validation, missing `.env.example`
- lockfile: missing, uncommitted, or several package managers at once; pinned Node version
- tests: runner, test files, `test` script
- project structure: components in the wrong folder, imports going the wrong way between layers, file naming, stray folders like `utils2` (see below)
- performance: dependencies with lighter alternatives (moment, the whole of lodash, aws-sdk v2), dev tools in `dependencies`, files over 1000 lines, oversized images, videos and fonts
- bundle size: initial JS of an existing production build (Next.js per route, Vite and other static builds by what `index.html` loads), gzipped

**Machine**

- node processes left behind: their parent is gone, the same dev server started twice, or running for over a day
- ports held by those processes
- how much RAM node takes in total

**Repository**

- secrets in code (AWS, GitHub, Stripe, OpenAI/Anthropic keys, private keys, hardcoded passwords)
- `.env` or `node_modules` committed
- `.gitignore`, large files in git
- README, LICENSE, CI

Under the hood it uses [knip](https://knip.dev), [madge](https://github.com/pahen/madge) and [jscpd](https://jscpd.dev), so the results are what those tools would tell you, just in one place and with a score.

## Project structure

Tell repodoctor how the project is laid out, and it will point out what doesn't fit: a component sitting in `pages/`, `components/` importing from a page, a `helpers-new/` folder next to `helpers/`.

Easiest way is to let it read the current layout:

```bash
npx repodoctor init
```

```
  Wrote repodoctor.config.json
    stack looks like nextjs-app
    components live in ui, app (3 elsewhere will be reported)
    3 import rules (lower layers don't import upper ones)
    src/components: tsx files are PascalCase
```

It only writes down rules the project mostly follows already, so the config describes your conventions, not someone else's. Then edit it:

```json
{
  "structure": {
    "layers": {
      "pages": "src/pages/**",
      "ui": "src/components/**",
      "hooks": "src/hooks/**",
      "api": "src/api/**"
    },
    "rules": [
      { "kind": "component", "in": ["ui"] },
      { "kind": "hook", "in": ["hooks"] },
      { "from": "ui", "deny": ["pages", "api"] },
      { "files": "src/components/**/*.tsx", "naming": "PascalCase" }
    ],
    "unknownDirs": true
  }
}
```

- `layers`: name → glob. A file belongs to the first layer that matches.
- `{ "kind": "component" | "hook", "in": [...] }`: where components (files exporting a JSX component) and hooks (`useSomething`) live.
- `{ "from": "ui", "deny": [...] }`: layers this one must not import.
- `{ "slices": "features" }`: `features/auth` must not import `features/cart`.
- `{ "files": glob, "naming": "PascalCase" | "camelCase" | "kebab-case" }`
- `unknownDirs`: report folders that aren't part of any layer. `ignoreDirs` lists exceptions.
- `preset`: start from `nextjs-app`, `nextjs-pages`, `vite-react` or `fsd` and add your own rules on top.

Without a config, repodoctor guesses the preset from the stack and only applies the rules that make sense for the folders you have.

The config can also live under `"repodoctor"` in package.json.

## Machine

Dev servers, watchers and test runners keep running after the terminal (or the agent that started them) is gone. They hold ports, eat RAM and pile up.

```bash
npx repodoctor machine
```

```
  🩺 RepoDoctor  machine

  Node processes  4 running, 5.1 GB
    ✗ 24312  vite      shop      15h 32m   27 MB  :5173  parent process is gone
    ✗ 18220  next dev  blog       2d 4h   1.2 GB  :3000  running for 2d 4h
      71184  next dev  dashboard  6h 9m   2.8 GB  :3001
      60112  tsc -w    dashboard     3m   120 MB         via npm run typecheck

  Forgotten node_modules  2.3 GB in ~/projects, untouched for 30+ days
      old-landing     1.1 GB  41 days ago
      hackathon-2025  1.2 GB  13 months ago

  Can free 1.2 GB of RAM and 2.3 GB of disk
    $ npx repodoctor machine --clean
```

`--clean` lets you pick what to stop and which `node_modules` (plus `.next`, `.turbo` and other build caches) to delete; the abandoned ones are preselected. It only ever touches node, bun and deno processes, never your agent, and checks that a pid still belongs to the same process right before stopping it. A process is stopped together with everything it started.

For scripts: `repodoctor machine --clean --yes --older-than 2h` stops abandoned processes older than two hours without asking. `--yes` refuses to run without `--older-than`, and never deletes folders.

`node_modules` are searched in the given folder, or next to the current project if you run it inside one. Works on Windows, macOS and Linux.

## Options

```
repodoctor [dir]
repodoctor init [dir]     infer structure rules (--print to preview, --force to overwrite)
repodoctor machine [dir]  abandoned node processes and forgotten node_modules (--clean, --json)

  --quick          skip slow checks (outdated dependencies hit the registry)
  -v, --verbose    list every issue, not just the summary
  --all            show all recommendations, not the top 5
  --json           machine-readable report
  --min-score <n>  exit with code 1 below this score
  --measure        run the build and test scripts: time, peak memory, and whether they pass at all
  --no-machine     leave this computer's processes out of the score (automatic when CI is set)
```

In CI:

```bash
npx repodoctor --quick --min-score 70
```

`--measure` runs `build` and `test` one after another once the other checks are done, with `CI=1` so test runners don't stay in watch mode. Nothing is built otherwise: the bundle check only reads what's already in `.next` or `dist`, and says so when the build is older than the code.

For coding agents, `--json` gives the full list of issues with files and fix commands. Ask the agent to run it after a task and fix what it finds.

## Score

The project score is split into categories: dependencies 20, structure 20, types and linting 15, tests 15, security and config 15, performance 15. A check that doesn't apply (no env vars, no TypeScript files) is left out instead of counting as a pass. The overall score is project 60%, repository 25% and machine 15%.

## Roadmap

- dev server memory over time
- `repodoctor diff main`: how a branch changed the score
- GitHub Action with a PR comment, badge
- `repodoctor fix` for the safe fixes
- MCP server

## License

MIT
