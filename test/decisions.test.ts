import { afterAll, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { decisions } from '../src/repo/decisions.js';
import { setLang, tr } from '../src/i18n.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

describe('decisions', () => {
  it('skips a project without decision records', async () => {
    const root = fixture({ 'package.json': {} });
    expect((await decisions.run(await createContext(root))).status).toBe('skip');
  });

  it('passes when records and code agree', async () => {
    const root = fixture({
      'package.json': {},
      'docs/decisions/0001-cookies.md': '---\nstatus: accepted\naffects: [src/auth/**]\n---\n# Cookies\n',
      'src/auth/session.ts': '// @decision 0001\nexport const s = 1;\n',
    });
    const r = await decisions.run(await createContext(root));
    expect(r).toMatchObject({ status: 'ok', summary: '1 decision record, all in step with the code' });
  });

  it('finds what fell out of step', async () => {
    const root = fixture({
      'package.json': {},
      'docs/adr/0001-record-architecture-decisions.md': '# 1. Record decisions\n\n## Status\n\nAccepted\n',
      'docs/adr/0002-zustand.md': '---\nsupersedes: [0007]\naffects:\n  - src/store/**\n---\n# Zustand\n',
      'src/app.ts': '// see [[0009]] for why\nexport const a = 1;\n',
    });
    const r = await decisions.run(await createContext(root));
    expect(r.status).toBe('warn');
    expect(r.issues!.map((i) => i.message)).toEqual([
      'no status (accepted, proposed, superseded, rejected…)',
      "supersedes 0007, which doesn't exist",
      'about src/store/**, but no file matches any more',
      "refers to [[0009]], which doesn't exist",
    ]);
    setLang('ru');
    expect(tr(r.summary)).toBe('2 записи решений, 4 расходятся с кодом');
  });
});
