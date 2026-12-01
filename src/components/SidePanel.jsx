import { createEffect, onCleanup } from "solid-js";
import "./SidePanel.css";
import { PROJECT_OPERATION_LABELS, TASK_OPERATION_LABELS } from "./tasks/TaskOperationDialog.jsx";

export function SidePanel(props) {
  let closeButton;

  createEffect(() => {
    if (!props.open) return;

    closeButton?.focus();

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        props.onClose?.();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    onCleanup(() => {
      window.removeEventListener("keydown", handleKeyDown);
    });
  });

  return (
    <>
      <div
        classList={{
          "side-panel-backdrop": true,
          open: props.open,
        }}
        aria-hidden="true"
        onClick={props.onClose}
      />

      <aside
        classList={{
          "side-panel": true,
          open: props.open,
        }}
        aria-hidden={!props.open}
        aria-label="Дополнительные функции"
      >
        <div class="side-panel-header">
          <div class="side-panel-title">Дополнительные функции</div>
          <button
            class="side-panel-close"
            ref={(element) => (closeButton = element)}
            disabled={!props.open}
            onClick={props.onClose}
            title="Закрыть"
            aria-label="Закрыть дополнительные функции"
          >
            ×
          </button>
        </div>

        <section class="side-panel-section">
          <button type="button" class="side-panel-option"
            disabled={!props.open || (props.recordingPhase !== "idle" && props.recordingPhase !== "recording")}
            title="Записать работу с Editor, включая переходы между его вкладками и открытие панелей. Esc завершает запись и открывает предпросмотр WebM."
            onClick={props.onRecordActions}>{props.recordingPhase === "recording" ? "Завершить запись" : "Записать действия"}</button>
        </section>

        {props.taskActions && <section class="side-panel-section">
          <details class="side-panel-submenu">
            <summary class="side-panel-section-title" title="Выберите способ подготовки исходных данных по рисунку, внешней сетке, профилю FEMM, телам STEP или плоскому контуру." tabIndex={props.open ? 0 : -1}>Подготовка геометрии</summary>
            <div class="side-panel-options">
              {[
                ["sketch", "Запрос к ИИ по эскизу…", "Соберите рисунки и условие в ZIP для внешнего ИИ. В новом чате сначала приложите общий контекст CLARK."],
                ["mesh", "Запрос к ИИ по сетке…", "Соберите сетку Gmsh и указания по материалам, границам и единицам. Внешний ИИ использует их для построения крупных ШГ и назначения dp."],
                ["direct", "Прямой импорт геометрии…", "Постройте задание для профиля ТВВ-320 из FEMM или для прямоугольных тел STEP с гранями по координатным плоскостям. Результат можно записать в проект или скачать."],
                ["planar2da", "Процедурный импорт 2D-A…", "Прочитайте плоскую модель FEMM (FEM/ANS) или контуры ASCII DXF. Задайте допуски площадей и зазоров, постройте крупные ШГ, затем назначьте разбиение на ЭО."],
              ].map(([kind, label, title]) => <button class="side-panel-option" disabled={!props.open || !props.taskActions.sketchEnabled}
                title={title} onClick={() => props.onTaskAction?.(kind)}>{label}</button>)}
            </div>
          </details>
        </section>}

        {props.taskActions && <section class="side-panel-section">
          <details class="side-panel-submenu">
            <summary class="side-panel-section-title">Работа с проектами</summary>
            <div class="side-panel-options">
              {Object.entries(PROJECT_OPERATION_LABELS).map(([kind, label]) => <button
                class="side-panel-option"
                disabled={!props.open || !(kind === "create" ? props.taskActions.createProjectEnabled : props.taskActions.projectEnabled)}
                title={{ create: "Создать пустой проект в выбранном базовом каталоге", rename: "Изменить имя выбранного проекта, сохранив задания и результаты", delete: "Удалить выбранный проект, только если в его каталоге нет файлов и подкаталогов" }[kind]}
                onClick={() => props.onTaskAction?.(`project-${kind}`)}>{label}</button>)}
            </div>
          </details>
        </section>}

        {props.taskActions && <section class="side-panel-section">
          <div class="side-panel-section-title">Работа с заданиями</div>
          <div class="side-panel-options">
            {Object.entries(TASK_OPERATION_LABELS).map(([kind, label]) => <button
              class="side-panel-option"
              disabled={!props.open || !(kind === "create" ? props.taskActions.createEnabled : props.taskActions.selectedEnabled)}
              title={{ create: "Создать пустое задание в выбранном проекте", copy: "Создать копию сохранённых исходных данных в том же проекте, без результатов расчёта", rename: "Изменить имя выбранного задания, сохранив все его файлы", move: "Перенести всё задание в выбранный каталог проекта после проверки целостности", delete: "После подтверждения удалить каталог выделенного задания со всеми файлами и обновить список текущего проекта. Без корзины и Undo" }[kind]}
              onClick={() => props.onTaskAction?.(kind)}>{label}</button>)}
          </div>
        </section>}

        {props.clipboardTableActions?.length > 0 && <section class="side-panel-section">
          <div class="side-panel-section-title">Таблицы из буфера обмена</div>
          <div class="side-panel-options">
            {props.clipboardTableActions.map(action => <button class="side-panel-option"
              disabled={!props.open || !props.clipboardTableEnabled} title={action.title}
              onClick={() => props.onReplaceTableFromClipboard?.(action.property)}>{action.label}</button>)}
          </div>
        </section>}

        {props.materialActionVisible && (
          <>
            <hr class="side-panel-separator" />
            <section class="side-panel-section">
              <div class="side-panel-section-title">
                Элементы модели
              </div>
              <div class="side-panel-options">
                <button
                  class="side-panel-option"
                  disabled={!props.open || !props.materialActionEnabled}
                  onClick={props.onChooseMaterial}
                  title={
                    "Выбрать элементы в списке, нажать кнопку и выбрать "
                    + "характеристику в появившемся диалоге"
                  }
                >
                  Выбрать характеристику
                </button>
                <button
                  class="side-panel-option"
                  disabled={!props.open || !props.materialActionEnabled}
                  onClick={props.onMakeNonmagnetic}
                  title="Очистить имя характеристики у выделенных элементов"
                >
                  Сделать немагнитными
                </button>
                <button class="side-panel-option"
                  disabled={!props.open || !props.medActionEnabled}
                  onClick={props.onAutofillMed}
                  title="Проанализировать контакты всех проводящих элементов при t = 0 и предложить MED. Выделение и фильтры не ограничивают поиск."
                >Автозаполнение MED</button>
                <button class="side-panel-option" disabled={!props.open || !props.medActionEnabled}
                  onClick={props.onCreateUniformFieldCoil}>Катушка однородного поля</button>
                <button class="side-panel-option" disabled={!props.open || !props.medActionEnabled} onClick={props.onCreateContactElement}>Контактное возбуждение</button>
                <button class="side-panel-option" disabled={!props.open || !props.forceSurfaceEnabled}
                  onClick={props.onCreateForceSurface}>Создание силовых групп</button>
              </div>
            </section>
          </>
        )}

        <hr class="side-panel-separator" />

        <section class="side-panel-section">
          <details class="side-panel-submenu">
            <summary class="side-panel-section-title">Характеристики ФММ</summary>
            <div class="side-panel-options">
              <button class="side-panel-option" disabled={!props.open || props.readOnly}
                onClick={props.onCreateConstantMu}>Создать таблицу μ = const</button>
            </div>
          </details>
        </section>
        <hr class="side-panel-separator" />

        <section class="side-panel-section side-panel-history">
          <div class="side-panel-section-title">
            История текущей вкладки
          </div>
          <div class="side-panel-history-tab">
            {props.historyEnabled
              ? props.historyTabLabel
              : "Для этой вкладки история не ведётся"}
          </div>

          <div class="side-panel-history-actions">
            <button
              class="side-panel-option"
              disabled={
                !props.open ||
                !props.historyEnabled ||
                !props.canUndo
              }
              onClick={props.onUndo}
              title="Отменить последнее изменение текущей вкладки"
            >
              ↶ Отменить
            </button>
            <button
              class="side-panel-option"
              disabled={
                !props.open ||
                !props.historyEnabled ||
                !props.canRedo
              }
              onClick={props.onRedo}
              title="Повторить отменённое изменение текущей вкладки"
            >
              ↷ Повторить
            </button>
          </div>
        </section>
      </aside>
    </>
  );
}
