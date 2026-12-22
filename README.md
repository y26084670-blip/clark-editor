# Clark E3D Editor

Обновлено: 2026-12-22 19:39 UTC+3.

[Открыть Editor](https://y26084670-blip.github.io/clark-editor/) · [Руководство CLARK](https://y26084670-blip.github.io/clark-editor/user-guide/index.html) · [Установить сервер в учебной сети](server/README.md)

[Открыть мастер установки и обновления сервера](https://y26084670-blip.github.io/clark-editor/ClarkServerInstall.html) · [Скачать мастер для автономной работы](https://github.com/y26084670-blip/clark-editor/releases/download/server-current/ClarkServerInstall.html)

В Editor 5.7.1 можно подготовить исходные данные `input3XX`, проверить геометрию и материалы, запустить задания и получить результаты. Для редактирования и просмотра регистрация не требуется. Расчёт выполняет отдельно установленный Решатель Clark.

## Начать работу

1. Откройте Editor в настольном Chrome или Edge через HTTPS либо `localhost`. Для знакомства без доступа к файлам нажмите «Демо».
2. Для работы со своими данными нажмите [«Выбрать диск с проектами»](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#quickstart-folder) и разрешите браузеру доступ к файлам. При повторном входе выберите сохранённый диск или нажмите «Другой диск…». В одном профиле браузера на одном сайте Editor и Viewer используют общий список. У каждого диска постоянный номер. Чтобы задать подпись (например, `D:`), нажмите карандаш или «Переименовать» после выбора. Пустая подпись возвращает номер. Подпись хранится в браузере.
3. [Откройте задание](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-open) или скопируйте [пример](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#start-examples) на диск. В левой шторке «Выбор задания» доступны [создание, копирование, переименование, перенос и удаление](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#tasks).
4. [Проверьте и сохраните модель](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#validation). На вкладках исходных данных Ctrl+S сохраняет и редактируемую ячейку. Для редактирования привязка Решателя не нужна.

## Где выполнить расчёт

- **На этом ПК** с публичного сайта или сайта класса. Получите установщик у администратора. Установите Решатель на диск с проектами в `clark.app`. После выбора диска нажмите [«Связать с Решателем на этом ПК»](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#quickstart-bind) и подтвердите тот же диск в окне Clark.
- **На сервере** с сайта класса, например `https://CLARK01/clark-editor/`. Решатель на учебном ПК не требуется. После [настройки доверия](server/README.md#trust) откройте «Быстрый старт» в Chrome или Edge, нажмите «Зарегистрировать рабочее место» и сообщите администратору номер заявки. После [подтверждения](server/README.md#registration) пользуйтесь тем же профилем браузера и адресом сайта. [Как отправить задание](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#server-jobs).

В [списке заданий](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#launch) выберите [режим запуска](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#launch-modes). Для очереди установите флажок «расчёт на сервере» и нажмите «Выполнить». На самом сервере расчёты из Editor всегда поступают в общую очередь.

Editor автоматически проверяет готовность. Откройте «Расчёты рабочего места» (в доменном режиме — «Мои серверные расчёты»), выберите каталог и нажмите [«Получить»](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#server-receive) в строке задания. Viewer открывает локальную копию из проекта «Серверные расчёты». После ошибки или остановки можно получить доступные частичные результаты.

Профили, зарегистрированные на одно место, видят общие задания текущего занятия. Получите нужные файлы до смены занятия. Копии на диске сохранятся.

## Справка по операциям

Синяя кнопка «Документация» открывает руководство с иллюстрациями.

| Задача | Разделы руководства |
|---|---|
| Подготовить данные с ИИ | [Контекст Clark](context/README.md) · [Первое задание](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#solver-context) · [Работа с чатом](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-chat-workflow) · [Эскиз](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-sketch) · [Прямой импорт](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-direct-import) · [Плоская модель](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-planar-import) |
| Редактировать таблицы | [Нумерация строк](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#edit-records) · [Прокрутка правой кнопкой мыши](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#edit-horizontal-scroll) · [Вставка из Excel](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#time-table-clipboard) · [Горячие клавиши](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#reference) |
| Построить модель | [Геометрия элемента](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#geometry-box) · [3D и линза](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#geometry) · [Катушка](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#uniform-field-coil) · [Контакты MED](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#med) · [Силовые группы](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#force-groups) |
| Задать материалы | [Библиотеки](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#material-source) · [Таблица M(H)](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#fmm-table-size) · [Генератор μ = const](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#constant-mu-fmm) |
| Подключить клиентскую модель OM | [Порядок работы](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#om-client) · [Параметры и связи](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#om-client-edit) · [Сборка пакета](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#om-client-build) · [Примеры с нейтралью и без неё](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#om-client-test-204) |
| Изучить задание | [Выбор задания в Viewer](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-cross-selection) · [DOCS](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-docs) · [Протоколы сравнения](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-comparison-protocols) · [Скачивание HTML](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-protocol-download) |
| Работать с видео | [Запись действий](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#record-actions) · [GIF](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-gifs) · [Скорость WebM](https://y26084670-blip.github.io/clark-editor/user-guide/user.html#task-webm-speed) |

## Сборка и развёртывание

**Сервер учебной сети.** Для [первой установки](server/README.md#download-server) пройдите этапы 1–3 и пункт 4.2 мастера.
Для [обновления](server/README.md#server-update) нажмите «Обновить сервер» и выполните пункт 4.1 на диске действующей установки.
В обоих случаях запускайте `Install-ClarkServer.ps1` из папки установщика, например `D:\ClarkServerInstall`, в Windows PowerShell 5.1 x64 от имени администратора.
Если установка остановилась из-за отсутствия `tls`, [замените скрипт](server/README.md#resume-setup).
Для режима `-Offline` положите архив и файл суммы рядом с установщиком.

- <https://github.com/y26084670-blip/clark-editor/releases/download/server-current/Install-ClarkServer.ps1>
- <https://github.com/y26084670-blip/clark-editor/releases/download/server-current/Install-ClarkTrust.ps1>
- <https://github.com/y26084670-blip/clark-editor/releases/download/server-current/CLARK-Server.zip>
- <https://github.com/y26084670-blip/clark-editor/releases/download/server-current/CLARK-Server.zip.sha256>

Решатель администратор устанавливает на тот же логический диск. В режиме
рабочих мест Caddy может сам выпустить сертификаты. На сервере установщик
автоматически настраивает доверие. Для класса заполните [таблицу рабочих мест](server/README.md#workstations).
На сервере откройте [отдельную панель](server/README.md#monitor) по адресу `https://localhost/api/monitor`. Выберите файл `workstation-admin.key` один раз для трёх разделов. Здесь подтверждают заявки, наблюдают за общей очередью и ходом расчёта, проверяют состояние служб. В Editor доступны задания своего места.
[Собственные сертификаты](server/README.md#certificates) и
[доменный доступ](server/README.md#domain-caddy) поддерживаются отдельно.

[Сборка комплекта на GitHub](server/README.md#github-build) и публикация на Pages сами по себе не обновляют работающий сервер.

**Разработка и сборка Editor из исходников**

1. Установите Node.js 24. В корне репозитория выполните `npm ci`.
2. Для разработки выполните `npm run dev` и откройте адрес из терминала. Чтобы остановить сервер разработки, нажмите Ctrl+C.
3. Для GitHub Pages или Caddy выполните `npm run build:pages`. Разместите содержимое `dist` по пути `/clark-editor/`. На этом шаге готов только интерфейс.

## Документация проекта

[Состояние](docs/resume.md) · [Архитектура](docs/Architecture.md) · [Разработка с ИИ](https://y26084670-blip.github.io/clark-editor/user-guide/developer.html) · [Теория](https://y26084670-blip.github.io/clark-editor/user-guide/theory.html) · [Численные эталоны](https://github.com/y26084670-blip/clark.tests/blob/main/README.md)

Материалы для ИИ и разработчиков собраны в [карте файлов](docs/AI_FILES.md). Отдельно описаны [сборка](docs/AI_BUILD_AND_RUNTIME.md), [проверки](docs/AI_VERIFICATION.md), [взаимодействие с JobServer](docs/AI_JOB_SERVER.md) и [история решений](docs/AI_HISTORY.md).
