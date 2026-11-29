import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { validateTaskName } from "../../services/taskDirectoryService.js";
import { createStoredZip } from "../../services/zipStore.js";
import "./SketchRequestDialog.css";

// Experimental path. The old FEMM profile and STEP import remain independent.
export function PlanarImportDialog(props) {
  let dialog, fileInput, epoch = 0;
  const [file,setFile] = createSignal(null), [title,setTitle] = createSignal("");
  const [input,setInput] = createSignal(null), [geom,setGeom] = createSignal(null);
  const [prepared,setPrepared] = createSignal(null), [error,setError] = createSignal("");
  const [busy,setBusy] = createSignal(false), [saving,setSaving] = createSignal(false);
  const [unit,setUnit] = createSignal(""), [selected,setSelected] = createSignal([]);
  const [tolerance,setTolerance] = createSignal("1"), [minEdge,setMinEdge] = createSignal("1");
  const [length,setLength] = createSignal(""), [target,setTarget] = createSignal("5");
  const [ram,setRam] = createSignal("1"), [reserve,setReserve] = createSignal("0.125");
  const [allowOpen,setAllowOpen] = createSignal(false);
  const numeric = v => String(v).trim() === "" ? NaN : Number(v);
  const dxf = () => /\.dxf$/i.test(file()?.name ?? "");
  function clearPrepared() { const old=prepared(); if(old) URL.revokeObjectURL(old.url); setPrepared(null); }
  function reset() {
    epoch++;setBusy(false);clearPrepared();setInput(null);setGeom(null);setSelected([]);
    setError("");setFile(null);setTitle("");setUnit("");setLength("");setAllowOpen(false);
    if(fileInput) fileInput.value="";
  }
  function invalidateGeometry() { epoch++;clearPrepared();setGeom(null);setError(""); }
  function invalidateTask() { epoch++;clearPrepared();setError(""); }
  createEffect(() => {
    const open=props.open;
    untrack(() => { if(open && !dialog.open) { reset();dialog.showModal(); }
      else if(!open && dialog.open) { reset();dialog.close(); } });
  });
  onCleanup(() => { epoch++;clearPrepared(); });
  function replaceFile(event) {
    const chosen=event.currentTarget.files?.[0];reset();
    if(!chosen) return;
    if(!/\.(fem|ans|dxf)$/i.test(chosen.name)||!chosen.size||chosen.size>24*1024**2) {setError("Выберите непустой FEM, ANS или ASCII DXF до 24 МиБ.");return;}
    setFile(chosen);setTitle(chosen.name.replace(/\.[^.]+$/, ""));
  }
  async function run(action) {
    const id=++epoch;setBusy(true);setError("");
    try { await action(() => id===epoch && props.open); }
    catch(e) { if(id===epoch) setError(e.message); }
    finally { if(id===epoch) setBusy(false); }
  }
  async function read() {
    clearPrepared();setGeom(null);setInput(null);setSelected([]);setAllowOpen(false);
    await run(async current => {
      const service=await import("../../services/planarImport2D/task.js");
      const src=await file().text();if(!current())return;
      const value=service.readPlanarSource(src,file().name,{unitMm:unit().trim()?numeric(unit()):undefined});
      if(!current())return;setInput(value);setLength(value.model.depth?String(value.model.depth):"");
    });
  }
  async function buildGeometry() {
    clearPrepared();setGeom(null);
    await run(async current => {
      const service=await import("../../services/planarImport2D/task.js");if(!current())return;
      const g=service.preparePlanarGeometry(input(),{tolerance:numeric(tolerance()),minEdge:numeric(minEdge()),selectedFaces:selected()});
      if(!current())return;setGeom(g);
    });
  }
  async function buildTask() {
    clearPrepared();
    await run(async current => {
      const name=validateTaskName(title().trim());
      const service=await import("../../services/planarImport2D/task.js");if(!current())return;
      const result=await service.buildPlanarTask(geom(),{lengthX:numeric(length()),targetEdge:numeric(target()),ramGiB:numeric(ram()),reserveGiB:numeric(reserve()),allowOpenBoundary:allowOpen()});
      if(!current())return;
      const zip=createStoredZip(result.entries.map(e=>({...e,name:name+"/"+e.name})));
      setPrepared({...result,url:URL.createObjectURL(zip),filename:name+".zip"});
    });
  }
  async function save() {
    if(!prepared()||saving())return;setSaving(true);setError("");
    try {await props.onSaveTask(title().trim(),prepared().entries);props.onClose();}
    catch(e){setError(e.message);}finally{setSaving(false);}
  }
  const locked=()=>busy()||saving();
  const geometryField=(label,value,update)=><label>{label}<input type="number" step="any" value={value()} disabled={locked()} onInput={e=>{invalidateGeometry();update(e.currentTarget.value);}}/></label>;
  const taskField=(label,value,update)=><label>{label}<input type="number" step="any" value={value()} disabled={locked()} onInput={e=>{invalidateTask();update(e.currentTarget.value);}}/></label>;
  return <dialog ref={dialog} class="sketch-request-dialog" aria-labelledby="planar-import-title" onCancel={e=>{e.preventDefault();if(!locked())props.onClose();}}>
    <header><h2 id="planar-import-title">Прямой импорт 2D-A модели (экспериментальный)</h2><button type="button" disabled={locked()} onClick={props.onClose} aria-label="Закрыть">×</button></header>
    <div class="sketch-request-content">
      <p>Плоская магнитостатика FEMM 4.0, ASCII DXF. Сечения строятся независимо от FEM-сетки. Результат ANS сохраняется как внешний эталон, не как результат Solver. Рабочие сечения, зазоры и физику необходимо проверить.</p>
      <label>Название задания<input value={title()} maxLength={120} disabled={locked()} onInput={e=>{invalidateTask();setTitle(e.currentTarget.value);}}/></label>
      <label>Файл модели<input ref={fileInput} type="file" accept=".fem,.ans,.dxf" disabled={locked()} onChange={replaceFile}/></label>
      <Show when={file()}><small>{file().name}</small></Show>
      <Show when={dxf()}><label>DXF: мм на единицу (пусто — по INSUNITS)<input type="number" step="any" value={unit()} disabled={locked()} onInput={e=>{invalidateGeometry();setInput(null);setSelected([]);setUnit(e.currentTarget.value);}}/></label></Show>
      <button type="button" disabled={!file()||locked()} onClick={read}>Прочитать модель</button>
      <Show when={input()}>
        <p>Областей: {input().faces.length}. {input().model.solution?"ANS содержит решение.":"Без эталонного решения."}</p>
        <Show when={!dxf()}>
          <p>До декомпозиции: {input().symmetry.physicalRegions} физических областей, {input().symmetry.representativeRegions} геометрических групп.</p>
          <details><summary>Распознанные симметрии вокруг X</summary>
            <For each={input().symmetry.groups.filter(g=>g.images.length>1)}>{g=><p>Область {g.representative+1}: {g.sym.ls} лок. × {g.sym.as} азим.; шаги {g.sym.yl.toFixed(6)}° / {g.sym.ya.toFixed(6)}°. {g.signedCandidate===-1?"Кандидат знакопеременной связи J (пока не активируется).":""}</p>}</For>
            <For each={input().symmetry.self.filter(s=>s.continuous||s.order>1)}>{s=><p>Область {s.region+1}: {s.continuous?"круговая геометрия":s.order+"-кратная внутренняя симметрия"} — геометрический кандидат (узкие кольцевые сектора Cn, n≥3).</p>}</For>
          </details>
        </Show>
        <Show when={dxf()}><fieldset><legend>Физические области DXF (материалы не назначаются)</legend>
          <For each={input().faces}>{f=><label><input type="checkbox" checked={selected().includes(f.id)} disabled={locked()} onChange={e=>{invalidateGeometry();setSelected(s=>e.currentTarget.checked?[...s,f.id]:s.filter(id=>id!==f.id));}}/>Область {f.id+1}, {f.area.toFixed(3)} мм²</label>}</For>
        </fieldset></Show>
        {geometryField("Геометрический допуск, мм",tolerance,setTolerance)}
        {geometryField("Минимальное ненулевое ребро, мм",minEdge,setMinEdge)}
        <button type="button" disabled={locked()||(dxf()&&!selected().length)} onClick={buildGeometry}>Построить крупные ШГ</button>
      </Show>
      <Show when={geom()}>
        <p>Регулярные секторные области: {geom().partition.acceptedSectors.length}; отклонено: {geom().partition.rejectedSectors.length}.</p>
        <p>KV: {geom().blocks.length}; физических образов: {geom().physicalBlocks.length}; min. качество сечения: {geom().minQuality.toPrecision(3)}. Порог 0.05 — пробный. L &gt; {geom().minLength.toFixed(3)} мм.</p>
        <svg viewBox={`${geom().lo[0]} ${-geom().hi[1]} ${geom().hi[0]-geom().lo[0]} ${geom().hi[1]-geom().lo[1]}`} width="100%" height="240" aria-label="Сечения крупных блоков">
          <For each={geom().physicalBlocks}>{b=><polygon points={b.points.map(p=>`${p[0]},${-p[1]}`).join(" ")} fill={b.quality<.05?"#bd826d":"#9bbbd0"} stroke="#37566b" stroke-width="0.7" vector-effect="non-scaling-stroke"/>}</For>
        </svg>
        <For each={geom().issues}>{message=><p class="sketch-request-error" role="alert">{message}</p>}</For>
        {taskField("Длина X, мм",length,setLength)}{taskField("Целевой шаг ЭО, мм",target,setTarget)}
        {taskField("Рекомендуемая RAM, GiB",ram,setRam)}{taskField("Резерв RAM, GiB",reserve,setReserve)}
        <Show when={input().requiresOpenBoundary}><label><input type="checkbox" checked={allowOpen()} disabled={locked()} onChange={e=>{invalidateTask();setAllowOpen(e.currentTarget.checked);}}/>Подтверждаю замену внешнего A=0 на открытую область CLARK.</label></Show>
        <button type="button" disabled={locked()||!!geom().issues.length||(input().requiresOpenBoundary&&!allowOpen())} onClick={buildTask}>Назначить dp и построить задание</button>
      </Show>
      <Show when={prepared()}><p role="status">{prepared().summary}</p><small>Геометрический черновик. Проверить и сохранить в Editor. ANS не подключён к Viewer.</small></Show>
      <Show when={busy()}><p role="status">Обработка…</p></Show>
      <Show when={error()}><p class="sketch-request-error" role="alert">{error()}</p></Show>
    </div>
    <footer><Show when={prepared()}><a href={prepared().url} download={prepared().filename}>Скачать задание ZIP</a></Show>
      <button type="button" disabled={locked()||!prepared()||!props.project} onClick={save}>Сохранить в проект</button>
      <button type="button" disabled={locked()} onClick={props.onClose}>Закрыть</button></footer>
  </dialog>;
}
