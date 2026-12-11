# Архитектура проекта oge-web

## Обзор

Статическое веб-приложение для подготовки к ОГЭ по информатике. Содержит
интерактивные задания с автоматической проверкой, теорию, PWA-режим и серверную
песочницу Python для задания 16.

## Структура проекта

```
oge-web/
├── oge.html                   # Главная (выбор заданий + сводка прогресса)
├── oge{N}.html                # Интерактивные задания (1–12, 13.1, 13.2, 14–16)
├── oge{N}-t.html              # Теория к каждому заданию
├── oge131.html, oge132.html   # Тренажёры-чек-листы 13.1/13.2
├── oge14.html                 # Тренажёр электронных таблиц
├── oge131-t.html, oge132-t.html, oge14-t.html  # Теория 13.1/13.2/14
├── oge4-path.html             # Альтернативный тренажёр задания 4
├── run_python.php             # Серверная песочница (Python, задание 16)
├── assets/                    # styles.css, favicon.svg, иконки
├── data/oge7.json             # Данные задания 7 (JSON)
├── files/                     # Задание11-12.zip, files/oge15/ (данные задания 15),
│                              # files/oge16-sr/ (20 PDF самостоятельной работы)
├── js/                        # metrika.js, actions.js, checklist.js, progress.js,
│                              # progress-client.js, progress-sync.js, attempts-client.js,
│                              # auth-widget.js, tracking-client.js
├── git/index.php              # Web-UI self-hosted git-репозиториев
├── manifest.json, sw.js       # PWA (манифест + service worker)
├── offline.html, 404.html     # Офлайн-страница и страница 404
├── deploy.ps1                 # Деплой (tar + ssh)
├── oge.nayanovaacademy.ru     # nginx-конфиг (tracked, деплоится отдельно)
├── LICENSE                    # MIT
└── README.md
```

## Клиентская архитектура

Каждое задание — самостоятельный HTML-файл с inline CSS-подключением к общему
`assets/styles.css` и inline JavaScript.

```
oge.html (навигация + прогресс)
├── oge1.html … oge12.html      (интерактив)
├── oge131.html / oge132.html   (чек-листы 13.1/13.2)
├── oge14.html                  (тренажёр таблиц)
├── oge15.html                  (интерпретатор КуМир, задание 15)
└── oge16.html                  (Python-песочница, задание 16)
```

### Типы интерактива

| Технология | Задания |
|------------|---------|
| Ввод текста | oge1, oge2, oge3, oge6, oge8, oge9, oge10, oge11, oge12 |
| Drag-and-drop | oge7 |
| Интерактивная модель | oge4, oge4-path |
| Выбор ответа | oge5 |
| Чек-лист | oge131, oge132 |
| Табличный тренажёр | oge14 |
| Интерпретатор (КуМир) | oge15 |
| Серверный запуск Python | oge16 |

## Система прогресса

Данные заданий захардкожены в JS (или загружаются из `data/`/`files/`).
Прогресс хранится локально и синхронизируется с порталом Академии.

| Ключ localStorage | Назначение | Модуль |
|-------------------|-----------|--------|
| `oge-progress` | Пройденные задания и лучшие баллы | `js/progress.js` |
| `nayanova-progress` | Зеркало прогресса для портала | `js/progress-client.js` |
| `nayanova-progress:outbox` | Очередь неотправленных записей | `js/progress-client.js` |
| `nayanova-attempts:outbox` | Очередь неотправленных попыток | `js/attempts-client.js` |

`TASKS` в `js/progress.js` содержит 17 интерактивных модулей
(`oge1`…`oge12`, `oge131`, `oge132`, `oge14`, `oge15`, `oge16`);
`progress-sync.js` берёт список оттуда, а `FALLBACK_TASKS` — только аварийная
копия. Скрипты `progress-client.js`/`progress-sync.js` подключены на всех
интерактивных страницах, `tracking-client.js` — на всех страницах (включая
теорию, чтобы портал видел активность). `OGEProgress.save()` диспатчит событие
`oge-progress-saved`, и `progress-sync.js` сразу отправляет прогресс на портал,
не дожидаясь возврата на лендинг.

Дополнительно `attempts-client.js` отправляет **каждую** проверку ответа
авторизованного ученика в `auth.nayanovaacademy.ru/api/attempts.php`
(контест-подобная история: задача, статус, баллы, ответ, детали). Это не
заменяет `progress`, а дополняет его: в `progress` остаётся последнее
состояние модуля, в `attempts` — все попытки. Чек-листы 13.1/13.2 пишут
попытку на каждый ответ шага, задание 14 — на каждую проверку (мини-задача
или все поля режима ОГЭ), 15 — на каждую проверку клеток, 16 — на каждый
запуск тестов с баллом ОГЭ 0/1/2.

## Вход через auth-web

`js/auth-widget.js` подключён на всех содержательных страницах и проверяет
общую куку `auth_session` через `https://auth.nayanovaacademy.ru/api/check.php`.
Если вход выполнен, виджет показывает имя ученика и ссылку «Выйти»
(`/api/logout.php?redirect=…`); иначе — ссылку «Войти» на страницу входа
auth-web с `redirect` на текущую страницу. Виджет вставляется в `.nav-links`
(на страницах без него — в начало `.container`), поэтому не требует правок
разметки каждой страницы. CSP разрешает внешний скрипт `'self'`; inline-
обработчиков нет.

