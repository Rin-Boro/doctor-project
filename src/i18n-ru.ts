// Russian for what the checks write. Whole sentences first, then phrases with a count (declined by the number),
// then the connecting words. Anything not listed stays in English rather than being guessed.

// 1 файл, 2 файла, 5 файлов
export function ru(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

type To = string | ((...m: string[]) => string);
const n = (one: string, few: string, many: string) => (_: string, x: string) => `${x} ${ru(Number(x), one, few, many)}`;
const exact = (en: string, ruText: string): [RegExp, To] => [new RegExp(`^${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), ruText];

export const RU_RULES: [RegExp, To][] = [
  // --- whole summaries ---
  exact('No decision records', 'Нет записей решений'),
  [
    /^(\d+) decision records?, all in step with the code$/,
    (_: string, x: string) => `${x} ${ru(Number(x), 'запись решения', 'записи решений', 'записей решений')}, все совпадают с кодом`,
  ],
  [
    /^(\d+) decision records?, (\d+) out of step with the code$/,
    (_: string, x: string, y: string) =>
      `${x} ${ru(Number(x), 'запись решения', 'записи решений', 'записей решений')}, ${y} расходятся с кодом`,
  ],
  exact('.gitignore covers node_modules and .env', '.gitignore закрывает node_modules и .env'),
  exact('.gitignore covers .env', '.gitignore закрывает .env'),
  exact('CI configured', 'CI настроен'),
  exact('No CI configured', 'CI не настроен'),
  exact('Dependabot keeps dependencies up to date', 'Dependabot обновляет зависимости'),
  exact('Renovate keeps dependencies up to date', 'Renovate обновляет зависимости'),
  exact('Dependencies are updated by hand', 'Зависимости обновляются вручную'),
  exact('Dependencies installed', 'Зависимости установлены'),
  exact('Dependencies not installed', 'Зависимости не установлены'),
  exact('Dev tools kept in devDependencies', 'Инструменты разработки лежат в devDependencies'),
  exact('Git repository', 'Git-репозиторий'),
  exact('Not a git repository', 'Не git-репозиторий'),
  exact('Images sized for their use, fonts load without blocking', 'Картинки нужного размера, шрифты грузятся без блокировки'),
  exact('Layers import in the right direction', 'Слои импортируют друг друга в правильную сторону'),
  exact('License present', 'Лицензия есть'),
  exact('No license', 'Нет лицензии'),
  exact('Lockfile and Node version in place', 'Lock-файл и версия Node на месте'),
  exact('Missing environment validation', 'Переменные окружения не проверяются'),
  exact('No .env files or node_modules in git', 'В git нет .env и node_modules'),
  exact('No .env.example', 'Нет .env.example'),
  exact('No big barrel files', 'Больших barrel-файлов нет'),
  exact('No circular dependencies', 'Циклических зависимостей нет'),
  exact('No code formatter', 'Нет форматтера кода'),
  exact('No database list queries found', 'Запросов списков к базе не найдено'),
  exact('No debugger, stray console.log or hardcoded localhost', 'Нет debugger, лишних console.log и захардкоженного localhost'),
  exact('No deprecated APIs in use', 'Устаревшие API не используются'),
  exact('No deprecated dependencies', 'Устаревших зависимостей нет'),
  exact('No dev servers holding ports', 'Dev-серверы не держат порты'),
  exact('No duplicated code', 'Повторяющегося кода нет'),
  exact('No GraphQL server', 'Нет GraphQL-сервера'),
  exact('No heavy dependencies with lighter alternatives', 'Нет тяжёлых зависимостей, у которых есть лёгкие замены'),
  exact('No heavy libraries loaded up front', 'Тяжёлые библиотеки не грузятся сразу'),
  exact('No known vulnerabilities in dependencies', 'Известных уязвимостей в зависимостях нет'),
  exact('No large files in git', 'Больших файлов в git нет'),
  exact('No linter configured', 'Линтер не настроен'),
  exact('No merged branches left over', 'Слитых веток не осталось'),
  exact('No naming rules', 'Нет правил именования'),
  exact('No node processes running', 'Node-процессов не запущено'),
  exact('No oversized images, videos or fonts', 'Нет слишком тяжёлых картинок, видео и шрифтов'),
  exact('No Prisma schema', 'Нет схемы Prisma'),
  exact('No production build to measure (build the app first)', 'Нет продакшен-сборки для замера (сначала соберите приложение)'),
  exact('No React components', 'Нет React-компонентов'),
  exact('No remote, nothing could open update pull requests', 'Нет remote, некому открывать PR с обновлениями'),
  exact('No removed or ignored framework APIs', 'Нет удалённых или игнорируемых API фреймворка'),
  exact('No render loops', 'Бесконечных перерисовок нет'),
  exact('No requests inside loops', 'Запросов в циклах нет'),
  exact('No secrets in code', 'Секретов в коде нет'),
  exact('No secrets in git history', 'Секретов в истории git нет'),
  exact('No stray folders', 'Лишних папок нет'),
  exact('No structure rules (run doctor-project init to set them up)', 'Нет правил структуры (настроить: doctor-project init)'),
  exact('No Supabase config', 'Нет конфига Supabase'),
  exact('No Supabase migrations', 'Нет миграций Supabase'),
  exact('Not a Supabase project', 'Не Supabase-проект'),
  exact('No unused dependencies', 'Неиспользуемых зависимостей нет'),
  exact('No unused files or exports', 'Неиспользуемых файлов и экспортов нет'),
  exact('No dependencies', 'Нет зависимостей'),
  exact('Could not analyze dependency usage', 'Не удалось проанализировать использование зависимостей'),
  exact('Could not analyze unused code', 'Не удалось найти неиспользуемый код'),
  exact('Node support ends soon', 'Поддержка Node скоро закончится'),
  exact('Node version is not pinned', 'Версия Node не закреплена'),
  exact('Not a Next.js app', 'Не Next.js-приложение'),
  exact('Not a Next.js project', 'Не Next.js-проект'),
  exact('Not a React project', 'Не React-проект'),
  exact('Private package', 'Приватный пакет'),
  exact('Promises are awaited or handled', 'Промисы дожидаются или обрабатываются'),
  exact('README present', 'README есть'),
  exact('No README', 'Нет README'),
  exact('No LICENSE file', 'Нет файла LICENSE'),
  exact(
    'Add a LICENSE file (or set "private": true if it is not open source)',
    'Добавьте файл LICENSE (или "private": true, если это не открытый код)',
  ),
  exact('Service role key stays on the server', 'Ключ service role остаётся на сервере'),
  exact('Every foreign key has an index', 'У каждого внешнего ключа есть индекс'),
  exact('Edge functions require a JWT', 'Edge-функции требуют JWT'),
  exact('TypeScript strict mode', 'Строгий режим TypeScript'),
  exact('TypeScript strict mode is off', 'Строгий режим TypeScript выключен'),
  exact('TypeScript used but no tsconfig.json', 'TypeScript используется, но нет tsconfig.json'),
  exact('No tests configured', 'Тесты не настроены'),
  exact('No lockfile', 'Нет lock-файла'),
  exact('Nothing to fix', 'Исправлять нечего'),
  [/Initial JS (\S+ [KMG]B) gzipped/, 'Стартовый JS $1 в gzip'],
  exact('Node version not pinned anywhere', 'Версия Node нигде не закреплена'),
  [/^Node past end of life in /, 'Node без поддержки в '],
  [/^Node (\d+): no security fixes since /, 'Node $1: исправлений безопасности нет с '],
  [/^Node (\d+): support ends in /, 'Node $1: поддержка заканчивается '],
  [/^TypeScript strict mode is off in (.+)$/, 'Строгий режим TypeScript выключен в $1'],
  [/^Needs Next\.js (\d+) or newer$/, 'Нужен Next.js $1 или новее'],
  [/^Node (\d+) is supported$/, 'Node $1 поддерживается'],
  [/^Node uses (\S+ [KMG]B) \((\d+)% of RAM\)$/, 'Node занимает $1 ($2% памяти)'],
  [/^Row level security on all (\d+) public tables?$/, 'RLS включён на всех публичных таблицах: $1'],
  [
    /^Service role key exposed in (\d+) places?$/,
    (_, x) => `Ключ service role открыт в ${x} ${ru(Number(x), 'месте', 'местах', 'местах')}`,
  ],
  [/^Tests configured \((\d+) test files?\)$/, (_, x) => `Тесты настроены (${x} ${ru(Number(x), 'файл', 'файла', 'файлов')} с тестами)`],
  [
    /^Few tests: (\d+) test files? for (\d+) source files?$/,
    (_, a, b) =>
      `Мало тестов: ${a} ${ru(Number(a), 'файл', 'файла', 'файлов')} с тестами на ${b} ${ru(Number(b), 'файл', 'файла', 'файлов')} кода`,
  ],
  [
    /^(\d+) test files?, but no "test" script$/,
    (_, x) => `${x} ${ru(Number(x), 'файл', 'файла', 'файлов')} с тестами, но нет скрипта "test"`,
  ],
  [/^(\w[\w.-]*) configured$/, '$1 настроен'],

  [/^CI doesn't run the (\d+) Deno tests?$/, (_, x) => `CI не запускает ${x} ${ru(Number(x), 'Deno-тест', 'Deno-теста', 'Deno-тестов')}`],
  exact('never runs in CI', 'не запускается в CI'),
  exact(
    'Run deno test in CI: denoland/setup-deno, then deno test on the folders with the tests',
    'Запускайте deno test в CI: denoland/setup-deno, затем deno test по папкам с тестами',
  ),
  // --- whole advice ---
  exact(
    'Write down big technical decisions in docs/decisions, one short file each, so the reasons outlive the people',
    'Записывайте крупные технические решения в docs/decisions, по короткому файлу на каждое, чтобы причины пережили людей',
  ),
  exact(
    'Fix the references, or mark decisions that no longer apply as superseded',
    'Поправьте ссылки или отметьте неактуальные решения как superseded',
  ),
  exact('Add a linter', 'Добавьте линтер'),
  exact('Add Prettier so formatting stops showing up in diffs', 'Добавьте Prettier, чтобы форматирование не засоряло диффы'),
  exact('Pin the Node version (.nvmrc or "engines")', 'Закрепите версию Node (.nvmrc или "engines")'),
  exact('Install dependencies', 'Установите зависимости'),
  exact('Put the project under version control', 'Поставьте проект под контроль версий'),
  exact('Commit a lockfile so installs are reproducible', 'Закоммитьте lock-файл, чтобы установка была воспроизводимой'),
  exact('Write the first tests', 'Напишите первые тесты'),
  exact('Cover the core modules with tests', 'Покройте тестами основные модули'),
  exact(
    'Set up a test runner and write the first test for the most critical module',
    'Подключите тест-раннер и напишите первый тест для самого важного модуля',
  ),
  exact(
    'Add a "test" script to package.json so CI and teammates can run the tests',
    'Добавьте скрипт "test" в package.json, чтобы CI и коллеги могли запускать тесты',
  ),
  exact(
    'Add a "test" script that runs `deno test` too, so the Deno tests run in CI',
    'Добавьте скрипт "test", который запускает и `deno test`, чтобы Deno-тесты шли в CI',
  ),
  exact(
    'Keep .env out of git anyway: the next variable added to it may be a secret. Commit an .env.example instead',
    'Всё равно уберите .env из git: следующая переменная в нём может оказаться секретом. Вместо него закоммитьте .env.example',
  ),
  exact(
    'Keep the service role key in edge functions and server code only, and rotate it if it ever shipped to the browser',
    'Держите ключ service role только в edge-функциях и серверном коде, а если он попадал в браузер, смените его',
  ),
  [
    /^Add next: \{ revalidate: (\d+) \} \(or cache: 'force-cache'\) to fetches whose data doesn't change per request$/,
    "Добавьте next: { revalidate: $1 } (или cache: 'force-cache') к fetch, данные которых не меняются от запроса к запросу",
  ],
  [/^Add the missing variables to (.+)$/, 'Добавьте недостающие переменные в $1'],
  [/^Enable "strict": true in (.+)$/, 'Включите "strict": true в $1'],
  [
    /^Add (\S+) \(package-ecosystem: npm, weekly\) so updates and security fixes come as pull requests$/,
    'Добавьте $1 (package-ecosystem: npm, weekly), чтобы обновления и исправления безопасности приходили пулл-реквестами',
  ],
  [
    /^Cut initial JS \((.+) gzipped\): lazy-load heavy routes and libraries$/,
    'Уменьшите стартовый JS ($1 в gzip): грузите тяжёлые маршруты и библиотеки лениво',
  ],
  [/^Delete merged branches: /, 'Удалите слитые ветки: '],
  [/\(the command covers (\d+) at a time\)/, '(команда берёт по $1 за раз)'],
  [
    /^Delete (\d+) unused files?$/,
    (_, x) => `Удалите ${x} ${ru(Number(x), 'неиспользуемый файл', 'неиспользуемых файла', 'неиспользуемых файлов')}`,
  ],
  [
    /^Remove (\d+) unused dependenc(?:y|ies)$/,
    (_, x) => `Удалите ${x} ${ru(Number(x), 'неиспользуемую зависимость', 'неиспользуемые зависимости', 'неиспользуемых зависимостей')}`,
  ],
  [
    /^Import straight from the module instead of (\S+), or list the folder in experimental\.optimizePackageImports$/,
    'Импортируйте напрямую из модуля, а не из $1, или добавьте папку в experimental.optimizePackageImports',
  ],
  [/^Import straight from the module instead of (.+)$/, 'Импортируйте напрямую из модуля, а не из $1'],
  [/^Import lodash per method \((.+)\) or switch to lodash-es$/, 'Импортируйте lodash по методам ($1) или перейдите на lodash-es'],
  [
    /^Index the foreign key columns, starting with (\S+): joins and deletes on the parent scan the whole table$/,
    'Добавьте индексы на колонки внешних ключей, начиная с $1: без них join и удаления в родительской таблице читают всю таблицу',
  ],
  [
    /^Add @@index\(\[(.+)\]\) to model (\w+) and run a migration; each query on it reads the whole table now$/,
    'Добавьте @@index([$1]) в модель $2 и прогоните миграцию: сейчас каждый запрос к ней читает всю таблицу',
  ],
  [
    /^Keep context values and props of memo components stable with useMemo \/ useCallback/,
    'Стабилизируйте значения контекста и пропсы memo-компонентов через useMemo / useCallback',
  ],
  [
    /^Keep pages as server components and move "use client" down to the interactive parts/,
    'Оставьте страницы серверными компонентами, а "use client" перенесите вниз, в интерактивные части',
  ],
  [/^Link or remove pages nobody can reach/, 'Добавьте ссылки на страницы, до которых нельзя дойти, или удалите их'],
  [
    /^Load (.+) with (React\.lazy|next\/dynamic|\S+) so they download only on the screens that use them$/,
    'Грузите $1 через $2, чтобы они скачивались только на тех экранах, где нужны',
  ],
  [/^Move large files out of git or to Git LFS/, 'Уберите большие файлы из git или перенесите в Git LFS'],
  [/^Move off deprecated APIs before the next major removes them/, 'Уйдите с устаревших API, пока следующая мажорная версия их не удалила'],
  [/^Move to Node (\d+) \(the current LTS\) in (.+)$/, 'Перейдите на Node $1 (текущий LTS) в $2'],
  [/^Move (\S+) to (\S+)$/, 'Перенесите $1 в $2'],
  [
    /^Paginate list queries \(take\/limit and a cursor or page\)/,
    'Добавьте пагинацию в запросы списков (take/limit и курсор или номер страницы)',
  ],
  [/^Remove the dependency: (\S+) imports (\S+) \((.+)\)$/, 'Уберите зависимость: $1 импортирует $2 ($3)'],
  [/^Remove unused variables from /, 'Удалите неиспользуемые переменные из '],
  [/^Split the (\d+) files? over (\d+) lines/, (_, a, b) => `Разбейте ${a} ${ru(Number(a), 'файл', 'файла', 'файлов')} длиннее ${b} строк`],
  [/^Update dependencies; review major bumps: /, 'Обновите зависимости; мажорные обновления проверьте отдельно: '],
  [
    /^Update vulnerable dependencies, starting with (\S+) \((\w+), in production\)$/,
    'Обновите уязвимые зависимости, начиная с $1 ($2, в продакшене)',
  ],
  [
    /^Update vulnerable dependencies, starting with (\S+) \((\w+), dev only\)$/,
    'Обновите уязвимые зависимости, начиная с $1 ($2, только в dev)',
  ],
  [
    /^Update (.+) \(a major upgrade, read its migration guide\)$/,
    (_, list) => `Обновите ${list.replace(/ to (\d)/g, ' до $1')} (мажорное обновление, прочитайте гайд по миграции)`,
  ],
  [
    /^Update (.+) \(some are major upgrades, read their migration guides\)$/,
    (_, list) => `Обновите ${list.replace(/ to (\d)/g, ' до $1')} (есть мажорные обновления, прочитайте гайды по миграции)`,
  ],
  [
    /^Validate (\d+) environment variables? at startup \((.+) or envalid\)$/,
    (_, x, libs) => `Проверяйте ${x} ${ru(Number(x), 'переменную', 'переменные', 'переменных')} окружения при старте (${libs} или envalid)`,
  ],
  [/^Move secrets to environment variables and rotate them/, 'Перенесите секреты в переменные окружения и смените их'],
  [/^Read service urls from environment variables/, 'Берите адреса сервисов из переменных окружения'],
  [
    /^Wrap async express handlers in (\S+), or add express-async-errors \(or move to express (\d+)\)$/,
    'Оберните асинхронные express-обработчики в $1 или подключите express-async-errors (или перейдите на express $2)',
  ],
  [/^Extract duplicated code/, 'Вынесите повторяющийся код'],
  [/^Fix circular dependency: /, 'Разорвите циклическую зависимость: '],
  [/^Keep one package manager: delete /, 'Оставьте один пакетный менеджер: удалите '],
  [/^several lockfiles: /, 'несколько lock-файлов: '],
  [/^(\S+) is not committed(?=;|$)/, '$1 не закоммичен'],
  [/; Node version is not pinned$/, '; версия Node не закреплена'],
  [
    /^Enable row level security on (.+) and add policies for who may read and write$/,
    'Включите RLS на $1 и добавьте политики, кто может читать и писать',
  ],
  [
    /^Check the caller in (.+) \(a secret header, a signature or auth\.getUser\), or turn verify_jwt back on$/,
    'Проверяйте вызывающего в $1 (секретный заголовок, подпись или auth.getUser) или включите verify_jwt обратно',
  ],
  [/^Batch the requests made in a loop/, 'Объедините запросы из цикла в один'],
  [/^Add \.catch\(\) to promise chains, or await them in a try/, 'Добавьте .catch() к promise-цепочкам или дождитесь их внутри try'],
  [
    /^Replace (.+): they get no more fixes, security ones included$/,
    'Замените $1: исправлений для них больше не будет, включая исправления безопасности',
  ],
  [
    /^Resize and clean up images \((\d+) files?\): doctor-project fix does it and keeps the originals$/,
    (_, x) =>
      `Уменьшите и почистите картинки (${x} ${ru(Number(x), 'файл', 'файла', 'файлов')}): doctor-project fix сделает это и сохранит оригиналы`,
  ],
  [/^Compress (\d+) assets? \((.+)\): convert fonts to woff2, images to (.+)$/, 'Сожмите файлы ($1, $2): шрифты в woff2, картинки в $3'],

  // --- issue messages ---
  exact('no status (accepted, proposed, superseded, rejected…)', 'нет статуса (accepted, proposed, superseded, rejected…)'),
  [/^supersedes (.+), which doesn't exist$/, 'заменяет $1, которого нет'],
  [/^about (.+), but no file matches any more$/, 'про $1, но таких файлов больше нет'],
  [/^refers to (.+), which doesn't exist$/, 'ссылается на $1, которого нет'],
  exact('unused file', 'неиспользуемый файл'),
  exact('debugger statement', 'оператор debugger'),
  exact('env file in git', '.env-файл в git'),
  exact('node_modules is committed', 'node_modules закоммичен'),
  exact('browser code refers to the service role key', 'браузерный код обращается к ключу service role'),
  exact('service role key written in the code', 'ключ service role записан прямо в коде'),
  exact(
    '.then() without .catch(): a failure here is an unhandled rejection',
    '.then() без .catch(): ошибка здесь станет необработанным reject',
  ),
  exact('strict is off', 'strict выключен'),
  exact(
    'dynamic page without generateMetadata: every one of them gets the same title in search and in tabs',
    'динамическая страница без generateMetadata: у всех таких страниц одинаковый заголовок в поиске и во вкладках',
  ),
  [/^(\S+) is read in code but missing from (\S+)$/, '$1 читается в коде, но его нет в $2'],
  [/^unvalidated: /, 'не проверяется: '],
  [/^used but not in package\.json: /, 'используется, но нет в package.json: '],
  [/^(\S+) is not needed: (\S+) ships its own types$/, '$1 не нужен: у $2 свои типы'],
  [/^(\S+) is deprecated, (\S+) is fine: /, '$1 устарел, $2 подходит: '],
  [/^(\S+) is deprecated: /, '$1 устарел: '],
  [/ → (\S+), major \(/, ' → $1, мажорное ('],
  [/ → (\S+), major$/, ' → $1, мажорное'],
  [/\(codemod: /, '(кодмод: '],
  [/([(,] )guide: /, '$1гайд: '],
  [
    /^await outside (\S+) in an express (\d+) route: if it throws, the request hangs$/,
    'await вне $1 в маршруте express $2: если он упадёт, запрос повиснет',
  ],
  [
    /^(.+) is in the bundle of (\d+) files?: load the component that uses it with (\S+)$/,
    (_, lib, x, how) =>
      `${lib} попадает в бандл ${x} ${ru(Number(x), 'файла', 'файлов', 'файлов')}: грузите использующий его компонент через ${how}`,
  ],
  [
    /\((charts|diagrams|rich text editor|maps|PDF|3D|code editor|syntax highlighting)\)/,
    (_, k) =>
      `(${({ charts: 'графики', diagrams: 'диаграммы', 'rich text editor': 'редактор текста', maps: 'карты', 'code editor': 'редактор кода', 'syntax highlighting': 'подсветка кода' } as Record<string, string>)[k] ?? k})`,
  ],
  [
    /^(\d+) files of (.+): a variable font or fewer weights load faster$/,
    (_, x, f) => `${x} ${ru(Number(x), 'файл', 'файла', 'файлов')} шрифта ${f}: вариативный шрифт или меньше начертаний грузятся быстрее`,
  ],
  [/^(\S+) with a raster image inside: ship the image as WebP instead$/, '$1 с растровой картинкой внутри: отдавайте картинку как WebP'],
  [
    /^<(\S+) value=\{\.\.\.\}> builds a new object every render: every component reading this context re-renders; wrap it in useMemo$/,
    '<$1 value={...}> создаёт новый объект на каждый рендер: все компоненты, читающие этот контекст, перерисовываются; оберните в useMemo',
  ],
  [
    /^<(\S+) (\w+)=\{\.\.\.\}> gets a new function every render, so memo never skips: useCallback \/ useMemo it$/,
    '<$1 $2={...}> получает новую функцию на каждый рендер, и memo не срабатывает: оберните в useCallback / useMemo',
  ],
  [
    /^(\w+) (filtered|sorted) by (\w+)( in (\d+) places)? with no index on it: add (@@index\(\[\w+\]\)) to model (\w+)$/,
    (_, m, how, f, _w, x, idx, m2) =>
      `${m}: ${how === 'filtered' ? 'фильтр' : 'сортировка'} по ${f}${x ? ` в ${x} ${ru(Number(x), 'месте', 'местах', 'местах')}` : ''} без индекса: добавьте ${idx} в модель ${m2}`,
  ],
  [
    / once per item, all at once: one batched request \(where id in \[\.\.\.\]\) is lighter$/,
    ' на каждый элемент, все разом: один общий запрос (where id in [...]) легче',
  ],
  [
    /^(component|hook) in (\S+) belongs in (\S+) or (\S+) → /,
    (_, k, a, b, c) => `${k === 'hook' ? 'хук' : 'компонент'} в ${a}, место в ${b} или ${c} → `,
  ],
  [/^(component|hook) in (\S+) belongs in (\S+) → /, (_, k, a, b) => `${k === 'hook' ? 'хук' : 'компонент'} в ${a}, место в ${b} → `],
  [
    /^(component|hook) in (\S+), belongs in (\S+) or (\S+) → /,
    (_, k, a, b, c) => `${k === 'hook' ? 'хук' : 'компонент'} в ${a}, место в ${b} или ${c} → `,
  ],
  [/^(component|hook) in (\S+), belongs in (\S+) → /, (_, k, a, b) => `${k === 'hook' ? 'хук' : 'компонент'} в ${a}, место в ${b} → `],
  [/^exports (.+) besides the page → /, 'кроме страницы экспортирует $1 → '],
  [
    / is deprecated: Use (\S+) \((\d+) places?\)$/,
    (_, u, x) => ` устарел: используйте ${u} (${x} ${ru(Number(x), 'место', 'места', 'мест')})`,
  ],
  [/^unused export (.+)$/, 'неиспользуемый экспорт $1'],
  [/^unused: (.+)$/, 'не используется: $1'],
  [/^(\S+) is merged into (\S+)$/, '$1 слита в $2'],
  [/^(\S+) is only needed for development$/, '$1 нужен только для разработки'],
  [/^(\S+) is in (\S+) but nothing reads it$/, '$1 есть в $2, но его никто не читает'],
  [/^(\S+): verify_jwt = false and no check of its own$/, '$1: verify_jwt = false и своей проверки нет'],
  [/: anyone with the anon key can read and change it$/, ': любой с anon-ключом может читать и менять её'],
  [/^hardcoded (\S+): breaks once deployed, read it from env$/, 'захардкожен $1: сломается после деплоя, берите из env'],
  [
    /without \.range\(\) or \.limit\(\): returns every row, slower as the table grows$/,
    'без .range() или .limit(): вернёт все строки и будет медленнее по мере роста таблицы',
  ],
  [/without take: returns every row, slower as the table grows$/, 'без take: вернёт все строки и будет медленнее по мере роста таблицы'],
  [/ once per item, one after another: load them in one request$/, ' на каждый элемент, по очереди: загрузите всё одним запросом'],
  [/ once per item: load them in one request$/, ' на каждый элемент: загрузите всё одним запросом'],
  [
    /^whole (page|layout) is "use client": it ships all its code to the browser and can't export metadata; move the interactive part into its own component$/,
    (_, w) =>
      `${w === 'page' ? 'вся страница' : 'весь layout'} в "use client": весь код уходит в браузер, metadata не экспортировать; вынесите интерактивную часть в отдельный компонент`,
  ],
  [
    /^<img> instead of (\S+): no resizing, lazy loading or modern formats$/,
    '<img> вместо $1: нет уменьшения, ленивой загрузки и современных форматов',
  ],
  [/^(\S+): no link, redirect or router\.push points here$/, '$1: сюда не ведёт ни ссылка, ни редирект, ни router.push'],
  [
    /^Google Fonts loaded from their servers: (\S+) self-hosts them with no layout shift$/,
    'Google Fonts грузятся с их серверов: $1 раздаёт их сам и без сдвига вёрстки',
  ],
  [/^(\d+) console\.logs? in code that runs in the browser$/, '$1 console.log в коде, который работает в браузере'],
  [
    /^re-exports (\d+) modules, imported in (\d+) files: each import loads all of them in dev and can defeat tree-shaking$/,
    (_, a, b) =>
      `реэкспортирует ${a} ${ru(Number(a), 'модуль', 'модуля', 'модулей')}, импортируется в ${b} ${ru(Number(b), 'файле', 'файлах', 'файлах')}: каждый импорт грузит их все в dev и может мешать tree-shaking`,
  ],
  [
    /^fetch without cache options: since Next (\d+) it runs on every request$/,
    'fetch без настроек кэша: с Next $1 он выполняется на каждый запрос',
  ],
  [/^(\d+) lines: /, (_, x) => `${x} ${ru(Number(x), 'строка', 'строки', 'строк')}: `],
  [/^(\d+) lines$/, (_, x) => `${x} ${ru(Number(x), 'строка', 'строки', 'строк')}`],
  [/ gzipped$/, ' в gzip'],
  [/^imports (\S+) \((.+)\)$/, 'импортирует $1 ($2)'],
  [/^hardcoded secret \(/, 'захардкоженный секрет ('],
  [/^private key \(/, 'приватный ключ ('],

  // --- machine ---
  exact('parent process is gone', 'родительский процесс завершился'),
  [/^running for /, 'работает уже '],
  [/^duplicate of pid (\d+)$/, 'дубликат pid $1'],
  exact('Build caches', 'Кэши сборки'),
  [/^Old Node versions \((.+)\)$/, 'Старые версии Node ($1)'],
  [/^Git worktrees of (.+)$/, 'Git worktree в $1'],
  [/, a newer (\S+) is installed$/, ', установлена более новая $1'],
  [/, untouched (\d+) days/, (_, x) => `, не трогали ${x} ${ru(Number(x), 'день', 'дня', 'дней')}`],
  [/, has uncommitted changes$/, ', есть незакоммиченные изменения'],
  [/, detached, /, ', без ветки, '],
  [
    /^disk image (\S+ [KMGT]?B), start Docker to see how much of it is unused$/,
    'образ диска $1, запустите Docker, чтобы увидеть, сколько в нём лишнего',
  ],
  [/^disk image /, 'образ диска '],
  [/, (\S+ [KMGT]?B) unused$/, ', не используется $1'],
  [/, all in use$/, ', всё используется'],
  exact(
    'They fill up again on the next build, which then takes a bit longer',
    'При следующей сборке они наполнятся снова, и она пройдёт чуть дольше',
  ),
  exact(
    'Ones with uncommitted changes or without a branch are left out of the command: look inside first',
    'Те, где есть незакоммиченные изменения или нет ветки, в команду не попали: сначала загляните внутрь',
  ),
  [
    /Volumes are left out on purpose, they may hold database data: docker volume ls, then docker volume rm what you know is junk/,
    'Тома не трогаем специально, в них могут быть данные баз: docker volume ls, затем docker volume rm то, что точно мусор',
  ],
  [
    /The disk image doesn't shrink by itself after a prune: quit Docker, run wsl --shutdown, then in an admin PowerShell /,
    'После prune образ диска сам не сжимается: закройте Docker, выполните wsl --shutdown, затем в PowerShell от администратора ',
  ],

  // --- phrases with a count, for summaries built from parts ---
  [
    /(\d+) \.env files? in git, only public client variables/,
    (_, x) => `${x} ${ru(Number(x), '.env-файл', '.env-файла', '.env-файлов')} в git, только публичные переменные клиента`,
  ],
  [
    /(\d+) \.env files? committed to git/,
    (_, x) => `${x} ${ru(Number(x), '.env-файл закоммичен', '.env-файла закоммичено', '.env-файлов закоммичено')} в git`,
  ],
  [
    /(\d+) barrel files? re-exporting (\d+) modules?/,
    (_, a, b) =>
      `${a} ${ru(Number(a), 'barrel-файл', 'barrel-файла', 'barrel-файлов')} реэкспортируют ${b} ${ru(Number(b), 'модуль', 'модуля', 'модулей')}`,
  ],
  [/(\d+) big barrel files?/, n('большой barrel-файл', 'больших barrel-файла', 'больших barrel-файлов')],
  [
    /(\d+) deprecated APIs? used in (\d+) places?/,
    (_, a, b) =>
      `${a} ${ru(Number(a), 'устаревший API', 'устаревших API', 'устаревших API')} в ${b} ${ru(Number(b), 'месте', 'местах', 'местах')}`,
  ],
  [/\(skipped (.+), too big to type-check\)/, '(пропущено: $1, слишком большой для проверки типов)'],
  [/, the root project/, ', корневой проект'],
  [
    /(\d+) packages? no longer maintained/,
    (_, x) =>
      `${x} ${ru(Number(x), 'пакет больше не поддерживается', 'пакета больше не поддерживаются', 'пакетов больше не поддерживаются')}`,
  ],
  [/(\d+) deprecated versions?/, n('устаревшая версия', 'устаревшие версии', 'устаревших версий')],
  [/(\d+) unneeded @types/, '$1 лишних @types'],
  [
    /(\d+) duplicated blocks? \(([\d.]+)% of code\)/,
    (_, x, p) => `${x} ${ru(Number(x), 'повторяющийся блок', 'повторяющихся блока', 'повторяющихся блоков')} (${p}% кода)`,
  ],
  [/(\d+) files? out of place/, (_, x) => `${x} ${ru(Number(x), 'файл лежит', 'файла лежат', 'файлов лежат')} не на своём месте`],
  [/(\d+) files? over (\d+) lines/, (_, a, b) => `${a} ${ru(Number(a), 'файл', 'файла', 'файлов')} длиннее ${b} строк`],
  [/No files over (\d+) lines/, 'Нет файлов длиннее $1 строк'],
  [/, largest /, ', самый большой '],
  [
    /(\d+) forbidden imports? between layers/,
    (_, x) => `${x} ${ru(Number(x), 'запрещённый импорт', 'запрещённых импорта', 'запрещённых импортов')} между слоями`,
  ],
  [
    /(\d+) foreign keys? without an index/,
    (_, x) => `${x} ${ru(Number(x), 'внешний ключ', 'внешних ключа', 'внешних ключей')} без индекса`,
  ],
  [
    /(\d+) public tables? without row level security/,
    (_, x) => `${x} ${ru(Number(x), 'публичная таблица', 'публичные таблицы', 'публичных таблиц')} без RLS`,
  ],
  [
    /(\d+) edge functions? anyone can call/,
    (_, x) => `${x} ${ru(Number(x), 'edge-функцию', 'edge-функции', 'edge-функций')} может вызвать кто угодно`,
  ],
  [
    /(\d+) public functions?, each checks the caller itself/,
    (_, x) => `${x} ${ru(Number(x), 'публичная функция', 'публичные функции', 'публичных функций')}, каждая сама проверяет вызывающего`,
  ],
  [
    /(\d+) heavy librar(?:y|ies) loaded up front/,
    (_, x) => `${x} ${ru(Number(x), 'тяжёлая библиотека грузится', 'тяжёлые библиотеки грузятся', 'тяжёлых библиотек грузятся')} сразу`,
  ],
  [/(\d+) whole icon sets?/, n('набор иконок целиком', 'набора иконок целиком', 'наборов иконок целиком')],
  [/(\d+) heavy dependenc(?:y|ies)/, n('тяжёлая зависимость', 'тяжёлые зависимости', 'тяжёлых зависимостей')],
  [/(\d+) heavy assets? \(([^)]+)\)/, (_, x, s) => `${x} ${ru(Number(x), 'тяжёлый файл', 'тяжёлых файла', 'тяжёлых файлов')} (${s})`],
  [/(\d+) bloated SVGs?/, n('раздутый SVG', 'раздутых SVG', 'раздутых SVG')],
  [/(\d+) font issues?/, n('проблема со шрифтами', 'проблемы со шрифтами', 'проблем со шрифтами')],
  [
    /(\d+) large files? in git \(([^)]+)\)/,
    (_, x, s) => `${x} ${ru(Number(x), 'большой файл', 'больших файла', 'больших файлов')} в git (${s})`,
  ],
  [/(\d+) list quer(?:y|ies) without a limit/, (_, x) => `${x} ${ru(Number(x), 'запрос', 'запроса', 'запросов')} списков без лимита`],
  [
    /(\d+) merged branch(?:es)? not deleted/,
    (_, x) => `${x} ${ru(Number(x), 'слитая ветка не удалена', 'слитые ветки не удалены', 'слитых веток не удалено')}`,
  ],
  [/, (\d+) on origin/, ', $1 на origin'],
  [/(\d+) no longer used/, (_, x) => `${x} ${ru(Number(x), 'больше не используется', 'больше не используются', 'больше не используются')}`],
  [
    /(\d+) node process(?:es)? running, none look abandoned/,
    (_, x) => `${x} ${ru(Number(x), 'node-процесс', 'node-процесса', 'node-процессов')} запущено, брошенных нет`,
  ],
  [
    /(\d+) outdated dependenc(?:y|ies) \((\d+) major\)/,
    (_, x, m) => `${x} ${ru(Number(x), 'устаревшая зависимость', 'устаревшие зависимости', 'устаревших зависимостей')} (мажорных: ${m})`,
  ],
  [/(\d+) outdated dependenc(?:y|ies)/, n('устаревшая зависимость', 'устаревшие зависимости', 'устаревших зависимостей')],
  [
    /(\d+) promise chains? without \.catch/,
    (_, x) => `${x} ${ru(Number(x), 'promise-цепочка', 'promise-цепочки', 'promise-цепочек')} без .catch`,
  ],
  [
    /(\d+) express routes? without error handling/,
    (_, x) => `${x} ${ru(Number(x), 'express-маршрут', 'express-маршрута', 'express-маршрутов')} без обработки ошибок`,
  ],
  [/(\d+) Prisma quer(?:y|ies) without await/, (_, x) => `${x} ${ru(Number(x), 'запрос', 'запроса', 'запросов')} Prisma без await`],
  [
    /(\d+) props? that defeat memo or re-render a whole context/,
    (_, x) => `${x} ${ru(Number(x), 'проп ломает', 'пропа ломают', 'пропов ломают')} memo или перерисовывают весь контекст`,
  ],
  [/(\d+) requests? inside loops/, (_, x) => `${x} ${ru(Number(x), 'запрос', 'запроса', 'запросов')} в циклах`],
  [/(\d+) one after another/, '$1 по очереди'],
  [/(\d+) render loops?/, n('бесконечная перерисовка', 'бесконечные перерисовки', 'бесконечных перерисовок')],
  [/(\d+) unused dependenc(?:y|ies)/, n('неиспользуемая зависимость', 'неиспользуемые зависимости', 'неиспользуемых зависимостей')],
  [/(\d+) unused files?/, n('неиспользуемый файл', 'неиспользуемых файла', 'неиспользуемых файлов')],
  [/(\d+) unused exports?/, n('неиспользуемый экспорт', 'неиспользуемых экспорта', 'неиспользуемых экспортов')],
  [
    /(\d+) variables? missing from env examples?/,
    (_, x) => `в .env.example не хватает ${x} ${ru(Number(x), 'переменной', 'переменных', 'переменных')}`,
  ],
  [/(\d+) vulnerable packages?/, n('уязвимый пакет', 'уязвимых пакета', 'уязвимых пакетов')],
  [/, (\d+) in production/, ', $1 в продакшене'],
  [/(\d+) circular dependenc(?:y|ies)/, n('циклическая зависимость', 'циклические зависимости', 'циклических зависимостей')],
  [
    /(\d+) hardcoded localhost urls?/,
    (_, x) => `${x} ${ru(Number(x), 'захардкоженный адрес', 'захардкоженных адреса', 'захардкоженных адресов')} localhost`,
  ],
  [/(\d+) console\.logs? in browser code/, '$1 console.log в браузерном коде'],
  [/(\d+) debugger statements?/, '$1 debugger'],
  [
    /(\d+) possible secrets? in code/,
    (_, x) => `${x} ${ru(Number(x), 'возможный секрет', 'возможных секрета', 'возможных секретов')} в коде`,
  ],
  [
    /(\d+) fields? queried without an index/,
    (_, x) => `${x} ${ru(Number(x), 'поле запрашивается', 'поля запрашиваются', 'полей запрашиваются')} без индекса`,
  ],
  [
    /(\d+) pages? fully on the client/,
    (_, x) => `${x} ${ru(Number(x), 'страница целиком', 'страницы целиком', 'страниц целиком')} на клиенте`,
  ],
  [/(\d+) pages? without a proper title/, (_, x) => `${x} ${ru(Number(x), 'страница', 'страницы', 'страниц')} без нормального title`],
  [/(\d+) pages? nothing links to/, (_, x) => `${x} ${ru(Number(x), 'страница', 'страницы', 'страниц')}, на которые нет ссылок`],
  [/(\d+) <img>s? instead of (\S+)/, '$1 <img> вместо $2'],
  [
    /(\d+) server fetch(?:es)? with no caching/,
    (_, x) => `${x} ${ru(Number(x), 'серверный fetch', 'серверных fetch', 'серверных fetch')} без кэширования`,
  ],
  [/(\d+) ignored$/, '$1 проигнорировано'],
  [/(\d+) git worktrees?/, '$1 git worktree'],
  [/\(build is older than the code\)/, '(сборка старше кода)'],
  [/\((\d+) critical, /, '($1 critical, '],

  // --- connecting words left over ---
  [/, starting with /g, ', начиная с '],
  [/ starting with /g, ' начиная с '],
];
