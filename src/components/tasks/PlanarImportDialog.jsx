import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { validateTaskName } from "../../services/taskDirectoryService.js";
import { createStoredZip } from "../../services/zipStore.js";
import { examples, fetchGeometryAsset } from "../../services/geometryPreparation.js";
import defaults from "../../services/geometryTaskDefaults.json" with { type: "json" };
import { machinePositions } from "../../services/planarImport2D/machineProfile.js";
import { GeometryExamplesDialog } from "./GeometryExamplesDialog.jsx";
import "./SketchRequestDialog.css";

export function PlanarImportDialog(props) {
  let dialog, fileInput, cancelGeometry, epoch = 0;
  const [file,setFile] = createSignal(null), [title,setTitle] = createSignal("");
  const [input,setInput] = createSignal(null), [geom,setGeom] = createSignal(null);
  const [prepared,setPrepared] = createSignal(null), [error,setError] = createSignal("");
  const [busy,setBusy] = createSignal(false), [saving,setSaving] = createSignal(false);
  const [unit,setUnit] = createSignal(""), [selected,setSelected] = createSignal([]);
  const [tolerance,setTolerance] = createSignal("1"), [minEdge,setMinEdge] = createSignal("1");
  const [length,setLength] = createSignal(""), [target,setTarget] = createSignal("5");
  const [ram,setRam] = createSignal("1"), [reserve,setReserve] = createSignal("0.125");
  const [allowOpen,setAllowOpen] = createSignal(false);
  const [control,setControl]=createSignal(true), [pairs,setPairs]=createSignal([]), [profile,setProfile]=createSignal("auto");
  const [localFaces,setLocalFaces]=createSignal([]);
  const [areaPercent,setAreaPercent]=createSignal("0.10"), [localArea,setLocalArea]=createSignal("0.35");
  const [gapTolerance,setGapTolerance]=createSignal("0.25"), [computing,setComputing]=createSignal(false);
  const [machineType,setMachineType]=createSignal("general"), [execution,setExecution]=createSignal("rotating");
  const [rotor,setRotor]=createSignal("inner"), [mainPair,setMainPair]=createSignal(0);
  const [angles,setAngles]=createSignal(machinePositions.join(" ")), [dimension,setDimension]=createSignal("1");
  const [preview,setPreview]=createSignal(null), [layout,setLayout]=createSignal("compact");
  const [examplesOpen,setExamplesOpen]=createSignal(false), [sampleIndex,setSampleIndex]=createSignal(-1);
  const [tau64,setTau64]=createSignal(String(defaults.conrab[1].TAU));
  const numeric = v => String(v).trim() === "" ? NaN : Number(v);
  const dxf = () => /\.dxf$/i.test(file()?.name ?? "");
  function clearPrepared() { const old=prepared(); if(old) URL.revokeObjectURL(old.url); setPrepared(null); }
  function reset(clearFileInput=true) {
    epoch++;cancelGeometry?.();setBusy(false);clearPrepared();setInput(null);setGeom(null);setSelected([]);setPairs([]);setLocalFaces([]);
    setError("");setFile(null);setTitle("");setUnit("");setLength("");setAllowOpen(false);
    setPreview(null);setLayout("compact");setMachineType("general");setExecution("rotating");setRotor("inner");setMainPair(0);
    setSampleIndex(-1);setTau64(String(defaults.conrab[1].TAU));
    setControl(true);setProfile("auto");setAreaPercent("0.10");setLocalArea("0.35");setGapTolerance("0.25");
    setTolerance("1");setMinEdge("1");setTarget("5");setRam("1");setReserve("0.125");
    setAngles(machinePositions.join(" "));setDimension("1");
    if(clearFileInput && fileInput) fileInput.value="";
  }
  function invalidateGeometry() { epoch++;clearPrepared();setGeom(null);setPreview(null);setError(""); }
  function invalidateTask() { epoch++;clearPrepared();setError(""); }
  createEffect(() => {
    const open=props.open;
    untrack(() => { if(open && !dialog.open) { reset();dialog.showModal(); }
      else if(!open && dialog.open) { setExamplesOpen(false);reset();dialog.close(); } });
  });
  onCleanup(() => { epoch++;cancelGeometry?.();clearPrepared(); });
  function replaceFile(event) {
    const chosen=event.currentTarget.files?.[0];
    if(!chosen) return;
    reset(false);
    if(!/\.(fem|ans|dxf)$/i.test(chosen.name)||!chosen.size||chosen.size>24*1024**2) {fileInput.value="";setError("Выберите непустой FEM, ANS или ASCII DXF до 24 МиБ.");return;}
    setFile(chosen);setTitle(chosen.name.replace(/\.[^.]+$/, ""));
  }
  async function run(action) {
    const id=++epoch;setBusy(true);setError("");
    try { await action(() => id===epoch && props.open); }
    catch(e) { if(id===epoch) setError(e.message); }
    finally { if(id===epoch) setBusy(false); }
  }
  async function read() {
    clearPrepared();setGeom(null);setPreview(null);setInput(null);setSelected([]);setPairs([]);setMainPair(0);setLocalFaces([]);setAllowOpen(false);
    await run(current => readFile(file(),current));
  }
  async function readFile(chosen,current) {
    const [service,source]=await Promise.all([import("../../services/planarImport2D/task.js"),chosen.text()]);
    if(!current())return;
    const value=service.readPlanarSource(source,chosen.name,{unitMm:unit().trim()?numeric(unit()):undefined});
    setInput(value);
    suggestPair();
    setLength(value.model.depth?String(value.model.depth):"");
  }
  async function applyExample(index) {
    if(index<0 && sampleIndex()<0)return;
    reset();
    if(index<0)return;
    const sample=examples.planar2da[index];
    await run(async current=>{
      const response=await fetchGeometryAsset(sample.file);
      const blob=await response.blob();
      if(!current())return;
      const chosen=new File([blob],sample.file);
      const selection=new DataTransfer();
      selection.items.add(chosen);
      fileInput.files=selection.files;
      setFile(chosen);setTitle(sample.title);setSampleIndex(index);
      setMachineType("rotating");setExecution(sample.machine.type);setRotor(sample.machine.rotor);
      setDimension(String(sample.machine.dimensionTolerance));setLayout(sample.layout);
      setTolerance(String(sample.tolerance));setMinEdge(String(sample.minEdge));
      setTarget(String(sample.grid.targetEdge));setRam(String(sample.grid.ramGiB));setReserve(String(sample.grid.reserveGiB));
      setProfile(sample.controls.profile);setAreaPercent(String(sample.controls.areaPercent));
      setLocalArea(String(sample.controls.localAreaPercent));setGapTolerance(String(sample.controls.gapTolerance));
      setTau64(String(sample.tau64));
      await readFile(chosen,current);
    });
  }
  const physicalFaces=()=>input()?.faces.filter(f=>dxf()?selected().includes(f.id):!["air","hole"].includes(f.kind))??[];
  function suggestPair() {
    const faces=physicalFaces(),magnetic=faces.filter(f=>f.kind==="magnetic");
    const candidate=magnetic.length===2?magnetic:faces;
    setMainPair(0);setPairs(candidate.length===2?[candidate.map(f=>f.id)]:[]);
  }
  function selectDxfFace(id,checked) {
    invalidateGeometry();
    setSelected(s=>checked?[...s,id]:s.filter(k=>k!==id));
    const kept=pairs().filter(pair=>pair.every(k=>selected().includes(k)));
    if(!kept.length && selected().length===2) suggestPair();
    else {setMainPair(Math.max(0,kept.indexOf(pairs()[mainPair()])));setPairs(kept);}
  }
  function changePair(i,k,value) {
    invalidateGeometry();
    setPairs(rows=>rows.map((row,j)=>j===i?row.map((old,x)=>x===k?value:old):row));
  }
  function inWorker(source,options,previewOnly=false) {
    return new Promise((resolve,reject)=>{
      const worker=new Worker(new URL("../../workers/planarImportGeometry.worker.js",import.meta.url),{type:"module"});
      const finish=(action,value)=>{
        worker.terminate();
        if(cancelGeometry===cancel) {cancelGeometry=null;setComputing(false);}
        action(value);
      };
      const cancel=()=>finish(reject,new Error("Построение прервано."));
      cancelGeometry=cancel;setComputing(true);
      worker.onmessage=({data})=>data.error?finish(reject,new Error(data.error)):finish(resolve,previewOnly?data.preview:{input:source,...data.geometry});
      worker.onerror=e=>finish(reject,new Error(e.message||"Не удалось запустить построение геометрии."));
      worker.onmessageerror=()=>finish(reject,new Error("Не удалось прочитать результат построения."));
      try {worker.postMessage({input:source,options,preview:previewOnly});} catch(e) {finish(reject,e);}
    });
  }
  async function buildGeometry(previewOnly=false) {
    if(previewOnly && geom()?.machine) return;
    if(!previewOnly) {clearPrepared();setGeom(null);}
    await run(async current=>{
      const options={tolerance:numeric(tolerance()),minEdge:numeric(minEdge()),selectedFaces:selected(),layout:layout(),
        grid:{targetEdge:numeric(target()),ramGiB:numeric(ram()),reserveGiB:numeric(reserve())}};
      if(control()) options.controls={pairs:pairs(),localFaces:localFaces(),profile:profile(),areaPercent:numeric(areaPercent()),
        localAreaPercent:numeric(localArea()),gapTolerance:numeric(gapTolerance())};
      if(machineType()==="rotating") options.machine={type:execution(),rotor:rotor(),pair:mainPair(),
        angles:angles().trim()?angles().trim().split(/\s+/).map(Number):[],dimensionTolerance:numeric(dimension())};
      const value=await inWorker(input(),options,previewOnly);
      if(current()) {if(previewOnly)setPreview(value);else {setGeom(value);setPreview(null);}}
    });
  }
  async function buildTask() {
    clearPrepared();
    await run(async current => {
      const name=validateTaskName(title().trim());
      const service=await import("../../services/planarImport2D/task.js");if(!current())return;
      const result=await service.buildPlanarTask(geom(),{lengthX:numeric(length()),targetEdge:numeric(target()),ramGiB:numeric(ram()),reserveGiB:numeric(reserve()),allowOpenBoundary:allowOpen(),tau64:numeric(tau64())});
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
  const invalidPair=()=>control()&&(pairs().some(p=>p.includes(-1)||p[0]===p[1])||
    (machineType()==="rotating"&&!pairs()[mainPair()]));
  const targetHint = "Целевая длина ребра ЭО в плоскости YZ, в мм. Фактический шаг учитывает форму, совпадение узлов и доступную память. Сравните его с наибольшим ребром в отчёте.";
  const ramHint = "Общий бюджет в ГиБ на матрицу и резерв. Матрица оценивается в Float32 для обоих режимов расчёта. Больший бюджет допускает более мелкую сетку.";
  const reserveHint = "Часть общего бюджета в ГиБ для остальных данных и работы решателя. Допустим ноль. Резерв должен быть меньше общего бюджета.";
  const geometryField=(label,value,update,hint)=><label>{label}<input title={hint} type="number" step="any" value={value()} disabled={locked()} onInput={e=>{invalidateGeometry();update(e.currentTarget.value);}}/></label>;
  const taskField=(label,value,update,hint)=><label>{label}<input title={hint} type="number" step="any" value={value()} disabled={locked()} onInput={e=>{invalidateTask();update(e.currentTarget.value);}}/></label>;
  return <dialog ref={dialog} class="sketch-request-dialog" aria-labelledby="planar-import-title" onCancel={e=>{e.preventDefault();if(!locked())props.onClose();}}>
    <header><h2 id="planar-import-title">Процедурный импорт 2D-A</h2><button type="button" disabled={locked()} onClick={props.onClose} aria-label="Закрыть" title="Закрыть панель импорта. Перед закрытием скачайте задание или сохраните его в проект.">×</button></header>
    <div class="sketch-request-content">
      <p>Выберите плоскую модель FEMM или контуры DXF. Редактор построит крупные ШГ по границам областей и подберёт разбиение на ЭО. Исходный ANS сохраняется для сравнения с FEMM.</p>
      <div class="geometry-request-fields">
        <div class="geometry-title-heading">
          <label for="planar-task-name">Название задания</label>
          <button type="button" class="geometry-examples-trigger" aria-haspopup="dialog" title="Выбрать исходный FEMM и параметры для воспроизводимого построения. Оба примера ТВВ-320 строятся из одного сечения." disabled={locked()} onClick={()=>setExamplesOpen(true)}>примеры</button>
        </div>
        <input id="planar-task-name" title="Имя каталога задания в проекте и в ZIP. Задайте другое имя, чтобы сохранить несколько вариантов одной модели." value={title()} maxLength={120} disabled={locked()} onInput={e=>{invalidateTask();setTitle(e.currentTarget.value);}}/>
        <label for="planar-source-file">Файл модели</label>
        <input id="planar-source-file" title="Один файл до 24 МиБ. В FEM и ANS читается модель FEMM. В ASCII DXF поддерживаются LINE, ARC, CIRCLE и LWPOLYLINE." ref={fileInput} type="file" accept=".fem,.ans,.dxf" disabled={locked()} onChange={replaceFile}/>
      </div>
      <Show when={dxf()}><label>DXF: мм на единицу (пусто — по INSUNITS)<input title="Введите число миллиметров в одной единице DXF. Пустое поле использует единицы из заголовка. Если единицы отсутствуют, укажите масштаб вручную." type="number" step="any" value={unit()} disabled={locked()} onInput={e=>{invalidateGeometry();setInput(null);setSelected([]);setUnit(e.currentTarget.value);}}/></label></Show>
      <button type="button" disabled={!file()||locked()} onClick={read} title="Прочитать модель, восстановить замкнутые контуры и проверить исходные области. После чтения станут доступны параметры построения.">Прочитать модель</button>
      <Show when={input()}>
        <p>Областей: {input().faces.length}. {input().model.solution?"ANS содержит решение.":"Без эталонного решения."}</p>
        <Show when={!dxf()}><p>Физических областей {physicalFaces().length}.</p></Show>
        <Show when={dxf()}><fieldset><legend>Физические области DXF (материалы не назначаются)</legend>
          <For each={input().faces}>{f=><label><input type="checkbox" checked={selected().includes(f.id)} title="Включить область DXF в задание как физическое тело. Назначьте материал и возбуждение при редактировании подготовленной модели." disabled={locked()} onChange={e=>selectDxfFace(f.id,e.currentTarget.checked)}/>Область {f.id+1}, {f.area.toFixed(3)} мм²</label>}</For>
        </fieldset></Show>
        {geometryField("Геометрический допуск, мм",tolerance,setTolerance,"Предельное геометрическое отклонение при замене дуг отрезками, в мм. Меньшее значение обычно требует больше сторон. Для ширины рабочего зазора есть отдельный допуск.")}
        {geometryField("Минимальное ненулевое ребро, мм",minEdge,setMinEdge,"Минимальная допустимая длина ненулевого ребра крупного блока, в мм. Слишком большое значение может исключить варианты в узких деталях.")}
        <label>Тип конструкции<select value={machineType()} title="Общая геометрия обрабатывает заданные контуры. Для машины с радиальным зазором добавляются роли ротора и статора, распознавание пазов и проверка зазора при повороте." disabled={locked()} onChange={e=>{
          invalidateGeometry();setMachineType(e.currentTarget.value);setLayout(machineType()==="rotating"?"structured":"compact");if(machineType()==="rotating")setControl(true);
        }}><option value="general">Общая геометрия</option><option value="rotating">Электрическая машина общего типа</option></select></label>
        <label>Построение сетки<select value={layout()} title="Структурированный вариант согласует деления общих и зеркальных сторон. Компактный отдаёт приоритет меньшему числу записей KV. Сравните форму и количество ЭО." disabled={locked()} onChange={e=>{invalidateGeometry();setLayout(e.currentTarget.value);}}>
          <option value="structured">С сохранением симметрии контура</option><option value="compact">Минимум KV (исходный вариант)</option>
        </select></label>
        <Show when={layout()==="structured"}>
          {geometryField("Целевой шаг ЭО, мм",target,setTarget,targetHint)}
          {geometryField("Рекомендуемая RAM, GiB",ram,setRam,ramHint)}{geometryField("Резерв RAM, GiB",reserve,setReserve,reserveHint)}
        </Show>
        <Show when={machineType()==="rotating"}><fieldset>
          <legend>Машина с радиальным зазором</legend>
          <label>Исполнение<select value={execution()} title="Выберите исполнение машины для анализа зубцов, пазов и беспазовых участков. Отдельный профиль предусмотрен для неявнополюсного ротора с обмоткой возбуждения." disabled={locked()} onChange={e=>{invalidateGeometry();setExecution(e.currentTarget.value);}}>
            <option value="rotating">Без уточнения</option><option value="round-wound">Синхронная с неявнополюсным ротором и обмоткой возбуждения</option>
          </select></label>
          <label>Положение ротора<select value={rotor()} title="Укажите сторону основного рабочего зазора, с которой находится ротор. От выбора зависят роли областей и проверка поворота." disabled={locked()} onChange={e=>{invalidateGeometry();setRotor(e.currentTarget.value);}}>
            <option value="inner">Внутренний ротор</option><option value="outer">Наружный ротор</option>
          </select></label>
          <Show when={pairs().length>1}><label>Основной рабочий зазор<select value={mainPair()} title="Выберите пару областей, разделяющих ротор и статор. По ней определяются геометрия машины и линия наблюдения в зазоре." disabled={locked()} onChange={e=>{invalidateGeometry();setMainPair(Number(e.currentTarget.value));}}>
            <For each={pairs()}>{(p,i)=><option value={i()}>№ {i()+1} · {p.map(k=>k<0?"?":k+1).join(" / ")}</option>}</For>
          </select></label></Show>
          {geometryField("Допуск размеров зубца, устья и ярма, мм",dimension,setDimension,"Допустимое отклонение линейных размеров зубцов, устьев пазов и ярма от исходного контура, в мм.")}
          <label>Механические углы, ° <input value={angles()} title="Механические положения ротора в градусах для проверки зазора. Введите углы через пробел. Положение 0° включается всегда." disabled={locked()} onInput={e=>{invalidateGeometry();setAngles(e.currentTarget.value);}}/></label>
          <small>Введите углы через пробел. Угол 0° включается всегда.</small>
        </fieldset></Show>
        <fieldset>
          <legend><label><input type="checkbox" checked={control()} title="Проверять площади и абсолютную ширину выбранных зазоров при подборе аппроксимации. Для режима машины этот контроль обязателен." disabled={locked()||machineType()==="rotating"} onChange={e=>{invalidateGeometry();setControl(e.currentTarget.checked);}}/>Контроль зазоров и площадей</label></legend>
          <Show when={control()}>
            <label>Вариант аппроксимации<select value={profile()} title="Автоподбор сравнивает допустимые схемы аппроксимации дуг. Можно явно выбрать уточнение внешней поверхности, согласованные границы, хорды или равноплощадные свободные дуги." disabled={locked()} onChange={e=>{invalidateGeometry();setProfile(e.currentTarget.value);}}>
              <option value="auto">{layout()==="structured"?"Автоподбор по форме ЭО":"Автоподбор по числу KV"}</option>
              <option value="gap">Уточнённая внешняя поверхность</option>
              <option value="balanced">Согласованные границы</option>
              <option value="chords">Хорды на свободных границах</option>
              <option value="area">Равноплощадные свободные дуги</option>
            </select></label>
            {geometryField("Допуск площади области, %",areaPercent,setAreaPercent,"Максимальная абсолютная величина относительной ошибки площади физической области. Вводите проценты от площади исходного контура. Значение 0,1 означает одну десятую процента.")}
            {geometryField("Допуск площади паза или локальной области, %",localArea,setLocalArea,"Отдельный допуск площади паза или выбранной локальной области, в процентах. Локальные ошибки могут компенсироваться в суммарной площади материала.")}
            {geometryField("Допуск ширины рабочего зазора, мм",gapTolerance,setGapTolerance,"Предельное абсолютное отклонение ширины рабочего зазора, в мм. Сравните в отчёте минимальное расстояние и оценку изменения ширины между выбранными областями.")}
            <details><summary title="Раскрыть список контуров для индивидуальной проверки относительной ошибки площади.">Дополнительные области для контроля площади</summary>
              <label>Области исходной модели<select multiple size="5" title="Выберите области, для которых нужно соблюдать локальный допуск площади. Ошибка каждой появится в отчёте отдельно." disabled={locked()} onChange={e=>{
                invalidateGeometry();setLocalFaces(Array.from(e.currentTarget.selectedOptions,o=>Number(o.value)));
              }}><For each={input().faces}>{f=><option value={f.id} selected={localFaces().includes(f.id)}>№ {f.id+1} {f.material?.name??""} · {f.area.toFixed(3)} мм²</option>}</For></select></label>
            </details>
            <small>Выберите пары физических областей. Для каждой пары сохраняется минимальное расстояние. При пустом списке проверяются площади областей.</small>
            <For each={pairs().map((_,i)=>i)}>{i=><div>
              <For each={[0,1]}>{k=><label>{k===0?"Первая область":"Вторая область"}
                <select disabled={locked()} value={pairs()[i]?.[k]??-1} title="Укажите физическую область по одну сторону зазора. Для второй стороны выберите другую область, с которой нужно сравнить расстояние." onChange={e=>changePair(i,k,Number(e.currentTarget.value))}>
                  <option value="-1">Выбрать область</option>
                  <For each={physicalFaces()}>{f=><option value={f.id} selected={pairs()[i]?.[k]===f.id}>№ {f.id+1} {f.material?.name??""}</option>}</For>
                </select></label>}</For>
              <button type="button" disabled={locked()} onClick={()=>{invalidateGeometry();setMainPair(0);setPairs(rows=>rows.filter((_,j)=>j!==i));}} title="Снять контроль этого зазора. Обе области остаются в исходной геометрии.">Убрать пару</button>
            </div>}</For>
            <button type="button" disabled={locked()||physicalFaces().length<2} onClick={()=>{invalidateGeometry();setPairs(rows=>[...rows,[-1,-1]]);}} title="Добавить пару физических областей. Выберите обе стороны, чтобы сравнить зазор в исходном и аппроксимированном контурах.">Добавить зазор</button>
          </Show>
        </fieldset>
        <Show when={machineType()==="rotating"}><button type="button" disabled={locked()||invalidPair()} onClick={()=>buildGeometry(true)} title="Определить стороны зазора, семейства пазов, группы ротора и статора. Результат можно проверить перед построением крупных ШГ.">Распознать конструкцию</button></Show>
        <Show when={preview()??geom()?.machine}>{m=><MachineDetails model={m()}/>}</Show>
        <button type="button" disabled={locked()||(dxf()&&!selected().length)||invalidPair()} onClick={()=>buildGeometry(false)} title="Построить крупные ШГ по границам физических областей. Отчёт покажет сечение, симметрии и соблюдение выбранных допусков.">Построить крупные ШГ</button>
      </Show>
      <Show when={geom()}>
        <p>После декомпозиции: {geom().partition.totalBlocks} физических ШГ; кольцевые внутренние разрезы приняты в {geom().partition.regions.filter(r=>r.method==='annular-bands').length} областях.</p>
        <Show when={geom().symmetry.enabled}><p>Групп повторяющихся ШГ: {geom().symmetry.repeatingGroups}; отказов упаковки: {geom().symmetry.rejectedGroups.length}. Все источники образов независимы.</p></Show>
        <p>KV: {geom().blocks.length}; физических образов: {geom().physicalBlocks.length}; min. качество сечения: {geom().minQuality.toPrecision(3)}. Порог 0.05 — пробный. L &gt; {geom().minLength.toFixed(3)} мм.</p>
        <Show when={geom().constraints}>{item=><fieldset>
          <legend>Проверка геометрии</legend>
          <p>Выбран вариант «{item().chosen.profile}». Максимальная ошибка площади области {item().chosen.maxAreaPercent.toPrecision(4)}%.</p>
          <For each={item().localRegions}>{r=><small>Область № {r.region}, ошибка площади {r.errorPercent.toPrecision(4)}%.</small>}</For>
          <Show when={item().pockets.length}><p>Проверено пазов {item().pockets.length}. Максимальная ошибка площади паза {item().chosen.maxPocketPercent?.toPrecision(4)}%.</p></Show>
          <Show when={item().trials.length>1}><details><summary title="Сопоставить число записей KV, число физических ШГ с учётом симметрии и оценку ошибки зазора в мм.">Сравнить допустимые варианты</summary>
            <table><thead><tr><th>Вариант</th><th>KV</th><th>Физические ШГ</th><th>Оценка ошибки зазора, мм</th></tr></thead>
              <tbody><For each={item().trials}>{t=><tr><td>{t.profile}</td><td>{t.KV}</td><td>{t.images}</td><td>{item().gaps.length?t.widthBound.toPrecision(4):"—"}</td></tr>}</For></tbody>
            </table></details></Show>
          <For each={item().gaps}>{g=><div>
            <strong>Зазор между областями № {g.regions.join(" и № ")}</strong>
            <p>Минимум в исходнике {g.sourceMinimum.toFixed(5)} мм, после аппроксимации {g.minimum.toFixed(5)} мм.
              Верхняя оценка ошибки {g.kind==="radial"?"радиальной ширины на рабочих дугах":"ширины в параллельных сечениях"} {g.widthErrorBound.toPrecision(4)} мм.</p>
            <Show when={g.sample}>{s=><small>На {s().rays} лучах{ s().workingCount ? ", рабочие дуги до "+s().workingMax.toPrecision(4)+" мм" : "" }{s().openingCount?", через раскрытия до "+s().openingMax.toPrecision(4)+" мм":""}. Пропущено {s().missing}.</small>}</Show>
          </div>}</For>
        </fieldset>}</Show>
        <svg viewBox={`${geom().lo[0]} ${-geom().hi[1]} ${geom().hi[0]-geom().lo[0]} ${geom().hi[1]-geom().lo[1]}`} width="100%" height="240" aria-label="Сечения крупных блоков">
          <title>Сечения физических ШГ после развёртки симметрий. Отрезки показывают места минимального расстояния для выбранных пар.</title>
          <For each={geom().physicalBlocks}>{b=><polygon points={b.points.map(p=>`${p[0]},${-p[1]}`).join(" ")} fill={b.quality<.05?"#bd826d":"#9bbbd0"} stroke="#37566b" stroke-width="0.7" vector-effect="non-scaling-stroke"/>}</For>
          <For each={geom().constraints?.gaps??[]}>{g=><line x1={g.witness[0][0]} y1={-g.witness[0][1]} x2={g.witness[1][0]} y2={-g.witness[1][1]} stroke="#c54418" stroke-width="2.5" vector-effect="non-scaling-stroke"><title>Минимальный зазор {g.minimum.toFixed(5)} мм</title></line>}</For>
        </svg>
        <For each={geom().issues}>{message=><p class="sketch-request-error" role="alert">{message}</p>}</For>
        <Show when={geom().discretization}>{item=><fieldset><legend title="Оценка формы физических ЭО в сечении. Указаны треугольные ячейки, отклонение углов от 90°, вытянутость и согласование узлов общих сторон.">Сетка элементарных объёмов</legend>
          <p>{item().report.physicalEO} ЭО. Треугольных сечений {item().report.grid.all.triangles}.
            Несовпадений узлов общих сторон {item().report.grid.contactMismatches}.</p>
          <p>Максимальное отклонение от 90° {item().report.grid.all.maxSkew.toFixed(2)}°.
            Максимальное отношение сторон {item().report.grid.all.maxAspect.toFixed(2)}.
            Максимальный рост соседних рядов {item().report.grid.all.maxGrowth.toFixed(2)}.</p>
          <p>Наибольшее ребро {item().report.maxEdge.toFixed(2)} мм при целевом шаге {item().report.targetEdge} мм.</p>
          <For each={item().report.grid.bands}>{b=>
            <p>Ярмо области № {b.region}. Проверено лучей {b.rays}, интервалов до дна паза {b.divisions.join(", ")}. {b.ringDivisions.length?"Из них в сплошном кольцевом слое "+b.ringDivisions.join(", ")+".":""}</p>
          }</For>
          <For each={geom().partition.regions.filter(r=>r.method==="structured-machine")}>{r=>
            <p>Область № {r.id+1}. С зеркальной сеткой {r.methodDetail.mirroredSectors} из {r.methodDetail.sectors.length} секторов.</p>
          }</For>
        </fieldset>}</Show>
        {taskField("Длина X, мм",length,setLength,"Продольный размер экструзии в мм. Для чистой 2D-постановки импортёр проверяет минимальную допустимую длину по габаритам сечения. По X задаётся одно деление.")}
        {taskField("TAU для Float64",tau64,setTau64,"Параметр итераций для профиля Float64, больше нуля и не больше единицы. Записывается во вторую строку conrab.txt.")}
        <Show when={layout()==="compact"}>{taskField("Целевой шаг ЭО, мм",target,setTarget,targetHint)}
          {taskField("Рекомендуемая RAM, GiB",ram,setRam,ramHint)}{taskField("Резерв RAM, GiB",reserve,setReserve,reserveHint)}</Show>
        <Show when={input().requiresOpenBoundary}><label><input type="checkbox" checked={allowOpen()} title="На внешней границе FEMM задано A=0. CLARK рассматривает открытое пространство. Подтвердите применимость этой замены для вашей задачи." disabled={locked()} onChange={e=>{invalidateTask();setAllowOpen(e.currentTarget.checked);}}/>Подтверждаю замену внешнего A=0 на открытую область CLARK.</label></Show>
        <button type="button" disabled={locked()||!!geom().issues.length||(input().requiresOpenBoundary&&!allowOpen())} onClick={buildTask} title="Назначить внутренние деления с учётом шага и памяти, перенести источники и собрать input3XX и DOCS. Готовое задание можно записать в проект или скачать.">Назначить dp и построить задание</button>
      </Show>
      <Show when={prepared()}><p role="status">{prepared().summary}</p><small>Геометрический черновик. Проверить и сохранить в Editor. ANS не подключён к Viewer.</small></Show>
      <Show when={busy()}><p role="status">Обработка…</p></Show>
      <Show when={computing()}><button type="button" onClick={()=>cancelGeometry?.()} title="Остановить текущее построение. Можно изменить параметры и запустить его заново.">Прервать построение</button></Show>
      <Show when={error()}><p class="sketch-request-error" role="alert">{error()}</p></Show>
    </div>
    <footer><Show when={prepared()}><a href={prepared().url} download={prepared().filename} title="Скачать ZIP с папкой задания, input3XX и отчётом в DOCS. Для переноса распакуйте архив в каталог проекта.">Скачать задание ZIP</a></Show>
      <button type="button" disabled={locked()||!prepared()||!props.project} onClick={save} title="Записать те же файлы в новую папку выбранного локального проекта. Для расчёта откройте, проверьте и сохраните модель в редакторе.">Сохранить в проект</button>
      <button type="button" disabled={locked()} onClick={props.onClose} title="Закрыть панель. Перед выходом скачайте или запишите подготовленное задание.">Закрыть</button></footer>
    <Show when={examplesOpen()}><GeometryExamplesDialog mode="planar2da" activeIndex={sampleIndex()}
      onApply={applyExample} onClose={()=>setExamplesOpen(false)}/></Show>
  </dialog>;
}

function MachineDetails(props) {
  const [highlight,setHighlight]=createSignal("");
  const bound=()=>props.model.sides[1].radius*1.08;
  const center=()=>props.model.sides[1].center;
  const worst=(rows,key)=>Math.max(0,...rows.map(r=>r[key]??0));
  const roleName=role=>role==="rotor"?"Ротор":role==="stator"?"Статор":"Без группы";
  const windingSummary=()=>{
    const groups=new Map();
    for(const w of props.model.windings){
      const name=w.circuit??"Заданная плотность тока", key=JSON.stringify([w.role,name]);
      if(!groups.has(key))groups.set(key,{role:w.role,name,count:0,inSlots:0});
      const row=groups.get(key);row.count++;if(w.slot!==null)row.inSlots++;
    }
    return [...groups.values()];
  };
  const kindName={mouth:"Устье паза",tooth:"Перемычка между пазами",toothRoot:"Зубец у корня",yoke:"От паза до противоположного контура"};
  return <fieldset><legend>Распознанная конструкция</legend>
    <svg width="100%" height="210" viewBox={`${center()[0]-bound()} ${-center()[1]-bound()} ${2*bound()} ${2*bound()}`} aria-label="Положение и семейства пазов">
      <title>Распознанные пазы ротора и статора. Семейство для подсветки выбирается под схемой.</title>
      <For each={props.model.sides}>{s=><g>
        <circle cx={s.center[0]} cy={-s.center[1]} r={s.radius} fill="none" stroke="#89939b" stroke-width="1" vector-effect="non-scaling-stroke"/>
        <For each={s.slots}>{slot=><polyline points={slot.trace.map(p=>p[0]+","+(-p[1])).join(" ")} fill="none" vector-effect="non-scaling-stroke"
          opacity={!highlight()||highlight()===s.role+slot.family?1:0.18} stroke-width="1.5" stroke={s.role==="rotor"?"#aa491e":"#2e6186"}>
          <title>{s.role==="rotor"?"Ротор":"Статор"} · паз {slot.index} · семейство {slot.family}</title>
        </polyline>}</For></g>}</For>
    </svg>
    <label>Выделить семейство<select value={highlight()} title="Подсветить на схеме пазы одного семейства. Выбор влияет только на отображение." onChange={e=>setHighlight(e.currentTarget.value)}>
      <option value="">Все пазы</option><For each={props.model.sides}>{s=><For each={Array.from({length:s.familyCount},(_,i)=>i+1)}>{f=>
        <option value={s.role+f}>{s.role==="rotor"?"Ротор":"Статор"} · {f} ({s.slots.filter(p=>p.family===f).length} пазов)</option>
      }</For>}</For></select></label>
    <For each={props.model.sides}>{s=><p><strong>{s.role==="rotor"?"Ротор":"Статор"}</strong> · область № {s.region}, радиус {s.radius.toFixed(3)} мм, пазов {s.slots.length}.
      {s.pitchDeg!==null?" Обычный шаг "+s.pitchDeg.toFixed(5)+"°, пазы в группах "+s.groups.map(g=>g.length).join(" + ")+".":""}
      {s.exceptionalIntervals.length?" Особые интервалы "+s.exceptionalIntervals.map(x=>x.degrees.toFixed(4)+"°").join(", ")+".":""}</p>}</For>
    <details><summary title="Посмотреть номера исходных областей и назначение токовых областей ротору и статору.">Состав групп элементов</summary><p>Группа 1 · ротор · области {props.model.regions.rotor.join(", ")}</p>
      <p>Группа 2 · статор · области {props.model.regions.stator.join(", ")}</p>
      <Show when={props.model.regions.unassigned.length}><p>Без группы · области {props.model.regions.unassigned.join(", ")}</p></Show>
      <Show when={props.model.windings.length}><table><thead><tr><th>Часть</th><th>Источник FEMM</th><th>Токовых областей</th><th>Из них в пазах</th></tr></thead>
        <tbody><For each={windingSummary()}>{r=><tr><td>{roleName(r.role)}</td><td>{r.name}</td><td>{r.count}</td><td>{r.inSlots}</td></tr>}</For></tbody>
      </table></Show></details>
    <Show when={props.model.comparison}>{c=><>
      <p>При тех же контурах обычная декомпозиция дала {c().baseKV} KV и {c().baseImages} физических ШГ.</p>
      <details><summary title="Показать принятые секторы, число различных форм и дополнительные разрезы широких беспазовых участков.">Разбиение ротора и статора</summary><For each={c().regions}>{r=>
        <p>{roleName(props.model.sides.find(s=>s.region===r.region)?.role)} · область № {r.region}. {r.accepted
          ?"Секторов "+r.accepted.sectors+", различных форм "+r.accepted.families+"."
          :"Выбрана обычная декомпозиция."} {r.accepted?.splitPoles?"Широкие беспазовые интервалы разделены дополнительными лучами.":""}</p>
      }</For></details></>}</Show>
    <Show when={props.model.dimensions}>{rows=><details><summary title="Посмотреть наибольшие отклонения размеров зубцов, устьев пазов и ярма от исходной геометрии, в мм.">Проверка линейных размеров</summary>
      <For each={Object.entries(kindName)}>{([kind,name])=>{
        const items=()=>rows().filter(r=>r.kind===kind);
        return <Show when={items().length}><p>{name} · проверено {items().length}, максимальная ошибка {worst(items(),"error").toPrecision(4)} мм.</p></Show>;
      }}</For></details>}</Show>
    <Show when={props.model.motion}>{m=><details><summary title="Сопоставить расстояния при заданных углах, отдельно на рабочих дугах и через раскрытия пазов.">Зазор при повороте ротора</summary>
      <p>По {m().rays} лучей на положение. Гарантированное расстояние между круговыми оболочками за полный оборот {m().freeClearance.toFixed(5)} мм.</p>
      <table><thead><tr><th>Угол, °</th><th>Исходный минимум, мм</th><th>Минимум ШГ, мм</th><th>Ошибка на рабочих дугах, мм</th><th>Через пазы, мм</th></tr></thead>
        <tbody><For each={m().rows}>{r=><tr><td>{r.angleDeg}</td><td>{r.sourceMinimum.toFixed(5)}</td><td>{r.minimum.toFixed(5)}</td><td>{r.workingMax?.toFixed(4)??"—"}</td><td>{r.openingMax?.toFixed(4)??"—"}</td></tr>}</For></tbody>
      </table><p>В задание включена линия наблюдения в середине рабочего зазора за полный оборот.</p></details>}</Show>
  </fieldset>;
}
