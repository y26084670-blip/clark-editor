import {
  For, Show, batch, createEffect, createMemo, createSignal, createUniqueId,
  on, onCleanup, onMount, untrack,
} from "solid-js";
import { FloatingWindow } from "../window/FloatingWindow.jsx";
import { selectionService } from "../../services/selectionService.js";
import { unsavedChangesService } from "../../services/unsavedChangesService.js";
import { TaskRunFailure, runFailureText } from "./TaskStatusCells.jsx";
import { IterationControl } from "./IterationControl.jsx";
import { useTaskFileZones } from "../../services/taskFileZones.js";
import { useTaskStatuses } from "../../services/taskStatusMonitor.js";
import { readTaskSolutionEntry } from "../../services/taskStatusService.js";
import {
  createNativeLaunchUri, invalidateLaunchRequest,
  prepareLaunchRequest, readLaunchResult,
  readTaskList,
  parseMpiRanks, formatMpiRanks, readRuntimeSettings,
} from "../../services/taskLaunchService.js";
import { canSubmitToServer, localLaunchRestriction, serverSubmissionBlock } from "../../services/solverAvailability.js";
import { registrationPrompt, stationLabel } from "../../services/serverCapabilities.js";
import { changeTaskList } from "../../services/taskListFile.js";
import { TASK_DRAG_TYPE, createTaskQueueEntry, describeTaskQueue } from "../../services/taskQueueService.js";
import "./TaskLaunchWindow.css";

const LAUNCH_CONTROLS = [
  ["server", "расчёт на сервере", "Передать включённые задания в общую очередь. Число процессов MPI задаётся на сервере."],
  ["solver", "запуск решателя", "Выполнить прямой расчёт всех включённых заданий на этом ПК с указанным числом процессов MPI."],
  ["modelica", "запуск OM клиента", "Запустить совместный расчёт поля и модели OpenModelica на этом ПК. Оставьте одно задание REAL64."],
  ["import", "импорт", "На этом ПК преобразовать данные из формата 2XX в 3XX. Одноимённые файлы в input3XX будут перезаписаны."],
];
const isCalculation = mode => mode === "solver" || mode === "modelica";
const omUnavailable = "OM-клиент недоступен на сервере. Проверьте версию JobServer и установку OM-модели.";

const ACCEPT_TIMEOUT_MS = 45000;
const keyOf = path => path.toLowerCase();
const errorText = error => error?.message || String(error);

