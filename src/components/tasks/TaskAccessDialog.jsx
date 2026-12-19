import { createEffect, createResource, For, Show } from "solid-js";
import { readRecentProjectDisks } from "../../services/projectDiskAccessService.js";
import { localLaunchRestriction } from "../../services/solverAvailability.js";
import "./TaskAccessDialog.css";

function serverNotice(server) {
  if (server.solverInstalled === false) return "Решатель на сервере не установлен";
  if (server.solverInstalled !== true) return "Сервер расчётов недоступен";
  const version = server.solverVersion ? ` (${server.solverVersion})` : "";
  if (server.solverAvailable !== true) return `Решатель на сервере${version} недоступен`;
  return `Решатель на сервере установлен${version}`;
}

export function TaskAccessDialog(props) {
  let dialog, picker, bind, proceed;
  const [recent] = createResource(() => readRecentProjectDisks().catch(() => []), { initialValue: [] });
  const showRecent = () => !props.picked && recent().length > 0;
  const localReady = () => props.localSolver?.state === "ready";
  const restriction = () => localLaunchRestriction(props.serverCapabilities);
  createEffect(() => {
    if (!props.open) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
    if (props.busy) return;
    if (!props.picked) {
      const first = showRecent() && dialog.querySelector(".task-access-recent button");
      (first || picker).focus();
    } else if (!props.count || props.bound || !localReady() || restriction()) proceed.focus();
    else bind.focus();
  });
  return <dialog ref={dialog} class="task-access-dialog" aria-labelledby="task-access-title"
    onCancel={event => { event.preventDefault(); if (!props.busy) props.onClose(); }}>
    <h2 id="task-access-title">Доступ к проектам
      <Show when={props.serverCapabilities?.accessMode === "workstation"}>
        <span class="task-access-station" role="status">
          <Show keyed when={props.serverCapabilities.station} fallback="Рабочее место не определено">
            {station => `Аудитория ${station.room} · Место ${station.name}`}
          </Show>
        </span>
      </Show>
    </h2>
    <Show when={showRecent()}>
      <div class="task-access-recent" role="group" aria-labelledby="recent-disks-title">
        <div id="recent-disks-title">Ранее выбранные диски</div>
        <div class="task-access-disks">
          <For each={recent()}>{(disk, index) =>
            <button type="button" disabled={props.busy} onClick={() => props.onPick(disk)}>
              {disk.name || `Диск ${index() + 1}`}
            </button>
          }</For>
        </div>
      </div>
    </Show>
    <div class="task-access-row">
      <button ref={picker} type="button" onClick={() => props.onPick()} disabled={props.busy || props.picked}>
        {showRecent() ? "Другой диск…" : "Выбрать диск с проектами"}
      </button>
      <Show when={props.picked} fallback={
        <p class="task-access-hint">В окне Windows выберите корень диска (например, <b>D:\</b>) и нажмите «Выбор папки».</p>
      }>
        <div class="task-access-location">
          <Show when={props.disk?.name}><b>{props.disk.name}</b> · </Show>
          Выбрано каталогов: {props.count}
        </div>
      </Show>
    </div>
    <Show when={props.disk && !props.count}>
      <p>В корне диска пока нет каталогов clark.* с проектами. Для загрузки примера Решатель не нужен.
        Нажмите <strong>«Продолжить»</strong>, выберите каталог со значком ☁, проект и задание.
        Нажмите «Загрузить на локальный диск», затем «Применить».
        По умолчанию Editor создаст каталог <strong>clark.projects</strong>.</p>
    </Show>
    <div class="task-access-row">
      <button ref={bind} type="button" class="task-access-bind" classList={{ "task-access-bind--bound": props.bound && localReady() }}
        title={localReady() ? `Решатель на этом ПК, версия ${props.localSolver.version}` : props.localSolver?.message}
        onClick={props.onBind} disabled={props.busy || !props.count || !localReady()}>
        {props.bound && localReady() ? "Связано с Решателем на этом ПК" : "Связать с Решателем на этом ПК"}
      </button>
      <p aria-live="polite">
        <Show when={props.disk} fallback="Выберите диск для проверки установленного Решателя.">
          <Show when={localReady() && props.count} fallback={localReady()
            ? "Решатель на этом ПК установлен. После сохранения примера обновите страницу и снова выберите диск для привязки."
            : props.localSolver?.message || "Проверка Решателя…"}>
            <Show when={restriction()} fallback={
              <>Для запуска <strong>локальных</strong> расчётов <strong>на данном</strong> ПК свяжите найденные каталоги с установленным Решателем. В его окне подтвердите тот же диск.</>}>
              {restriction()} Для отправки в очередь нажмите «Продолжить». Привязка нужна для импорта.
            </Show>
            {" "}После обновления CLARK повторите привязку. Тогда Editor будет снимать метки Windows до и после записи исходных данных.
          </Show>
        </Show>
      </p>
    </div>
    <p class="task-access-notice" role="status" aria-live="polite">{props.notice}</p>
    <div class="task-access-row task-access-footer">
      <Show when={props.serverCapabilities?.deployment === "lan"}>
        <p class="task-access-server" role="status"
          classList={{ "is-installed": props.serverCapabilities.solverInstalled === true && props.serverCapabilities.solverAvailable === true }}>
          {serverNotice(props.serverCapabilities)}
        </p>
      </Show>
      <div class="task-access-actions">
        <button ref={proceed} type="button" disabled={props.busy || !props.disk} onClick={props.onClose}>Продолжить</button>
        <button type="button" disabled={props.busy} onClick={props.onClose}>Закрыть</button>
      </div>
    </div>
  </dialog>;
}
