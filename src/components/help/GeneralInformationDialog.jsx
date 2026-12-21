import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import { commonContextUrl, geometryAsset } from "../../services/geometryPreparation.js";
import { CONTEXT_CHAT_PROMPT } from "../../services/sketchRequestService.js";
import { workstationShortcut } from "../../services/serverCapabilities.js";
import projectSelectionUrl from "../../assets/help/project-selection.png";
import taskSelectionUrl from "../../assets/help/task-selection.png";
import serverWizardUrl from "../../../server/ClarkServerInstall.html?url";
import "./GeneralInformationDialog.css";

const contextVariants = [
  {
    id: "general-information-context-main",
    label: "Основной вариант",
    url: commonContextUrl,
    hint: "Прикрепите ZIP к новому чату вместе с первым сообщением.",
    message: CONTEXT_CHAT_PROMPT + ".",
  },
  {
    id: "general-information-context-alternative",
    label: "Альтернативный вариант",
    url: geometryAsset("01_CLARK_Context_alt.zip"),
    hint: "Распакуйте ZIP и прикрепите девять файлов к чату. Если чат видит только часть комплекта, сначала отправьте 01_CLARK_START.txt отдельно.",
    note: "использовать для чатов, принимающих только набор файлов",
    message: "Прочитай 01_CLARK_START.txt и выполни раздел „Начало работы“.",
  },
];

const units = [
  ["Линейные размеры", "мм"],
  ["Площади", "мм²"],
  ["Объёмы", "мм³"],
  ["Время", "сек"],
  ["Плотность тока", "А/мм²"],
  ["Намагниченность, напряжённость магнитного поля", "кА/м"],
  ["Индукция", "Т"],
  ["Удельная электропроводность", "МСм/м"],
  ["Потокосцепление", "мВб"],
  ["Силы", "Н"],
  ["Момент", "Н·м"],
];

