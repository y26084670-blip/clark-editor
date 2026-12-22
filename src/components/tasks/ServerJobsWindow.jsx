import { For, Show, createEffect, createSignal, createUniqueId, on, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { listServerJobs } from "../../services/serverJobService.js";
import { serverJobsTitle, stationLabel } from "../../services/serverCapabilities.js";
import { receiveServerResult } from "../../services/resultTransferService.js";
import { ServerMonitor } from "./ServerMonitor.jsx";
import "./ServerJobsWindow.css";

const pageSize = 50;
const states = {
  QUEUED: "В очереди", RUNNING: "Выполняется", COMPLETED: "Завершён",
  FAILED: "Ошибка", TERMINATED: "Остановлен",
};
const terminal = job => ["COMPLETED", "FAILED", "TERMINATED"].includes(job.status);
const columns = [
  ["calculationType", "Тип расчёта"],
  ["submittedAt", "Отправлено"], ["startedAt", "Начало"], ["finishedAt", "Окончание"],
  ["solverVersion", "Версия Решателя"], ["exitCode", "Код выхода"], ["id", "Номер задания"],
];
const formatTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });
function dateText(value) {
  return value && Number.isFinite(Date.parse(value)) ? formatTime.format(new Date(value)) : "—";
}
function columnText(job, key) {
  if (key === "calculationType") {
    if (job.calculationType === "modelica") return "OM клиент";
    return !job.calculationType || job.calculationType === "solver" ? "Решатель" : "—";
  }
  return key.endsWith("At") ? dateText(job[key]) : job[key] ?? "—";
}
function errorText(error) {
  return error?.message && !(error instanceof TypeError) ? error.message : "Нет связи с сервером. Повторите попытку.";
}