Сброс прогресса — на всех устройствах: `POST /api/progress.php?action=reset`
удаляет модули курса и оставляет серверный маркер `__reset__`. Клиент удаляет
локальные записи/зеркало/outbox старше маркера. Все `updated_at` — ISO-8601 UTC;
legacy-формат `YYYY-MM-DD HH:MM:SS` нормализуется на клиенте и миграцией v4.

## PWA

- `manifest.json` подключается на всех страницах (`<link rel="manifest">`).
- `sw.js` (`CACHE_NAME='oge-web-v42'`) кэширует статику и данные задания 15;
  HTML — network-first с фолбэком на кэш и `offline.html`; остальные ассеты —
  cache-first. Большие архивы (`files/*.zip`) не кэшируются.
- При изменении списка ассетов поднять `CACHE_NAME`.

## Редактор кода (oge16.html)

`js/code-editor.js` — overlay-редактор: прозрачная textarea поверх слоя с
подсветкой Python и номерами строк. Ширина/высота слоя, `tab-size` и переносы
строк синхронизированы с textarea, иначе каретка «уезжает» от текста.
Горячие клавиши: Tab/Shift+Tab — отступ, Enter — автоотступ (после `:`),
автозакрытие скобок и кавычек, Ctrl+/ — комментарий, Ctrl+D — дублировать
строку, Ctrl+Enter — запустить проверку, Esc — выйти из редактора.
Правки идут через `execCommand`, поэтому Ctrl+Z их отменяет.
Черновик кода хранится в `localStorage` (`oge16-draft-<id>`).

### Самостоятельная работа (20 вариантов)

В тренажёре 80 задач (`16-01`…`16-80`): 60 исходных и 20 аналогичных.
`tools/oge16-sr-variants.json` распределяет их по 20 вариантам (по 4 задачи:
окончание на цифру, окончание на две цифры, предпоследняя цифра, цифры числа).
`tools/gen-oge16-sr-pdf.mjs` открывает `oge16.html` в headless Chrome, берёт
готовые блоки условий и печатает `files/oge16-sr/variant-NN.pdf` без ответов.
После правок условий задания 16 PDF нужно пересобрать.


## Серверная песочница (run_python.php)

Задание 16 выполняет Python-код на сервере:

```
HTTP POST (code, test_input, expected_output)  — один тест
HTTP POST (code, tests=[{input, expected}...]) — пакет до 12 тестов, ≤200 КБ, бюджет 20 с
    │
    ▼
run_python.php   (отдаёт X-Sandbox-Build — хеш файла для проверки деплоя)
    ├── POST-only, лимит 20 КБ кода, timeout 5 с на тест
    ├── rate-limit: nginx `20r/s burst=60` + файловый 600/мин по IP
    ├── pre-фильтры: белый список модулей + запрет опасных конструкций
    ├── wrapper: exec(compile(base64-код)) в namespace с усечёнными builtins
    │   (нет open/eval/exec/getattr; import — только по белому списку)
    ├── изоляция процесса: root-хелпер /usr/local/sbin/sandbox-python.run
    │   (unshare net+pid, пользователь sandbox, prlimit RLIMIT_AS/CPU);
    │   без хелпера на Linux — fail-closed (503)
    └── JSON-ответ {output, expected, matched, error, timeout}
        (пакет: {results[], passed, total, stopped}; ошибка/таймаут останавливают
         прогон, остальные тесты помечаются skipped)
```

Разрешённые модули: `math`, `random` (через прокси-объект), `datetime`.
`decimal`, `fractions`, `string`, `re`, `collections`, `itertools`, `functools`,
`operator`, `json`, `csv` намеренно убраны: они дают доступ к attrgetter,
Formatter и внутренним подмодулям.

## Деплой

`deploy.ps1` читает `.env` (SSH-параметры), пакует проект `tar`-ом с
исключениями (`.git`, `.env`, `deploy.ps1`, документация, nginx-конфиг, `p`,
`package*.json`, `eslint.config.mjs`, `node_modules`) и разворачивает по SSH
**атомарно**: новый релиз распаковывается в
`releases/<ts>-<pid>`, серверные файлы `git/` переносятся без перезаписи,
выполняется smoke-check, затем `public` — симлинк на новый релиз (замена
через `mv -T`). При ошибке live-версия не меняется; старые релизы хранятся
(KEEP=5) для отката. Грязное дерево блокирует реальный деплой (обход —
`-AllowDirty`; `-DryRun` не блокируется). nginx-конфиг деплоится отдельным шагом через
`sudo /usr/local/sbin/deploy-nginx.sh`. Откат — `.\deploy.ps1 -Rollback`
(предыдущий релиз) или `-Rollback -Release <имя>`; симлинк переключается
атомарно.

**opcache:** `public` — симлинк, поэтому PHP-FPM нужен
`opcache.revalidate_path=1` (файл `php-fpm-opcache.ini` →
`/etc/php/8.1/fpm/conf.d/99-oge-opcache.ini`), иначе после деплоя продолжает
выполняться PHP-код предыдущего релиза. `deploy.ps1` сверяет заголовок
`X-Sandbox-Build` с локальным хешем `run_python.php` и предупреждает о
расхождении.

## Дизайн-система

Стили страниц — `assets/styles.css`; токены `--na-*` заданы inline в
`404.html`/`offline.html` (неиспользуемый `assets/design-tokens.css` удалён):

- Фон: тёмный градиент.
- Карточки: полупрозрачные с градиентными бордерами.
- Нумерация заданий: цветные бейджи с градиентами.
- Анимации: hover-эффекты, плавные переходы.
- Доступность: skip-link, `aria-live` для прогресса, focus-стили.
