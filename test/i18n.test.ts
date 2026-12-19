import { afterEach, describe, expect, it } from 'vitest';
import { count, detectLang, ru, setLang, t, tr } from '../src/i18n.js';

afterEach(() => setLang('en'));

describe('russian', () => {
  it('picks the plural form by the number', () => {
    const f = (n: number) => ru(n, 'файл', 'файла', 'файлов');
    expect([1, 2, 5, 11, 12, 21, 22, 25, 111, 101].map(f)).toEqual([
      'файл',
      'файла',
      'файлов',
      'файлов',
      'файлов',
      'файл',
      'файла',
      'файлов',
      'файлов',
      'файл',
    ]);
  });

  it('leaves english alone', () => {
    expect(tr('8 unused dependencies')).toBe('8 unused dependencies');
    expect(t('Health')).toBe('Health');
    expect(count(1, 'project')).toBe('1 project');
    expect(count(3, 'project')).toBe('3 projects');
  });

  it('translates summaries, advice and issues', () => {
    setLang('ru');
    expect(tr('8 unused dependencies')).toBe('8 неиспользуемых зависимостей');
    expect(tr('1 unused dependency')).toBe('1 неиспользуемая зависимость');
    expect(tr('4 unused files, 791 unused exports')).toBe('4 неиспользуемых файла, 791 неиспользуемый экспорт');
    expect(tr('32 files over 1000 lines, largest src/pages/A.tsx (5407)')).toBe(
      '32 файла длиннее 1000 строк, самый большой src/pages/A.tsx (5407)',
    );
    expect(tr('11 vulnerable packages (3 critical, 3 high, 5 moderate), 11 in production')).toBe(
      '11 уязвимых пакетов (3 critical, 3 high, 5 moderate), 11 в продакшене',
    );
    expect(tr('Update vulnerable dependencies, starting with vite (critical, in production)')).toBe(
      'Обновите уязвимые зависимости, начиная с vite (critical, в продакшене)',
    );
    expect(tr('Validate 31 environment variables at startup (zod, @t3-oss/env-core or envalid)')).toBe(
      'Проверяйте 31 переменную окружения при старте (zod, @t3-oss/env-core или envalid)',
    );
    expect(tr('Initial JS 1.2 MB gzipped')).toBe('Стартовый JS 1.2 MB в gzip');
    expect(tr('No secrets in code')).toBe('Секретов в коде нет');
    expect(tr('fix/login is merged into main')).toBe('fix/login слита в main');
  });

  it('keeps what it does not know', () => {
    setLang('ru');
    expect(tr('Something brand new')).toBe('Something brand new');
    expect(tr('vite: Path Traversal in Optimized Deps')).toBe('vite: Path Traversal in Optimized Deps');
  });

  it('counts words in the interface', () => {
    setLang('ru');
    expect(count(1, 'project')).toBe('1 проект');
    expect(count(3, 'project')).toBe('3 проекта');
    expect(count(5, 'issue fixed')).toBe('5 проблем исправлено');
    expect(t('and {n} more', { n: 4 })).toBe('и ещё 4');
  });

  it('takes the language from the flag, then the environment', () => {
    expect(detectLang('ru')).toBe('ru');
    expect(detectLang('en-US')).toBe('en');
    const before = process.env.DOCTOR_PROJECT_LANG;
    process.env.DOCTOR_PROJECT_LANG = 'ru_RU.UTF-8';
    expect(detectLang()).toBe('ru');
    if (before === undefined) delete process.env.DOCTOR_PROJECT_LANG;
    else process.env.DOCTOR_PROJECT_LANG = before;
  });
});
