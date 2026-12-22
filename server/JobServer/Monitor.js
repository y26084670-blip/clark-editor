function createMonitor(root, request) {
  const api = "/api/jobs/monitor";
  const pageSize = 50;
  const maxLogChars = 192 * 1024;
  const states = {
    QUEUED: "В очереди", RUNNING: "Выполняется", COMPLETED: "Завершён",
    FAILED: "Ошибка", TERMINATED: "Остановлен",
  };
  const finished = job => ["COMPLETED", "FAILED", "TERMINATED"].includes(job.status);
  const place = job => [job.room, job.station, job.lesson].filter(Boolean).join(" · ") || "—";
  const format = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });
  const date = value => Number.isFinite(Date.parse(value)) ? format.format(new Date(value)) : "—";
  const errorText = error => error?.message && !(error instanceof TypeError) ? error.message : "Нет связи с сервером.";
  const find = selector => root.querySelector(selector);
  const resize = new ResizeObserver(() => { if (timer) scrollToEnd(); });
  root.classList.add("server-monitor");

  let timer, controller, loading, deleting, running, logJob, cursor, needsLog, iterations;
  let jobs, offset, hasNext, selected, pending, text, truncated;
  let output, table, body, dialog, follow, logPanel, queue;

  function message(element, value) {
    element.textContent = value;
    element.hidden = !value;
  }

  function mount() {
    // All markup is static. Names, log content and other server data only enter text nodes.
    root.innerHTML = `
      <p class="message error" role="alert" hidden></p>
      <p class="message success" role="status" hidden></p>
      <section class="monitor-live" aria-label="Текущий расчёт">
        <div class="server-monitor-bar">
          <strong class="monitor-state">Проверяем очередь…</strong>
          <span class="server-monitor-name" hidden></span><time hidden></time>
          <span class="server-monitor-count"></span>
          <button type="button" class="monitor-refresh">Обновить</button>
        </div>
        <div class="monitor-log" hidden>
          <div class="server-monitor-bar">
            <div class="server-jobs-tabs" role="group" aria-label="Вывод Решателя">
              <button type="button" class="monitor-progress">Ход расчёта</button>
              <button type="button" class="monitor-listing">Листинг Решателя</button>
            </div>
            <strong hidden>Вывод OM-клиента</strong>
            <small class="monitor-tail" hidden></small>
            <label><input type="checkbox" checked>Автопрокрутка</label>
            <button type="button" class="monitor-expand"></button>
          </div>
          <p class="server-monitor-hint">idtk — номер шага по времени. Решатель выводит невязки на первой итерации, затем на каждой сотой и на последней.</p>
          <pre class="server-monitor-output" tabindex="0"></pre>
        </div>
      </section>
      <section class="monitor-queue">
        <div class="server-monitor-bar">
          <h2>Все рабочие места</h2>
          <span class="server-monitor-count"></span>
          <button type="button" class="danger server-monitor-delete" disabled>Удалить выбранные</button>
        </div>
        <div class="server-jobs-table" role="region" aria-label="Задания всех рабочих мест" tabindex="0">
          <table>
            <thead><tr>
              <th scope="col"><input type="checkbox" aria-label="Выбрать все завершённые задания на странице" disabled></th>
              <th scope="col">Рабочее место</th><th scope="col">Задание</th>
              <th scope="col">Состояние</th><th scope="col">Отправлено</th>
              <th scope="col">Получение</th><th scope="col">Вывод</th>
            </tr></thead>
            <tbody></tbody>
          </table>
          <p hidden>На сервере пока нет заданий.</p>
        </div>
        <div class="server-monitor-bar monitor-pages">
          <button type="button" disabled>Назад</button>
          <span>Страница 1</span>
          <button type="button" disabled>Далее</button>
        </div>
      </section>
      <dialog class="server-jobs-repeat" aria-labelledby="monitor-confirm">
        <h2 id="monitor-confirm">Удалить расчёты с сервера?</h2>
        <p></p><ul></ul>
        <p>Записи, исходные данные и результаты на сервере будут удалены безвозвратно.
          Сохранённые на клиентах копии останутся.</p>
        <footer>
          <button type="button" autofocus>Отмена</button>
          <button type="button" class="danger server-monitor-delete">Удалить с сервера</button>
        </footer>
      </dialog>`;
    output = find("pre");
    table = find(".server-jobs-table");
    body = find("tbody");
    dialog = find("dialog");
    follow = find("label input");
    logPanel = find(".monitor-log");
    queue = find(".monitor-queue");
    find(".monitor-refresh").onclick = () => refresh();
    find(".monitor-pages button:first-child").onclick = () => refresh(offset - pageSize);
    find(".monitor-pages button:last-child").onclick = () => refresh(offset + pageSize);
    find(".monitor-progress").onclick = () => switchOutput(true);
    find(".monitor-listing").onclick = () => switchOutput(false);
    find(".monitor-expand").onclick = () => {
      queue.hidden = !queue.hidden;
      renderLog();
      scrollToEnd();
    };
    follow.onchange = scrollToEnd;
    output.onscroll = event => {
      if (event.target !== output) return;
      if (output.scrollTop + output.clientHeight < output.scrollHeight - 4) follow.checked = false;
    };
    find("thead input").onchange = event => {
      selected = new Set(event.target.checked ? jobs.filter(finished).map(job => job.id) : []);
      updateControls();
    };
    find(".monitor-queue .server-monitor-delete").onclick = confirmRemoval;
    find("dialog button:first-child").onclick = () => dialog.close();
    find("dialog button:last-child").onclick = remove;
    dialog.oncancel = event => { if (deleting) event.preventDefault(); };
    dialog.onclose = () => {
      if (!dialog?.open) pending = [];
    };
  }

  function updateTime() {
    if (!running) return;
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(running.startedAt)) / 1000));
    find("time").textContent = Number.isFinite(seconds)
      ? [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(part => String(part).padStart(2, "0")).join(":") : "—";
  }

  function updateControls() {
    const removable = jobs.filter(finished).length;
    const all = find("thead input");
    all.checked = selected.size > 0 && selected.size === removable;
    all.indeterminate = selected.size > 0 && selected.size < removable;
    all.disabled = loading || !removable;
    find(".monitor-refresh").disabled = loading;
    find(".monitor-pages button:first-child").disabled = loading || !offset;
    find(".monitor-pages button:last-child").disabled = loading || !hasNext;
    find(".monitor-queue .server-monitor-delete").disabled = loading || !selected.size;
    find(".monitor-queue .server-monitor-count").textContent = "Выбрано — " + selected.size;
    for (const row of body.rows) {
      const id = row.dataset.jobId;
      const checkbox = row.querySelector("input");
      const button = row.querySelector("button");
      const done = finished(jobs[row.sectionRowIndex]);
      checkbox.disabled = loading || !done;
      checkbox.checked = selected.has(id);
      row.classList.toggle("is-selected", checkbox.checked);
      button.disabled = loading;
      button.hidden = !!running || !done;
      button.setAttribute("aria-pressed", id === logJob?.id);
    }
  }

  function createRow(id) {
    const row = body.insertRow();
    row.dataset.jobId = id;
    row.innerHTML = `<td><input type="checkbox"></td><td></td><td><span></span><small></small></td>
      <td><span></span><small></small></td><td></td><td></td><td><button type="button">Листинг</button></td>`;
    row.querySelector("input").onchange = event => {
      if (event.target.checked) selected.add(id);
      else selected.delete(id);
      updateControls();
    };
    row.querySelector("button").onclick = () => refresh(offset, false, jobs.find(job => job.id === id));
    return row;
  }

  // Reuse each row across polls to preserve focus and text selection.
  function renderRows() {
    const set = (element, value) => { if (element.textContent !== value) element.textContent = value; };
    const rows = new Map(Array.from(body.rows, row => [row.dataset.jobId, row]));
    for (const [index, job] of jobs.entries()) {
      const row = rows.get(job.id) || createRow(job.id);
      rows.delete(job.id);
      if (body.rows[index] !== row) body.insertBefore(row, body.rows[index]);
      const [, seat, name, state, submitted, received] = row.cells;
      row.querySelector("input").setAttribute("aria-label", "Выбрать " + job.name + " · " + place(job));
      set(seat, place(job));
      name.title = job.id;
      set(name.firstChild, job.name);
      set(name.lastChild, job.calculationType === "modelica" ? "OM-клиент" : "Решатель");
      state.className = job.status === "RUNNING" ? "is-running" :
        ["FAILED", "TERMINATED"].includes(job.status) ? "is-error" : "";
      set(state.firstChild, (states[job.status] || "—") + (job.position ? " № " + job.position : ""));
      set(state.lastChild, job.exitCode != null ? "Код выхода " + job.exitCode : "");
      set(submitted, date(job.submittedAt));
      set(received, job.receivedAt ? date(job.receivedAt) : finished(job) ? "Не получено" : "—");
    }
    for (const row of rows.values()) row.remove();
    find(".server-jobs-table p").hidden = !!jobs.length;
    find(".monitor-pages span").textContent = "Страница " + (1 + offset / pageSize);
    updateControls();
  }

  function scrollToEnd() {
    if (follow.checked) output.scrollTop = output.scrollHeight;
  }

  function showLog(job, progress = false) {
    logJob = job;
    iterations = progress;
    cursor = undefined;
    needsLog = !!job;
    text = "";
    truncated = false;
    follow.checked = true;
    if (!job) queue.hidden = false;
    renderLog();
  }

  function switchOutput(progress) {
    if (!logJob || iterations === progress || dialog.open) return;
    showLog(logJob, progress);
    void refresh();
  }

  function renderLog() {
    const title = find(".monitor-state");
    title.textContent = running ? "Выполняется" : "Нет текущего расчёта";
    title.classList.toggle("is-running", !!running);
    const name = find(".server-monitor-name");
    name.hidden = !logJob;
    name.title = logJob?.id || "";
    name.textContent = logJob ? place(logJob) + " · " + logJob.name +
      (running ? "" : " · " + (states[logJob.status] || "Завершённый расчёт")) : "";
    find("time").hidden = !running;
    if (running) find("time").title = "Начало " + date(running.startedAt);
    updateTime();
    logPanel.hidden = !logJob;
    if (!logJob) { output.textContent = ""; return; }
    find(".server-jobs-tabs").hidden = logJob.calculationType === "modelica";
    find(".monitor-log strong").hidden = logJob.calculationType !== "modelica";
    find(".monitor-progress").setAttribute("aria-pressed", iterations);
    find(".monitor-listing").setAttribute("aria-pressed", !iterations);
    find(".monitor-expand").textContent = (queue.hidden ? "Свернуть " : "Развернуть ") + (iterations ? "протокол" : "листинг");
    find(".server-monitor-hint").hidden = !iterations;
    message(find(".monitor-tail"), truncated ? "Показана последняя часть " + (iterations ? "протокола" : "журнала") : "");
    output.setAttribute("aria-label", iterations ? "Протокол итераций" : "Листинг расчёта");
    const content = text || (iterations
      ? running ? "Ожидание первой записи в prot-iter.txt…" : "В протоколе итераций нет записей."
      : running ? "Ожидание вывода…" : "Нет записей в журнале.");
    if (output.textContent !== content) {
      output.textContent = content;
      scrollToEnd();
    }
  }

  async function readLog(signal) {
    if (!/^[0-9a-f]{32}$/.test(logJob.id)) throw new Error("Неверный номер задания.");
    const path = api + "/" + logJob.id + (iterations ? "/iterations" : "/log");
    needsLog = true;
    // The byte cursor belongs to a single file. Bound each poll so a verbose run cannot starve the queue.
    for (let part = 0; part < 4; part++) {
      const data = await request(path + (cursor == null ? "" : "?offset=" + cursor), { signal });
      signal.throwIfAborted();
      if (!Number.isSafeInteger(data.next) || data.next < 0) throw new Error("Неверная позиция в журнале.");
      cursor = data.next;
      if (data.reset || data.text) {
        const content = (data.reset ? "" : text) + data.text;
        // Appending to the same text node keeps the operator's selection intact.
        if (text && !data.reset && content.length <= maxLogChars) {
          output.firstChild.appendData(data.text);
          scrollToEnd();
        }
        truncated = !!data.truncated || content.length > maxLogChars || (!data.reset && truncated);
        text = content.slice(-maxLogChars);
        renderLog();
      }
      if (!data.more) { needsLog = false; break; }
    }
  }

  async function refresh(start = offset, background = false, picked = null) {
    if (!timer || dialog.open || (background && controller)) return;
    controller?.abort();
    const current = controller = new AbortController();
    const signal = AbortSignal.any([current.signal, AbortSignal.timeout(12000)]);
    loading = !background;
    if (loading) updateControls();
    try {
      const list = () => request(api + "?offset=" + start + "&limit=" + pageSize, { signal });
      let page = await list();
      signal.throwIfAborted();
      if (!page.jobs.length && start > 0) {
        start = Math.max(0, start - pageSize);
        page = await list();
        signal.throwIfAborted();
      }
      if (start !== offset) { selected.clear(); table.scrollTop = 0; }
      jobs = page.jobs;
      selected = new Set(jobs.filter(job => finished(job) && selected.has(job.id)).map(job => job.id));
      offset = start;
      hasNext = page.hasNext;
      const previous = running;
      running = page.running;
      find(".monitor-live .server-monitor-count").textContent = "В очереди — " + page.queuedCount;
      message(find(".error"), "");

      // A new run supersedes history. On exit, fetch the final bytes written between polls.
      const last = picked || previous || (needsLog && logJob);
      const job = running || (last && (jobs.find(item => item.id === last.id) ?? { ...last, status: null }));
      if (job && job.id !== logJob?.id) showLog(job, !!running && job.calculationType !== "modelica");
      else if (picked && !running) showLog(job);
      else {
        if (job) logJob = job;
        renderLog();
      }
      renderRows();
      if (job) {
        try { await readLog(signal); }
        catch (error) {
          if (signal.aborted || error.status !== 404) throw error;
          if (iterations) {
            showLog(job);
            message(find(".error"), "Протокол итераций недоступен. Открывается листинг Решателя.");
          } else {
            showLog(null);
            message(find(".error"), "Листинг этого задания недоступен.");
          }
        }
      }
    } catch (error) {
      if (!current.signal.aborted) {
        message(find(".error"), "Не удалось обновить монитор. " + (signal.aborted ? "Сервер не ответил вовремя." : errorText(error)));
      }
    } finally {
      if (controller === current) {
        controller = null;
        loading = false;
        updateControls();
      }
    }
  }

  function confirmRemoval() {
    if (loading || deleting || !selected.size) return;
    controller?.abort();
    pending = jobs.filter(job => finished(job) && selected.has(job.id));
    if (!pending.length) return;
    find("dialog p").textContent = "Выбрано заданий — " + pending.length +
      ". Из них не получено — " + pending.filter(job => !job.receivedAt).length + ".";
    find("dialog ul").replaceChildren(...pending.map(job => {
      const item = document.createElement("li");
      item.textContent = place(job) + " · " + job.name + " · " + date(job.submittedAt);
      return item;
    }));
    dialog.showModal();
  }

  function setDeleting(value) {
    const submit = find("dialog button:last-child");
    deleting = value;
    find("dialog button:first-child").disabled = submit.disabled = value;
    submit.textContent = value ? "Удаление…" : "Удалить с сервера";
  }

  async function remove() {
    if (!dialog.open || !pending.length || deleting) return;
    setDeleting(true);
    const notice = find('[role="status"]');
    message(find(".error"), "");
    message(notice, "");
    const current = controller = new AbortController();
    const signal = AbortSignal.any([current.signal, AbortSignal.timeout(60000)]);
    try {
      const ids = pending.map(job => job.id);
      const { deleted, failed } = await request(api + "/delete", { signal, payload: { ids } });
      signal.throwIfAborted();
      if (deleted.includes(logJob?.id)) showLog(null);
      selected = new Set(failed);
      notice.classList.toggle("monitor-warning", !!failed.length);
      message(notice, "Удалено заданий — " + deleted.length + "." +
        (failed.length ? " Не удалось удалить — " + failed.length + "." : ""));
    } catch (error) {
      if (!current.signal.aborted) {
        notice.classList.add("monitor-warning");
        message(notice, "Проверьте результат удаления. " + (signal.aborted ? "Сервер не ответил вовремя." : errorText(error)));
      }
    } finally {
      if (current === controller) {
        controller = null;
        setDeleting(false);
        dialog.close();
        void refresh();
      }
    }
  }

  function activate() {
    if (timer) return;
    if (!dialog) mount();
    timer = setInterval(() => { updateTime(); void refresh(offset, true); }, 1000);
    resize.observe(output);
    void refresh();
  }

  function deactivate() {
    resize.disconnect();
    clearInterval(timer);
    timer = null;
    controller?.abort();
    controller = null;
    dialog?.close();
    if (deleting) setDeleting(false);
    loading = false;
    pending = [];
  }

  function clear() {
    deactivate();
    root.replaceChildren();
    output = table = body = dialog = follow = logPanel = queue = null;
    running = logJob = cursor = null;
    needsLog = truncated = iterations = false;
    text = "";
    jobs = [];
    selected = new Set();
    offset = 0;
    hasNext = false;
  }

  clear();
  return { activate, deactivate, clear };
}
