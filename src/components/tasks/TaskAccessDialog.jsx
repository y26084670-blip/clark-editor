import { createEffect, Show } from "solid-js";
import { ProjectDiskChoices } from "./ProjectDiskChoices.jsx";
import { localLaunchRestriction } from "../../services/solverAvailability.js";
import { registrationPrompt } from "../../services/serverCapabilities.js";
import "./TaskAccessDialog.css";

function serverNotice(server) {
  if (server.solverInstalled === false) return "Решатель на сервере не установлен";
  if (server.solverInstalled !== true) return "Сервер расчётов недоступен";
  const version = server.solverVersion ? ` (${server.solverVersion})` : "";
  if (server.solverAvailable !== true) return `Решатель на сервере${version} недоступен`;
  return `Решатель на сервере установлен${version}`;
}

export function TaskAccessDialog(props) {
  let dialog, bind, proceed;
  const localReady = () => props.localSolver?.state === "ready";
  const restriction = () => localLaunchRestriction(props.serverCapabilities);
  createEffect(() => {
    if (!props.open) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
    if (props.busy || !props.picked) return;
    // Привязка доступна и для импорта на сервере. Обновление роли ПК не меняет фокус.
    if (!props.count || props.bound || !localReady()) proceed.focus();
    else bind.focus();
  });
  return <dialog ref={dialog} class="task-access-dialog" aria-labelledby="task-access-title"
    onCancel={event => { event.preventDefault(); if (!props.busy) props.onClose(); }}>
    <h2 id="task-access-title">Доступ к проектам
      <Show when={props.serverCapabilities?.accessMode === "workstation"}>
        <span class="task-access-station" role="status">
          <Show when={registrationPrompt(props.serverCapabilities)} fallback={
            <Show keyed when={props.serverCapabilities.station} fallback="Рабочее место не определено">
              {station => `Аудитория ${station.room} · Место ${station.name}`}
            </Show>
          }>
            {action => <a style={{ color: "inherit" }} href={action().href} target="_blank" rel="noopener noreferrer"
              title={action().notice}>{action().label}</a>}
          </Show>
        </span>
      </Show>
    </h2>
    <ProjectDiskChoices open={props.open} busy={props.busy} picked={props.picked} disk={props.disk}
      count={props.count} onPick={props.onPick} />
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
