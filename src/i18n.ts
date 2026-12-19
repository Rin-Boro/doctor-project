// Reports are written in English inside the checks; this turns them into the reader's language at render time.
// JSON stays English: scripts and agents read it, not people.

import { RU_RULES, ru } from './i18n-ru.js';

export { ru };

export type Lang = 'en' | 'ru';

let current: Lang = 'en';

export function detectLang(flag?: string): Lang {
  const pick = (s?: string) => (s && /^ru\b|^ru[-_]/i.test(s) ? 'ru' : s && /^en\b|^en[-_]/i.test(s) ? 'en' : undefined);
  return (
    pick(flag) ??
    pick(process.env.REPODOCTOR_LANG) ??
    pick(process.env.LC_ALL) ??
    pick(process.env.LANG) ??
    pick(Intl.DateTimeFormat().resolvedOptions().locale) ??
    'en'
  );
}

export const setLang = (lang: Lang) => (current = lang);
export const lang = () => current;

const UI: Record<string, string> = {
  Health: 'Здоровье',
  Project: 'Проект',
  Repository: 'Репозиторий',
  Machine: 'Компьютер',
  Recommendations: 'Рекомендации',
  'Estimated cleanup': 'Работы примерно на',
  'Nothing to fix. Nice.': 'Исправлять нечего. Отлично.',
  'Nothing to fix': 'Исправлять нечего',
  'nothing to fix': 'исправлять нечего',
  'checked in': 'проверено за',
  'Checked in': 'Проверено за',
  'more, run with --all': 'ещё, полный список с --all',
  'and {n} more': 'и ещё {n}',
  'Since baseline': 'С момента baseline',
  new: 'новых',
  'nothing new': 'ничего нового',
  fixed: 'исправлено',
  known: 'известных',
  Timings: 'Время проверок',
  'checks run side by side': 'проверки идут параллельно',
  'in all': 'всего',
  Dependencies: 'Зависимости',
  Structure: 'Структура',
  'Types & linting': 'Типы и линтер',
  Tests: 'Тесты',
  Security: 'Безопасность',
  Performance: 'Производительность',
  Git: 'Git',
  CI: 'CI',
  Docs: 'Документация',
  Processes: 'Процессы',
  Memory: 'Память',
  Ports: 'Порты',
  Copy: 'Копировать',
  Copied: 'Скопировано',
  'Open files in': 'Открывать файлы в',
  'Filter by file, package or word': 'Фильтр по файлу, пакету или слову',
  Filter: 'Фильтр',
  'Only problems': 'Только проблемы',
  'points back for this level': 'баллов вернётся на этом уровне',
  'about {t} of work': 'примерно {t} работы',
  'of 100': 'из 100',
  'Got worse': 'Стало хуже',
  'Got better': 'Стало лучше',
  'New issues': 'Новые проблемы',
  'Fixed issues': 'Исправленные проблемы',
  'No changes in health': 'Здоровье не изменилось',
  'This branch': 'Эта ветка',
  'compared with': 'по сравнению с',
  was: 'было',
  issue: 'проблема',
  issues: 'проблем',
  'Vulnerable packages': 'Уязвимые пакеты',
  'one upgrade fixes it everywhere': 'одно обновление чинит везде',
  'critical and high, one upgrade each fixes every project': 'critical и high, одно обновление чинит все проекты',
  Package: 'Пакет',
  Severity: 'Уровень',
  Projects: 'Проекты',
  'In several projects': 'В нескольких проектах',
  'one decision for all of them': 'одно решение на все',
  Code: 'Код',
  Repo: 'Репо',
  'Start with': 'Начать с',
  'Top problem': 'Главная проблема',
  'clone of': 'клон',
  'average health': 'среднее здоровье',
  projects: 'проектов',
  Skipped: 'Пропущено',
  'git worktree': 'git worktree',
  'git worktrees': 'git worktree',
  'set aside (_ prefix)': 'отложено (префикс _)',
  'Reports for each project': 'Отчёты по каждому проекту',
  'a clone of': 'клон',
  'left out of the shared counts': 'в общих подсчётах не учитывается',
  since: 'с',
  'no change': 'без изменений',
  skipped: 'пропущено',
  Score: 'Оценка',
  min: 'мин',
  h: 'ч',
  s: ' с',
  'found by code patterns: look at the code before changing it': 'найдено по шаблонам в коде: прежде чем менять, посмотрите сам код',
  machine: 'компьютер',
  'Node processes': 'Node-процессы',
  'none running': 'не запущены',
  '{n} running': 'запущено: {n}',
  via: 'через',
  Servers: 'Серверы',
  '{n} listening': 'слушают порт: {n}',
  'no dev servers running': 'dev-серверы не запущены',
  'reachable from the network': 'доступен из сети',
  'this computer only': 'только этот компьютер',
  'also listening': 'ещё слушают',
  '{n} system ports': 'системных портов: {n}',
  'All of them': 'Все',
  'all of them': 'все',
  'in {root}, untouched for 30+ days': 'в {root}, не трогали 30+ дней',
  'Forgotten node_modules': 'Забытые node_modules',
  none: 'нет',
  '{t} ago': '{t} назад',
  'Package caches': 'Кэши пакетов',
  'safe to clear, installs download again what they need': 'можно чистить, установка заново скачает нужное',
  'machine --clean or --watch clears them': 'machine --clean или --watch их чистит',
  'machine --clean deletes them': 'machine --clean их удаляет',
  '{b} of RAM': '{b} памяти',
  '{b} of disk': '{b} на диске',
  'Can free': 'Можно освободить',
  and: 'и',
  'Live view with CPU, memory and what to close': 'Живой просмотр с CPU, памятью и тем, что закрыть',
  'Nothing abandoned. Nice.': 'Брошенного ничего нет. Отлично.',
  'Details per project: repodoctor <dir>/<project>, or --html for one page each':
    'Подробно по проекту: repodoctor <папка>/<проект>, или --html, по странице на каждый',
};

const FORMS: Record<string, [string, string, string, string]> = {
  project: ['projects', 'проект', 'проекта', 'проектов'],
  issue: ['issues', 'проблема', 'проблемы', 'проблем'],
  new: ['new', 'новая', 'новые', 'новых'],
  fixed: ['fixed', 'исправлена', 'исправлены', 'исправлено'],
  known: ['known', 'известная', 'известные', 'известных'],
  'issue fixed': ['issues fixed', 'проблема исправлена', 'проблемы исправлены', 'проблем исправлено'],
  'git worktree': ['git worktrees', 'git worktree', 'git worktree', 'git worktree'],
};

// "3 projects" / "3 проекта"
export function count(n: number, word: string): string {
  const f = FORMS[word];
  if (!f) return `${n} ${t(word)}`;
  return `${n} ${current === 'ru' ? ru(n, f[1], f[2], f[3]) : n === 1 ? word : f[0]}`;
}

export const GUESS = 'found by code patterns: look at the code before changing it';

// a fixed piece of the interface; {name} placeholders are filled from vars
export function t(text: string, vars: Record<string, string | number> = {}): string {
  const out = current === 'ru' ? (UI[text] ?? text) : text;
  return out.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}

type Rule = [RegExp, string | ((...m: string[]) => string)];
let rules: Rule[] = RU_RULES;
export const addRules = (list: Rule[]) => (rules = [...rules, ...list]);

// a sentence a check wrote: the known phrases in it are swapped, file names and numbers stay as they are
export function tr(text: string | undefined): string {
  if (!text || current !== 'ru') return text ?? '';
  let out = text;
  for (const [re, to] of rules) out = out.replace(re, to as never);
  return out;
}
