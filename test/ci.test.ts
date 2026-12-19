import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { diff } from '../src/diff.js';
import { diagnose } from '../src/doctor.js';
import { readHistory, saveHistory, trendOf } from '../src/history.js';
import { renderHtml } from '../src/reporters/html.js';
import { badge, MARKER, renderDiffMarkdown, renderMarkdown } from '../src/reporters/markdown.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const project = () =>
  fixture(
    {
      'package.json': { name: 'app', type: 'module' },
      '.gitignore': 'node_modules\n.doctor-project\n',
      'src/index.ts': "import { a } from './a';\nconsole.log(a);\n",
      'src/a.ts': "import { b } from './b';\nexport const a = b + 1;\n",
      'src/b.ts': 'export const b = 1;\n',
    },
    { git: true },
  );

describe('diff', () => {
  it('shows what a change made worse, without touching node_modules', async () => {
    const root = project();
    // installed packages get borrowed by the base checkout; they must survive its cleanup
    mkdirSync(join(root, 'node_modules/left-pad'), { recursive: true });
    writeFileSync(join(root, 'node_modules/left-pad/package.json'), '{"name":"left-pad"}');
    writeFileSync(join(root, 'src/b.ts'), "import { a } from './a';\nexport const b = 1;\nexport const c = () => a;\n");

    const d = await diff(root, { base: 'HEAD', quick: true });
    expect(d.after.levels.project!).toBeLessThan(d.before.levels.project!);
    expect(d.worse.map((c) => c.id)).toContain('circular');
    expect(d.added.some((i) => i.check === 'circular')).toBe(true);
    expect(d.fixed).toEqual([]);

    expect(existsSync(join(root, 'node_modules/left-pad/package.json'))).toBe(true);
    const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
    expect(worktrees).toHaveLength(1);

    const md = renderDiffMarkdown(d);
    expect(md.startsWith(`${MARKER}\n## 🩺 Doctor Project: ${d.after.score}/100`)).toBe(true);
    expect(md).toContain('### Got worse');
  }, 120_000);

  it('says so when there is nothing to compare with', async () => {
    const root = project();
    await expect(diff(root, { base: 'no-such-branch' })).rejects.toThrow('Unknown git ref: no-such-branch');
  });
});

describe('reports for CI', () => {
  it('renders markdown, a badge and a history', async () => {
    const root = project();
    const report = await diagnose(root, { quick: true, machine: false });
    expect(renderMarkdown(report).split('\n').slice(0, 2)).toEqual([MARKER, `## 🩺 Doctor Project: ${report.score}/100`]);

    expect(badge(91)).toEqual({ schemaVersion: 1, label: 'health', message: '91/100', color: 'brightgreen' });
    expect(badge(65).color).toBe('yellow');
    expect(badge(40).color).toBe('red');

    expect(trendOf(readHistory(root), report.score)).toBeNull();
    await saveHistory(root, report);
    await saveHistory(root, { ...report, score: report.score - 5 });
    const history = readHistory(root);
    expect(history).toHaveLength(2);
    expect(history[0].commit).toMatch(/^[0-9a-f]{7,}$/);
    expect(trendOf(history, report.score)?.delta).toBe(5);
  }, 60_000);

  it('renders a self-contained html page with escaped text', async () => {
    const root = project();
    const report = await diagnose(root, { quick: true, machine: false });
    const html = renderHtml({ ...report, name: '<script>x</script>' });
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toMatch(/<(link|img)\b|src="http/);
    expect(html).toContain(`aria-label="Health ${report.score} of 100"`);
  }, 60_000);
});
