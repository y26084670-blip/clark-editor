# Карта файлов и компонентов web-gui

Обновлено: 2026-12-22 19:39 UTC+3.

## Интерактивная сцена «Лошадь», 4.90.0

- `src/assets/horse-scene.html` — автономная сцена R5, модель, рендерер и реакции.
- `src/services/horseSceneController.js` — создание iframe, проверка сообщений,
  таймаут загрузки, восстановление содержимого и фокуса.
- `src/services/horse-pointer-bridge.js` — передача мыши панели в iframe;
  функция detach освобождает обработчики и отложенный animation frame.
- `test/horseSceneController.test.js` — поведенческие Node-тесты контроллера и моста.
- `scripts/check-about-horse-browser.mjs` — сценарии реального браузера после сборки Pages.

[Контракт сцены](AI_UI_CONTRACTS.md#about-horse-r5) ·
[Проверки](AI_VERIFICATION.md#verification-horse-r5).

Открытие протокола (4.84.0): `src/components/tasks/TaskProtocolDownload.jsx`
и `.css` связаны со строками `src/tabs/Tasks.jsx`; метаданные и исходный Blob
читает `src/services/protocol/protocolDownloads.js`. Новый
`src/services/protocol/protocolOpenWindow.js` владеет вкладкой, iframe,
кнопкой загрузки и временем жизни URL. Компонент/открывающий сервис синхронны
с Viewer; файловый адаптер независим. Проверки: `test/protocolDownloads.test.js`,
`test/protocolOpenWindow.test.js`, `test/taskUnsavedChangesContract.test.js`,
`scripts/check-protocol-download-browser.mjs`.
[Контракт](AI_UI_CONTRACTS.md#task-protocol-download).

Скорость WebM (4.79.0): `src/components/tasks/TaskGifGallery.jsx` — значение
и список скоростей; `TaskImageGallery.jsx` — смена URL предпросмотра;
`TaskMediaDialog.jsx` — дополнительные элементы заголовка; `TaskGifGallery.css`
— оформление. Все четыре файла синхронны с Viewer 4.52.0.
`scripts/check-webm-speed-browser.mjs` использует существующий taskMedia fixture
и встроенный короткий WebM для проверки реального воспроизведения.
[Контракт](AI_UI_CONTRACTS.md#task-webm-speed).

Протоколы сравнения по T (4.78.0): `src/tabs/Tasks.jsx` связывает строку
с кнопкой `src/components/tasks/TaskStatusCells.jsx`/`.css`.
`src/services/taskTestProtocolService.js` рекурсивно читает HTML из comparison;
`taskTestProtocolWindow.js` владеет отдельным окном и ресурсами. Оба сервиса
совпадают с Viewer 4.51.0. Их проверки: `test/taskTestProtocolService.test.js`,
`test/taskTestProtocolWindow.test.js`, `scripts/check-task-protocols-browser.mjs`
на существующем `test/browser/taskOperations.fixture.jsx`.
[Контракт](AI_UI_CONTRACTS.md#task-comparison-protocols).

Пакет по эскизу (4.70.0): `SketchRequestDialog.jsx`/`.css` в
`src/components/tasks/` — ввод и выдача файлов; `Tasks.jsx` владеет открытием,
`SidePanel.jsx` — командой. `src/services/sketchRequestService.js` проверяет
входы/собирает запрос, `sketchContextService.js` извлекает текущие схемы,
`zipStore.js` пишет ограниченный ZIP. `data/ai-context/` хранит профиль и lock.
`test/sketchRequest.test.js` и `scripts/check-sketch-request-browser.mjs`
проверяют пакет/диалог; браузер использует существующий taskOperations fixture.
[UI](AI_UI_CONTRACTS.md#sketch-request-ui) ·
[Формат](AI_CLARK_INTEGRATION.md#sketch-request-package).

Общий диск (4.69.0): `src/services/projectDiskAccessService.js` — маска,
перечисление каталогов, IndexedDB, уведомление и проверка разрешения; файл
совпадает с Viewer. `TaskDocsGallery.jsx` — одинаковый просмотр DOCS с Viewer.
`scripts/check-shared-disk-browser.mjs` проверяет два GUI на одном origin;
стенд `test/browser/projectDisk.fixture.jsx` находится в Viewer.

Доступ к диску (4.68.0): `src/services/taskAccessService.js` — запрос/ответ
`bind-catalogs`; `src/components/tasks/TaskAccessDialog.jsx`/`.css` —
общая панель выбора диска и связывания. `Tasks.jsx` владеет выбором дочернего
каталога, `App.jsx`/`TaskInfoBar.jsx` согласуют старт со справкой.
Проверки: `test/taskAccessService.test.js`, `test/taskDirectoryPermissions.test.js`,
`test/browser/taskAccess.fixture.jsx`, `scripts/check-task-access-browser.mjs`.
`scripts/browser-project-access.mjs` открывает новый диалог в существующих проверках.

## Назначение

Документ является канонической картой дерева проекта, точек входа, владельцев
реализации и направлений зависимостей. Поведение компонентов здесь не
пересказывается: точные контракты находятся в
[`AI_DATA_CONTRACTS.md`](AI_DATA_CONTRACTS.md),
[`AI_UI_CONTRACTS.md`](AI_UI_CONTRACTS.md) и
[`AI_CLARK_INTEGRATION.md`](AI_CLARK_INTEGRATION.md).

Карта проверена по `main` на коммите `105d7789c63ef9e012dbb4328b812de7535c72d3`.
Карта дополнена изменениями 4.42.0 и общими модулями истории/проигрывания 4.51.0.

## 1. Точки входа и конфигурация

| Путь | Ответственность |
|---|---|
| `index.html` | HTML-точка входа Vite и контейнер приложения. |
| `src/index.jsx` | Инициализация SolidJS и монтирование корневого `App`. |
| `src/App.jsx` | Корневая координация выбора задания, загрузки, редакторов, сохранения, диагностики, окон и глобальных состояний. Не является владельцем предметных преобразований. |
| `src/App.css` | Общая компоновка приложения и глобальное оформление. |
| `src/services/horizontalDragScroll.js` | DOM-адаптер горизонтальной прокрутки существующих областей вкладок правой кнопкой мыши; подключается в `App`. |
| `test/horizontalDragScroll.test.js` | Проверки событий, выбора области прокрутки и освобождения обработчиков адаптера. |
| `src/services/browserContextMenu.js`, `test/browserContextMenu.test.js` | Подавление штатного меню браузера на уровне документа; подключение и очистка в `App`, сохранение событий приложения. [Контракт](AI_UI_CONTRACTS.md#browser-context-menu). |
| `src/TaskInfoBar.jsx`, `src/TaskInfoBar.css` | Верхняя строка сведений о выбранном задании и состоянии данных. |
| `package.json` | Версия приложения, зависимости и канонические npm-команды. |
| `vite.config.js` | Конфигурация Vite, раздача примеров и включение third-party-notices в сборку. |
| `docs/user-guide/` | `index.html` — вход и старые якоря. `user.html` — работа в Editor, [Практикум использования ИИ](user-guide/user.html#ai-practicum) и учебные комплекты из `examples/`. `developer.html` — развитие с ИИ. `theory.html` — глава 16, приложения А и Б. Общие ресурсы — `guide.css`, `guide.js`, `images/`, `evidence/`. |
| `context/README.md`, `context/archives/` | Старт пользователя и архив публичных выпусков Контекста решателя. Версия Контекста, версия Editor и редакция профиля указаны раздельно. |
| `scripts/build-common-context.py`, `scripts/solver-context/text/AI_GEOMETRY_IMPORT.md`, `public/geometry/01_CLARK_Context.zip` | Сценарий собирает и проверяет обе поставки общего контекста. В основном ZIP версия, происхождение и SHA-256 файлов записаны в `PACKAGE.json`. [Сборка](../context/README.md#как-воспроизвести-публичные-zip). |
| `public/geometry/01_CLARK_Context_alt.zip` | Альтернативная поставка общего контекста для «Быстрого старта». В корне ZIP восемь TXT и PDF. Инструкция и указатель тем находятся в `01_CLARK_START.txt`. [Порядок загрузки в чат](../context/README.md#context-separate-files). |
| `scripts/build-solver-context.py`, `scripts/solver-context/` | Сборка учебных выпусков 1.0 и 1.1 из закреплённых коммитов Editor. Опция `--check` сверяет архивы и учебную копию в справке. |
| `docs/user-guide/context/` | Копия учебного ZIP v1.1 для урока на кубе в локальной справке и на Pages. Справочный тест сверяет её с context/archives/. |
| `scripts/user-guide-assets.mjs` | Подготовка `.generated/user-guide` и побайтовая SHA-256-проверка `dist/user-guide`. |
| `scripts/check-online-guide-browser.py`, `test/browser/guideMaterials.fixture.jsx` | Автономный браузерный стенд справки и реальных библиотечных компонентов с управляемыми файловыми дескрипторами; не включается в production. |
| `test/userGuideAssets.test.js`, `test/materialLibrarySource.test.js` | Проверки доставки, ссылок и контрактов выбора источника. |
| `public/examples-config.json` | Публичная конфигурация примеров и адреса установщика Clark. |

## 2. Основные каталоги

| Каталог | Содержание и направление зависимостей |
|---|---|
| `src/components/` | SolidJS-компоненты интерфейса; используют сервисы и чистые модели, но не должны становиться владельцами предметных правил. |
| `src/tabs/` | Верхнеуровневые вкладки выбора задания и библиотек материалов. |
| `src/services/` | Состояния приложения, предметные операции, файловый ввод-вывод и чистые преобразования. |
| `src/tabulator/` | Адаптация схем и BaseModel к Tabulator: builders, converters, editors, formatters, actions и views. |
| `src/assets/` | Импортируемые Vite статические ресурсы интерфейса. |
| `data/default/` | Исходный комплект встроенных readonly-библиотек ФММ/ВТСП; производные ресурсы создаёт `scripts/default-library-assets.mjs`. |
| `data/demo/` | Исходные файлы встроенного демонстрационного задания; производный пакет создаёт `scripts/prepare-demo-assets.mjs`. |
| `public/` | Ресурсы, копируемые в сборку без преобразования, включая примеры и базовые библиотеки. |
| `resource/` | Служебные изображения знаков, сохраняемые как исходные ресурсы проекта. |
| `scripts/` | Подготовка ресурсов, dev/build/LAN-сценарии и HTTP-раздача примеров. |
| `deploy/caddy/` | Отдельная статическая публикация Editor через Caddy без очереди. |
| `test/` | Node.js-тесты функций и контрактные проверки исходного текста. |
| `server/` | [Служба очереди, тесты и установка](#files-job-server). |
| `.github/workflows/` | Сборка GUI, публикация GitHub Pages и отдельный [выпуск CLARK Server](AI_BUILD_AND_RUNTIME.md#build-server-bundle). |
| `docs/` | Человеческие точки входа и канонические AI-документы. |

<a id="files-job-server"></a>
### Очередь расчётов в локальной сети

[Сервер заданий](../server/JobServer/) запускается отдельно от Julia и OM.
[Контракт](AI_JOB_SERVER.md) · [Установка и эксплуатация](../server/README.md)

| Участок | Файлы в `server/JobServer/` |
|---|---|
| Запуск `--caddy`, `--worker` и IIS, проверки `--check-workstations` и [`--check-idle`](AI_JOB_SERVER.md#jobs-idle), сборка и конфигурация | `Program.cs`, `JobServer.csproj`, `appsettings.json` |
| Проверка соединения с Caddy, режим доступа, личный сертификат для домена | `CaddyGateway.cs`, `DomainCertificate.cs` |
| [Таблица рабочих мест](AI_JOB_SERVER.md#jobs-workstations), определение ПК сервера по активным интерфейсам, текущего занятия по таблице | [WorkstationDirectory.cs](../server/JobServer/WorkstationDirectory.cs) |
| [Заявки и регистрация профилей](AI_JOB_SERVER.md#jobs-registration), локальная проверка ключа | `BrowserRegistration.cs`, `RegistrationStore.cs`, `Registration.html` |
| [Панель сервера](AI_JOB_SERVER.md#jobs-monitor), контроль общей очереди, протокол, листинг и удаление | `Administration.html`, `Monitor.js`, `Monitor.css`, `JobMonitor.cs` |
| Владелец и контекст занятия, доменные группы, проверка установки и HTTP API | `WindowsIdentityService.cs`, `SolverDiscovery.cs`, `JobApi.cs` |
| Проверка пакета и подготовка каталога | `JobUpload.cs`, `JobWorkspace.cs`, `OmCalculation.cs` |
| SQLite и состояния задания | `Database.sql`, `JobRecord.cs`, `JobRepository.cs` |
| Выбор и запуск задания, остановка процессов | `JobWorker.cs`, `SolverRunner.cs` |
| Сводка и восстановление после остановки | `JobCompletion.cs`, `JobRecovery.cs` |
| Список файлов и контрольные суммы результата | `ResultDownload.cs` |

[Мастер установки](../server/ClarkServerInstall.html) содержит этапы установки,
обновления и проверки, работу с таблицей, настройку доверия и справку.
Сборка [Editor](../scripts/build.mjs) копирует его в `dist`. Встроенные
страницы регистрации и администрирования собираются отдельно в `JobServer.dll`.

| Развёртывание | Файлы в [server/deployment/](../server/deployment/) |
|---|---|
| Упаковка CLARK Server для GitHub Releases, проверка Caddy и пакетов GUI | [`package_server.py`](../server/deployment/package_server.py) |
| Обновление одного выпуска `server-current` | [`publish_server.py`](../server/deployment/publish_server.py) |
| Параметры единого установщика | [server-install.example.json](../server/deployment/server-install.example.json) |
| Получение и проверка архива, установка, обновление, расписание | [`Install-ClarkServer.ps1`](../server/deployment/Install-ClarkServer.ps1) |
| Установка и восстановление Caddy, API и обработчика очереди | `Install-CaddyJobServer.ps1`, `Caddyfile.auto` и `Caddyfile.workstation` для рабочих мест, `Caddyfile` для домена |
| Проверка корневого сертификата и установка доверия на сервере и клиентах | [`Install-ClarkTrust.ps1`](../server/deployment/Install-ClarkTrust.ps1) |
| Образец для администратора вне веб-корня | [workstations.example.json](../server/deployment/workstations.example.json) |
| Проверка и отдельное обновление GUI для Caddy | `Update-ClarkGui.ps1` |
| Установка варианта IIS | `Install-JobServer.ps1` |

[Интеграционный тест](../server/JobServer.Tests/Program.cs),
[проверки таблицы и сетевых интерфейсов](../server/JobServer.Tests/WorkstationDirectoryTests.cs),
[регистрации](../server/JobServer.Tests/BrowserRegistrationTests.cs),
[панели в Chrome и Edge](../server/JobServer.Tests/RegistrationBrowserSmoke.cs),
[ОМ-расчётов](../server/JobServer.Tests/OmCalculationTests.cs),
[браузерного обмена с очередью](../scripts/check-server-jobs-browser.mjs),
[проверки личных сертификатов](../server/JobServer.Tests/DomainCertificateTests.cs),
[проверки доверия к корню Caddy](../server/JobServer.Tests/Test-ServerTrust.ps1),
[обновления GUI](../server/JobServer.Tests/Test-GuiUpdate.ps1),
[упаковки](../server/JobServer.Tests/test_server_package.py),
[публикации](../server/JobServer.Tests/test_server_publish.py),
[установщика комплекта](../server/JobServer.Tests/Test-ServerInstaller.ps1),
[смены версий и отката](../server/JobServer.Tests/Test-ServerUpgrade.ps1) и
[процесс CI](../.github/workflows/job-server.yml) описаны в [методике приёмки](AI_VERIFICATION.md#verification-job-server).

## 3. Модель данных и сериализация

| Владелец | Путь | Ответственность |
|---|---|---|
| Фабрика схем | `src/services/schemaFactory.js` | Нормативная форма схемы и дескрипторов свойств. |
| Реестр вкладок | `src/services/tabRegistry.js` | Единственный состав вкладок модели задания и связь вкладки со схемой. |
| Предметные схемы | `src/services/schemas/*.schema.js` | Контракты `general`, `conrab`, `elements`, `regions`, `amps`, `moves`, `mhj`, библиотек ФММ и ВТСП. |
| Состояние модели | `src/services/modelService.js` | Публикация BaseModel и ревизий, атомарные группы `setModelParts`; не владеет табличным представлением. |
| Сериализация | `src/services/model/modelSerializer.js` | Преобразование StorageModel ↔ BaseModel. |
| Форма ARRAY | `src/services/model/arrayShape.js` | Размеры, ориентация и индексация плоских массивов. |
| Вычисления | `src/services/model/modelCompute.js` | Единый граф `compute`/`computeStored`, нормализация и transient-патчи. |
| Смена варианта | `src/services/model/variantChange.js` | Согласованное преобразование вариантных ARRAY при изменении `geo`. |
| История модели | `src/services/modelHistoryService.js` | Undo/Redo-снимки редактируемой модели задания. |
| Загрузка/сохранение | `src/services/dataService.js` | Файловый ввод-вывод задания и преобразование между файлами и BaseModel. |
| Несохранённые данные | `src/services/unsavedChangesService.js` | Базовые версии вкладок, явные dirty-признаки и общий перечень изменений. |

## 4. Табличный слой

| Область | Пути и владельцы |
|---|---|
| Построение | `src/tabulator/builders/TableBuilder.js` создаёт таблицы по схеме и подсказки номеров записей при `rowNumberTooltip`; `src/services/schemaFactory.js` передаёт настройку. `test/recordRowTooltip.test.js` проверяет реальные схемы и построитель. `src/tabulator/tableOptions.js` владеет общими инвариантными опциями. |
| Ширина подписей параметров | `src/services/schemas/general.schema.js` и `src/services/schemas/conrab.schema.js` выбирают `rowLabelWidth: "auto"`. `TableBuilder.js` передаёт измерение колонки штатной раскладке Tabulator. |
| Справка по группам элементов | `src/services/forceGroupHelp.js` хранит подпись и абзацы об отступе для схемы и панели. `ForceGroupHelp.jsx` и `ForceSurfaceDialog.jsx` в `src/components/elements/` показывают разделы и текущую подсказку. Карточка и таблица вызывают общую команду в `App.jsx`. Четыре точки входа проверяет `scripts/check-force-groups-browser.mjs`. |
| Разрешение свойств | `src/tabulator/schema/propertyResolver.js` — единственная точка получения эффективного дескриптора свойства для ячейки. |
| Преобразования | `src/tabulator/converters/` содержит ARRAY/RECORDS/CLUSTER-кодеки, вычисляемые представления, подписи строк и geo-варианты. |
| Смена типа в таблице | `src/components/editors/DataEditor.jsx` передаёт контекст `cellEdited` в вариантную реакцию; `test/dataEditorVariantChange.test.js` проверяет реальные обработчики, геометрию, историю и ограничения названия. [Контракт](AI_DATA_CONTRACTS.md#element-geometry-examples). |
| Форматирование | `src/tabulator/formatters/formatterRegistry.js` и `universalFormatter.js`. |
| Редактирование | `src/tabulator/editors/editorRegistry.js`, `editorFactory.js`, `universalEditor.js`; `test/inputEditorKeyboard.test.js` проверяет клавиши ввода и сохранение фокуса. |
| Представления | `src/tabulator/views/viewRegistry.js`, `TableView.js`, `DetailRegion.js`, `HtsMaterialDetailView.js`, `registerDefaultViews.js`. |
| Операции | `src/tabulator/actions/recordsActions.js` и `elementMaterialActions.js`. |

## 5. Валидация и диагностика

| Владелец | Путь | Ответственность |
|---|---|---|
| Ограничения значения | `src/tabulator/validators/types/constraintValidator.js` и `src/tabulator/validators/constraints/` | Диспетчер и зарегистрированные проверки дескрипторных ограничений отдельной ячейки. |
| Модельные ограничения | `src/tabulator/validators/types/modelValidator.js`, `src/tabulator/validators/models/modelRegistry.js` и профильные каталоги `models/*/` | Условные, межполевые и предметные проверки BaseModel. |
| Unknown без свойств материала | `src/tabulator/validators/models/elements/elementsValidator.js`, `src/services/solver/kvDerived.js`; `test/elementsValidator.test.js` | ERROR для немагнитного Unknown с GAM=0, исходный номер строки; проверка через общий modelValidator. [Контракт](AI_DATA_CONTRACTS.md#unknown-element-sources). |
| Название элемента | `src/services/schemas/common/elementNameConstraints.js`, `src/services/schemas/elements.schema.js`, `src/tabulator/validators/models/elements/elementsValidator.js`; `test/modelElementNames.test.js` | Единый дескриптор для схемы и модельного ERROR; тест общей команды проверки с фактическими обработчиками App. [Контракт](AI_DATA_CONTRACTS.md#element-names). |
| Сводка ограничений | `src/services/modelConstraintDiagnostics.js` | Подсчёт нарушений независимо от наличия экземпляров таблиц. |
| Готовая иерархия JWeak1 | `src/services/jweakLocalService.js`, `src/services/solver/jweakLocalValidation.js` | Readonly-загрузка, проверка неизменности файла, допустимость родителей; публикация в `modelService.setJweakLocal`, координация в `App`. [Контракт](AI_DATA_CONTRACTS.md#jweak-local-input). |
| Общая диагностика | `src/services/diagnosticService.js` | Нормализация и группировка ошибок с координатами вкладки, записи и поля. |
| UI диагностики | `src/components/diagnostics/` | Окно сообщений и индикаторы проверки; не определяют предметные условия. |
| Ссылки материалов | `src/services/materialReferenceValidation.js` | Проверка `elements.xapName` относительно доступных библиотек. |

Фактические имена отдельных validator-файлов и регистраций следует искать через
импорты `modelRegistry` и схем; критерии проверки находятся в
[`AI_VERIFICATION.md`](AI_VERIFICATION.md).

## 6. Выбор задания, файловые операции и Clark

| Владелец | Путь | Ответственность |
|---|---|---|
| Выбор | `src/services/selectionService.js` | Выбранные проект и задание, а также версия загруженных данных. |
| История открытия | `src/services/taskLastOpenedService.js` | Сортировка каталогов, чтение и запись позиций последнего открытия в корне выбранного каталога. [Контракт](AI_UI_CONTRACTS.md#task-last-opened). |
| Знак последнего открытия | `src/components/tasks/LastOpenedTaskMarker.jsx`, `.css` | Общий SVG-треугольник и реактивное значение нативного списка проектов; синхронизированы с Viewer. |
| Проверка среды | `src/services/fileSystemAccessSupport.js` | Наличие безопасного контекста и File System Access API, классификация ошибок диалогов. |
| Подтверждение задания | `src/services/taskApprovalService.js` | Маркер разрешения расчёта и его файловый жизненный цикл. |
| Доступ и обнаружение | `src/components/tasks/TaskAccessDialog.jsx`, `src/services/projectDiskAccessService.js`, `taskAccessService.js`, `solverAvailability.js` | Общий доступ к диску, проверка локальной установки, [связывание](AI_CLARK_INTEGRATION.md#catalog-binding) и выбор доступных вариантов расчёта. |
| Список | `src/services/taskListFile.js`, `taskQueueService.js`, `src/tabs/Tasks.jsx` | Формат `clark.tasks.txt`, исходный каталог списка и строки из соседних каталогов. |
| Локальный запуск | `src/services/taskLaunchService.js` | Запросы к Windows-обработчику `clark://` и чтение ответов. |
| Профиль публикации | `scripts/build.mjs`, `scripts/release-lan.cmd`, `src/services/serverCapabilities.js`, `src/App.jsx` | [Профиль сборки](AI_BUILD_AND_RUNTIME.md#lan-jobs-build), режим доступа, рабочее место, состояние службы, число готовых результатов. |
| Серверная отправка | `src/services/taskPackageService.js`, `serverJobService.js` | Снимок входов, контрольные суммы, [запросы к очереди и повтор отправки](AI_CLARK_INTEGRATION.md#lan-jobs). |
| Получение | `src/components/tasks/ServerJobsWindow.jsx`, `.css`, `src/services/resultTransferService.js` | [Задания места или пользователя](AI_UI_CONTRACTS.md#lan-jobs-ui), проверка копии, возобновление и подтверждение получения. |
| Значки итогов | `src/services/taskStatusService.js`, `taskStatusMonitor.js`, `src/components/tasks/TaskStatusCells.jsx`, `.css` | [Заголовок локальной сводки](AI_CLARK_INTEGRATION.md#task-summaries), обновление индикаторов, причины ошибок и остановок. |
| Окно запуска | `src/components/tasks/TaskLaunchWindow.jsx` | Представление списка и операций; предметный файловый контракт остаётся у сервиса. |
| Редактор OM | `src/components/tasks/OMClientWindow.jsx`, `.css`; подключение — `src/tabs/Tasks.jsx`/`.css` | Немодальное окно загруженного задания; данные модели и обмена, пресеты, защита черновика при загрузке другой задачи. `App.jsx` уступает ему Ctrl+S при фокусе внутри окна. [UI](AI_UI_CONTRACTS.md#om-client-editor). |
| Форма OM | `src/components/tasks/OMModelForm.jsx`, `src/services/omModelForm.js`, `src/services/omClarkBindings.js`; `test/omModelForm.test.js`, `test/omClarkBindings.test.js` | Отображение contract.ui, координатное изменение размеров массивов, readonly-каталог Clark. [Контракт](AI_CLARK_INTEGRATION.md#om-client-input-editor). |
| JSON OM | `src/services/omClientService.js`; `test/omClientService.test.js` | Чтение, валидация по контракту пресета и readonly импульсам, проверка сохранённого `amplitudes.txt` и внешних изменений, запись трёх JSON, переключение `om-client.json`/`_om-client.json` с восстановлением при ошибке. [Контракт](AI_CLARK_INTEGRATION.md#om-client-input-editor). |
| Пресеты OM | `src/data/om-presets/circuit-single.json`, `circuit-star.json` | Единый `/2` и пакет 2.0.0, ссылки на импульсы. Частного пресета 204 нет; существующие задания используют общий контракт цепи. [Формат](AI_CLARK_INTEGRATION.md#om-pulse-inputs). |
| Примеры цепи OM | `data/om-examples.json` → `.generated/examples/clark.projects/Open Modelica/test_circuit_*`; `test/omCircuitExample.test.js` | Самостоятельные постановки с подключённой и свободной нейтралью; второй вариант — Fortran, 220 В, L/R=0. Источники сравнения хранятся только в clark.tests. [Происхождение](AI_CLARK_INTEGRATION.md#om-test-204-example). |
| Пресеты OM | `src/services/omClientPresets.js`, `src/data/om-presets/*.json` | Встроенные JSON-шаблоны и запоминаемые браузером импортированные `editor-preset.json`. Контракт расширяется данными, без диспетчера по имени модели. |
| Предпросмотр | `src/services/taskGeometryPreviewService.js`, `src/components/geometry/TaskGeometryPreview.jsx` | Подготовка и показ геометрии выбранного, но ещё не загруженного задания. |
| Вкладки GIF/DOCS | `src/components/tasks/TaskMediaPanel.jsx`, `TaskMediaPanel.css` | Локальные вкладки и счётчики, отдельные области изображений/текста; подключение к выбранному заданию в `src/tabs/Tasks.jsx`. [Контракт](AI_UI_CONTRACTS.md#task-docs-gallery). |
| Галереи и окно | `src/components/tasks/TaskImageGallery.jsx`, `TaskMediaDialog.jsx`, `TaskGifGallery.css` | Общая сетка, действия, видимость миниатюр, модальное окно изображений и текста. Префикс CSS `task-gif-` сохранён для общей оболочки. |
| Специализация галерей | `src/components/tasks/TaskGifGallery.jsx`, `TaskDocsGallery.jsx` | GIF подключает плеер и удаление; DOCS — изображения, TXT/MD/HTML и действия только для выбранного README.txt. |
| Жизненный цикл изображений | `src/services/taskImageGalleryController.js`, `taskGifGalleryController.js` | Общая ограниченная очередь, счётчик скрытой галереи, отмена и освобождение URL; GIF-обёртка задаёт файловый сервис и удаление. |
| Документация задания | `src/services/taskDocsService.js`, `taskDocsTextController.js`, `taskDocsBrowser.js` | Чтение DOCS, выбор документа, очередь и защита актуальности; открытие исходного HTML отдельной вкладкой браузера и время жизни Blob URL. |
| Файлы GIF | `src/services/taskGifService.js` | File System Access API для списка, чтения, записи, удаления и уведомлений об изменении. Editor использует просмотр и удаление; сохранение фильма вызывает Viewer. |
| Проверки GIF | `test/taskGifGallery.test.js`, `test/taskGifService.test.js` | Проверки контроллера, обработчиков компонента и файлового сервиса. [Методика](AI_VERIFICATION.md#verification-task-gifs-441). |
| Проверки DOCS и общей панели | `test/taskDocs.test.js`, `test/browser/taskMedia.html`, `test/browser/taskMedia.fixture.jsx`, `scripts/check-task-media-browser.mjs` | Файловый сервис и контроллер текста; браузерные сценарии с реальным Solid, OPFS, изображениями и диалогами. [Методика](AI_VERIFICATION.md#verification-task-docs). |
| Сводки | `src/services/taskSummaryService.js` | Формирование и запись `input3XX/_summary.txt` из снимка сохраняемой модели; чтение обеих сводок без разбора результатов. Вызов записи — `App.handleSave`. [Контракт](AI_CLARK_INTEGRATION.md#task-summaries). |
| Демо | `src/services/demoTaskService.js` | Загружаемая копия демонстрационного задания в памяти браузера. |
| Примеры | `src/services/examplesService.js`, `src/components/help/ExamplesInstaller.jsx` | Установка дерева примеров из HTTP-источника. |

Компоненты GIF/DOCS, их CSS, контроллеры, файловые сервисы и профильные тесты,
включая браузерный сценарий, поддерживаются одинаковыми в `clark-editor`
и `clark-viewer`. Это общая реализация
двух репозиториев; её подробный контракт в Editor —
[AI_UI_CONTRACTS](AI_UI_CONTRACTS.md#task-gif-gallery).

## 7. Библиотеки материалов

| Владелец | Путь | Ответственность |
|---|---|---|
| Реестр вкладок | `src/services/materialTabRegistry.js` | Состав вкладок библиотек вне модели задания. |
| Базовые данные | `src/services/defaultLibraryService.js` | Неизменяемые JSON-библиотеки из ресурсов сборки. |
| Локальные данные | `src/services/taskMaterialLibraryService.js` | Чтение и безопасная запись библиотек выбранного задания. |
| Модель/раскладка | `src/services/materials/materialLibraryModel.js`, `materialLibraryLayout.js`, `materialConstants.js` | Нормализация структуры и представления библиотек. |
| Загрузка | `src/services/materials/materialLibraryLoadQueue.js`, `materialLibraryService.js` | Очередь и координация источников библиотек. |
| Ревизии и история | `src/services/materialLibraryRevisionService.js`, `materialLibraryHistoryService.js` | Независимые ревизии и Undo/Redo вне BaseModel задания. |
| Импорт | `src/services/materialImport/` и `materialImportService.js` | Импорт legacy ФММ и конфигураций ВТСП. |
| UI | `src/tabs/MaterialLibraryTab.jsx`, `src/components/materials/` | Таблицы, графики и диалоги библиотек. |

## 8. Генераторы, графики и представления-ссылки

| Область | Владелец |
|---|---|
| Замена таблиц из буфера | `src/services/timeTableClipboard.js`; действия `views.clipboardTables` в `amps.schema.js`/`moves.schema.js`; координация `DataEditor.jsx`, `App.jsx`, `SidePanel.jsx` |
| Проверка вставки TSV | `test/timeTableClipboard.test.js`, `scripts/check-time-table-clipboard-browser.mjs`; реальное приложение через `test/browser/editorFeatures.fixture.jsx` |
| Формулы времени | `src/services/generator/timeFunctionExpression.js` |
| Временная сетка и применение | `src/services/generator/timeFunctionModel.js` |
| Файловая история формул | `src/services/generator/timeFunctionHistoryService.js` |
| Окно генератора | `src/components/generator/TimeFunctionGenerator.jsx` и `.css`, контейнер `src/components/editors/DataEditor.css` |
| Модель графика RECORDS | `src/services/graphs/recordGraphModel.js` |
| Копирование графиков | `src/services/graphs/graphClipboard.js` |
| Контекстное меню/область | `src/components/graphs/GraphContextMenu.jsx`, `RecordGraphRegion.jsx` |
| View-only-ссылки | `src/services/referenceViewService.js`, `src/services/references/modelReferenceViews.js` |

## 9. 3D-визуализация

| Владелец | Путь | Ответственность |
|---|---|---|
| Окно/viewport | `src/components/geometry/GeometryViewerWindow.jsx`, `ThreeGeometryViewport.jsx` | Жизненный цикл окна и Three.js-сцены. |
| Плавающий прямоугольник | `src/components/window/FloatingWindow.jsx`/`.css`; `test/floatingWindowDrag.test.js`, `test/floatingWindowContract.test.js` | Подстройка 3D при drag по текущему размеру до половины ширины с пропорциональной viewport высотой, ручной resize за стороны/угол, ограничение viewport и сохранение UI-состояния; необязательная высота по содержимому для [панели катушки](AI_UI_CONTRACTS.md#uniform-field-coil); фиксированная ширина и разворачивание по высоте для [окна OM](AI_UI_CONTRACTS.md#om-client-editor); проверка реальных обработчиков. |
| Сцена | `src/services/visualization/geometrySceneModel.js` | Чистая проекция `general`, `elements`, `regions`. |
| Время | `src/services/visualization/geometryTimeModel.js` | Положение, углы и амплитуды в выбранный момент. |
| Источники | `src/services/visualization/sourceVectorSceneModel.js` | Векторы `mhj`, AS/PS и симметричные образы. |
| Дискретизация | `src/services/visualization/geometryDiscretization.js` | Линии, центры, узлы и билинейные поверхности для отображения. |
| Камера | `geometryCameraView.js`, `geometryCameraFit.js` | Осевые виды и вписывание по текущей проекции. |
| Фильтры/стиль/picking | `geometryRenderFilters.js`, `geometryMaterialStyle.js`, `geometryPicking.js` | Видимость, палитра и адресные подписи объектов. |
| Solver-совместимая математика | `src/services/solver/rotation3d.js`, `symmetryExpansion.js`, `geometryKv.js`, `geometryTk.js`, `kvDerived.js`, `tkDerived.js`, `mhjLayout.js` | Прослеживаемые преобразования, перенесённые из Julia-решателя. |
| Геометрическая диагностика ШГ | `src/services/solver/geometryValidationSettings.js`, `geometryKv.js`, `elementsValidator.js` | Активная разрядность, положительный объём/ориентация и контроль якобиана; [контракт](AI_DATA_CONTRACTS.md#geometry-measurement-diagnostics). |

## 10. Сборка, ресурсы и поставка

| Путь | Ответственность |
|---|---|
| `scripts/build.mjs` | Сведения о сборке GUI в `clark-gui.json` и [профиль сайта](AI_BUILD_AND_RUNTIME.md#lan-jobs-build) в `clark-deployment.json`. |
| `src/services/taskSelectionChannel.js`, `src/tabs/Tasks.jsx`, `docs/user-guide/guide.js` | Ссылка на парное приложение при совместной публикации. В справке учитывается открытие с диска. |
| `scripts/default-library-assets.mjs` | Подготовка и проверка базовых библиотек. |
| `scripts/prepare-examples-config.mjs` | Проверка и подготовка публичной конфигурации примеров. |
| `scripts/prepare-demo-assets.mjs` | Подготовка демонстрационных данных. |
| `scripts/serve-examples-assets.mjs` | Корректная HTTP-раздача дерева примеров в Vite. |
| `scripts/dev.cmd`, `build-local.cmd`, `release-lan.cmd` | Windows-сценарии разработки, сборки и LAN-выпуска. |
| `scripts/caddy/`, `deploy/caddy/` | Локальный HTTPS и конфигурация Caddy. |
| `.github/workflows/agent-check.yml` | Сборка на Ubuntu и Windows; тесты только при ручном параметре. |
| `.github/workflows/deploy-pages.yml`, `scripts/package-gui.py` | Сборка для GitHub Pages, архив `CLARK-Editor.zip` и `clark-release.json` для локальной публикации. |

Команды, предусловия и артефакты не дублируются здесь и находятся в
[`AI_BUILD_AND_RUNTIME.md`](AI_BUILD_AND_RUNTIME.md).

## 11. Тесты

Каждый файл `test/*.test.js` проверяет одноимённый сервис, модель или контракт
представления. Основные группы: модель и сериализация, схемы и ограничения,
табличные представления, библиотеки материалов, выбор и запуск задания,
генераторы, 3D-геометрия, сборочные ресурсы и файловые операции.

Точное состояние, команды и правила интерпретации результатов находятся только
в [`AI_VERIFICATION.md`](AI_VERIFICATION.md). Добавляя новый существенный
владелец поведения, следует добавить его в настоящий документ и определить
соответствующую проверку либо явно зафиксировать причину её отсутствия.


## 12. Подробные связи владельцев

Таблицы выше служат навигацией. Ниже находятся дополнительные границы и связи,
которые необходимо учитывать при изменении нескольких компонентов.

Schema (createSchema, tabRegistry), StorageModel, BaseModel, modelSerializer,
modelCompute, arrayShape, modelConverter, variantChange, arrayViewCodec,
computedView, referenceViewService, rowLabel, TableBuilder, tableOptions.

`modelCompute` — единственный владелец общего графа
`compute`/`computeStored`, определения участия свойства в StorageModel,
нормализации BaseModel и формирования transient-патчей вычисленных значений.

Инструменты обработки значения: universalFormatter / formatterRegistry,
universalEditor / editorRegistry / editorFactory, constraintValidator /
реестр ограничений.

Представления: ViewRegistry, ViewAdapter, View (TableView), DetailRegion и
основная View-проекция свойства вкладки.
`recordsActions.removeRecord` использует `TableView`-обработчик пакетного
удаления ARRAY; реальные таблицы/история/сохранение проверяются сценарием
`scripts/check-bulk-delete-browser.mjs` на общей `editorFeatures.fixture.jsx`.
[Контракт](AI_UI_CONTRACTS.md#bulk-array-delete).
Представление 3D-геометрии: GeometryViewerWindow,
ThreeGeometryViewport и общий UI-компонент FloatingWindow.

Прикладная проверка: modelValidator, modelRegistry.

Генерация временных зависимостей разделена на безопасный разбор
выражений, формирование временной сетки, применение результата и файловую
историю формул.
Проверку ссылок `xapName` на доступные библиотеки выполняет
`materialReferenceValidation`.

Сервисы состояния: modelService, diagnosticService, selectionService,
selectionContextService, clipboardService, dataService и
`unsavedChangesService`.
Подготовка 3D-сцены исходной геометрии выполняется чистым
`geometrySceneModel`; чистый `geometryDiscretization` рассчитывает
линии разбиения, центры и узлы только для 3D-представления.
Матрицы поворотов и раскрытие симметрий
принадлежат прослеживаемым до решателя модулям
`rotation3d` и `symmetryExpansion`. Чистый `geometryRenderFilters` владеет
режимами видимости исходных записей и образов симметрии, а
`geometryPicking` — адресными подписями объектов, вершин,
центров элементарных объёмов и узлов областей.

Базовые характеристики обслуживают `defaultLibraryService` и отдельный
`materialTabRegistry`. Чтение, копирование, импорт, редактирование и удаление в
локальной библиотеке выбранного задания выполняет
`taskMaterialLibraryService`; отдельную ревизию файлов публикует
`materialLibraryRevisionService`, независимо для ФММ и ВТСП. Несохранённые
снимки представления применяет `materialLibraryHistoryService` через контроллер
соответствующей вкладки. Эти операции не изменяют BaseModel задания и не
участвуют в его истории Undo/Redo.

`selectionService` хранит выбранное задание, его путь, признак демонстрационного
задания `loadedTaskIsDemo` и версию загруженных данных.
`selectionContextService` хранит активный экземпляр таблицы и ревизию
его выделения для операций панели; он не владеет выбранным заданием и не
дублирует состояние `selectionService`.

`fileSystemAccessSupport` является единственным владельцем проверки клиентского
окружения для операций с локальными файлами. Перед открытием системного диалога
UI проверяет `window.isSecureContext` и наличие требуемого метода File System
Access API. Для полной функциональности рекомендуются актуальные настольные
Google Chrome и Microsoft Edge. Название браузера не является условием запрета:
доступность конкретной файловой операции определяется безопасным контекстом и
наличием нужного API. При его отсутствии показывается объяснение и рекомендация
браузера. Отдельный Chromium SDK на клиенте не требуется.

Корневой каталог проектов выбирается с `mode: "readwrite"`: одно разрешение
покрывает чтение исходных данных, обычное сохранение и запись локальных
характеристик. Legacy-библиотека ФММ `XAP.lib` читается через уже выбранный
каталог задания. Пользовательский сценарий legacy-импорта ВТСП отсутствует.

Кнопка «Демо» находится справа в строке выбора каталога, имеет жёлтую надпись
и ширину по тексту. Она загружает «Демонстрационную задачу» без выбора локального
каталога. `scripts/prepare-demo-assets.mjs` упаковывает `data/demo` в статический
ресурс `.generated/demo-task.json`; пути и байты файлов сохраняются в пакете.
`demoTaskService` получает его с учётом `import.meta.env.BASE_URL` и при каждом
запуске демо создаёт отдельное записываемое дерево файлов в памяти браузера.
Содержимое `data/demo` представляется в этом дереве каталогом `input3XX`.

Демо проходит общий сценарий загрузки: предупреждение о несохранённых данных,
сброс прежней модели и диагностики, обновление предпросмотра, сводок и редакторов.
Таблицы, история и операции записи локальных характеристик работают с рабочей
копией. `DataEditor` и библиотечные сервисы используют обычный интерфейс
directory/file handle; отдельная копия BaseModel или отдельный парсер не создаётся.
В режиме демо `App` не выполняет сохранение модели, а `TaskInfoBar` отключает
кнопку «Сохранить модель». Просмотр каталога сообщает, что демо находится в памяти
браузера, без передачи виртуального handle системному диалогу. При загрузке
обычного задания признак демо сбрасывается. Повторное открытие демо и перезагрузка
страницы возвращают исходный набор данных; изменения рабочей копии не публикуются.

Выбором базового каталога владеет `Tasks`: кнопка «Выбрать каталог с проектами»
допускает произвольное имя и расположение.
`clark.projects` остаётся обычным именем каталога примеров. Требования
File System Access API и разрешение `readwrite` сохраняются.

Отказ пользователя в системном диалоге представлен только `AbortError` и
обрабатывается без сообщения. Небезопасный контекст, отсутствие API, отказ в
разрешении и прочие ошибки открытия системного файлового диалога показываются
пользователю в модальном окне; их запрещено оставлять только в консоли или
подавлять.

Допустимое направление зависимостей: UI и View → адаптеры и реестры → чистые
форматтеры, валидаторы и модельные модули. Форматтеры, валидаторы и schema не
зависят от TableView или UI-компонентов.

`src/services/modelReferenceValidation.js` — чистая проверка ссылок на `amps`/`moves`
и допустимого кода виртуального направления; вызывается валидаторами элементов
и областей. [Контракт](AI_DATA_CONTRACTS.md#time-references),
тесты — `test/modelReferenceValidation.test.js`.

## Маршрут по намерению, 22.09.2026

| Намерение | Прочитать и использовать |
|---|---|
| Сгенерировать/укрупнить ШГ | [AI_GEOMETRY_GENERATION.md](AI_GEOMETRY_GENERATION.md), схемы elements/regions, solver-совместимая геометрия, MED-анализ |
| Изменить сохранение input3XX | [AI_DATA_CONTRACTS.md](AI_DATA_CONTRACTS.md), [AI_CLARK_INTEGRATION.md](AI_CLARK_INTEGRATION.md), modelSerializer/dataService |
| Разобраться в текущем J/λ | [solver/AI_NUMERICAL_CONTRACTS.md](https://github.com/y26084670-blip/solver/blob/main/docs/AI_NUMERICAL_CONTRACTS.md#nc-jweak-nonlinear) и src/vsolver/02_current_newton.jl |
| Сравнить расчёт с эталоном | [clark.tests/AI_FILES.md](https://github.com/y26084670-blip/clark.tests/blob/main/docs/AI_FILES.md), затем контракт задачи и датированные данные |

Проверенная база кода для этого маршрута: web-gui f8c85c8a3197eb50e3baf5030d06831244b86528,
solver ab322751dc1756471b657902f675f12cac514693. Другие даты в карте относятся
к своим разделам и не подтверждают повторную проверку всего проекта.

## Файловые команды проектов и заданий (4.75.0)

- `src/services/taskDirectoryService.js` — имена, состав копии, последовательное
  копирование, SHA-256, проверка источника, перенос, удаление и обновление списка запуска.
  runProjectDirectoryOperation также владеет созданием/переименованием проекта
  и удалением только пустого каталога без recursive.
- `src/services/taskTemplateService.js` — начальная модель через текущие схемы,
  `dataService` и штатную сводку; не содержит отдельного формата solver.
- `src/components/tasks/TaskOperationDialog.jsx` / `.css` — имя, подтверждение,
  состояние операции и ошибки; `Tasks.jsx` владеет выбором и обновлением путей.
- `App.jsx` передаёт доступные действия в `SidePanel.jsx`; доступность сохраняет
  единственный источник состояния в `Tasks`.
- `TaskInfoBar.jsx` / `.css` — кнопка «Документация» и адрес с `BASE_URL`.
- `test/taskDirectoryService.test.js`, `test/browser/taskOperations.fixture.jsx`,
  `scripts/check-task-operations-browser.mjs`,
  `scripts/check-project-operations-browser.mjs` — файловые отказы и браузерная приёмка.
- `taskLastOpenedService.js` — отметка последнего задания; Tasks пересчитывает
  её индексы после операций с проектами, clear очищает недействующую отметку.

Механизм: [файловый контракт](AI_CLARK_INTEGRATION.md#task-directory-operations).

## Сеансовые опции 3D

`src/services/visualization/geometryViewSettings.js` — скалярные настройки показа,
независимые от загруженного задания и времени жизни окна.
[Контракт](AI_UI_CONTRACTS.md#geometry-session-settings).
`test/geometryViewSettings.test.js` проверяет сохранение при смене владельца.

## Автоперенос ФММ при импорте списка

`src/services/taskImportMaterialsService.js` — сбор уникальных имён по свежему
kvs.txt, выбор записей локальной XAP.lib и пакетная запись штатным сервисом.
`Tasks.handleLaunchComplete` вызывает его до обновления представления;
`TaskLaunchWindow.finishRun` передаёт контекст запуска и отображает отчёт.
[Контракт](AI_CLARK_INTEGRATION.md#task-import-used-fmm).
`test/taskImportMaterialsService.test.js` — файловые и предметные проверки.

Выборочный импорт ФММ: `taskImportMaterialsService.js::importUsedFmmMaterials`
— общая операция над переданными элементами; `MaterialLibraryTab.jsx` передаёт
текущую BaseModel, `importUsedTaskMaterials` — свежие записи kvs.txt после
импорта списка. Контракт: [AI_CLARK_INTEGRATION](AI_CLARK_INTEGRATION.md#task-import-used-fmm).

## Добавления 4.42.0

| Владелец | Файлы | Ответственность |
|---|---|---|
| Катушка | `src/services/generator/uniformFieldCoil.js` | Аналитика, проверка параметров, генерация Elements+MHJ. |
| Окно катушки | `src/components/elements/UniformFieldCoilDialog.jsx`, `.css` | Ввод параметров и реактивная оценка; SidePanel/App координируют применение. |
| Групповая история | `src/services/modelHistoryService.js` | Связанные снимки нескольких вкладок без изменения независимых историй. |
| Проигрывание GIF | `src/components/tasks/TaskGifPlayer.jsx`, `src/services/taskGifPlayback.js` | Canvas, таймеры, предварительная подготовка кадра, crossfade при максимизации, пауза/продолжение, одиночный проход и цикл. |
| Декодирование GIF | `src/services/taskGifDecoder.js`, `src/workers/taskGifDecode.worker.js` | Последовательная декомпрессия и композиция кадров вне UI-потока. |
| Проверки | `test/uniformFieldCoil.test.js`, `test/modelHistoryService.test.js`, `test/taskGifDecoder.test.js`, `test/taskGifPlayback.test.js` | Численная сверка аналитики, схема, история, направления токов, GIF disposal и таймеры. |

## Расширения Editor 4.45.0

| Владелец | Ответственность |
|---|---|
| `src/services/generator/uniformFieldCoil.js` | Начальные значения, углы `symVi`, dvi=20°, floor(360/dvi) и диапазон геометрии/MHJ через mhjLayout. |
| `src/components/elements/UniformFieldCoilDialog.jsx`, `.css` | Поле dvi, индикаторы углов, число образов и предупреждение об угловом остатке. |
| `src/services/modelSaveShortcut.js` | Capture-обработчик Ctrl+S, подавление повторов и освобождение обработчика. |
| `src/App.jsx`, `src/components/editors/DataEditor.jsx` | Flush активного редактора, защита контекста задания и обычное сохранение. |
| `src/services/visualization/geometryCameraView.js`, `src/components/geometry/ThreeGeometryViewport.jsx` | Общий начальный ракурс и команда Ctrl+A. |
| `src/services/materials/constantMuFmm.js` | Чистая генерация 12 точек и запись через существующий сервис библиотеки. |
| `src/components/materials/ConstantMuFmmDialog.jsx`, `.css` | Нативное модальное окно и предпросмотр в памяти. |
| `src/components/SidePanel.jsx`, `src/tabs/MaterialLibraryTab.jsx` | Вызов из шторки, применение локальной характеристики без потери других dirty-строк. |
| `test/constantMuFmm.test.js`, `test/modelSaveShortcut.test.js` | Предметные и событийные проверки новых сервисов. |
| `scripts/check-editor-features-browser.mjs`, `test/browser/editorFeatures.fixture.jsx` | Приёмка actual App/Tabulator/WebGL и файловой записи в Chromium OPFS. |

[UI-контракты](AI_UI_CONTRACTS.md#model-save-shortcut) ·
[Методика](AI_VERIFICATION.md#verification-editor-445).

## Примеры ОМ и открытое редактирование — 4.59.0

`data/om-examples.json` — сформированная поставка канонических входов clark.tests;
`scripts/om-examples-bundle.mjs` проверяет пути/хеши перед объединением примеров.
`TaskLaunchWindow` [блокирует запуск ОМ](AI_UI_CONTRACTS.md#lan-jobs-ui), если количество включённых заданий отличается от одного.
App/jweakLocalService перечитывают readonly-иерархию для проверки/MED без запрета
внешнего редактирования; taskMaterialLibraryService допускает явное сохранение
после внешних изменений. [Контракт данных](AI_DATA_CONTRACTS.md#jweak-local-input).


## Переход к выбранному заданию в Viewer

`src/services/taskSelectionChannel.js` и `test/taskSelectionChannel.test.js` общие
с Viewer. `scripts/check-task-selection-browser.mjs` проверяет два настоящих
BroadcastChannel/OPFS контекста; headless-фокус не подтверждает переключение
вкладок пользовательского окна. [Контракт](AI_UI_CONTRACTS.md#выбор-задания-в-другом-приложении).

`src/services/installerDownloadService.js` — команда прямой загрузки и проверка HTTPS-настройки;
`ExamplesInstaller.jsx/.css` — переключатель режима. Проверка: `test/installerDownloadService.test.js`.

### MED: заданный нормальный ток

`medAnalysisService.js` различает контакт Unknown/Unknown и Unknown/J-const;
`medContactGeometry.js::singlePrescribedContactPatch` проверяет 1×1 у донора.
Профильный тест — `test/medPrescribedCurrent.test.js`. Контракт и ограничения:
[AI_DATA_CONTRACTS](AI_DATA_CONTRACTS.md#med-prescribed-current).

`medAnalysisService.js` также вычисляет `ordinaryContactGrid`: проверяет фактические
сетки активных стыков для оценки перехода к обычному Q1. Допустимая иерархия
с контактным возбуждением не блокируется из-за различия дочерних сеток.
[Семантика диагностики](AI_DATA_CONTRACTS.md#med-hierarchy-diagnostics); проверки —
`test/medPrescribedCurrent.test.js` и исходный иерархический TEAM7.

## Контактный инструмент и переход между каталогами — 4.74.0

| Владелец | Ответственность |
|---|---|
| `src/services/generator/contactElement.js` | Нормальная экструзия, полная проверка контакта, согласованные Elements/MHJ и атомарная история. |
| `src/components/elements/ContactElementDialog.jsx`, `ContactElementDialog.css`, `src/App.jsx`, `src/components/SidePanel.jsx` | Четыре поля, команда шторки, состояние окна, flush и защита от смены задания. |
| `geometrySceneModel.js`, `geometryPicking.js`, `GeometryViewerWindow.jsx`, `ThreeGeometryViewport.jsx` | Номера MED в треугольниках и необязательной подсказке поверхности. |
| `src/services/taskSelectionChannel.js`, `src/tabs/Tasks.jsx` в обоих GUI | Явный перенос выбора с доступным diskHandle, обновление устаревшего списка каталогов. |
| `test/contactElement.test.js`, `test/geometryPicking.test.js`, `test/taskSelectionChannel.test.js` | Геометрия, знак тока, сериализация/история, топология подсказки и точная идентичность каталогов. |
| `scripts/check-contact-element-browser.mjs`, `scripts/check-shared-disk-browser.mjs` | Настоящий App/WebGL/raycast и две страницы с OPFS/BroadcastChannel. |

Контракты: [генератор](AI_GEOMETRY_GENERATION.md#contact-element-generator),
[интерфейс](AI_UI_CONTRACTS.md#contact-element-ui),
[обмен заданиями](AI_CLARK_INTEGRATION.md#explicit-task-selection).
