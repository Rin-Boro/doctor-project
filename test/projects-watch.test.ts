import { afterAll, describe, expect, it } from 'vitest';
import { news, projectsIn } from '../src/machine/projects-watch.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

describe('daily project checks', () => {
  it('finds projects with a lockfile and leaves worktrees out', async () => {
    const root = fixture({
      'shop/package.json': '{}',
      'shop/package-lock.json': '{}',
      'shop/.git/HEAD': 'ref: refs/heads/main',
      'shop-old/package.json': '{}',
      'shop-old/package-lock.json': '{}',
      'shop-old/.git': 'gitdir: ../shop/.git/worktrees/shop-old',
      'sketch/package.json': '{}',
      'clients/blog/package.json': '{}',
      'clients/blog/pnpm-lock.yaml': '',
    });
    const found = (await projectsIn(root)).map((d) => d.slice(root.length + 1).replace(/\\/g, '/')).sort();
    expect(found).toEqual(['clients/blog', 'shop']);
  });

  it('only reports what wasn’t there the day before', () => {
    const today = [
      { key: 'vuln:next:critical', text: 'next (critical)' },
      { key: 'deprecated:request@2.88.2', text: 'request deprecated' },
    ];
    expect(news(undefined, today)).toHaveLength(2);
    expect(news(['vuln:next:critical'], today).map((f) => f.key)).toEqual(['deprecated:request@2.88.2']);
  });
});
