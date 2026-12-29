# doctor-project

One command to see what's wrong with a JS/TS project, and with the computer you build it on.

```bash
npx doctor-project                  # the project: code, dependencies, repository
npx doctor-project machine          # this computer: node processes left running, ports, memory, disk
npx doctor-project machine --watch  # keep watching it live
npx doctor-project dashboard        # a page with this computer and every project in your code folders
```

[Читать на русском](README.ru.md)

```
  🩺 Doctor Project  my-app (next, react, typescript, pnpm)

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

## Why doctor-project

- **One report instead of a dozen tools.** Unused code and dependencies, import cycles, duplicates, outdated and deprecated packages, vulnerabilities, secrets, structure, performance: knip, jscpd, `npm audit`, the TypeScript checker and its own checks run side by side and end up in one list with one score.
- **It says what to do, not just what's wrong.** Every recommendation comes with the command to run and the points it brings back, cheapest first, plus an estimate of how long the whole cleanup takes. A major update comes with its migration guide.
- **It fixes the boring part.** `doctor-project fix` adds what's missing to `.gitignore`, removes unused dependencies, moves vulnerable packages to a fixed version without a major jump, moves misplaced files and rewrites their imports. Everything lands in `git diff`, nothing is committed for you.
- **It knows your stack.** Next.js, React, NestJS, Vite, Prisma, Supabase, GraphQL, Deno and monorepos get checks of their own: `"use client"` pages, render loops, N+1 queries, tables without row level security, list queries without a limit.
- **It watches your computer, not just the code.** Dev servers, watchers and test runners keep running after the terminal or the agent that started them is gone. `machine` finds them (parent gone, the same server started twice, running for days), shows the ports and memory they hold, and stops them safely: only node, bun and deno, together with everything they started. `dashboard` puts the computer and every project you have on one page; `machine --watch` is a live view of CPU, memory and what to close in the terminal; `notify` sits in the background and tells you when a process gets abandoned, grows past 4 GB or memory runs low. It also finds gigabytes of forgotten `node_modules`, package caches, old Node versions and unused Docker images.
- **It looks into git history.** Secrets that were deleted long ago but still sit in every clone.
- **Made for working with AI agents.** Agents start servers and forget them. A Claude Code hook stops whatever a session left running when it ends, and an MCP server lets an agent check its own work, ask where a new file goes and see which processes it left behind.
- **Fits into CI without turning it red.** The GitHub Action comments on a pull request with what it made better or worse, and a baseline lets an old project fail only on new problems.
- **Nothing to sign up for.** It runs locally with `npx`, needs no config, and your code never leaves the machine; only the package registry is asked about versions and advisories.
- **Honest about guesses.** Findings that come from reading code patterns are marked `≈`, and structure rules are taken from how your project is already laid out.

Works on Windows, macOS and Linux; reports in English or Russian.

## Install

Needs Node 22 or newer. Nothing to install to try it:

```bash
npx doctor-project
```

To pin the version for the team and CI:

```bash
npm install --save-dev doctor-project
```

## What it checks

**Project**

- TypeScript strict mode (follows `extends`, checks every tsconfig in a monorepo)
- linter and formatter
- unused, undeclared and outdated dependencies; a major update comes with its migration guide and codemod (Next.js, React, ESLint, Tailwind, Express and others) or the package's releases page
- deprecated dependencies: packages nobody maintains anymore (with what people move to), versions deprecated for a security hole (with the closest fixed one in the same major), `@types/*` for libraries that ship their own types
- deprecated APIs in your code: anything a library (or your own code) marks `@deprecated`, found through the TypeScript checker the way your editor strikes it through, with the reason from the docs (`<Button onClick>` in HeroUI, `React.MutableRefObject`, `url.parse`); skipped with `--quick`
- framework APIs that were removed or are silently ignored: `defaultProps` and `propTypes` on function components in React 19, `ReactDOM.render`, `next/router` and `getServerSideProps` in the app router, `next/legacy/image`, `Link legacyBehavior`, `new Buffer()`
- Node versions past end of life (or ending within half a year) pinned in `.nvmrc`, `.node-version`, `.tool-versions`, Dockerfiles, CI, Volta or an exact `engines`; dates follow Node's release schedule, so nothing goes stale
- circular imports (type-only imports are ignored, they can't cycle at runtime)
- unused files and exports
- duplicated code
- environment variables used without validation, missing `.env.example`
- known vulnerabilities in dependencies (`npm audit`, `pnpm audit`, `yarn audit`), split into production and dev-only; critical or high in production is an error
- lockfile: missing, uncommitted, or several package managers at once; pinned Node version
- tests: runner, test files, `test` script
- project structure: components in the wrong folder, imports going the wrong way between layers, file naming, stray folders like `utils2` (see below)
- performance: dependencies with lighter alternatives (moment, the whole of lodash, aws-sdk v2), dev tools in `dependencies`, files over 1000 lines, oversized images, videos and fonts
- images: wider than 3840px, or three times wider than where `<img width>` shows them, `<Image fill>` without `sizes`, SVGs full of editor metadata or with a raster image inside, Google Fonts loaded from their servers in a Next.js app, `@font-face` without `font-display`, a family shipped in five or more files
- heavy libraries loaded with the page instead of on demand (charts, code and rich text editors, three.js, Pixi, maps, PDF, spreadsheets, Mermaid, Shiki), unless something already loads them with `dynamic()` or `lazy()`; `import * as Icons` from icon sets
- barrel `index.ts` files re-exporting dozens of modules that many files import through
- `fetch` in Next.js 15+ server components with no cache options: it runs on every request
- context providers with `value={{ ... }}` and new objects or functions passed to `memo` components, which re-render everything they were meant to spare
- GraphQL field resolvers that query once per parent (N+1) when DataLoader isn't used
- bundle size: initial JS of an existing production build (Next.js per route, Vite and other static builds by what `index.html` loads), gzipped
- React render loops: `setState` called while rendering, an effect without dependencies that sets state, an effect that sets the very value it depends on, a component that renders itself with nothing to stop it
- requests in loops: `await fetch`, `prisma.x.findUnique` and the like once per item of a collection (the N+1 problem); retry loops are left alone
- list queries without a limit: Prisma `findMany` without `take`, Mongoose `find()` without `.limit()`, Sequelize `findAll`, TypeORM `find`, Drizzle `select().from()`, Supabase `select()`. Queries scoped to one owner (`where: { userId }`) are fine
- Prisma fields filtered or sorted by with no `@@index` that starts with them
- Supabase, read from `supabase/migrations` in order (renames, drops and `EXECUTE format(... %I ...)` loops included): tables in `public` without row level security, foreign keys without an index, the service role key in browser code or behind a `VITE_`/`NEXT_PUBLIC_` prefix, edge functions with `verify_jwt = false` that never check who's calling (in their own code or the `_shared` modules they import)
- promises nobody handles: Prisma queries without `await` (they never run), `.then()` without `.catch()`, async express 4 routes with `await` outside `try`
- leftovers: `debugger`, `console.log` in browser code, `http://localhost` used as an address instead of read from env
- `.env.example` out of step with the code: variables the code reads that aren't listed, and listed ones nothing reads
- Next.js: pages and layouts that are `"use client"` as a whole, `<img>` instead of `next/image`, no metadata in the root layout, dynamic pages without `generateMetadata`
- Next.js pages nothing links to: no `href`, `router.push`, `redirect` or link in markdown points at them

**Repository**

- secrets in code (AWS, GitHub, Stripe, OpenAI/Anthropic keys, private keys, hardcoded passwords)
- `.env` or `node_modules` committed
- `.gitignore`, large files in git
- README, LICENSE, CI
- decision records in `docs/decisions` still in step with the code: a status on each, areas that still exist, `[[0004]]` links from the code that lead somewhere ([memory-project](https://github.com/Rin-Boro/memory-project) goes further)
- secrets in git history: keys committed once and deleted later are still in every clone (the newest 5000 commits; skipped with `--quick`)
- branches already merged into main, locally and on origin
- Dependabot or Renovate, once the repo has a remote

**Machine**

- node processes left behind: their parent is gone, the same dev server started twice, or running for over a day
- which servers listen on which ports, and whether they're reachable from the network
- how much RAM node takes in total
- package caches (npm, pnpm, yarn, bun, Playwright, Cypress) and `node_modules` of projects you haven't opened in a month
- Docker: images, stopped containers and build cache nobody uses, and how big the disk image has grown
- old Node versions in fnm, nvm, nvm-windows and Volta (older patches of a major you have a newer one of)
- git worktrees nobody touched for two weeks
- `.next/cache` and `node_modules/.cache` over 500 MB in projects you're working on

Under the hood it uses [knip](https://knip.dev) and [jscpd](https://jscpd.dev), and builds the import graph itself with the TypeScript resolver (aliases come from the nearest tsconfig, so each app of a monorepo gets its own), so the results are what those tools would tell you, just in one place and with a score. Unused dependencies and code are only checked once `node_modules` is installed: without it knip can't load your tool configs and reports nearly everything as unused. For a published library, whatever its `exports` entry re-exports counts as public API, not dead code.

### Deno

Projects with Deno code next to Node, like Supabase edge functions, are read as such: `npm:` and `jsr:` imports aren't missing packages, `x_test.ts` and test files calling `Deno.test` count as tests and as entry points, and files an import map (`deno.json`, `import_map.json`) swaps in aren't dead code. `Deno.env.get` is checked against the `.env.example` of its folder, leaving out what Supabase sets on its own (`SUPABASE_URL`, the keys), and a variable set in a compose file counts as documented. If there are Deno tests and CI never runs `deno test`, directly, through a package script or a `deno task`, or from a script file those call, the CI check says so.

## Project structure

Tell doctor-project how the project is laid out, and it will point out what doesn't fit: a component sitting in `pages/`, `components/` importing from a page, a `helpers-new/` folder next to `helpers/`.

Easiest way is to let it read the current layout:

```bash
npx doctor-project init
```

```
  Wrote doctor-project.config.json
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
- `preset`: start from `nextjs-app`, `nextjs-pages`, `vite-react`, `fsd` or `nest` and add your own rules on top.

Without a config, doctor-project guesses the preset from the stack and only applies the rules that make sense for the folders you have.

In a monorepo each workspace gets its own preset (or its own `doctor-project.config.json`), so `apps/web` can be checked as a Next.js app and `apps/api` as a NestJS service in one run. Layers are named after the workspace: `web/ui`, `api/services`.

The config can also live under `"doctor-project"` in package.json.

## Machine

Dev servers, watchers and test runners keep running after the terminal (or the agent that started them) is gone. They hold ports, eat RAM and pile up.

```bash
npx doctor-project machine
```

```
  🩺 Doctor Project  machine

  Node processes  4 running, 5.1 GB
    ✗ 24312  vite      shop      15h 32m   27 MB  :5173  parent process is gone
    ✗ 18220  next dev  blog       2d 4h   1.2 GB  :3000  running for 2d 4h
      71184  next dev  dashboard  6h 9m   2.8 GB  :3001
      60112  tsc -w    dashboard     3m   120 MB         via npm run typecheck

  Servers  3 listening
    :3000   next dev · blog         node 18220      reachable from the network
    :3001   next dev · dashboard    node 71184      this computer only
    :5432   PostgreSQL              postgres 4120   this computer only
    also listening: Steam ×3*, VS Code ×2, 12 system ports

  Forgotten node_modules  2.3 GB in ~/projects, untouched for 30+ days
      old-landing     1.1 GB  41 days ago
      hackathon-2025  1.2 GB  13 months ago

  Package caches  6.4 GB safe to clear, installs download again what they need
      yarn 1  3.7 GB  ~/AppData/Local/Yarn/Cache
      npm     2.7 GB  ~/AppData/Local/npm-cache/_cacache, ~/AppData/Local/npm-cache/_npx
      machine --clean or --watch clears them

  Docker  14.2 GB
      images: 18.4 GB, 11.0 GB unused
      build cache: 3.2 GB, 3.2 GB unused
      $ docker system prune && docker builder prune

  Git worktrees of shop  412 MB
      shop-redesign  412 MB, redesign, untouched 52 days
      $ git -C "~/projects/shop" worktree remove "~/projects/shop-redesign"

  Can free 1.2 GB of RAM and 2.3 GB of disk
    $ npx doctor-project machine --clean
```

`--clean` lets you pick what to stop and which `node_modules` (plus `.next`, `.turbo` and other build caches) to delete; the abandoned ones are preselected. It only ever touches node, bun and deno processes, never your agent, and checks that a pid still belongs to the same process right before stopping it. A process is stopped together with everything it started.

For scripts: `doctor-project machine --clean --yes --older-than 2h` stops abandoned processes older than two hours without asking. `--yes` refuses to run without `--older-than`, and never deletes folders.

Old Node versions and build caches can be deleted from `--clean` too (not preselected). Docker and worktrees only get a command to run: Docker volumes may hold database data and are never part of it, and a worktree with uncommitted changes or without a branch is left out. On Windows the Docker disk image doesn't shrink after a prune, the report says how to compact it.

`node_modules` are searched in the given folder, or next to the current project if you run it inside one. `--all-servers` lists every listening port, including the ones of desktop programs and the OS. Works on Windows, macOS and Linux.

### What holds a port

```bash
npx doctor-project port 3000 5173
```

Prints the program on each port: its project folder, command, how long it has been running, memory, whether it's reachable from the network, and the next free port. A node process can be stopped right there (`--kill` to skip the question); anything else gets the command to stop it yourself. `--json` for scripts.

### Notifications

```bash
npx doctor-project notify            # keep it running in a terminal tab
npx doctor-project notify --test     # check that notifications show up
```

Looks every minute (`--interval 30` to change it) and shows a system notification when a node process gets abandoned, one node process grows past 4 GB, or free memory drops under 8% (at most once every half an hour). Processes that were already abandoned when it started are only listed in the terminal. Once a day it also checks the projects in the folder (`notify ~/projects`, or next to the current one) and tells you about new critical or high vulnerabilities that reach production and newly deprecated packages; the first check sums up what's already there, later ones only what's new. What it has seen is kept in `~/.doctor-project/notify.json`. `--no-deps` turns this off. Windows toasts, macOS Notification Center and `notify-send` on Linux; nothing to install.

### Cleaning up after agent sessions

Agents start dev servers, watchers and test runners, and when the session ends they keep running. With a Claude Code `SessionEnd` hook that never happens:

```bash
npx doctor-project hook install            # your user settings, ~/.claude/settings.json
npx doctor-project hook install --project  # this project only, .claude/settings.json
```

When a session ends, `doctor-project session-cleanup` stops the node processes that session started: everything under the agent's process, plus servers that already lost their parent shell if they started during the session in its folder. MCP servers, editors, other agents and other sessions are left alone, and `/clear` doesn't count as an ending. What got stopped is written to `~/.doctor-project/sessions.log`. `--keep vite,storybook` leaves those running, `--dry-run` shows what would go. Other settings in the file are kept as they are; `hook uninstall` removes only this hook.

### Dashboard

```bash
npx doctor-project dashboard
```

Opens a page in the browser with everything at once: CPU and memory, node processes with a button to stop each one, dev servers with links to open them, the heaviest programs, and a card for every project it finds, worst score first.

Projects are found on their own in the usual code folders: `~/GitHub`, `~/projects`, `~/code` and the like, and on Windows `C:\GitHub`, `D:\Projects` and so on at the top of each drive. Pass folders to look elsewhere: `doctor-project dashboard ~/work ~/clients`. A folder of repositories is opened up, and a second clone of the same repository is shown but not checked.

Each project gets a quick check in the background, one at a time, and only while the machine isn't busy (under 2 GB free or CPU over 85% puts the checks on hold). Results are kept in `~/.doctor-project/dashboard`, so a project is checked again only after it changes or once a day. "Full check" runs the slow checks too, "Report" opens the full HTML report.

The process list is read only while the page is open; a hidden tab stops asking. The page listens on `127.0.0.1` only, its address has a random token in it, and requests addressed to another host name are refused, so another site open in your browser can't reach it. Running the command again opens the dashboard that's already running. `--port` picks the port (4777 by default, a free one if that's taken), `--no-open` doesn't open the browser.

### Tray app (Windows)

For those who want it always in sight there's a small app for the tray; the command line works without it, and nothing changes for those who don't install it.

- The icon shows how things are: green when it's calm, yellow when node processes look left behind, red when memory runs low or a single node process grows past 4 GB. The tooltip and the menu say how much memory is used and what node holds.
- A Windows notification when a node process gets left behind, grows past 4 GB, or memory runs out (once every half an hour at most).
- A click on the icon opens the dashboard in a window. Closing the window frees its memory; the app stays in the tray until you pick Quit.
- "Start with Windows" in the menu; started that way, it comes up as just the icon.

The tray part is written in Rust and reads the process list every ten seconds by itself, so it costs a few megabytes, not a node process running all day. It only points at what looks left behind: stopping happens on the dashboard, with all the rules about what is safe to stop. Node and doctor-project start the first time the window opens and stop when the app quits; a dashboard you already started from a terminal is used as it is and left running.

```bash
npx doctor-project app install     # downloads the installer for this version and opens it
npx doctor-project app status      # installed or not, and which version
npx doctor-project app uninstall
```

Or take `doctor-project-<version>-x64-setup.exe` from [Releases](https://github.com/Rin-Boro/doctor-project/releases) yourself. It installs for your user only, no admin rights needed. The installer isn't signed yet, so SmartScreen may ask whether to run it. To build it yourself you need Rust and Node 22+: `cd app && npm install && npm run build`.

### Live view

```bash
npx doctor-project machine --watch
```

A screen that refreshes every few seconds (`--interval 5` to change it): CPU and memory, the heaviest programs (all of them, grouped: Chrome ×16, VS Code ×19), node processes by project with their CPU, dev servers and databases with their ports, and numbered suggestions:

```
 Suggestions
   [1] Stop vite (shop): parent process is gone, frees 27 MB
   [2] 2 dev servers for blog: stop the older one (:3000), frees 1.2 GB
   [3] next dev (dashboard) keeps growing: +640 MB in 6m, looks like a leak; restart it
   [4] 2 projects untouched for 30+ days keep 2.3 GB of node_modules and build caches
   [5] yarn 1 cache: 3.7 GB
    ·  :3000 next dev · blog is reachable from your network; start it with --host 127.0.0.1 unless you test on a phone
    ·  Chrome uses 2.2 GB in 16 processes: close what you don't need there
```

Package caches are cleared by deleting the cache folders themselves: `npm cache clean` skips `_npx`, and yarn 2+ doesn't know about the yarn 1 cache. A folder something is running from (an MCP server started with npx) is left alone. Press the number, then `y`. Only node processes can be stopped from there; for other programs it just tells you what they cost. On Windows the process list comes from one PowerShell kept open for the whole session, so watching costs about as much as the task manager.

## Fix

Some findings need no judgement. `doctor-project fix` takes care of those:

```
  🩺 Doctor Project  fix (health 51/100)

  ● Add .env to .gitignore
  ● Stop tracking .env
      git rm --cached .env   (the file stays on disk)
      The secrets are still in git history: rotate them.
  ● Pin Node 24 in .nvmrc
  ● Create .env.example with 1 variable
  ● Remove 1 unused dependency
      $ npm uninstall left-pad
  ● Update vite to fixed versions in package.json
      "vite": "^5.4.1" → "^5.4.21"  (critical)
      $ npm install
      Not fixed without a major upgrade: vitest 3.2.7
  ○ Delete 2 unused files
  ○ Move src/pages/Card.tsx to src/components/Card.tsx
      imports updated in 4 files: src/app.tsx, src/pages/Home.tsx, ...

  5 fixes applied. Health 51 → 67  ↑ 16
```

You pick what to apply; `●` are picked by default, `○` (deleting files, moving them around) only when you say so. `--yes` applies the `●` ones without asking, `--dry-run` only shows the list, `--dry-run --json` gives it to an agent.

Moving a file rewrites every import of it: relative paths, tsconfig aliases like `@/`, `.js` specifiers for `.ts` files, `vi.mock` and dynamic imports, and the moved file's own imports. It's a `git mv`, so history follows the file.

Images over 300 KB or wider than 3840px can be compressed in place (`○`): same file names and formats, so nothing in the code changes, oversized ones scaled down to 3840px, PNGs palettized, JPEGs through mozjpeg. A file is only replaced when that saves at least 5%, and the original is kept in `.doctor-project/originals/` (added to `.gitignore`). It uses the project's own `sharp`, which Next.js projects already have. SVGs with editor metadata go through `svgo`.

Vulnerable packages are moved to the first fixed release on the same major (the same minor before 1.0), so nothing should break. One you list in `package.json` gets its version changed there, keeping `^` or `~`. A nested one is refreshed in the lockfile as far as its parents allow: `npm update <names>`, `yarn up -R` on yarn 2+, and on yarn 1, which has no such command, its `yarn.lock` entries are dropped and resolved again. pnpm keeps nested versions in place, so there it's an override scoped to the vulnerable line, and you pick it (`○`). A package whose fix only exists in a new major is listed and left to you.

`fix` refuses to run with uncommitted changes, so everything it did is right there in `git diff` (`--allow-dirty` if you know what you're doing).

## Commands

```
doctor-project [dir]              check a project, or a folder of projects
doctor-project baseline [dir]     accept what's found now; later runs report what's new
doctor-project diff [base]        compare with a branch or commit (origin/main or main by default)
doctor-project fix [dir]          apply the fixes that need no judgement
doctor-project init [dir]         infer structure rules and write doctor-project.config.json
doctor-project machine [dir]      abandoned node processes, ports, forgotten node_modules, caches
doctor-project port <ports...>    what holds a port, and stop it
doctor-project dashboard [dirs]   a live page with this computer and every project found
doctor-project app install        the Windows tray app (also uninstall, status)
doctor-project notify [dir]       stay in the background and notify about processes, memory, new vulnerabilities
doctor-project hook <action>      install | uninstall | status: clean up after Claude Code sessions
doctor-project session-cleanup    stop what the current agent session left running (the hook runs it)
doctor-project mcp                MCP server over stdio, for coding agents
```

Every command takes `--lang <en|ru>` (the system language by default, `DOCTOR_PROJECT_LANG` works too), `-h` for help and `-V` for the version.

**Checking a project**

```
  --quick          skip slow checks: registry lookups, deprecated APIs, git history
  -v, --verbose    list every issue, not just the summary
  --all            show all recommendations, not the top 5
  --json           machine-readable report
  --md             markdown, for PR comments and job summaries
  --html <file>    write the report as one HTML page, to open in a browser or keep as a CI artifact
  --min-score <n>  exit with code 1 below this score
  --fail-on-new    exit with code 1 on problems not in the baseline
  --timings        how long each check took
  --measure        run build, tests and the dev server: time, memory, and whether they work at all
  --save           keep the result in .doctor-project/history.json and show the trend next time
  --badge <file>   write a shields.io endpoint JSON with the score
  --no-machine     leave this computer's processes out of the score (automatic when CI is set)
```

`baseline` takes `--quick` too.

**diff**

```
  --dir <dir>         project folder, the current one by default
  --quick             skip slow checks
  --fail-on-drop <n>  exit with code 1 if the score drops by more than n
  --min-score <n>     exit with code 1 below this score
  --json, --md        machine-readable or markdown output
  --html <file>       also write the comparison as an HTML page
```

**fix**

```
  --yes          apply the fixes picked by default without asking
  --dry-run      only show what would change
  --allow-dirty  run even with uncommitted changes
  --json         print the planned fixes as JSON
```

**init**

```
  --print  print the config instead of writing it
  --force  overwrite an existing config
```

**machine**

```
  --clean               pick what to stop or delete
  --yes                 with --clean, stop abandoned processes without asking (needs --older-than)
  --older-than <age>    only count processes older than this: 30m, 2h, 1d
  --watch               live view of CPU, memory, programs and servers
  --interval <seconds>  how often --watch refreshes (3 by default)
  --all-servers         list every listening port, not just dev servers
  --no-modules          skip the node_modules search
  --no-caches           skip caches, Docker, old Node versions and worktrees
  --json                machine-readable output
```

**port, notify, hook, session-cleanup, dashboard**

```
  dashboard --port <n>      port to listen on (4777 by default)
  dashboard --no-open       don't open the browser
  port --kill               stop a node process on the port without asking
  port --json               machine-readable output
  notify --interval <s>     how often to look (60 by default)
  notify --no-deps          only processes and memory, no daily project checks
  notify --test             show one notification and exit
  hook install --project    this project's .claude/settings.json instead of your user settings
  session-cleanup --dry-run       only list what would be stopped
  session-cleanup --keep <names>  comma-separated labels or projects to leave running
  session-cleanup --json          machine-readable output
```

## Details

The terminal, HTML and markdown reports come in English or Russian. `--json` is always English, since scripts and agents read it. Text from outside, like advisory titles from the registry, stays as it came.

Findings marked `≈` come from reading code patterns: a request inside a loop, a list query with no limit, a provider value built on every render. Most are right, some aren't, so look at the code before changing it. The rest come from the compiler, the registry, the lockfile or the schema and don't need that second look. In `--json` the outcome has `heuristic: true`; over MCP it's `confidence: "heuristic"`, so an agent knows which findings to read before it edits.

Checks run in a worker thread that's watched: if one gets stuck in synchronous code for 45 seconds (a runaway regex on a strange file, say), it's stopped, the rest run again one at a time, and the report says which check was skipped instead of hanging.

### HTML report

`--html report.html` writes a single file with no outside requests. File paths in it open in your editor at the right line (VS Code, Cursor, Windsurf, Zed, WebStorm or IDEA, picked at the top of the page). Each level shows where its points went by category, there's a filter for issues, and with `--save` history the score trend is drawn under the header. `doctor-project diff main --html diff.html` does the same for a comparison.

### A folder of projects

Point it at a folder that holds several projects and it checks each one, then sums them up:

```bash
npx doctor-project ~/code/company --html company.html
```

You get a table of scores, the vulnerable packages with the projects that have them (one upgrade plan for all of them), and the problems several projects share, with counts as ranges: `6–238 list queries without a limit`. With `--html` there's a summary page and a report for each project next to it.

Git worktrees and folders starting with `_` are skipped, and a second clone of the same repository is marked and not counted twice. A folder is read as a set of projects when it isn't a repository itself and the folders inside are; a monorepo with `workspaces` is still checked as one project.

### Turning checks off

Some findings are fine for your project: generated code, a vendored library, a dev tool you really do need at runtime. Say so in `doctor-project.config.json`:

```json
{
  "ignore": ["src/generated", "public/vendor"],
  "checks": {
    "formatter": "off",
    "big-files": { "ignore": ["src/data/*.ts"] }
  }
}
```

`ignore` leaves files out of every check. Under `checks`, `"off"` drops a check from the score, and `ignore` hides its issues in matching files; the check's score goes up by their share. Check ids:

- project: `typescript`, `lint`, `formatter`, `deps-installed`, `deps-outdated`, `deps-deprecated`, `deprecated-apis`, `legacy-apis`, `node-eol`, `deps-unused`, `circular`, `dead-code`, `duplicates`, `structure-placement`, `structure-boundaries`, `structure-naming`, `structure-drift`, `unlinked-pages`, `leftovers`, `async-errors`, `env-validation`, `env-example`, `vulnerabilities`, `lockfile`, `tests`, `heavy-deps`, `dev-in-deps`, `bundle`, `big-files`, `assets`, `media`, `heavy-imports`, `barrels`, `next-fetch-cache`, `memo-breakers`, `graphql-n-plus-one`, `render-loops`, `queries-in-loops`, `pagination`, `prisma-indexes`, `nextjs`, `build-time`, `test-time`, `dev-server`
- repo: `git`, `gitignore`, `secrets`, `history-secrets`, `committed-env`, `large-files`, `readme`, `decisions`, `license`, `ci`, `merged-branches`, `dependency-updates`
- machine: `processes`, `memory`, `ports`

The id is also shown when you hover a check in the HTML report.

### --measure

Runs `build`, then `test`, then starts the `dev` script, once the other checks are done:

```
    ✓ Build takes 1m 34s, peaks at 4.0 GB
    ✓ Tests take 11s, peaks at 605 MB
    ⚠ Dev server starts in 3s, first page in 7s, peak 2.2 GB (2.1 GB idle)
```

The dev server gets a free port, one request to `/` (that's when most dev servers compile the page), ten seconds to settle, and then it's stopped together with everything it started. Scripts run with `CI=1`, so test runners don't stay in watch mode.

It won't measure on a busy machine (under 2 GB free or CPU over 85%) and stops a script that brings free memory under 1 GB. Without `--measure` nothing is run: the bundle check only reads what's already in `.next` or `dist`, and says so when the build is older than the code.

## Pull requests

`doctor-project diff` checks out the base into a temporary git worktree (borrowing your installed `node_modules`), runs the same checks there and shows what changed:

```
  🩺 Doctor Project  my-app compared with origin/main

  Health  84 → 81  ↓ 3
  Project     80 → 76  ↓ 4
  Repository  92 → 92

  Got worse
    ✗ 1 circular dependency (was: No circular dependencies)

  New issues (2)
    + src/cart.ts → src/checkout.ts → src/cart.ts
    + src/legacy/old-api.ts  unused file
```

As a GitHub Action, it posts that as a PR comment and keeps editing the same comment on every push:

```yaml
name: health
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  doctor-project:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: Rin-Boro/doctor-project@v1
        with:
          fail-on-drop: 3 # fail if the PR costs more than 3 points
          min-score: 60
```

Install dependencies first: unused and circular dependency checks need them. Outside pull requests the action reports the score of the branch alone.

### Baseline

A project with 238 queries to paginate won't fix them in one go, and a report that's red every time stops being read. Accept what's there now:

```bash
npx doctor-project baseline
git add doctor-project.baseline.json
```

From then on every run says what's new and what got fixed since, and `--fail-on-new` fails CI only on problems that weren't there before. Line numbers and counts in messages are ignored when comparing, so an edit above an old problem doesn't make it new. Run `baseline` again to accept the current state.

### Badge

```bash
npx doctor-project --quick --badge .github/health.json
```

Commit the file (or let a scheduled workflow do it) and point shields.io at it:

```md
![health](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/<owner>/<repo>/main/.github/health.json)
```

## Agents

doctor-project runs as an MCP server, so a coding agent can check its own work, ask where a new file goes and clean up the servers it started.

Claude Code:

```bash
claude mcp add doctor-project -- npx -y doctor-project mcp
```

Cursor, Windsurf and others (`mcp.json`):

```json
{
  "mcpServers": {
    "doctor-project": { "command": "npx", "args": ["-y", "doctor-project", "mcp"] }
  }
}
```

| Tool             | What for                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `check`          | score and every problem with fix commands                                                           |
| `diff`           | what the current changes made better or worse than `main`                                           |
| `structure`      | the project's folder and import rules; with `kind` and `name`, the path for a new component or hook |
| `machine`        | node processes left behind, with memory and ports                                                   |
| `stop_processes` | stop some of them (marked destructive, so the client asks you first)                                |
| `fix`            | list the safe fixes, or apply them on a clean git tree                                              |

A few lines in `AGENTS.md` or `CLAUDE.md` make the agent actually use it:

```md
- Before creating a component or hook, ask doctor-project `structure` where it goes.
- After a task, run doctor-project `diff` and fix whatever got worse.
- Stop the dev servers you started; check with doctor-project `machine`.
```

Without MCP, `npx doctor-project --json` and `npx doctor-project diff --json` give the same data.

## Score

The project score is split into categories: dependencies 20, structure 20, types and linting 15, tests 15, security and config 15, performance 15. A check that doesn't apply (no env vars, no TypeScript files) is left out instead of counting as a pass. The overall score is project 60%, repository 25% and machine 15%.

## Roadmap

- presets for Nuxt and SvelteKit
- checks for Python and Go parts of a repo

## Working on the checks

A check that's right on its tests can still be noisy on real code. `npm run corpus` runs every check over the projects listed in `.corpus/projects.txt` (a project or a folder of projects per line) and shows what changed since the last accepted run: new and gone findings, checks that changed status. After a change to a check it should stay quiet, or show only findings you agree with; then `npm run corpus -- --accept`. Findings known to be wrong go in `.corpus/wrong.txt` (check id, a tab, a piece of the message) and are counted on every run until fixed. `.corpus` is git-ignored, since it holds other people's paths.

## License

MIT