export function ServerJobsWindow(props) {
  let dialog, heading, table, controller, pageRequest, confirmation, cancelCopy;
  const titleId = createUniqueId();
  const [jobs, setJobs] = createStore([]);
  const [results, setResults] = createStore({});
  const [visible, setVisible] = createStore({ calculationType: true, submittedAt: true, finishedAt: true });
  const [offset, setOffset] = createSignal(0);
  const [hasNext, setHasNext] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [receiving, setReceiving] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [warning, setWarning] = createSignal("");
  const [catalogName, setCatalogName] = createSignal("");
  const [selectedId, setSelectedId] = createSignal(null);
  const [pendingCopy, setPendingCopy] = createSignal(null);
  const [general, setGeneral] = createSignal(false);
  const [monitorBusy, setMonitorBusy] = createSignal(false);
  const monitor = () => props.context?.monitor === true;
  const station = () => props.context?.station;
  const catalogs = () => props.context?.catalogs ?? [];
  const catalog = () => catalogs().find(item => item.name === catalogName())?.handle;
  const transferring = () => receiving() || monitorBusy();
  const busy = () => loading() || transferring();
  // A receipt can fail after all files have been saved. Protect that copy too.
  const repeatable = job => terminal(job) && Boolean(job.receivedAt || results[job.id]?.path);
  const selected = () => jobs.find(job => job.id === selectedId() && repeatable(job));
  const activeColumns = () => columns.filter(([key]) => visible[key]);

  async function load(start = offset(), background = false) {
    if (!props.open || general() || busy() || pendingCopy() || (background && pageRequest)) return;
    pageRequest?.abort();
    pageRequest = new AbortController();
    const { signal } = pageRequest;
    // Фоновый опрос не должен сбрасывать фокус с кнопок таблицы.
    if (!background) setLoading(true);
    try {
      // Запасная строка нужна, чтобы не открывать пустую следующую страницу.
      const page = await listServerJobs({ limit: pageSize + 1, offset: start, signal, stationContext: station()?.context });
      if (signal.aborted) return;
      if (start !== offset()) {
        table.scrollTop = 0;
        setSelectedId(null);
      }
      setOffset(start);
      setHasNext(page.length > pageSize);
      setJobs(reconcile(page.slice(0, pageSize)));
      if (!selected()) setSelectedId(null);
      setLoadError("");
    } catch (error) {
      if (signal.aborted) return;
      if (error.contextChanged) props.onClose(errorText(error));
      else setLoadError("Не удалось обновить список. " + errorText(error));
    } finally {
      if (!signal.aborted) { pageRequest = null; setLoading(false); }
    }
  }

  createEffect(on(() => props.open, open => {
    if (!open) return;
    controller = new AbortController();
    const current = props.context?.rootHandle;
    const preferred = catalogs().find(item => item.handle === current || (!current?.cloud && item.name === current?.name))
      ?? catalogs().find(item => item.name === "clark.projects") ?? catalogs()[0];
    setCatalogName(preferred?.name ?? "");
    setJobs([]);
    setResults(reconcile({}));
    setOffset(0); setHasNext(false);
    setGeneral(false); setMonitorBusy(false); setSelectedId(null);
    setLoading(false); setReceiving(false);
    setLoadError(""); setNotice(""); setWarning("");
    dialog.showModal();
    heading.focus();
    void load();
    const timer = setInterval(() => void load(offset(), true), 15000);
    onCleanup(() => {
      clearInterval(timer);
      pageRequest?.abort();
      pageRequest = null;
      controller.abort();
      cancelRepeat();
      dialog.close();
      setJobs([]);
      setResults(reconcile({}));
      setLoadError(""); setNotice(""); setWarning("");
    });
  }));

  function switchView(showGeneral) {
    if (transferring() || pendingCopy() || general() === showGeneral) return;
    pageRequest?.abort();
    pageRequest = null;
    setLoading(false);
    setGeneral(showGeneral);
    setSelectedId(null);
    if (!showGeneral) void load();
  }

  function askRepeat(event) {
    const job = selected();
    if (event.detail > 1 || !job || !catalog() || busy() || pendingCopy()) return;
    // Freeze the selected ID and destination while the confirmation is visible.
    pageRequest?.abort();
    pageRequest = null;
    setPendingCopy({ id: job.id, name: job.name, target: catalog(), context: station()?.context,
      pendingReceipt: !job.receivedAt && !!results[job.id]?.receiptPending });
    confirmation.showModal();
    cancelCopy.focus();
  }

  function cancelRepeat() {
    confirmation.close();
    setPendingCopy(null);
  }

  async function receive(event, job, repeat = false) {
    const target = catalog();
    if (event.detail > 1 || !props.open || general() || busy() || !job || !target || !terminal(job)) return;
    const stationContext = station()?.context;
    if (repeat) {
      const confirmed = pendingCopy();
      cancelRepeat();
      if (confirmed?.id !== job.id || confirmed.target !== target || confirmed.context !== stationContext ||
          !repeatable(job)) return;
    } else if (pendingCopy() || repeatable(job)) return;
    setSelectedId(null);
    pageRequest?.abort();
    pageRequest = null;
    const { signal } = controller;
    const refresh = props.context?.refresh;
    setReceiving(true);
    setNotice("Получение — " + job.name); setWarning("");
    setResults(job.id, { progress: true, error: "", warning: "" });
    try {
      const result = await receiveServerResult(job, target, { stationContext, signal });
      if (signal.aborted) return;
      const path = target.name + "/" + result.path;
      setResults(job.id, { progress: false, path, warning: result.warning, receiptPending: !!result.warning });
      setNotice("Сохранено в " + path);
      setWarning(result.warning);
      if (refresh) {
        try { await refresh(); }
        catch { if (!signal.aborted) setWarning(value => [value, "Обновите список проектов на диске."].filter(Boolean).join(" ")); }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.contextChanged) props.onClose(errorText(error));
      else {
        setResults(job.id, { progress: false, error: errorText(error) });
        setNotice(""); setWarning(errorText(error));
      }
    } finally {
      if (!signal.aborted) { setReceiving(false); void load(); }
    }
  }

  function close() {
    if (!transferring()) props.onClose();
  }

  return <dialog ref={dialog} class="server-jobs-window" classList={{ "is-monitor": monitor(), "is-general": general() }}
    aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <h2 id={titleId} ref={heading} tabIndex={-1}>{serverJobsTitle(station(), monitor())}</h2>
      <Show when={!general() && station()}>{value => <span class="server-jobs-station">{stationLabel(value())}</span>}</Show>
      <Show when={!general()}>
        <button type="button" disabled={busy()} onClick={() => void load()}>Обновить</button>
      </Show>
    </header>
    <Show when={monitor()}>
      <div class="server-jobs-tabs" role="group" aria-label="Режим просмотра">
        <button type="button" aria-pressed={!general()} disabled={transferring()} onClick={() => switchView(false)}>Свои задания</button>
        <button type="button" aria-pressed={general()} disabled={transferring()} onClick={() => switchView(true)}>Общая очередь</button>
      </div>
    </Show>
    <Show when={props.open && monitor()}>
      <ServerMonitor active={general()} stationContext={station()?.context}
        onContextChanged={props.onClose} onBusyChange={setMonitorBusy} />
    </Show>
    <Show when={!general()}>
      <div class="server-jobs-controls">
        <label>Каталог для загрузки серверных расчетов
          <select value={catalogName()} disabled={receiving() || !catalogs().length}
            onChange={event => setCatalogName(event.currentTarget.value)}>
            <For each={catalogs()}>{item => <option value={item.name}>{item.name}</option>}</For>
          </select>
        </label>
        <Show when={!catalog()}><span>Выберите диск с проектами на вкладке заданий.</span></Show>
        <button type="button" disabled={busy() || !catalog() || !selected()}
          title="Выберите один полученный расчёт для повторного копирования"
          onClick={askRepeat}>Повторно</button>
      </div>
      <div class="server-jobs-caption">
        <h3 id={titleId + "-list"}>Список заданий на сервере</h3>
        <details class="server-jobs-columns">
          <summary>Столбцы</summary>
          <For each={columns}>{([key, name]) =>
            <label><input type="checkbox" checked={!!visible[key]}
              onChange={event => setVisible(key, event.currentTarget.checked)} />{name}</label>
          }</For>
        </details>
      </div>
      <div class="server-jobs-table" ref={table} tabIndex={0} role="region" aria-labelledby={titleId + "-list"}>
        <table>
          <thead><tr>
            <th scope="col">Задание</th>
            <th scope="col">Расчёт</th>
            <For each={activeColumns()}>{([, name]) => <th scope="col">{name}</th>}</For>
            <th scope="col">Получение</th>
            <th scope="col">Действие</th>
          </tr></thead>
          <tbody>
            <For each={jobs}>{job => {
              const result = () => results[job.id];
              const chosen = () => selectedId() === job.id;
              return <tr data-job-id={job.id} classList={{ "can-repeat": repeatable(job), "is-selected": chosen() }}
                onClick={() => { if (!busy()) setSelectedId(repeatable(job) ? job.id : null); }}>
                <td title={job.id}>
                  <Show when={repeatable(job)}>
                    <input type="radio" name={titleId + "-job"} aria-label={"Выбрать расчёт «" + job.name + "»"}
                      disabled={busy()} checked={chosen()} onChange={() => setSelectedId(job.id)} />
                  </Show>
                  {job.name}
                </td>
                <td>
                  <span classList={{ "is-error": ["FAILED", "TERMINATED"].includes(job.status) }}>
                    {states[job.status] || "Неизвестно"}
                    {job.status === "QUEUED" && job.position != null ? " № " + job.position : ""}
                  </span>
                  <Show when={job.message}><small>{job.message}</small></Show>
                </td>
                <For each={activeColumns()}>{([key]) =>
                  <td>{columnText(job, key)}</td>
                }</For>
                <td>
                  {result()?.progress ? "Получение…" : job.receivedAt ? "Получено " + dateText(job.receivedAt)
                    : result()?.path ? "Сохранено" : terminal(job) ? "Не получено" : "—"}
                  <Show when={result()?.path}><small>{result().path}</small></Show>
                  <Show when={result()?.error || result()?.warning}>{text =>
                    <small class="is-error">{text()}</small>}
                  </Show>
                </td>
                <td>
                  <Show when={terminal(job) && !repeatable(job)}>
                    <button type="button" disabled={busy() || !catalog()} title="Сохранить результат на этом ПК"
                      onClick={event => void receive(event, job)}>Получить</button>
                  </Show>
                </td>
              </tr>;
            }}</For>
          </tbody>
        </table>
        <Show when={!jobs.length && !loadError()}>
          <p>{loading() ? "Загрузка…" : "Серверных расчётов пока нет."}</p>
        </Show>
      </div>
      <Show when={loadError()}><p class="is-error" role="alert">{loadError()}</p></Show>
      <Show when={notice()}><p role="status">{notice()}</p></Show>
      <Show when={warning()}><p class="is-error" role="alert">{warning()}</p></Show>
    </Show>
    <footer>
      <Show when={!general()}>
        <button type="button" disabled={busy() || !offset()} onClick={() => void load(offset() - pageSize)}>Назад</button>
        <span>Страница {1 + offset() / pageSize}</span>
        <button type="button" disabled={busy() || !hasNext()} onClick={() => void load(offset() + pageSize)}>Далее</button>
      </Show>
      <button type="button" disabled={transferring()} onClick={close}>Закрыть</button>
    </footer>
    <dialog ref={confirmation} class="server-jobs-repeat" aria-labelledby={titleId + "-repeat"}
      aria-describedby={titleId + "-warning"} onCancel={event => { event.preventDefault(); cancelRepeat(); }}>
      <h3 id={titleId + "-repeat"}>Повторное получение расчёта</h3>
      <p id={titleId + "-warning"}>
        <Show when={pendingCopy()?.pendingReceipt}
          fallback={<>Расчёт <strong>«{pendingCopy()?.name}»</strong> будет полностью скопирован с сервера.</>}>
          Для расчёта <strong>«{pendingCopy()?.name}»</strong> будет повторена попытка подтвердить получение.
          Если подходящей копии нет, расчёт будет полностью скопирован с сервера.
        </Show>
      </p>
      <p>Номер задания — <code>{pendingCopy()?.id}</code></p>
      <p>Каталог назначения — <strong>{pendingCopy()?.target.name}/Серверные расчёты</strong>.</p>
      <p>Повторного запуска Решателя не будет.</p>
      <footer>
        <button type="button" ref={cancelCopy} onClick={cancelRepeat}>Отмена</button>
        <button type="button" onClick={event => void receive(event, selected(), true)}>Подтвердить</button>
      </footer>
    </dialog>
  </dialog>;
}
