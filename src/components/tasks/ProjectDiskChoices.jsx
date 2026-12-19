import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { diskLabel, findProjectDisk, readRecentProjectDisks, renameProjectDisk, watchProjectDisk }
  from "../../services/projectDiskAccessService.js";

export function ProjectDiskChoices(props) {
  let picker, renameDialog, input, revision = 0;
  const open = createMemo(() => props.open);
  const busy = createMemo(() => props.busy);
  const picked = createMemo(() => props.picked);
  const diskHandle = createMemo(() => props.disk);
  const [recent, setRecent] = createSignal([]);
  const [current, setCurrent] = createSignal(null);
  const [editing, setEditing] = createSignal(null);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  const showRecent = () => !picked() && recent().length > 0;
  const diskButton = number => picker.closest("dialog").querySelector(
    number ? `[data-disk-number="${number}"]` : "[data-disk-number]");
  const preferred = () => (showRecent() && diskButton()) || picker;

  async function refresh() {
    if (!open()) return;
    const request = ++revision, disk = diskHandle();
    const items = await readRecentProjectDisks().catch(() => []);
    const selected = await findProjectDisk(items, disk);
    if (request !== revision) return;
    setCurrent(selected);
    // Не перерисовываем неизменившиеся кнопки при возврате из окна Windows.
    const previous = recent();
    if (items.length === previous.length && items.every((item, index) =>
      item.number === previous[index].number && item.alias === previous[index].alias)) return;
    const active = document.activeElement;
    const number = active?.dataset?.diskNumber;
    const firstLoad = !previous.length;
    setRecent(items);
    if (!busy() && !picked() && !editing() && (number || (firstLoad && active === picker))) {
      (diskButton(number) || preferred()).focus();
    }
  }

  onMount(() => {
    const stop = watchProjectDisk(refresh, window, true);
    window.addEventListener("focus", refresh);
    onCleanup(() => { ++revision; stop(); window.removeEventListener("focus", refresh); });
  });
  createEffect(() => {
    if (!open() || busy()) return;
    if (!picked()) untrack(preferred).focus();
    void refresh();
  });

  function edit(item) {
    setEditing(item);
    setError("");
    input.value = diskLabel(item);
    renameDialog.showModal();
    input.select();
  }
  function finishEditing() {
    const number = editing()?.number;
    renameDialog.close();
    setEditing(null);
    if (!picked()) (diskButton(number) || preferred()).focus();
  }
  async function saveName(event) {
    event.preventDefault();
    if (saving()) return;
    setSaving(true);
    try {
      await renameProjectDisk(editing().handle, input.value);
      await refresh();
      finishEditing();
    } catch (reason) {
      setError(reason.message || "Не удалось сохранить подпись диска.");
      input.focus();
    } finally { setSaving(false); }
  }
  return <>
    <Show when={showRecent()}>
      <div class="task-access-recent" role="group" aria-labelledby="recent-disks-title">
        <div id="recent-disks-title">Ранее выбранные диски</div>
        <div class="task-access-disks">
          <For each={recent()}>{item =>
            <div class="project-disk-pair">
              <button type="button" disabled={busy()} data-disk-number={item.number}
                title={`Диск ${item.number}`} onClick={() => props.onPick(item.handle)}>
                {diskLabel(item)}
              </button>
              <button type="button" class="project-disk-edit" disabled={busy()}
                title="Переименовать" aria-label={`Переименовать «${diskLabel(item)}»`} onClick={() => edit(item)}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  stroke-width="2" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 21l5-1 13-13-4-4L4 16zM14 6l4 4"/>
                </svg>
              </button>
            </div>
          }</For>
        </div>
      </div>
    </Show>
    <div class="task-access-row task-disk-dialog-row">
      <button ref={picker} type="button" onClick={() => props.onPick(null)} disabled={busy() || picked()}>
        {showRecent() ? "Другой диск…" : "Выбрать диск с проектами"}
      </button>
      <Show when={picked() || diskHandle()} fallback={
        <p class="task-access-hint">В окне Windows выберите корень диска (например, <b>D:\</b>) и нажмите «Выбор папки».</p>
      }>
        <div class="task-access-location">
          <Show when={current()}>{item => <>
            <b>{diskLabel(item())}</b>{" "}
            <Show when={picked()}>
              <button class="project-disk-rename" type="button" disabled={busy()} onClick={() => edit(item())}>Переименовать</button>
            </Show>
          </>}</Show>
          <p>Выбрано каталогов: {props.count}</p>
        </div>
      </Show>
    </div>
    <dialog ref={renameDialog} class="project-disk-name" aria-labelledby="project-disk-name-title"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!saving()) finishEditing(); }}>
      <form onSubmit={saveName}>
        <label id="project-disk-name-title" for="project-disk-name-input">Подпись диска {editing()?.number}</label>
        <input ref={input} id="project-disk-name-input" maxlength="40" autocomplete="off" placeholder="Например, D:" />
        <p>Подпись общая для Editor и Viewer. Оставьте поле пустым, чтобы вернуть «Диск {editing()?.number}».</p>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <div>
          <button type="button" disabled={saving()} onClick={finishEditing}>Отмена</button>
          <button type="submit" disabled={saving()}>Сохранить</button>
        </div>
      </form>
    </dialog>
  </>;
}
