import { Show } from "solid-js";
import "./TaskStatusCells.css";

const labels = {
  planar2D: "2D расчёт: есть input3XX/_2d.e3d",
  hasSolution: "Решение получено",
  omState: "Состояние клиентской модели OM",
  missingInput: "Нет исходных данных: отсутствует каталог input3XX",
  hasGifs: "Есть видеозаписи WebM",
  hasComparison: "Есть каталог протокола сравнения: comparison",
};
const protocolAction = `${labels.hasComparison}\nЩелчок — открыть все HTML-протоколы тестов`;
const failure = (status, keys) => keys.filter(key => status?.errors?.[key])
  .map(key => `Не удалось проверить: ${labels[key]} (${status.errors[key]})`).join("\n");

const omLabels = { active: "OM-модель подключена", disabled: "OM-модель отключена", none: "OM-модель не задана" };

export function runFailureText(status) {
  const label = status?.runStatus === "FAILED" ? "Ошибка расчёта"
    : status?.runStatus === "TERMINATED" ? "Расчёт прерван" : "";
  return label && [label, status.runReason].filter(Boolean).join("\n");
}

export function TaskRunFailure(props) {
  const message = () => runFailureText(props.status);
  return <Show when={message()}>
    <span class="task-status-run-failure" data-run-status={props.status.runStatus}
      title={message()} role="img" aria-label={message()}>
      {props.status.runStatus === "FAILED" ? "!" : "■"}
    </span>
  </Show>;
}

export function TaskStatusCells(props) {
  const stateTitle = () => [props.status?.hasSolution ? labels.hasSolution : runFailureText(props.status),
    omLabels[props.status?.omState], props.status?.planar2D ? labels.planar2D : "", failure(props.status, ["hasSolution", "missingInput", "omState", "planar2D"])].filter(Boolean).join("\n");
  return <>
    <span class="task-status-cell task-status-state" title={stateTitle()}
      data-om-state={props.status?.omState ?? "unknown"}
      classList={{ "task-status-om-active": props.status?.omState === "active", "task-status-om-disabled": props.status?.omState === "disabled" }}>
      <Show when={props.status?.planar2D === true}>
        <span class="task-status-2d" role="img" aria-label={labels.planar2D}>2D</span>
      </Show>
      <Show when={props.status?.hasSolution === true}>
        <span class="task-status-solution" title={stateTitle()} role="img" aria-label={labels.hasSolution}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10l4.5 5L17 5" /></svg>
        </span>
      </Show>
      <TaskRunFailure status={props.status} />
      <Show when={props.status?.missingInput === true}>
        <span class="task-status-missing" title={labels.missingInput} role="img" aria-label={labels.missingInput}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg>
        </span>
      </Show>
    </span>
    <span class="task-status-cell" title={failure(props.status, ["hasGifs"])}>
      <Show when={props.status?.hasGifs === true}>
        <span class="task-status-movie" title={labels.hasGifs} role="img" aria-label={labels.hasGifs}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2" y="2" width="20" height="20" rx="2.18" />
            <path d="M7 2v20M17 2v20M2 7h5M2 12h20M2 17h5M17 7h5M17 17h5" />
          </svg>
        </span>
      </Show>
    </span>
    <span class="task-status-cell" title={failure(props.status, ["hasComparison"])}>
      <Show when={props.status?.hasComparison === true}>
        <Show when={props.onOpenProtocols} fallback={
          <span class="task-status-comparison" title={labels.hasComparison} role="img" aria-label={labels.hasComparison}>T</span>
        }>
          <button type="button" class="task-status-comparison task-status-protocol-button" title={protocolAction}
            aria-label={protocolAction} disabled={props.disabled}
            onClick={event => { event.stopPropagation(); props.onOpenProtocols?.(); }}
            onDblClick={event => event.stopPropagation()}>T</button>
        </Show>
      </Show>
    </span>
  </>;
}