export function TaskLaunchWindow(props) {
  const listId = createUniqueId();
  const [entries, setEntries] = createSignal([]);
  const fileZones = useTaskFileZones(() => entries().map(entry => entry.rootHandle), () => props.binding);
  const entryZone = entry => fileZones(entry.rootHandle, entry.taskPath);
  const taskStatus = useTaskStatuses(
    () => entries().map(entry => ({ key: entry.path, root: entry.rootHandle, path: entry.taskPath })),
    { refreshOnChange: false, read: readTaskSolutionEntry },
  );
  const [listExists, setListExists] = createSignal(false);
  const [listValid, setListValid] = createSignal(false);
  const [dragOver, setDragOver] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [importMessages, setImportMessages] = createSignal([]);
  const [mpiValue, setMpiValue] = createSignal("default");
  const [mpiEdited, setMpiEdited] = createSignal(false);
  const localReady = () => props.localSolver?.state === "ready";
  // Keep the original lesson until the user explicitly reopens the list, even across tabs.
  const stationChanged = () => props.serverCapabilities?.authorized &&
    props.launchStation !== props.serverCapabilities?.station?.context;
  const stationWarning = "Рабочее место или занятие изменилось. Для отправки на сервер закройте и заново откройте список заданий.";
  const serverReady = action => !stationChanged() && typeof props.onServerSubmit === "function" &&
    canSubmitToServer(props.serverCapabilities, action);
  const serverReason = () => stationChanged() ? stationWarning
    : serverSubmissionBlock(props.serverCapabilities) || "Серверный расчёт недоступен.";
  const restriction = mode => localLaunchRestriction(props.serverCapabilities, mode);
  const host = () => props.serverCapabilities?.isServerHost === true;
  const [launchMode, setLaunchMode] = createSignal("solver");
  // Only a confirmed missing installation suggests the queue. A user's choice
  // survives list reloads and capability updates for the current disk.
  const [serverRequested, setServerRequested] = createSignal(null);
  const serverDefault = () => props.serverCapabilities?.deployment === "lan" && props.localSolver?.state === "missing";
  const serverChecked = () => host() || (serverRequested() ?? serverDefault());
  createEffect(on(() => props.diskHandle, () => setServerRequested(null), { defer: true }));
  const serverMode = () => serverChecked() && isCalculation(launchMode());
  const registration = () => registrationPrompt(props.serverCapabilities);
  const nativeMode = () => !serverMode() && localReady() && !restriction(launchMode());
  function controlAvailable(mode) {
    if (mode === "server") return !host() && (serverChecked() || serverReady());
    if (serverChecked() && isCalculation(mode)) return serverReady(mode);
    return localReady() && !restriction(mode);
  }
  function controlHint(mode, hint) {
    if (mode === "server") {
      if (!isCalculation(launchMode())) return "Импорт выполняется только на этом ПК. Флажок действует только для расчётов.";
      if (!serverReady()) return serverReason();
      if (host()) return "На этом сервере оба вида расчёта выполняются только через общую очередь.";
      return hint;
    }
    if (!serverChecked() || !isCalculation(mode)) return restriction(mode) || hint;
    if (mode === "modelica" && serverReady() && !serverReady(mode)) return omUnavailable;
    return mode === "solver"
      ? "Все включённые задания должны быть для прямого расчёта. Сервер выполнит их по очереди."
      : "Для каждого задания нужны REAL64 и активная OM-модель, установленная на сервере. Сервер выполнит задания по очереди.";
  }
  // Keep the destination when the queue goes offline. Only the user may switch back to local.
  createEffect(() => { if (host()) setServerRequested(true); });
  createEffect(() => {
    if (!localReady() && !isCalculation(launchMode())) setLaunchMode("solver");
  });
  const [hintMode, setHintMode] = createSignal(null);
  createEffect(() => {
    if (!hintMode() || !props.open) return;
    const dismiss = event => { if (event.key === "Escape") setHintMode(null); };
    window.addEventListener("keydown", dismiss);
    onCleanup(() => window.removeEventListener("keydown", dismiss));
  });
  const [settingsPending, setSettingsPending] = createSignal(null);
  const mpiError = createMemo(() => {
    try { parseMpiRanks(mpiValue()); return ""; }
    catch (failure) { return errorText(failure); }
  });
  const binding = () => props.binding ?? null;
  const [proof, setProof] = createSignal(null);
  const [preparationError, setPreparationError] = createSignal("");
  const [pending, setPending] = createSignal(null);
  const [confirmImport, setConfirmImport] = createSignal(false);
  const [loadedPath, setLoadedPath] = createSignal(null);
  const [resolvingLoaded, setResolvingLoaded] = createSignal(false);
  const [loadedPathError, setLoadedPathError] = createSignal(false);
  const [modelicaError, setModelicaError] = createSignal("");
  const [launchDialogTitle, setLaunchDialogTitle] = createSignal("Запуск ОМ-клиента");
  const [activeTask, setActiveTask] = createSignal(null);
  let modelicaDialog, modelicaButton;
  let rootRevision = 0;
  let loadedRevision = 0;
  let disposed = false;
  let polling = false;
  let settingsPolling = false;

  const current = (root, revision) => !disposed
    && root === props.rootHandle && revision === rootRevision;
  const enabledEntries = createMemo(() => entries().filter(entry => entry.enabled));
  const loadedIncluded = createMemo(() => {
    const path = loadedPath();
    return Boolean(path && enabledEntries().some(entry => keyOf(props.diskHandle ? entry.displayPath : entry.taskPath) === keyOf(path)));
  });
  const includedDirty = createMemo(() => unsavedChangesService.hasDirty() && loadedIncluded());
  const awaitingAcceptance = () => pending()?.state === "waiting";
  const locked = () => busy() || awaitingAcceptance() || props.bindingBusy;
  const queueSupported = () => !entries().some(entry => entry.path.startsWith("../"))
    || binding()?.taskQueueVersion === 1;
  const includedBlock = () => loadedIncluded() ? props.blockedMessage : "";
  const launchBaseReason = createMemo(() => {
    if (awaitingAcceptance()) return "Дождитесь ответа Clark на предыдущий запуск.";
    if (busy() || props.bindingBusy) return "Дождитесь завершения текущей операции.";
    if (!props.rootHandle) return "Выберите каталог с проектами.";
    if (!listExists() || !listValid()) return "Сформируйте список заданий перетаскиванием.";
    if (resolvingLoaded()) return "Проверяется каталог редактируемого задания.";
    if (loadedPathError()) return "Не удалось проверить, входит ли редактируемое задание в список.";
    if (includedDirty()) return "Сохраните изменения задания, включённого в список.";
    if (includedBlock()) return includedBlock();
    if (serverMode()) {
      if (!serverReady()) return serverReason();
      if (!serverReady(launchMode())) return omUnavailable;
      if (enabledEntries().some(entry => !entry.rootHandle)) return "Каталог одного из заданий недоступен.";
      return "";
    }
    if (!localReady() && props.serverCapabilities?.deployment === "lan" && !serverReady()) return serverReason();
    if (restriction(launchMode())) return restriction(launchMode());
    if (isCalculation(launchMode()) && serverReady() && (!localReady() || binding()?.bindingState !== "bound")) {
      return "Для отправки заданий в очередь отметьте «расчёт на сервере». Для запуска на этом ПК нужен связанный с каталогом Решатель.";
    }
    if (!localReady()) return props.localSolver?.message || "Решатель на данном ПК недоступен.";
    if (binding()?.bindingState !== "bound") return "Свяжите каталог списка с Решателем на этом ПК.";
    if (!queueSupported()) return "Для запуска списка из нескольких каталогов обновите установленный Clark и повторите связывание с Решателем.";
    if (preparationError()) return preparationError();
    if (!proof()) return "Подготовка запуска списка заданий…";
    return "";
  });
  const launchReady = () => !launchBaseReason();
  const canLaunch = action => action === launchMode() && nativeMode() && launchReady() && enabledEntries().length > 0;
  const usesMpi = () => nativeMode() && isCalculation(launchMode());
  const selectedLaunchReason = createMemo(() => {
    if (!enabledEntries().length) return "Добавьте в список хотя бы одно задание.";
    if (launchBaseReason()) return launchBaseReason();
    if (!serverMode() && launchMode() === "modelica" && enabledEntries().length !== 1) return "Для запуска OM-клиента на этом ПК оставьте ровно одно задание в списке.";
    if (usesMpi()) {
      if (mpiError()) return mpiError();
      if (mpiEdited() && parseMpiRanks(mpiValue()) !== null && binding()?.launchOptionsVersion !== 1) {
        return "Для выбора числа процессов обновите установленный Clark и повторите привязку.";
      }
    }
    return "";
  });
  const selectedLaunchReady = () => !selectedLaunchReason();

  createEffect(() => props.onBusyChange?.(busy() || awaitingAcceptance()));
  createEffect(() => {
    if (!props.open) {
      setHintMode(null);
      modelicaDialog?.close();
    }
  });

  async function armLaunch(root, revision, marker = binding()) {
    if (!current(root, revision)) return;
    setProof(null);
    setPreparationError("");
    if (!nativeMode() || !marker || marker.bindingState !== "bound" || !listExists() || !listValid()) return;
    if (!queueSupported()) return;
    try {
      const prepared = await prepareLaunchRequest(root, marker);
      if (current(root, revision) && !awaitingAcceptance() && !props.bindingBusy
        && marker.workspaceId === binding()?.workspaceId
        && binding()?.bindingState === "bound") setProof(prepared);
    } catch (failure) {
      if (current(root, revision)) setPreparationError("Не удалось подготовить запуск: " + errorText(failure));
    }
  }

  async function loadRoot(root, revision) {
    if (!root) return;
    setBusy(true); setProof(null); setListValid(false);
    try {
      const result = await readTaskList(root);
      if (!current(root, revision)) return;
      setEntries(describeTaskQueue(root, props.catalogs ?? [], result.entries));
      setListExists(result.exists);
      setListValid(true);
      if (result.exists) await props.onQueueChange?.(root);
      await taskStatus.refresh();
      if (!current(root, revision)) return;
      await armLaunch(root, revision);
    } catch (failure) {
      if (current(root, revision)) setError(errorText(failure));
    } finally {
      if (current(root, revision)) setBusy(false);
    }
  }

  createEffect(() => {
    const root = props.rootHandle;
    const revision = ++rootRevision;
    modelicaDialog?.close();
    untrack(() => {
      batch(() => {
        setEntries([]);
        setListExists(false);
        setListValid(false);
        setDragOver(false);
        setBusy(false);
        setError("");
        setNotice("");
        setImportMessages([]);
        setProof(null);
        setPreparationError("");
        setPending(null);
        setActiveTask(null);
        setConfirmImport(false);
        setMpiValue("default");
        setMpiEdited(false);
        setSettingsPending(null);
      });
      void loadRoot(root, revision);
    });
  });

  // Another Editor tab can update the task list while this window is closed or in the background.
  function readQueueOnReturn() {
    if (props.open && !pending() && !locked()) void loadRoot(props.rootHandle, rootRevision);
    else void refreshOnFocus();
  }
  createEffect(on(() => props.open, open => {
    if (!open) return;
    if (host() && !isCalculation(launchMode())) setLaunchMode("solver");
    readQueueOnReturn();
  }, { defer: true }));

  createEffect(() => {
    const marker = binding();
    untrack(() => {
      if (marker?.bindingState !== "bound" || proof()?.workspaceId !== marker.workspaceId) {
        setProof(null);
        setPreparationError("");
      }
      if (!mpiEdited()) setMpiValue(formatMpiRanks(marker?.mpiRanks));
    });
  });

  createEffect(() => {
    const request = props.settingsRequest;
    untrack(() => {
      setSettingsPending(request ? { ...request, startedAt: Date.now() } : null);
      if (request && !mpiEdited()) setMpiValue("default");
      void pollSettings();
    });
  });

  async function pollSettings() {
    const request = settingsPending();
    const root = props.rootHandle;
    const revision = rootRevision;
    if (!request || !root || disposed || settingsPolling) return;
    settingsPolling = true;
    try {
      const result = await readRuntimeSettings(root, request);
      if (!current(root, revision) || settingsPending()?.requestId !== request.requestId) return;
      if (result) {
        if (!mpiEdited()) setMpiValue(formatMpiRanks(result.mpiRanks));
        setSettingsPending(null);
      } else if (Date.now() - request.startedAt >= ACCEPT_TIMEOUT_MS) setSettingsPending(null);
    } catch {
      // An unavailable/being-replaced settings file leaves the explicit default.
      if (current(root, revision) && settingsPending()?.requestId === request.requestId
        && Date.now() - request.startedAt >= ACCEPT_TIMEOUT_MS) setSettingsPending(null);
    } finally { settingsPolling = false; }
  }

  createEffect(() => {
    const root = props.rootHandle;
    const loaded = selectionService.loadedTaskHandle();
    const demo = selectionService.loadedTaskIsDemo();
    const revision = ++loadedRevision;
    setLoadedPath(null);
    setLoadedPathError(false);
    setResolvingLoaded(Boolean(root && loaded && !demo));
    if (!root || !loaded || demo) return;
    void (props.diskHandle ?? root).resolve(loaded).then(parts => {
      if (!disposed && revision === loadedRevision) {
        setLoadedPath(parts?.join("/") ?? null);
      }
    }).catch(failure => {
      if (!disposed && revision === loadedRevision) {
        setLoadedPathError(true);
        setError("Не удалось определить каталог загруженного задания: " + errorText(failure));
      }
    }).finally(() => {
      if (!disposed && revision === loadedRevision) setResolvingLoaded(false);
    });
  });

  async function changeList(operation, refreshStatus = false) {
    if (locked() || !props.rootHandle) return;
    const root = props.rootHandle;
    const revision = rootRevision;
    setBusy(true);
    setProof(null);
    setError("");
    setNotice("");
    setConfirmImport(false);
    try {
      const result = await operation(root);
      if (!current(root, revision)) return;
      setEntries(describeTaskQueue(root, props.catalogs ?? [], result.entries));
      setListExists(result.exists);
      setListValid(true);
      await props.onQueueChange?.(root);
      if (refreshStatus) {
        await taskStatus.refresh();
        if (!current(root, revision)) return;
      }
      await armLaunch(root, revision);
    } catch (failure) {
      if (current(root, revision)) setError(errorText(failure));
    } finally {
      if (current(root, revision)) setBusy(false);
    }
  }

  const acceptsDrop = event => !locked() && Boolean(props.draggedTask)
    && Array.from(event.dataTransfer?.types ?? []).includes(TASK_DRAG_TYPE);

  function handleDragOver(event) {
    if (!acceptsDrop(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragOver(true);
  }

  function handleDrop(event) {
    setDragOver(false);
    if (!acceptsDrop(event)) return;
    event.preventDefault();
    const source = props.draggedTask;
    void changeList(async root => {
      const entry = await createTaskQueueEntry(root, props.diskHandle, source);
      return changeTaskList(root, rows => [...rows.filter(row => keyOf(row.path) !== keyOf(entry.path)), entry]);
    }, true);
  }

  function removeEntry(entry) {
    return changeList(root => changeTaskList(root, rows => rows.filter(item => keyOf(item.path) !== keyOf(entry.path))));
  }

  async function copyTaskList() {
    const snapshot = entries();
    if (!snapshot.length) return;
    let message;
    try {
      await navigator.clipboard.writeText(snapshot.map(entry => entry.displayPath).join("\n"));
      message = "Список заданий скопирован.";
    } catch {
      message = "Не удалось скопировать список заданий в буфер обмена.";
    }
    if (!disposed && props.open && entries() === snapshot) setNotice(message);
  }

  async function navigateEntry(entry) {
    if (locked() || !props.onNavigate) return;
    setBusy(true);
    setError("");
    try { await props.onNavigate(entry); }
    catch (failure) { if (!disposed) setError(errorText(failure)); }
    finally { if (!disposed) setBusy(false); }
  }

  createEffect(() => {
    if (props.open) untrack(() => {
      void taskStatus.refresh();
      if (preparationError()) void refreshOnFocus();
    });
  });

  async function saveLoadedModel() {
    if (locked() || !includedDirty()) return;
    const root = props.rootHandle;
    const revision = rootRevision;
    setBusy(true);
    setError("");
    try {
      await props.onSave?.();
      if (current(root, revision) && includedDirty()) {
        setNotice("Сохраните изменения загруженного задания перед запуском.");
      } else if (current(root, revision)) setNotice("Модель сохранена. Можно запускать список.");
    } catch (failure) {
      if (current(root, revision)) setError(errorText(failure));
    } finally {
      if (current(root, revision)) setBusy(false);
    }
  }

  function blockActiveRun() {
    if (pending()?.state !== "accepted" && !activeTask()) return false;
    setConfirmImport(false);
    setLaunchDialogTitle("Задание выполняется");
    setModelicaError("Сейчас выполняется активное задание. Новый запуск невозможен до окончания текущего расчёта.");
    if (!modelicaDialog.open) modelicaDialog.showModal();
    return true;
  }

  function changeLaunchControl(mode, checked) {
    if (locked() || !controlAvailable(mode)) return;
    if (mode === "server") {
      setServerRequested(checked);
      if (usesMpi()) props.onLocalSettings?.();
    } else {
      setConfirmImport(false);
      setLaunchMode(mode);
    }
  }

  async function submitServer() {
    if (!serverMode() || !selectedLaunchReady()) return;
    const root = props.rootHandle, revision = rootRevision;
    const snapshot = enabledEntries().map(entry => ({ ...entry }));
    setBusy(true);
    setError("");
    setImportMessages([]);
    setNotice("Передача заданий на сервер…");
    try {
      const result = await props.onServerSubmit(snapshot, launchMode());
      if (current(root, revision)) setNotice(result || "Задания переданы в очередь сервера.");
    } catch (failure) {
      if (current(root, revision)) {
        setNotice("");
        setError(errorText(failure));
      }
    } finally {
      if (current(root, revision)) setBusy(false);
    }
  }

  function requestLaunch() {
    if (serverMode()) { void submitServer(); return; }
    if (blockActiveRun()) return;
    if (launchMode() === "import") setConfirmImport(true);
    else launch(launchMode());
  }

  function launch(action) {
    if (blockActiveRun()) return;
    if (action === "modelica" && launchReady() && enabledEntries().length !== 1) {
      setLaunchDialogTitle("Запуск ОМ-клиента");
      setModelicaError(`Для запуска ОМ-клиента подключите ровно одно задание. Сейчас подключено: ${enabledEntries().length}.`);
      if (!modelicaDialog.open) modelicaDialog.showModal();
      return;
    }
    if (!canLaunch(action) || (action === "circuit" && enabledEntries().length !== 1)) return;
    const prepared = proof();
    const snapshot = entries().map(entry => ({ ...entry }));
    try {
      const ranks = action === "import" || !mpiEdited() ? null : parseMpiRanks(mpiValue());
      if (ranks !== null && binding()?.launchOptionsVersion !== 1) {
        throw new Error("Для выбора числа процессов обновите установленный Clark и повторите привязку.");
      }
      const uri = createNativeLaunchUri(prepared.workspaceId, action, prepared.requestId, ranks);
      if (action === "import") props.onBeforeImport?.(snapshot, loadedIncluded());
      setPending({
        ...prepared, action, entries: snapshot, startedAt: Date.now(), state: "waiting",
      });
      setProof(null);
      setConfirmImport(false);
      setError("");
      setImportMessages([]);
      setNotice("Ожидание ответа Clark… Подтвердите открытие Clark, если браузер запросит разрешение.");
      // Files are already closed and the URI is opened directly from this click.
      window.location.href = uri;
    } catch (failure) {
      setPending(null);
      setError(errorText(failure));
      setProof(prepared);
    }
  }

  async function acceptRun(root, revision, run, result) {
    // Native acceptance means the proof was consumed and the task list captured.
    // Keep observing this run, but prepare a new request and release the UI.
    if (run.state === "accepted") return;
    setBusy(true);
    setPending({ ...run, state: "accepted" });
    setError("");
    setNotice(result.message || "Clark выполняет задания…");
    try {
      await armLaunch(root, revision);
    } finally {
      if (current(root, revision)) setBusy(false);
    }
  }

  async function finishRun(root, revision, run, result) {
    setBusy(true);
    setPending(null);
    if (result.state === "error") {
      setNotice("");
      setError(result.message);
    } else {
      setError("");
      setNotice(result.message || "Выполнение завершено.");
    }
    try {
      if (result.state === "completed" || (run.action === "import"
        && (run.state === "accepted" || Number.isInteger(result.exitCode)))) {
        if (run.action === "import" && result.state === "completed") {
          setNotice("Импорт данных завершён. Перенос используемых характеристик из XAP.lib…");
        }
        const report = await props.onLaunchComplete?.(run.entries, run.action, {
          root, result, isCurrent: () => current(root, revision),
        });
        if (!current(root, revision)) return;
        if (run.action === "import") {
          setImportMessages(report?.messages ?? []);
          if (result.state === "completed") {
            setNotice(`Импорт завершён. Обработано характеристик ФММ: ${report?.imported ?? 0}.`);
          }
        }
      }
      if (!current(root, revision)) return;
      await armLaunch(root, revision);
    } catch (failure) {
      if (current(root, revision)) setError(errorText(failure));
    } finally {
      if (current(root, revision)) setBusy(false);
    }
  }

  async function pollNative() {
    if (polling || disposed || busy() || props.bindingBusy || !props.rootHandle) return;
    const root = props.rootHandle;
    const revision = rootRevision;
    const run = pending();
    if (!run) return;
    polling = true;
    try {
      if (run) {
        let result = null;
        try { result = await readLaunchResult(root, run.requestId); }
        catch { /* A concurrent native replacement is retried on the next poll. */ }
        if (!current(root, revision) || pending()?.requestId !== run.requestId) return;
        // A list write may have started while the result file was being read.
        if (busy() || props.bindingBusy) return;
        if (result?.workspaceId === run.workspaceId && result.action === run.action) {
          if (result.state === "accepted") {
            await acceptRun(root, revision, run, result);
          } else {
            await finishRun(root, revision, run, result);
          }
        } else if (run.state === "waiting" && Date.now() - run.startedAt >= ACCEPT_TIMEOUT_MS) {
          setBusy(true);
          try {
            // A locked proof may already belong to a native launch. Keep waiting
            // unless invalidation succeeds and its latest result is still absent.
            await invalidateLaunchRequest(root);
            if (!current(root, revision) || pending()?.requestId !== run.requestId) return;
            const latest = await readLaunchResult(root, run.requestId);
            if (!current(root, revision) || pending()?.requestId !== run.requestId) return;
            if (latest?.workspaceId === run.workspaceId && latest.action === run.action) {
              if (latest.state === "accepted") {
                await acceptRun(root, revision, run, latest);
              } else await finishRun(root, revision, run, latest);
              return;
            }
            setPending(null);
            setProof(null);
            setNotice("");
            setError("Ответ Clark не получен. Проверьте установку Clark и повторите запуск. После переноса каталога свяжите его повторно.");
            await armLaunch(root, revision);
          } catch (failure) {
            if (current(root, revision)) setError(errorText(failure));
          } finally {
            if (current(root, revision)) setBusy(false);
          }
        }
      }
    } catch (failure) {
      if (current(root, revision)) setError(errorText(failure));
    } finally {
      polling = false;
    }
  }

  async function refreshOnFocus() {
    if (pending()) await pollNative();
    if (awaitingAcceptance() || !nativeMode()) return;
    if (busy() || props.bindingBusy || disposed || !props.rootHandle) return;
    const root = props.rootHandle;
    const revision = rootRevision;
    try {
      const marker = binding();
      if (marker?.bindingState === "bound" && !proof()) {
        setBusy(true);
        try { await armLaunch(root, revision, marker); }
        finally { if (current(root, revision)) setBusy(false); }
      }
    } catch (failure) {
      if (current(root, revision)) setError(errorText(failure));
    }
  }

  createEffect(() => {
    const ready = props.open && nativeMode() && props.rootHandle && listExists() && listValid()
      && binding()?.bindingState === "bound" && queueSupported();
    const idle = !busy() && !awaitingAcceptance() && !props.bindingBusy;
    const prepared = proof(), failure = preparationError();
    if (ready && idle && !prepared && !failure) untrack(() => { void refreshOnFocus(); });
  });

  onMount(() => {
    const timer = window.setInterval(() => { void pollNative(); void pollSettings(); }, 1000);
    const onFocus = () => { readQueueOnReturn(); void pollSettings(); };
    window.addEventListener("focus", onFocus);
    onCleanup(() => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    });
  });
  onCleanup(() => {
    disposed = true;
    rootRevision += 1;
    loadedRevision += 1;
    props.onBusyChange?.(false);
  });

  return (
    <Show when={props.open}>
    <FloatingWindow
      open={props.open}
      title={props.serverCapabilities?.station
        ? `Список заданий для расчета · ${stationLabel(props.serverCapabilities.station)}`
        : "Список заданий для расчета: сформируйте перетаскиванием из списков в проектах и запустите расчет"}
      expandedRect={props.initialRect}
      minimizedTitle="Список заданий для расчета"
      minimizedWidth={400} minWidth={280} minHeight={360}
      allowMaximize={false}
      storageKey="web-gui:task-queue-window-v2"
      titleActions={<>
        <button type="button" class="task-launch-copy"
          aria-label="Копировать список заданий" title="Копировать список заданий в буфер обмена"
          disabled={!entries().length} onClick={copyTaskList}>⧉</button>
        <button type="button" class="task-launch-refresh"
          aria-label="Обновить состояние расчета заданий" title="Обновить галочки выполненного расчета и прочитать отчёт о метках Windows"
          aria-busy={taskStatus.busy()} disabled={locked() || taskStatus.busy() || !entries().length}
          onClick={() => { void taskStatus.refresh(); void fileZones.refresh(); }}>↻</button>
      </>}
      class="task-launch-window"
      onClose={props.onClose}
    >
      <div class="task-launch-body">
        <Show when={stationChanged()}><div class="task-launch-error" role="alert">{stationWarning}</div></Show>
        <Show when={error() || (nativeMode() && preparationError())}><div class="task-launch-error" role="alert">{error() || preparationError()}</div></Show>
        <Show when={notice()}><div class="task-launch-notice" role="status">{notice()}</div></Show>
        <Show when={selectedLaunchReason() && selectedLaunchReason() !== stationWarning && !locked() && enabledEntries().length && !error()
          && (!nativeMode() || !preparationError()) && !includedDirty()}>
          <div class="task-launch-notice" role="status">{selectedLaunchReason()}
            <Show when={selectedLaunchReason() === registration()?.notice && registration()}>
              {action => <>{" "}<a href={action().href} target="_blank" rel="noopener noreferrer"
                style={{ color: "#a8d7ff" }}>{action().label}</a></>}
            </Show>
          </div>
        </Show>
        <Show when={importMessages().length}>
          <details open>
            <summary>Импорт характеристик: сообщения ({importMessages().length})</summary>
            <For each={importMessages()}>{message => (
              <div class={message.level === "error" ? "task-launch-error" : "task-launch-notice"}
                role={message.level === "error" ? "alert" : "status"}>
                {message.path}: {message.text}
              </div>
            )}</For>
          </details>
        </Show>
        <Show when={includedDirty()}>
          <div class="task-launch-save-prompt">
            <span>Включённое задание содержит несохранённые изменения.</span>
            <button type="button" disabled={locked() || !props.onSave}
              title="Сохранить изменения загруженной модели перед запуском подключённых заданий."
              onClick={saveLoadedModel}>Сохранить модель</button>
          </div>
        </Show>
        <div
          class="task-launch-list" classList={{ "is-drag-over": dragOver() }}
          role="list" aria-label="Список заданий для расчета"
          onDragOver={handleDragOver}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(false); }}
          onDrop={handleDrop}
        >
          <For each={entries()} fallback={
            <div class="task-launch-empty">{busy() ? "Загрузка…" : "Перетащите сюда задания из списка выбранного проекта."}</div>
          }>{entry => (
            <div role="listitem" class="task-launch-row" tabIndex="0"
              classList={{ "is-zone-blocked": entryZone(entry).blocked, "is-zone-unknown": entryZone(entry).unknown }}
              title="Двойной щелчок — выбрать каталог, проект и задание"
              onDblClick={event => { if (!event.target.closest("button")) void navigateEntry(entry); }}
              onKeyDown={event => { if (event.key === "Enter" && event.target === event.currentTarget) void navigateEntry(entry); }}>
              <span class="task-launch-solution" title={taskStatus(entry.path).errors.hasSolution
                ?? (runFailureText(taskStatus(entry.path)) || (taskStatus(entry.path).hasSolution ? "Решение получено" : "Нет завершенного расчета"))}>
                <Show when={taskStatus(entry.path).hasSolution === true}>
                  <span role="img" aria-label="Решение получено">✓</span>
                </Show>
                <TaskRunFailure status={taskStatus(entry.path)} />
              </span>
              <span class="task-status-name" title={[entry.displayPath, entryZone(entry).message].filter(Boolean).join("\n")}>{entry.displayPath}</span>
              <button type="button" class="task-launch-remove" disabled={locked()}
                aria-label={`Удалить из списка: ${entry.displayPath}`}
                title="Удалить задание из списка расчета"
                onClick={() => removeEntry(entry)}>×</button>
            </div>
          )}</For>
        </div>
        <Show when={confirmImport() && launchMode() === "import"}>
          <div class="task-launch-import-confirm">
            <span>Импорт заменит исходные данные и используемые характеристики ФММ из локальных XAP.lib. Не закрывайте страницу и не меняйте базовый каталог до завершения. Продолжить?</span>
            <button type="button" disabled={!canLaunch("import")}
              title="Подтвердить импорт для всех подключённых заданий с заменой их исходных данных."
              onClick={() => launch("import")}>Выполнить импорт</button>
            <button type="button" title="Отменить подтверждение импорта. Исходные данные останутся без изменений."
              onClick={() => setConfirmImport(false)}>Отмена</button>
          </div>
        </Show>
        <div class="task-launch-runtime">
          <div class="task-launch-mode">
            <label class="task-launch-mpi">
              <span>MPI</span>
              <input type="text" inputMode="numeric" aria-label="Число процессов MPI" value={serverMode() ? "сервер" : mpiValue()} disabled={locked() || !usesMpi()}
                aria-invalid={usesMpi() && Boolean(mpiError())}
                title={serverMode() ? "Число процессов MPI задаётся на сервере." :
                  "Число процессов MPI для локального расчёта и ОМ-клиента. default — значение из настроек Clark. Импорт не использует MPI."}
                onInput={event => { setMpiEdited(true); setMpiValue(event.currentTarget.value); }}
                onBlur={() => { if (!mpiValue().trim()) setMpiValue("default"); }} />
            </label>
            <Show when={usesMpi() && mpiError()}><span class="task-launch-error" role="alert">{mpiError()}</span></Show>
            <button ref={modelicaButton} class="task-launch-start" type="button" disabled={!selectedLaunchReady()}
              title={selectedLaunchReason() || (serverMode() ? "Передать задания в очередь сервера" : "Выполнить выбранное действие на этом ПК")}
              onClick={requestLaunch}>Выполнить</button>
            <div class="task-launch-modes" role="group" aria-label="Режим запуска">
              <For each={LAUNCH_CONTROLS}>{([mode, label, hint]) => (
                <div class="task-launch-choice"
                  onPointerEnter={event => { if (event.pointerType !== "touch") setHintMode(mode); }}
                  onPointerLeave={() => setHintMode(null)}
                  onFocusIn={event => { if (event.target.matches(":focus-visible")) setHintMode(mode); }}
                  onFocusOut={() => setHintMode(null)}>
                  <label>
                    <input type={mode === "server" ? "checkbox" : "radio"}
                      name={mode === "server" ? undefined : `${listId}-launch-mode`}
                      checked={mode === "server" ? serverChecked() : launchMode() === mode}
                      disabled={locked() || !controlAvailable(mode)}
                      aria-describedby={`${listId}-hint-${mode}`}
                      onChange={event => changeLaunchControl(mode, event.currentTarget.checked)} />
                    {label}
                  </label>
                  <span id={`${listId}-hint-${mode}`} role="tooltip" class="task-launch-mode-hint"
                    hidden={hintMode() !== mode}>{controlHint(mode, hint)}</span>
                </div>
              )}</For>
            </div>
          </div>
          <IterationControl rootHandle={props.rootHandle} binding={binding()} active={props.open && nativeMode()}
            onStatusChange={setActiveTask} />
        </div>
        <dialog ref={modelicaDialog} class="task-launch-modal" aria-labelledby={`${listId}-om-error`}
          onClose={() => modelicaButton?.focus()}>
          <h2 id={`${listId}-om-error`}>{launchDialogTitle()}</h2>
          <p role="alert">{modelicaError()}</p>
          <form method="dialog"><button type="submit" autofocus>Закрыть</button></form>
        </dialog>
      </div>
    </FloatingWindow>
    </Show>
  );
}
