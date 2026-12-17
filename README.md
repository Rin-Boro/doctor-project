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

## Options

```
repodoctor [dir]
repodoctor init [dir]   infer structure rules (--print to preview, --force to overwrite)

  --quick          skip slow checks (outdated dependencies hit the registry)
  -v, --verbose    list every issue, not just the summary
  --all            show all recommendations, not the top 5
  --json           machine-readable report
  --min-score <n>  exit with code 1 below this score
```

In CI:

```bash
npx repodoctor --quick --min-score 70
```

For coding agents, `--json` gives the full list of issues with files and fix commands. Ask the agent to run it after a task and fix what it finds.

## Score

The project score is split into categories: dependencies 20, structure 20, types and linting 15, tests 15, security and config 15, performance 15. A check that doesn't apply (no env vars, no TypeScript files) is left out instead of counting as a pass. The overall score is project 60% and repository 25%. Machine checks are coming and will take the remaining 15%.

## Roadmap

- `repodoctor machine`: dev servers, watchers and node processes left running after you (or your agent) are done, ports they hold, forgotten `node_modules`
- `repodoctor diff main`: how a branch changed the score
- GitHub Action with a PR comment, badge
- `repodoctor fix` for the safe fixes
- MCP server

## License

MIT
