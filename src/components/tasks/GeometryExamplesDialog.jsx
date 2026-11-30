import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { examples, geometryAsset } from "../../services/geometryPreparation.js";

export function GeometryExamplesDialog(props) {
  let dialog;
  const [index, setIndex] = createSignal(props.activeIndex);
  const sample = () => examples[props.mode]?.[index()];

  onMount(() => dialog.showModal());
  onCleanup(() => { if (dialog.open) dialog.close(); });

  function close() {
    dialog.close();
    props.onClose();
  }

  return (
    <dialog
      ref={dialog}
      class="geometry-examples-dialog"
      aria-labelledby="geometry-examples-title"
      onCancel={(event) => { event.preventDefault(); close(); }}
    >
      <header>
        <h2 id="geometry-examples-title">Примеры</h2>
        <button type="button" aria-label="Закрыть примеры" title="Вернуться в исходную панель с её текущими настройками." onClick={close}>×</button>
      </header>
      <div class="sketch-request-content">
        <label>
          Пример
          <select title="Выберите пример для просмотра. Текущий исходник в основной панели изменится после нажатия «Применить»." value={index()} onChange={(event) => setIndex(Number(event.currentTarget.value))}>
            <option value="-1" selected={index() === -1}>Свои файлы</option>
            <For each={examples[props.mode]}>
              {(item, i) => <option value={i()} selected={index() === i()}>{item.label}</option>}
            </For>
          </select>
        </label>
        <Show when={sample()} fallback={
          <Show when={props.activeIndex < 0}>
            <For each={props.files}>
              {(item) => <p><a href={item.url} download={item.file.name} title="Скачать копию исходного файла, выбранного в основной панели.">{item.file.name}</a></p>}
            </For>
          </Show>
        }>
          {(selected) => (
            <>
              <Show when={selected().description}><p>{selected().description}</p></Show>
              <Show when={selected().reference}>{(reference) =>
                <p class="geometry-example-reference">
                  <a href={geometryAsset(reference().file)} download title="Скачать контрольное задание для сопоставления с результатом построения. Параметры основной панели остаются доступными отдельно.">
                    {props.mode === "direct" ? "Скачать готовое задание CLARK (ZIP)" : "Скачать контрольное задание CLARK для примера"}
                  </a>
                  {" "}
                  <span class="geometry-example-attribution">{reference().description}</span>
                </p>
              }</Show>
              <p><a href={geometryAsset(selected().file)} download={selected().file} title="Скачать исходник выбранного примера. Для загрузки его в панель нажмите «Применить».">{selected().file}</a></p>
              <Show when={selected().file.endsWith(".fem")}>
                <p><a href={geometryAsset("03_CLARK_FEMM_2D.zip")} download title="Скачать материалы FEMM для сравнения исходной постановки и ранее рассчитанных результатов.">Исходные FEM/ANS и проверочные расчёты</a></p>
              </Show>
            </>
          )}
        </Show>
      </div>
      <footer>
        <button type="button" class="sketch-request-primary" title={index() < 0 ? "Открыть режим своих файлов для выбора нового исходника." : "Загрузить исходник и параметры выбранного примера в основную панель. Затем можно изменить параметры и запустить построение."} onClick={() => { props.onApply(index()); close(); }}>
          Применить
        </button>
        <button type="button" class="sketch-request-close" title="Закрыть просмотр примеров и вернуться к прежним файлам и настройкам." onClick={close}>Закрыть</button>
      </footer>
    </dialog>
  );
}
