import { For, Show, batch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import {
  deleteMonitoredJobs, listMonitoredJobs, readMonitorIterations, readMonitorLog,
} from "../../services/serverJobService.js";

const pageSize = 50;
const maxLogChars = 192 * 1024;
const states = {
  QUEUED: "В очереди", RUNNING: "Выполняется", COMPLETED: "Завершён",
  FAILED: "Ошибка", TERMINATED: "Остановлен",
};
const finished = job => ["COMPLETED", "FAILED", "TERMINATED"].includes(job.status);
const place = job => [job.room, job.station, job.lesson].filter(Boolean).join(" · ") || "—";
const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });
const date = value => Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : "—";
const errorText = error => error?.message && !(error instanceof TypeError) ? error.message : "Нет связи с сервером.";

function elapsed(start, now) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(start)) / 1000));
  if (!Number.isFinite(seconds)) return "—";
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}

export function ServerMonitor(props) {
  let keyFile, output, table, confirmation, cancelButton;
  let adminKey = "", request, cursor, needsLog = false, revision = 0;
  const titleId = createUniqueId();
  const [unlocked, setUnlocked] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [jobs, setJobs] = createStore([]);
  const [offset, setOffset] = createSignal(0);
  const [hasNext, setHasNext] = createSignal(false);
  const [queued, setQueued] = createSignal(0);
  const [running, setRunning] = createSignal(null);
  const [now, setNow] = createSignal(Date.now());
  const [logJob, setLogJob] = createSignal(null);
  const [iterations, setIterations] = createSignal(false);
  const [text, setText] = createSignal("");
  const [truncated, setTruncated] = createSignal(false);
  const [follow, setFollow] = createSignal(true);
  const [expanded, setExpanded] = createSignal(false);
  const [selection, setSelection] = createSignal([]);
  const [pending, setPending] = createSignal([]);
  const removable = createMemo(() => jobs.filter(finished));
  const busy = () => loading() || deleting();

  function stop() {
    revision++;
    request?.abort();
    request = null;
    setLoading(false);
    setPending([]);
    confirmation?.close();
  }

  function showLog(job, progress = false) {
    cursor = undefined;
    needsLog = !!job;
    setIterations(progress);
    setLogJob(job);
    setText("");
    setTruncated(false);
    setFollow(true);
    if (!job) setExpanded(false);
  }

  function switchOutput(progress) {
    if (!logJob() || iterations() === progress || deleting() || pending().length) return;
    // Discard the previous source's bytes. refresh() cancels its in-flight request.
    showLog(logJob(), progress);
    void refresh();
  }

  function lock(message = "") {
    stop();
    adminKey = "";
    setUnlocked(false);
    setJobs([]);
    setSelection([]);
    setOffset(0);
    setHasNext(false);
    setRunning(null);
    setQueued(0);
    showLog(null);
    setNotice("");
    setError(message);
  }

  function rejectAccess(reason) {
    if (reason.contextChanged) {
      lock();
      props.onContextChanged(errorText(reason));
    } else if ([401, 403].includes(reason.status)) {
      lock("Нет доступа к общей очереди. Проверьте ключ администратора этого сервера.");
    } else return false;
    return true;
  }

  function scrollToEnd() {
    queueMicrotask(() => { if (follow() && output?.isConnected) output.scrollTop = output.scrollHeight; });
  }

  // The byte cursor belongs to one file of one run. A finished job gets one final read,
  // including output written between the last poll and process exit.
  async function updateLog(options, job) {
    const read = iterations() ? readMonitorIterations : readMonitorLog;
    needsLog = true;
    // Bound a single poll so verbose jobs cannot starve the queue refresh.
    for (let part = 0; part < 4; part++) {
      const data = await read({ ...options, id: job.id, offset: cursor });
      if (options.signal.aborted) return;
      const start = data.reset ? "" : text();
      const content = start + data.text;
      cursor = data.next;
      if (data.reset || data.text) {
        setTruncated(!!data.truncated || content.length > maxLogChars || (!data.reset && truncated()));
        setText(content.slice(-maxLogChars));
        scrollToEnd();
      }
      if (!data.more) {
        needsLog = false;
        setLogJob(job);
        break;
      }
    }
  }

  async function refresh(start = offset(), background = false, picked = null) {
    if (!props.active || !adminKey || deleting() || pending().length || (background && request)) return;
    request?.abort();
    const controller = request = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    const options = { adminKey, stationContext: props.stationContext, signal };
    if (!background) setLoading(true);
    try {
      let page = await listMonitoredJobs({ ...options, offset: start, limit: pageSize });
      if (!page.jobs.length && start > 0 && !signal.aborted) {
        start = Math.max(0, start - pageSize);
        page = await listMonitoredJobs({ ...options, offset: start, limit: pageSize });
      }
      if (signal.aborted) return;
      const previous = running();
      const current = page.running;
      batch(() => {
        if (start !== offset()) {
          setSelection([]);
          if (table) table.scrollTop = 0;
        } else {
          setSelection(ids => ids.filter(id => page.jobs.some(job => job.id === id && finished(job))));
        }
        setOffset(start);
        setHasNext(page.hasNext);
        setJobs(reconcile(page.jobs));
        setRunning(current);
        setQueued(page.queuedCount);
        setError("");
        setUnlocked(true);
      });

      // A new run always takes precedence over a historical log.
      const last = picked || previous || (needsLog && logJob());
      const job = current || (last && (page.jobs.find(item => item.id === last.id) ?? { ...last, status: null }));
      if (job) {
        if (job.id !== logJob()?.id) showLog(job, !!current && job.calculationType !== "modelica");
        else if (picked && !current) showLog(job);
        try { await updateLog(options, job); }
        catch (reason) {
          if (controller.signal.aborted) return;
          if (reason.status !== 404) throw reason;
          if (iterations()) {
            // An older API can serve the log without supporting the iteration protocol.
            showLog(job);
            setError("Протокол итераций недоступен. Открывается листинг Решателя.");
          } else {
            showLog(null);
            setError("Листинг этого задания недоступен.");
          }
        }
      }
    } catch (reason) {
      if (controller.signal.aborted || rejectAccess(reason)) return;
      const message = signal.aborted ? "Сервер не ответил вовремя." : errorText(reason);
      if (!unlocked()) lock(message);
      else setError("Не удалось обновить монитор. " + message);
    } finally {
      if (request === controller) { request = null; setLoading(false); }
    }
  }

  async function unlock(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || busy()) return;
    const attempt = ++revision;
    setLoading(true);
    setError("");
    const value = file.size <= 128 && file.name.toLowerCase() === "workstation-admin.key"
      ? (await file.text().catch(() => "")).trim() : "";
    if (attempt !== revision) return;
    if (!/^[\da-f]{64}$/i.test(value)) { lock("Нужен файл workstation-admin.key с этого сервера."); return; }
    adminKey = value;
    await refresh(0);
  }

  createEffect(on(() => props.active, active => {
    if (!active) return;
    if (adminKey) void refresh();
    const timer = setInterval(() => { setNow(Date.now()); void refresh(offset(), true); }, 1000);
    onCleanup(() => { clearInterval(timer); stop(); });
  }));
  const forget = () => lock();
  window.addEventListener("pagehide", forget);
  onCleanup(() => { window.removeEventListener("pagehide", forget); forget(); });

  function confirmRemoval() {
    if (busy() || !selection().length) return;
    const items = removable().filter(job => selection().includes(job.id));
    if (!items.length) return;
    stop();
    setPending(items);
    confirmation.showModal();
    cancelButton.focus();
  }

  async function remove() {
    if (!pending().length || deleting()) return;
    const ids = pending().map(job => job.id);
    setDeleting(true);
    props.onBusyChange?.(true);
    setNotice("");
    setError("");
    const controller = request = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
    try {
      const { deleted, failed } = await deleteMonitoredJobs({
        adminKey, stationContext: props.stationContext, ids, signal,
      });
      if (signal.aborted) return;
      if (deleted.includes(logJob()?.id)) showLog(null);
      setSelection(failed);
      setNotice("Удалено заданий — " + deleted.length + "." +
        (failed.length ? " Не удалось удалить — " + failed.length + "." : ""));
    } catch (reason) {
      if (!controller.signal.aborted && !rejectAccess(reason)) {
        setNotice("Проверьте результат удаления. " + (signal.aborted ? "Сервер не ответил вовремя." : errorText(reason)));
      }
    } finally {
      if (request === controller) request = null;
      setDeleting(false);
      props.onBusyChange?.(false);
      setPending([]);
      confirmation?.close();
      if (!controller.signal.aborted) void refresh();
    }
  }

  return <section class="server-monitor" hidden={!props.active} aria-label="Общая очередь">
    <Show when={unlocked()} fallback={<div class="server-monitor-unlock">
      <h3>Доступ администратора</h3>
      <p>Для просмотра всех расчётов и вывода Решателя выберите ключ на сервере.</p>
      <code>D:\CLARK-Server\web\workstation-admin.key</code>
      <input ref={keyFile} type="file" accept=".key" hidden onChange={unlock} />
      <button type="button" disabled={loading()} onClick={() => keyFile.click()}>
        {loading() ? "Проверка ключа…" : "Выбрать файл ключа"}
      </button>
      <p>Ключ хранится в памяти до закрытия монитора или выхода.</p>
    </div>}>
      <div class="server-monitor-bar">
        <strong classList={{ "is-running": !!running() }}>{running() ? "Выполняется" : "Нет текущего расчёта"}</strong>
        <Show when={running()}>{job => <>
          <span class="server-monitor-name" title={job().id}>{place(job())} · {job().name}</span>
          <time title={"Начало " + date(job().startedAt)}>{elapsed(job().startedAt, now())}</time>
        </>}</Show>
        <span class="server-monitor-count">В очереди — {queued()}</span>
        <button type="button" disabled={busy()} onClick={() => void refresh()}>Обновить</button>
        <button type="button" disabled={deleting()} onClick={forget}>Закрыть доступ</button>
      </div>
      <Show when={logJob()}>{job => <>
        <div class="server-monitor-bar">
          <Show when={job().calculationType !== "modelica"} fallback={<h3>Вывод OM-клиента</h3>}>
            <div class="server-jobs-tabs" role="group" aria-label="Вывод Решателя">
              <button type="button" aria-pressed={iterations()} onClick={() => switchOutput(true)}>Ход расчёта</button>
              <button type="button" aria-pressed={!iterations()} onClick={() => switchOutput(false)}>Листинг Решателя</button>
            </div>
          </Show>
          <Show when={truncated()}><small>
            {iterations() ? "Показана последняя часть протокола" : "Показана последняя часть журнала"}
          </small></Show>
          <Show when={!running()}><span class="server-monitor-name" title={job().id}>
            {place(job())} · {job().name} · {states[job().status] || "Завершённый расчёт"}
          </span></Show>
          <label><input type="checkbox" checked={follow()}
            onChange={event => { setFollow(event.currentTarget.checked); scrollToEnd(); }} />Автопрокрутка</label>
          <button type="button" onClick={() => { setExpanded(!expanded()); scrollToEnd(); }}>
            {expanded() ? "Свернуть" : "Развернуть"} {iterations() ? "протокол" : "листинг"}
          </button>
        </div>
        <Show when={iterations()}>
          <p class="server-monitor-hint">idtk — номер шага по времени. Решатель выводит невязки на первой итерации, затем на каждой сотой и на последней.</p>
        </Show>
        <pre class="server-monitor-output" ref={output} tabIndex={0}
          aria-label={iterations() ? "Протокол итераций" : "Листинг расчёта"}
          onScroll={event => {
            const element = event.currentTarget;
            if (element.scrollTop + element.clientHeight < element.scrollHeight - 4) setFollow(false);
          }}>{text() || (iterations()
            ? running() ? "Ожидание первой записи в prot-iter.txt…" : "В протоколе итераций нет записей."
            : running() ? "Ожидание вывода…" : "Нет записей в журнале.")}</pre>
      </>}</Show>
      <Show when={!expanded()}>
        <div class="server-monitor-bar">
          <h3>Все рабочие места</h3>
          <span class="server-monitor-count">Выбрано — {selection().length}</span>
          <button type="button" class="server-monitor-delete" disabled={busy() || !selection().length}
            onClick={confirmRemoval}>Удалить выбранные</button>
        </div>
        <div ref={table} class="server-jobs-table" role="region" aria-label="Задания всех рабочих мест" tabIndex={0}>
          <table>
            <thead><tr>
              <th scope="col"><input type="checkbox" aria-label="Выбрать все завершённые задания на странице"
                checked={!!selection().length && selection().length === removable().length}
                prop:indeterminate={!!selection().length && selection().length < removable().length}
                disabled={!removable().length || busy()} onChange={event =>
                  setSelection(event.currentTarget.checked ? removable().map(job => job.id) : [])} /></th>
              <th scope="col">Рабочее место</th><th scope="col">Задание</th>
              <th scope="col">Состояние</th><th scope="col">Отправлено</th>
              <th scope="col">Получение</th><th scope="col">Вывод</th>
            </tr></thead>
            <tbody><For each={jobs}>{job => {
              const selected = () => selection().includes(job.id);
              return <tr data-job-id={job.id} classList={{ "is-selected": selected() }}>
                <td><input type="checkbox" aria-label={"Выбрать " + job.name + " · " + place(job)} checked={selected()}
                  disabled={!finished(job) || busy()} onChange={event => {
                    setSelection(event.currentTarget.checked
                      ? [...selection(), job.id] : selection().filter(id => id !== job.id));
                  }} /></td>
                <td>{place(job)}</td>
                <td title={job.id}>{job.name}<small>{job.calculationType === "modelica" ? "OM-клиент" : "Решатель"}</small></td>
                <td classList={{ "is-running": job.status === "RUNNING", "is-error": ["FAILED", "TERMINATED"].includes(job.status) }}>
                  {states[job.status] || "—"}{job.position ? " № " + job.position : ""}
                  <Show when={job.exitCode != null}><small>Код выхода {job.exitCode}</small></Show>
                </td>
                <td>{date(job.submittedAt)}</td>
                <td>{job.receivedAt ? date(job.receivedAt) : finished(job) ? "Не получено" : "—"}</td>
                <td><Show when={finished(job) && !running()}>
                  <button type="button" disabled={busy()} aria-pressed={job.id === logJob()?.id}
                    onClick={() => void refresh(offset(), false, job)}>Листинг</button>
                </Show></td>
              </tr>;
            }}</For></tbody>
          </table>
          <Show when={!jobs.length}><p>На сервере пока нет заданий.</p></Show>
        </div>
        <div class="server-monitor-bar">
          <button type="button" disabled={busy() || !offset()} onClick={() => void refresh(offset() - pageSize)}>Назад</button>
          <span>Страница {1 + offset() / pageSize}</span>
          <button type="button" disabled={busy() || !hasNext()} onClick={() => void refresh(offset() + pageSize)}>Далее</button>
          <Show when={notice()}><p role="status">{notice()}</p></Show>
        </div>
      </Show>
      <dialog ref={confirmation} class="server-jobs-repeat" aria-labelledby={titleId}
        onCancel={event => { event.stopPropagation(); if (deleting()) event.preventDefault(); }}
        onClose={() => setPending([])}>
        <h3 id={titleId}>Удалить расчёты с сервера?</h3>
        <p>Выбрано заданий — {pending().length}. Из них не получено — {pending().filter(job => !job.receivedAt).length}.</p>
        <ul><For each={pending()}>{job => <li>{place(job)} · {job.name} · {date(job.submittedAt)}</li>}</For></ul>
        <p>Записи, исходные данные и результаты на сервере будут удалены безвозвратно.
          Сохранённые на клиентах копии останутся.</p>
        <footer>
          <button type="button" ref={cancelButton} disabled={deleting()} onClick={() => confirmation.close()}>Отмена</button>
          <button type="button" class="server-monitor-delete" disabled={deleting()}
            onClick={remove}>{deleting() ? "Удаление…" : "Удалить с сервера"}</button>
        </footer>
      </dialog>
    </Show>
    <Show when={error()}><p class="is-error" role="alert">{error()}</p></Show>
  </section>;
}
