import { For, Show, createEffect, createSignal, createUniqueId, on, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { listServerJobs } from "../../services/serverJobService.js";
import { serverJobsTitle, stationLabel } from "../../services/serverCapabilities.js";
import { receiveServerResult } from "../../services/resultTransferService.js";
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

async function allReady(signal, stationContext) {
  // Новые задания сдвигают страницы. Одно задание принимаем только один раз.
  const ready = new Map();
  for (let offset = 0; ; offset += pageSize) {
    const page = await listServerJobs({ limit: pageSize, offset, signal, stationContext });
    for (const job of page) if (terminal(job) && !job.receivedAt) ready.set(job.id, job);
    if (page.length < pageSize) return [...ready.values()];
  }
}

export function ServerJobsWindow(props) {
  let dialog, heading, table, controller, pageRequest;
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
  const station = () => props.context?.station;
  const catalogs = () => props.context?.catalogs ?? [];
  const catalog = () => catalogs().find(item => item.name === catalogName())?.handle;
  const busy = () => receiving() || loading();
  const activeColumns = () => columns.filter(([key]) => visible[key]);

  async function load(start = offset(), background = false) {
    if (!props.open || busy() || (background && pageRequest)) return;
    pageRequest?.abort();
    pageRequest = new AbortController();
    const { signal } = pageRequest;
    // Фоновый опрос не должен сбрасывать фокус с кнопок таблицы.
    if (!background) setLoading(true);
    try {
      // Запасная строка нужна, чтобы не открывать пустую следующую страницу.
      const page = await listServerJobs({ limit: pageSize + 1, offset: start, signal, stationContext: station()?.context });
      if (signal.aborted) return;
      if (start !== offset()) table.scrollTop = 0;
      setOffset(start);
      setHasNext(page.length > pageSize);
      setJobs(reconcile(page.slice(0, pageSize)));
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
      dialog.close();
      setJobs([]);
      setResults(reconcile({}));
      setLoadError(""); setNotice(""); setWarning("");
    });
  }));

  async function receive(event, job) {
    const target = catalog();
    if (event.detail > 1 || !props.open || busy() || !target || (job && !terminal(job))) return;
    pageRequest?.abort();
    pageRequest = null;
    const { signal } = controller;
    const stationContext = station()?.context;
    const refresh = props.context?.refresh;
    setReceiving(true);
    setNotice("Проверка готовых результатов…"); setWarning("");
    let saved = 0, failed = 0, pending = 0;
    try {
      const tasks = job ? [job] : await allReady(signal, stationContext);
      for (const task of tasks) {
        if (signal.aborted) return;
        setNotice(`Получение ${saved + failed + 1} из ${tasks.length} — ${task.name}`);
        setResults(task.id, { progress: true });
        try {
          const result = await receiveServerResult(task, target, { stationContext, signal });
          if (signal.aborted) return;
          const path = target.name + "/" + result.path;
          setResults(task.id, { progress: false, path, warning: result.warning, error: "" });
          saved++;
          if (result.warning) pending++;
        } catch (error) {
          if (signal.aborted) return;
          if (error.contextChanged) throw error;
          setResults(task.id, { progress: false, error: errorText(error) });
          failed++;
        }
      }
      if (signal.aborted) return;
      const single = job && results[job.id];
      setNotice(!tasks.length ? "Нет новых готовых результатов."
        : single ? (single.error ? "" : "Сохранено в " + single.path)
        : `Получено ${saved} из ${tasks.length} в ${target.name}/Серверные расчёты`);
      setWarning(single ? single.error || single.warning : [
        failed && "Не удалось получить — " + failed + ".",
        pending && "Без подтверждения сервера — " + pending + ".",
      ].filter(Boolean).join(" "));
      if (saved && refresh) {
        try { await refresh(); }
        catch { if (!signal.aborted) setWarning(value => [value, "Обновите список проектов на диске."].filter(Boolean).join(" ")); }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.contextChanged) props.onClose(errorText(error));
      else { setNotice(""); setWarning(errorText(error)); }
    } finally {
      if (!signal.aborted) { setReceiving(false); void load(); }
    }
  }

  function close() {
    if (!receiving()) props.onClose();
  }

  return <dialog ref={dialog} class="server-jobs-window" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <h2 id={titleId} ref={heading} tabIndex={-1}>{serverJobsTitle(station())}</h2>
      <Show when={station()}>{value => <span class="server-jobs-station">{stationLabel(value())}</span>}</Show>
      <button type="button" disabled={busy()} onClick={() => void load()}>Обновить</button>
    </header>
    <div class="server-jobs-controls">
      <label>Каталог
        <select value={catalogName()} disabled={receiving() || !catalogs().length}
          onChange={event => setCatalogName(event.currentTarget.value)}>
          <For each={catalogs()}>{item => <option value={item.name}>{item.name}</option>}</For>
        </select>
      </label>
      <span>{catalog() ? "/ Серверные расчёты" : "Выберите диск с проектами на вкладке заданий."}</span>
      <button type="button" disabled={busy() || !catalog()}
        title="Получить новые результаты со всех страниц, в том числе после ошибки или остановки"
        onClick={event => void receive(event)}>Получить все готовые</button>
    </div>
    <details class="server-jobs-columns">
      <summary>Столбцы</summary>
      <For each={columns}>{([key, name]) =>
        <label><input type="checkbox" checked={!!visible[key]}
          onChange={event => setVisible(key, event.currentTarget.checked)} />{name}</label>
      }</For>
    </details>
    <div class="server-jobs-table" ref={table} tabIndex={0} role="region" aria-label="Список серверных расчётов">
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
            return <tr data-job-id={job.id}>
              <td title={job.id}>{job.name}</td>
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
                <Show when={terminal(job)}>
                  <button type="button" disabled={busy() || !catalog()}
                    title={job.receivedAt ? "Сохранить отдельную копию результата" : "Сохранить результат на этом ПК"}
                    onClick={event => void receive(event, job)}>{job.receivedAt ? "Повторно" : "Получить"}</button>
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
    <footer>
      <button type="button" disabled={busy() || !offset()} onClick={() => void load(offset() - pageSize)}>Назад</button>
      <span>Страница {1 + offset() / pageSize}</span>
      <button type="button" disabled={busy() || !hasNext()} onClick={() => void load(offset() + pageSize)}>Далее</button>
      <button type="button" disabled={receiving()} onClick={close}>Закрыть</button>
    </footer>
  </dialog>;
}
