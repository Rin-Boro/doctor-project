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

**Repository**

- secrets in code (AWS, GitHub, Stripe, OpenAI/Anthropic keys, private keys, hardcoded passwords)
- `.env` or `node_modules` committed
- `.gitignore`, large files in git
- README, LICENSE, CI

Under the hood it uses [knip](https://knip.dev), [madge](https://github.com/pahen/madge) and [jscpd](https://jscpd.dev), so the results are what those tools would tell you, just in one place and with a score.

## Options

```
repodoctor [dir]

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

- structure rules: define where components, pages and API code live, and get told when something lands in the wrong place
- `repodoctor machine`: dev servers, watchers and node processes left running after you (or your agent) are done, ports they hold, forgotten `node_modules`
- `repodoctor diff main`: how a branch changed the score
- GitHub Action with a PR comment, badge
- `repodoctor fix` for the safe fixes
- MCP server

## License

MIT