export function GeneralInformationDialog(props) {
  const [copyFeedback, setCopyFeedback] = createSignal(null);
  let copyAttempt = 0;
  let dialog;
  let closeButton;
  let content;

  async function copyFirstMessage(message) {
    const attempt = ++copyAttempt;
    setCopyFeedback(null);
    let feedback;
    try {
      await navigator.clipboard.writeText(message);
      feedback = { notice: "Первое сообщение скопировано." };
    } catch {
      feedback = { notice: "Скопируйте выделенный текст вручную.", message };
    }
    if (attempt === copyAttempt && dialog.open) setCopyFeedback(feedback);
  }

  createEffect(() => {
    if (!dialog) return;
    if (props.open) {
      if (!dialog.open) {
        dialog.showModal();
        content.scrollTop = 0;
        closeButton?.focus({ preventScroll: true });
      }
    } else if (dialog.open) {
      dialog.close();
    }
  });

  onCleanup(() => {
    if (dialog?.open) dialog.close();
  });

  return (
    <dialog
      ref={(el) => (dialog = el)}
      class="general-information-dialog"
      aria-labelledby="general-information-title"
      onClose={() => {
        copyAttempt++;
        setCopyFeedback(null);
        props.onClose?.();
      }}
    >
      <header class="general-information-header">
        <h2 id="general-information-title">Общая информация</h2>
      </header>

      <div
        ref={(el) => (content = el)}
        class="general-information-content"
        role="region"
        aria-label="Содержание справки"
        tabindex="0"
      >
        <div class="general-information-context">
          <p>Для упрощения работы с редактором и решателем при формировании исходных данных и анализе результатов скачайте ИИ-контекст в одном из двух вариантов:</p>
          <ol>
            <For each={contextVariants}>{variant => (
              <li>
                <span class="general-information-variant-actions">
                  <a id={variant.id} href={variant.url} download title={variant.hint}>{variant.label}</a>
                  <button
                    type="button"
                    class="general-information-copy-button"
                    aria-describedby={variant.id}
                    title={variant.message}
                    onClick={() => copyFirstMessage(variant.message)}
                  >Скопировать первое сообщение для чата</button>
                </span>
                {variant.note && <span class="general-information-variant-note"> — {variant.note}</span>}
              </li>
            )}</For>
          </ol>
          <p>Загрузите архив в доступную ИИ модель уровня GPT 5.5 и выше и отправьте вместе с первым сообщением.</p>
          <div class="general-information-copy-status" role="status">{copyFeedback()?.notice}</div>
          <Show when={copyFeedback()?.message} keyed>{message => (
            <textarea
              class="general-information-manual-message"
              aria-label="Первое сообщение для ручного копирования"
              readOnly
              rows="2"
              ref={field => queueMicrotask(() => { if (field.isConnected && dialog.open) field.focus(); })}
              onFocus={event => event.currentTarget.select()}
              onClick={event => event.currentTarget.select()}
            >{message}</textarea>
          )}</Show>
        </div>
        <section aria-labelledby="general-information-server">
          <h3 id="general-information-server">1. Серверные расчеты</h3>
          <div class="general-information-context general-information-server-links">
            <Show when={workstationShortcut(props.serverCapabilities)}>
              {action => (
                <p>
                  <a href={action().href} target="_blank" rel="noopener noreferrer">{action().label}</a>
                  <span>{action().notice}</span>
                </p>
              )}
            </Show>
            <Show when={props.serverCapabilities?.deployment === "internet"}>
              <p>
                Откройте Editor с сервера класса в Chrome или Edge. На учебном ПК здесь появится
                ссылка на регистрацию, на сервере — на управление рабочими местами.
              </p>
            </Show>
            <p>
              <a href={serverWizardUrl} target="_blank" rel="noopener noreferrer"
                title="Открыть мастер с сайта Editor. Для онлайн-версии нужен интернет, для локальной — доступ к серверу учебной сети. После обновления Решателя мастер можно открыть без сети через ярлык «Clark → Мастер установки сервера» на рабочем столе.">
                Открыть мастер установки сервера
              </a>{" · "}
              <a href="https://github.com/y26084670-blip/clark-editor/releases/download/server-current/ClarkServerInstall.html"
                target="_blank" rel="noopener noreferrer"
                title="Для скачивания с GitHub нужен интернет. Сохранённый HTML-файл откроется без сети.">
                Скачать мастер для автономной работы
              </a>
            </p>
          </div>
          <p>
            В учебной сети один сервер выполняет задания всего класса по очереди.<br />
            Проверьте флажок «расчёт на сервере». На ПК без Решателя он установлен автоматически, его можно снять.<br />
            Выберите «запуск решателя» или «запуск OM клиента».<br />
            Нажмите «Выполнить». Результаты заберите в окне «Расчёты рабочего места».<br />
            Обновлённый установщик Решателя добавляет ярлык «Clark → Мастер установки сервера».<br />
            Для установки офлайн выберите «Без интернета» и заранее подготовьте файлы поставки.
          </p>
        </section>

        <section aria-labelledby="general-information-installation">
          <h3 id="general-information-installation">2. Установка примеров</h3>
          <p>
            Для загрузки рассчитанных примеров на вкладке «Выбор задания» выберите каталог
            со значком облака ☁, затем проект и задание. До выбора локального диска уже
            доступны 3D-геометрия, иллюстрации PICT и документы DOCS.
          </p>
          <p>
            В Editor кнопка <strong>«Открыть для чтения»</strong> открывает исходные данные облачного задания.
            В Viewer кнопка <strong>«Загрузить для просмотра»</strong> открывает результаты локального или облачного задания.
          </p>
          <p>
            Чтобы скопировать облачное задание целиком, в Editor нажмите <strong>«Загрузить на локальный диск»</strong>.
            В окне «Локальная загрузка выделенного облачного проекта»
            выберите диск, укажите «Локальный каталог с проектами», проект и имя задания.
            При совпадении имён примите предложенное имя или введите своё. Нажмите
            <strong> «Применить»</strong>, чтобы скопировать выбранное задание со всеми результатами.
            После загрузки в списке будет выделена локальная копия. Её можно открыть для редактирования
            или добавить в список расчёта по пункту 5.
          </p>
          <p>
            Для быстрого знакомства без обязательств и загрузки дополнительных
            файлов нажмите кнопку{" "}
            <span
              class="general-information-sample general-information-demo-sample"
              role="img"
              aria-label="Кнопка «Демо»"
            >
              Демо
            </span>{" "}
            для эмуляции загрузки с возможностью редактирования конкретной задачи,
            3D просмотра конструкции и общего ознакомления с интерфейсом.
          </p>
          <p>
            Editor и Viewer доступны без регистрации. Для расчётов на своём ПК
            получите у администратора <code>ClarkInstaller.exe</code>. В Windows x86-64
            запустите установщик и выберите корень внутреннего стационарного диска
            с проектами (по умолчанию <code>D:\</code>). Установщик создаст
            каталог <code>clark.app</code> и папку «Clark» на рабочем столе.
            Если в комплект входит мастер установки сервера, его можно открыть и без ярлыка
            из файла <code>&lt;диск&gt;:\clark.app\ClarkServerInstall.html</code>.
            Двойной щелчок по ярлыку «Запуск расчета» откроет окно выбора списка заданий.
            <br />
            Полная функциональность редактора гарантируется для браузеров
            Google Chrome или Microsoft Edge.
          </p>
          <p>
            В файле <code>clark.app\config\runtime.json</code> задайте
            параметр <code>mpiRanks</code> равным числу физических ядер компьютера.
            {" При установке по умолчанию задано 4 параллельных процесса."}
          </p>
        </section>

        <section aria-labelledby="general-information-selection">
          <h3 id="general-information-selection">3. Выбор и предпросмотр</h3>
          <p>
            Для работы с локальными заданиями откройте панель <strong>«Доступ к проектам»</strong>
            и выберите диск с правами чтения и записи. Там же можно нажать
            <strong> «Связать с Решателем на этом ПК»</strong> и один раз подтвердить тот же диск
            в Clark. Затем нажмите <strong>«Продолжить»</strong> и выберите в верхнем
            списке каталог <strong>clark.*</strong>, обычно <strong>clark.projects</strong>.
            Каталог clark.app исключён. Кнопка «Доступ к проектам» позволяет снова выбрать диск.
          </p>
          <p>
            Редактор использует двухуровневую систему каталогов:
            <strong> проекты → задания</strong>. Так организованы и примеры.
          </p>
          <table class="general-information-selection-table">
            <thead>
              <tr>
                <th scope="col">сначала выберите проект</th>
                <th scope="col">затем выберите задание</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <img
                    class="general-information-project-image"
                    src={projectSelectionUrl}
                    alt="Выбор проекта в списке проектов"
                    width="289"
                    height="147"
                    draggable={false}
                  />
                </td>
                <td>
                  <img
                    class="general-information-task-image"
                    src={taskSelectionUrl}
                    alt="Выбор задания в списке заданий выбранного проекта"
                    width="292"
                    height="147"
                    draggable={false}
                  />
                </td>
              </tr>
            </tbody>
          </table>
          <ul>
            <li>
              Выбор задания щелчком в списке показывает его
              {" "}
              исходную 3D-геометрию, без симметричных образов.
            </li>
            <li>
              <span
                class="task-load-button general-information-sample general-information-load-sample"
                role="img"
                aria-label="Кнопка «Загрузить для редактирования»"
              >
                Загрузить для редактирования
              </span>
              {" открывает задание "}
              для изменения данных. Если в уже загруженном задании есть
              несохранённые изменения, появится предупреждение с вариантами
              дальнейших действий.
            </li>
          </ul>
        </section>

        <section aria-labelledby="general-information-interface">
          <h3 id="general-information-interface">4. Помощь при работе с интерфейсом</h3>
          <p>
            Справка по параметрам колонки находится во всплывающей подсказке
            её заголовка. Подсказки также предусмотрены у других элементов
            интерфейса, когда требуется пояснение.
          </p>
          <p>
            Геометрию загруженного задания с показом симметрий, дискретизации
            и других деталей можно посмотреть в плавающем окне при нажатии
            кнопки 3D{" "}
            <span
              class="geometry-button general-information-sample general-information-geometry-sample"
              role="img"
              aria-label="Кнопка «3D»"
            >
              3D
            </span>
            .
          </p>
          <p>
            Кнопка <strong>«Дополнительные функции»</strong>{" "}
            <span
              class="menu-button general-information-sample general-information-menu-sample"
              role="img"
              aria-label="Значок кнопки «Дополнительные функции»"
            >
              ☰
            </span>
            {" открывает "}
            выдвижное меню слева. В нём доступны:
          </p>
          <ul>
            <li>
              На вкладке «Выбор задания» сворачиваемый раздел <strong>«Работа с проектами»</strong>:
              <strong> «Создать проект»</strong>, <strong>«Переименовать проект»</strong>, <strong>«Удалить пустой проект»</strong>.
              В разделе <strong>«Подготовка геометрии»</strong> можно подготовить запрос к ИИ по эскизу или сетке и напрямую импортировать геометрию FEMM или STEP. В каждой из трёх панелей можно выбрать свой файл или открыть образец кнопкой «примеры».
              В разделе <strong>«Работа с заданиями»</strong>:
              <strong> «Создать задание»</strong>, <strong>«Создать копию»</strong>, <strong>«Переименовать задание»</strong>,
              <strong> «Перенести в другой каталог»</strong>, <strong>«Удалить задание»</strong>.
            </li>
            <li>
              <strong>«История текущей вкладки»</strong> — отмена и повтор
              изменений (undo/redo), отдельно для каждой вкладки.
            </li>
            <li>
              <strong>Действия текущей вкладки.</strong> На вкладке
              «Элементы» можно назначать характеристики элементам,
              выделенным в списке.
            </li>
          </ul>
          <p>
            На вкладках <strong>«Импульсы»</strong> и
            <strong> «Траектории»</strong> встроены генераторы временных
            зависимостей по аналитическим формулам с просмотром графиков.
            Набор формул можно редактировать и сохранять в задании в простом
            текстовом файле для последующего использования.
          </p>
        </section>

        <section aria-labelledby="general-information-quick-start">
          <h3 id="general-information-quick-start">
            5. Быстрая справка по установке и использованию решателя.
          </h3>
          <ul>
            <li>Выберите диск в панели «Доступ к проектам». Для локального расчёта
              свяжите его с установленным Решателем. Для серверного расчёта достаточно
              доступа к очереди в локальной сети. В учебном классе сервер определяет рабочее место автоматически.
              Проверьте аудиторию и обозначение места в окне «Доступ к проектам». Если место не определено, обратитесь к администратору.
              В доменном режиме сервер проверяет права учётной записи Windows.</li>
            <li>В Editor нажмите зелёную кнопку «Формирование списка заданий и запуск приложений».
              Перетащите нужное локальное задание из списка проекта в открывшееся окно.</li>
            <li>Если имя задания выделено красным, нажмите «Обновить список заданий».
              На диске, связанном с обновлённым CLARK, Editor проверит исходные данные всех заданий
              выбранного проекта и попытается снять метки Windows. Проверьте сообщение о результате.</li>
            <li>Для расчёта на своём ПК снимите флажок «расчёт на сервере», выберите
              «запуск решателя» или «запуск OM клиента» и нажмите «Выполнить».
              Список также можно передать ярлыку «Запуск расчета» в папке Clark на рабочем столе.</li>
            <li>Для отправки в очередь проверьте, что установлен флажок «расчёт на сервере».
              На учебном ПК без Решателя Editor устанавливает его автоматически. Флажок можно снять.
              На самом сервере он всегда установлен и заблокирован.
              Выберите «запуск решателя» или «запуск OM клиента» и нажмите «Выполнить».
              После уведомления откройте «Расчёты рабочего места» в классе или «Мои серверные расчёты»
              в доменном режиме и нажмите «Получить». В классе доступны задания текущего занятия на данном месте.</li>
          </ul>
        </section>

        <section aria-labelledby="general-information-units">
          <h3 id="general-information-units">6. Используемые размерности</h3>
          <table class="general-information-units">
            <thead>
              <tr>
                <th scope="col">Величина</th>
                <th scope="col">Единица</th>
              </tr>
            </thead>
            <tbody>
              <For each={units}>
                {([quantity, unit]) => (
                  <tr>
                    <th scope="row">{quantity}</th>
                    <td>{unit}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </section>
      </div>

      <footer class="general-information-footer">
        <label class="general-information-startup-option">
          <input
            type="checkbox"
            checked={props.openAtStartup}
            onChange={(event) => props.onOpenAtStartupChange?.(event.currentTarget.checked)}
          />
          <span>Открывать эту панель при старте</span>
        </label>
        <button
          ref={(el) => (closeButton = el)}
          type="button"
          class="general-information-close-button"
          onClick={() => {
            dialog.close();
          }}
        >
          Закрыть
        </button>
      </footer>
    </dialog>
  );
}
