import { CloudDownloadDialog, useCloudCatalogs } from "../components/tasks/CloudDownloadDialog.jsx";
import { catalogDisplayName } from "../services/cloudExamples.js";
import { readTaskDirectoryLists } from "../services/taskDirectoryRefresh.js";
//
// вкладка выбора задания
//
import { Show, batch, createEffect, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { writeGeometryTask } from "../services/geometryPreparation.js";
import { SketchRequestDialog } from "../components/tasks/SketchRequestDialog.jsx";
import { PlanarImportDialog } from "../components/tasks/PlanarImportDialog.jsx";
import { TaskOperationDialog } from "../components/tasks/TaskOperationDialog.jsx";
import { TaskMediaPanel } from "../components/tasks/TaskMediaPanel.jsx";
import { runProjectDirectoryOperation, runTaskDirectoryOperation, suggestTaskCopyName } from "../services/taskDirectoryService.js";
import { initializeTaskDirectory } from "../services/taskTemplateService.js";
import { clearProjectInputZones, supportsProjectInputs, useTaskFileZones } from "../services/taskFileZones.js";
import { rememberTaskCatalog } from "../services/savedInputService.js";
import { selectionService } from "../services/selectionService";
import { diagnosticService } from "../services/diagnosticService";
import { modelService } from "../services/modelService";
import { unsavedChangesService } from "../services/unsavedChangesService.js";
import { DEMO_TASK_NAME, loadDemoTask } from "../services/demoTaskService.js";
import { DIRECTORIES, TABS } from "../services/schemas/common/constants";
import { TaskGeometryPreview } from "../components/geometry/TaskGeometryPreview.jsx";
import { TaskLaunchWindow } from "../components/tasks/TaskLaunchWindow.jsx";
import { TASK_DRAG_TYPE, taskQueueWindowRect, restoreTaskQueueRoot, watchTaskQueueWindowRect } from "../services/taskQueueService.js";
import { OMClientWindow } from "../components/tasks/OMClientWindow.jsx";
import { TaskStatusCells } from "../components/tasks/TaskStatusCells.jsx";
import { TaskProtocolDownload, useTaskProtocolDownloads } from "../components/tasks/TaskProtocolDownload.jsx";
import { LastOpenedTaskMarker, ProjectSelectValue } from "../components/tasks/LastOpenedTaskMarker.jsx";
import { useTaskStatuses } from "../services/taskStatusMonitor.js";
import { createTaskTestProtocolWindow } from "../services/taskTestProtocolWindow.js";
import { createLastOpenedTaskHistory, sortTaskDirectories } from "../services/taskLastOpenedService.js";
import { createTaskSelectionChannel, pairedAppHref, readTaskSelection } from "../services/taskSelectionChannel.js";
import { importUsedTaskMaterials } from "../services/taskImportMaterialsService.js";
import {
  readWorkspaceBinding,
  createNativeSettingsRequest,
} from "../services/taskLaunchService.js";
import {
  readTaskResultsSummary,
  readTaskSummary,
} from "../services/taskSummaryService.js";
import {
  getFilePickerErrorMessage,
  getFileSystemAccessSupport,
  isFilePickerCancellation,
} from "../services/fileSystemAccessSupport";

import { TaskAccessDialog } from "../components/tasks/TaskAccessDialog.jsx";
import { pickProjectDisk, prepareCatalogBinding, readCatalogBindingResult } from "../services/taskAccessService.js";
import { inspectLocalSolver, canOpenTaskList, canSubmitToServer, localLaunchRestriction } from "../services/solverAvailability.js";
import { registrationPrompt, serverJobsTitle } from "../services/serverCapabilities.js";
import { diskLabel, findProjectDisk, readRecentProjectDisks, saveProjectDisk, saveTaskQueueCatalog } from "../services/projectDiskAccessService.js";

import { installTaskPanelResize } from "../services/taskPanelResize.js";

import "./Tasks.css";

const EMPTY_TASK_INFO = Object.freeze({ summaryText: "" });

export function Tasks(props) {
  let taskPanels;
  onMount(() => onCleanup(installTaskPanelResize(taskPanels)));

  // состояние компонента
  const [diskHandle, setDiskHandle] = createSignal(null);
  const [localSolver, setLocalSolver] = createSignal(null);
  const localReady = () => localSolver()?.state === "ready";
  const server = () => typeof props.onServerSubmit === "function" ? props.serverCapabilities : undefined;
  const workstation = () => props.serverCapabilities?.accessMode === "workstation";
  const registration = () => props.onOpenServerJobs && registrationPrompt(props.serverCapabilities);
  let diskProbeRevision = 0;
  function selectProjectDisk(disk, installation = null) {
    const revision = ++diskProbeRevision;
    setDiskHandle(disk);
    setLocalSolver(installation);
    // Viewer и загрузка примеров могут сменить диск без диалога Editor.
    if (!installation && disk) void inspectLocalSolver(disk).then(result => {
      if (!disposed && revision === diskProbeRevision) setLocalSolver(result);
    });
  }
  const [catalogs, setCatalogs] = createSignal([]);
  const [accessOpen, setAccessOpen] = createSignal(true);
  const [diskPicked, setDiskPicked] = createSignal(false);
  const [accessBusy, setAccessBusy] = createSignal(false);
  const [bindingRequest, setBindingRequest] = createSignal(null);
  const [catalogsBound, setCatalogsBound] = createSignal(false);
  let catalogSelect;
  const [projectListBusy, setProjectListBusy] = createSignal(false);
  const [taskListBusy, setTaskListBusy] = createSignal(false);
  const [projectBrowseNotice, setProjectBrowseNotice] = createSignal("");
  const [rootHandle, setRootHandle] = createSignal(null);
  const [rootName, setRootName] = createSignal("");
  const [projects, setProjects] = createSignal([]);
  const cloud = useCloudCatalogs("editor", rootHandle);
  const [download, setDownload] = createSignal(null);
  const [selectedProject, setSelectedProject] = createSignal("");
  const [tasks, setTasks] = createSignal([]);
  const [protocolDownloadRevision, setProtocolDownloadRevision] = createSignal(0);
  const protocolDownloads = useTaskProtocolDownloads(() => props.active === false ? [] : tasks(), protocolDownloadRevision);
  const [lastTask, setLastTask] = createSignal(null);
  const [lastTaskNotice, setLastTaskNotice] = createSignal("");
  const lastTaskHistory = createLastOpenedTaskHistory({ app: "editor", onChange: setLastTask, onNotice: setLastTaskNotice });
  const lastProjectName = () => projects()[lastTask()?.projectIndex - 1]?.name;
  const isLastTask = task => selectedProject() === lastProjectName() && tasks().indexOf(task) + 1 === lastTask()?.taskIndex;
  const taskStatus = useTaskStatuses(
    () => tasks().map(task => ({ key: task.handle, handle: task.handle })),
  );
  const [selectedTask, setSelectedTask] = createSignal(null);
  const [geometryMode, setGeometryMode] = createSignal(null);
  createEffect(() => { if (props.active === false) setGeometryMode(null); });
  const loadedTaskHandle = selectionService.loadedTaskHandle;
  const loadedTaskPath = selectionService.loadedTaskPath;
  const [taskErrorMessage, setTaskErrorMessage] = createSignal("");
  const [pendingTaskLoad, setPendingTaskLoad] = createSignal(null);
  const [taskInfo, setTaskInfo] = createSignal(EMPTY_TASK_INFO);
  const [taskResultsText, setTaskResultsText] = createSignal("");
  const [demoLoading, setDemoLoading] = createSignal(false);
  const [taskLaunchOpen, setTaskLaunchOpen] = createSignal(false);
  // The focus handler also reads this prop outside Solid's render context
  // when the user returns from registration. Keep the condition in an accessor.
  const taskLaunchVisible = () => taskLaunchOpen() && props.active !== false;
  const [launchStation, setLaunchStation] = createSignal();
  // null means the list was opened before identification. Pin the first confirmed
  // context, including undefined for a domain user, until this list is reopened.
  createEffect(() => {
    if (taskLaunchOpen() && launchStation() === null && server()?.authorized) {
      setLaunchStation(server().station?.context);
    }
  });
  const [taskLaunchRoot, setTaskLaunchRoot] = createSignal(null);
  const [taskLaunchBinding, setTaskLaunchBinding] = createSignal(null);
  const [taskLaunchRect, setTaskLaunchRect] = createSignal(null);
  const [draggedTask, setDraggedTask] = createSignal(null);
  const [queueRestoring, setQueueRestoring] = createSignal(false);
  let queueRestoreRevision = 0;
  createEffect(() => {
    const disk = diskHandle(), revision = ++queueRestoreRevision;
    untrack(() => { setTaskLaunchRoot(null); setTaskLaunchBinding(null); setTaskLaunchOpen(false); });
    if (!disk) { setQueueRestoring(false); return; }
    setQueueRestoring(true);
    const available = untrack(catalogs);
    void restoreTaskQueueRoot(disk, available).then(async root => {
      const marker = root ? await readWorkspaceBinding(root).catch(() => null) : null;
      if (disposed || disk !== diskHandle() || revision !== queueRestoreRevision) return;
      batch(() => { setTaskLaunchRoot(root); setTaskLaunchBinding(marker); });
    }).catch(error => {
      if (!disposed && disk === diskHandle() && revision === queueRestoreRevision) {
        setBindingNotice("Не удалось восстановить список заданий: " + error.message);
      }
    }).finally(() => {
      if (!disposed && disk === diskHandle() && revision === queueRestoreRevision) setQueueRestoring(false);
    });
  });
  onMount(() => onCleanup(watchTaskQueueWindowRect(taskPanels, setTaskLaunchRect)));
  const [omClientRequest, setOMClientRequest] = createSignal(null);
  const [omClientState, setOMClientState] = createSignal({ open: false, dirty: false, busy: false, path: "" });
  const [settingsRequest, setSettingsRequest] = createSignal(null);
  const [previewRevision, setPreviewRevision] = createSignal(1);
  const [workspaceBinding, setWorkspaceBinding] = createSignal(null);
  const fileZones = useTaskFileZones(() => [rootHandle()], workspaceBinding);
  const taskZone = task => fileZones(rootHandle(), `${selectedProject()}/${task.name}`);
  const [projectZoneNotice, setProjectZoneNotice] = createSignal("");
  const [projectZoneBusy, setProjectZoneBusy] = createSignal(false);
  createEffect(on([rootHandle, selectedProject, () => workspaceBinding()?.workspaceId], () => setProjectZoneNotice("")));
  const [bindingBusy, setBindingBusy] = createSignal(false);
  const [bindingNotice, setBindingNotice] = createSignal("");
  const [launchBusy, setLaunchBusy] = createSignal(false);
  const [operation, setOperation] = createSignal(null);
  const [operationBusy, setOperationBusy] = createSignal(false);
  const [operationError, setOperationError] = createSignal("");
  const [operationFailed, setOperationFailed] = createSignal(false);
  const [galleryBusy, setGalleryBusy] = createSignal(false);
  const [protocolBusy, setProtocolBusy] = createSignal(false);
  const [selectionReceiving, setSelectionReceiving] = createSignal(false);
  const [selectionSending, setSelectionSending] = createSignal(false);
  const [selectionNotice, setSelectionNotice] = createSignal("");
  let taskListElement;

  createEffect(() => {
    const handle = loadedTaskHandle(), path = loadedTaskPath();
    const isDemo = selectionService.loadedTaskIsDemo();
    untrack(() => {
      if (omClientState().open) setOMClientRequest(handle && !handle.cloud && !isDemo ? { handle, path } : null);
    });
  });

  const browsingBlocked = () => geometryMode() || accessBusy() || projectListBusy() || taskListBusy() || Boolean(operation()) || demoLoading() || bindingBusy()
    || launchBusy() || omClientState().busy || props.editorBusy || selectionReceiving() || protocolBusy();
  const navigationBlocked = () => browsingBlocked() || galleryBusy();
  const galleryDisabled = () => browsingBlocked() || taskLaunchOpen();
  const operationsBlocked = () => navigationBlocked() || taskLaunchOpen();
  createEffect(() => props.onTaskActionsChange?.({
    catalogRoot: rootHandle(),
    sketchEnabled: !operationsBlocked() && !omClientState().open,
    createProjectEnabled: !rootHandle()?.cloud && Boolean(rootHandle()) && !operationsBlocked() && !omClientState().open,
    projectEnabled: !rootHandle()?.cloud && Boolean(selectedProject()) && !operationsBlocked() && !omClientState().open,
    createEnabled: !rootHandle()?.cloud && Boolean(selectedProject()) && !operationsBlocked() && !omClientState().open,
    selectedEnabled: !rootHandle()?.cloud && Boolean(selectedTask()) && !operationsBlocked() && !omClientState().open,
    run: openTaskOperation,
  }));

  function openTaskOperation(kind) {
    if (["sketch", "mesh", "direct", "planar2da"].includes(kind)) {
      if (!operationsBlocked() && !omClientState().open) setGeometryMode(kind);
      return;
    }
    if (rootHandle()?.cloud) return;
    if (kind.startsWith("project-")) {
      kind = kind.slice("project-".length);
      if (!["create", "rename", "delete"].includes(kind) || operationsBlocked() || omClientState().open || !rootHandle()) return;
      const project = projects().find(item => item.name === selectedProject());
      if (kind !== "create" && !project) return;
      invalidateBrowserSelection();
      setOperationError(""); setOperationFailed(false);
      setOperation({ scope: "project", kind, root: rootHandle(), parent: project?.handle,
        projectName: project?.name, task: selectedTask(), name: kind === "create" ? "Новый проект" : project.name });
      return;
    }
    if (operationsBlocked() || omClientState().open || !selectedProject() || (kind !== "create" && !selectedTask())) return;
    const parent = projects().find(project => project.name === selectedProject())?.handle;
    if (!parent) return;
    invalidateBrowserSelection();
    setOperationError("");
    setOperationFailed(false);
    setOperation({ kind, parent, root: rootHandle(), projectName: selectedProject(), task: selectedTask(),
      name: kind === "create" ? "Новое задание" : selectedTask().name });
    if (kind === "copy") {
      const request = operation();
      setOperationBusy(true);
      suggestTaskCopyName(parent, request.name).then(name => {
        if (operation() === request) setOperation({ ...request, name });
      }).catch(error => setOperationError(error.message)).finally(() => setOperationBusy(false));
    }
  }

  async function saveGeometryTask(name, entries) {
    const root = rootHandle(), project = projects().find(item => item.name === selectedProject());
    if (!root || root.cloud || !project) throw new Error("Выберите локальный проект для сохранения задания.");
    const create = async () => {
      const result = await runTaskDirectoryOperation({ kind: "create", root, destinationParent: project.handle,
        name, initialize: target => writeGeometryTask(target, entries) });
      await finishTaskOperation({ kind: "create", root, parent: project.handle }, project.handle, result, false);
    };
    if (navigator.locks) await navigator.locks.request(`clark-create:${root.name}/${project.name}/${name.toLowerCase()}`, create);
    else await create();
  }

  async function submitTaskOperation(name) {
    const request = operation();
    if (!request || operationBusy() || operationFailed()) return;
    if (request.scope === "project") return submitProjectOperation(request, name);
    const relocate = ["rename", "move"].includes(request.kind);
    setOperationError("");
    setOperationBusy(true);
    let destination = request.parent;
    let wasLoaded = false;
    let completedResult = null;
    try {
      // Invoke the picker directly from the submit gesture, before any await.
      if (request.kind === "move") destination = await window.showDirectoryPicker({ mode: "readwrite", id: "task-move-project" });
      if (loadedTaskHandle() && request.task) wasLoaded = await loadedTaskHandle().isSameEntry(request.task.handle);
      if (relocate && wasLoaded && unsavedChangesService.hasDirty()) {
        throw new Error("Сначала сохраните изменения выбранного задания и его библиотек. Операция не выполнялась.");
      }
      const result = await runTaskDirectoryOperation({ kind: request.kind, root: request.root,
        sourceParent: request.parent, source: request.kind === "create" ? null : request.task?.handle,
        destinationParent: destination, name: request.kind === "move" ? request.name : name,
        initialize: initializeTaskDirectory });
      completedResult = result;
      await finishTaskOperation(request, destination, result, (relocate || request.kind === "delete") && wasLoaded);
      setOperation(null);
    } catch (error) {
      if (isFilePickerCancellation(error)) return;
      const result = error.operationResult ?? completedResult;
      if (completedResult) error.message = `Файловая операция завершена, но обновление интерфейса не удалось. Задание: «${destination.name}/${result.name}». ${error.message}`;
      if (result) {
        setOperationFailed(true);
        try { await finishTaskOperation(request, destination, result, (relocate || request.kind === "delete") && wasLoaded && result.deletionStarted); }
        catch (refreshError) { error.message += `\nНе удалось обновить список: ${refreshError.message}`; }
      }
      setOperationError(error.message);
    } finally {
      setOperationBusy(false);
    }
  }

  async function submitProjectOperation(request, name) {
    setOperationError(""); setOperationBusy(true);
    let loadedName = null, bookmark = null, completedResult = null;
    try {
      if (request.kind === "rename" && loadedTaskHandle()) {
        const path = await request.parent.resolve(loadedTaskHandle());
        if (path?.length === 1) loadedName = path[0];
        if (loadedName && unsavedChangesService.hasDirty()) {
          throw new Error("Сначала сохраните изменения открытого задания и его библиотек. Проект не переименован.");
        }
      }
      const marker = lastTask(), markedProject = projects()[marker?.projectIndex - 1];
      if (markedProject) {
        const markedTasks = await getSubdirs(markedProject.handle).catch(() => []);
        const markedTask = markedTasks[marker.taskIndex - 1];
        if (markedTask) bookmark = { projectName: markedProject.name, taskName: markedTask.name };
      }
      const result = await runProjectDirectoryOperation({ kind: request.kind, root: request.root, source: request.parent, name });
      completedResult = result;
      await finishProjectOperation(request, result, loadedName, bookmark);
      setOperation(null);
    } catch (error) {
      const result = error.operationResult ?? completedResult;
      if (result) {
        setOperationFailed(true);
        if (completedResult) error.message = `Файловая операция завершена, но обновление интерфейса не удалось. Проект: «${request.root.name}/${result.name}». ${error.message}`;
        try { await finishProjectOperation(request, result, loadedName, bookmark); }
        catch (refreshError) { error.message += `\nНе удалось обновить список: ${refreshError.message}`; }
      }
      setOperationError(error.message);
    } finally { setOperationBusy(false); }
  }

  async function finishProjectOperation(request, result, loadedName, bookmark) {
    invalidateBrowserSelection();
    const renamed = request.kind === "rename" && result.verified && result.deletionStarted;
    const updated = await getSubdirs(request.root);
    const chosenName = request.kind === "create" || renamed ? result.name : request.projectName;
    const chosen = updated.find(project => project.name === chosenName);
    const updatedTasks = chosen ? await getSubdirs(chosen.handle) : [];
    batch(() => {
      setProjects(updated); setSelectedProject(chosen?.name ?? ""); setTasks(updatedTasks);
      setSelectedTask(null); setTaskInfo(EMPTY_TASK_INFO); setTaskResultsText("");
    });
    if (bookmark) {
      const markedName = renamed && bookmark.projectName === request.projectName ? result.name : bookmark.projectName;
      const markedProject = updated.find(project => project.name === markedName);
      const markedTasks = markedProject ? await getSubdirs(markedProject.handle) : [];
      const markedTask = markedTasks.find(task => task.name === bookmark.taskName);
      if (markedTask) await lastTaskHistory.remember(lastTaskHistory.capture(updated, markedName, markedTasks, markedTask));
      else await lastTaskHistory.clear();
    } else await lastTaskHistory.clear();
    if (renamed && loadedName) {
      const handle = await result.handle.getDirectoryHandle(loadedName);
      commitTaskLoad({ task: { name: loadedName, handle }, fullPath: `${request.root.name}/${result.name}/${loadedName}`, openEditor: false });
    }
    const selected = updatedTasks.find(task => task.name === request.task?.name);
    if (selected) await selectTaskCandidate(selected);
  }

  async function finishTaskOperation(request, destination, result, rebindLoaded) {
    if (request.kind === "delete") {
      invalidateBrowserSelection();
      if (rebindLoaded) {
        batch(() => { clearLoadedTaskState(); unsavedChangesService.clear(); });
      }
      setSelectedTask(null);
      setTaskInfo(EMPTY_TASK_INFO);
      setTaskResultsText("");
      setTasks([]);
      setTasks(await getSubdirs(request.parent));
      return;
    }
    if (rebindLoaded) {
      const relative = await request.root.resolve(result.handle);
      const fullPath = relative ? `${request.root.name}/${relative.join("/")}` : `${destination.name}/${result.name}`;
      commitTaskLoad({ task: { name: result.name, handle: result.handle }, fullPath, openEditor: false });
    }
    const updated = await getSubdirs(request.parent);
    setTasks(updated);
    const sameProject = await destination.isSameEntry(request.parent);
    const chosen = sameProject && result.verified ? updated.find(task => task.name === result.name)
      : updated.find(task => task.name === request.task?.name);
    if (chosen) await selectTaskCandidate(chosen);
    else { setSelectedTask(null); setTaskInfo(EMPTY_TASK_INFO); setTaskResultsText(""); }
  }

  let taskErrorDialog;
  let taskErrorCloseButton;
  let taskErrorReturnFocus;
  let unsavedDialog;
  let returnToEditingButton;
  let selectionRevision = 0;
  let taskLoadRevision = 0;
  let taskInfoRevision = 0;
  let inputSummaryRevision = 0;
  let summaryRefreshRevision = 0;
  let directoryPickRevision = 0;
  let bindingRevision = 0;
  let bindingPolling = false;
  let disposed = false;
  const protocolWindow = createTaskTestProtocolWindow();
  onCleanup(() => protocolWindow.dispose());
  async function openTestProtocols(task) {
    if (operationsBlocked() || pendingTaskLoad()) return;
    setProtocolBusy(true);
    try { await protocolWindow.open(task.handle, { label: `${selectedProject()}/${task.name}` }); }
    catch (error) { if (!disposed && error.name !== "AbortError") showTaskError(error.message); }
    finally { if (!disposed) setProtocolBusy(false); }
  }
  const selectionChannel = createTaskSelectionChannel({ app: "editor", onSelection: receiveTaskSelection });
  onCleanup(() => selectionChannel.dispose());

  async function receiveTaskSelection(request) {
    const modalOpen = () => document.querySelector("dialog:modal") !== null;
    if (navigationBlocked() || pendingTaskLoad() || modalOpen()) {
      throw new Error("Editor занят. Завершите текущую операцию и повторите переход.");
    }
    const root = rootHandle();
    const revision = invalidateBrowserSelection();
    directoryPickRevision += 1;
    setSelectionReceiving(true);
    setSelectionNotice("");
    try {
      const selected = await readTaskSelection(root, request, {
        cloudCatalogs: request.cloudCatalog ? await cloud.getCatalogs() : [],
        catalogs: catalogs(), diskHandle: diskHandle(),
        isCurrent: () => !disposed && root === rootHandle() && revision === selectionRevision && !props.editorBusy && !modalOpen(),
      });
      const switched = selected.root !== root;
      const marker = switched
        ? (selected.root.cloud ? null : await readWorkspaceBinding(selected.root).catch(() => null))
        : workspaceBinding();
      if (disposed || root !== rootHandle() || revision !== selectionRevision || props.editorBusy || modalOpen()) {
        throw new Error("Выбор задания отменён: состояние страницы изменилось.");
      }
      batch(() => {
        if (selected.diskHandle && (selected.diskHandle !== diskHandle() || selected.catalogs !== catalogs())) {
          selectProjectDisk(selected.diskHandle); setCatalogs(selected.catalogs);
          setBindingRequest(null); setBindingNotice(""); setCatalogsBound(false);
        }
        if (switched) {
          bindingRevision += 1;
          setRootHandle(selected.root);
          setRootName("Корневой каталог: " + catalogDisplayName(selected.root));
          setWorkspaceBinding(marker); setSettingsRequest(null);
        }
        setProjects(selected.projects);
        setSelectedProject(selected.project.name);
        setTasks(selected.tasks);
        void selectTaskCandidate(selected.task, { external: true });
      });
      if (switched) {
        if (selected.root.cloud) { lastTaskHistory.dispose(); setLastTask(null); setLastTaskNotice(""); }
        else await lastTaskHistory.open(selected.root);
      }
      props.onOpenTab?.(TABS.TASKS.id);
      setSelectionNotice(`Выбрано задание из Viewer: ${catalogDisplayName(selected.root)}/${selected.project.name}/${selected.task.name}`);
      queueMicrotask(() => {
        if (!disposed && revision === selectionRevision) {
          taskListElement?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
          taskListElement?.focus({ preventScroll: true });
        }
      });
    } finally { setSelectionReceiving(false); }
  }

  async function showInViewer(event) {
    if (!selectedTask() || selectedTask().isDemo || navigationBlocked() || selectionSending()) return;
    const sourceButton = event.currentTarget;
    const task = selectedTask(), project = selectedProject(), root = rootHandle();
    setSelectionSending(true); setSelectionNotice("");
    try {
      await selectionChannel.select({ baseHandle: root, diskHandle: diskHandle(), projectName: project, taskName: task.name });
      if (!disposed) setSelectionNotice(`В Viewer выделено задание: ${project}/${task.name}`);
    } catch (error) { if (!disposed) showTaskError(error.message, sourceButton); }
    finally { if (!disposed) setSelectionSending(false); }
  }

  // Сброс данных прежнего задания выполняется до любой новой загрузки.
  const clearLoadedTaskState = () => {
    selectionService.setLoadedTaskHandle(null);
    selectionService.setLoadedTaskPath(null);
    selectionService.setLoadedTaskIsDemo(false);
    modelService.clearModel();
    diagnosticService.clearDiagnostics();
    diagnosticService.clearLoadResult();
  };

  const invalidateBrowserSelection = () => {
    selectionRevision += 1;
    taskLoadRevision += 1;
    taskInfoRevision += 1;
    return selectionRevision;
  };

  const showTaskError = (message, returnFocus = null) => {
    taskErrorReturnFocus = returnFocus;
    setTaskErrorMessage(message);
    queueMicrotask(() => {
      if (disposed || !taskErrorDialog?.isConnected) return;
      if (!taskErrorDialog.open) {
        taskErrorDialog.showModal();
      }
      taskErrorCloseButton?.focus();
    });
  };

  const showLoadError = (taskName) => {
    showTaskError(
      `Данные задания «${taskName}» не загружены: обязательный каталог `
      + `«${DIRECTORIES.INPUT}» отсутствует.`,
    );
  };

  const bindingIsCurrent = (disk, revision) => !disposed
    && disk === diskHandle() && revision === bindingRevision;
  const accessDisabled = () => navigationBlocked() || omClientState().open;

  function openBindingUri(uri) {
    setBindingNotice("В окне Решателя выберите тот же диск. Если окно не открылось или выбор отменён, нажмите «Связать с Решателем на этом ПК» ещё раз. Для этой функции нужен обновлённый обработчик Clark.");
    window.location.href = uri;
  }

  function closeAccess() {
    if (accessBusy() || bindingBusy()) return;
    setAccessOpen(false);
    queueMicrotask(() => catalogSelect?.focus());
  }

  function taskListUnavailable() {
    if (!taskLaunchRoot() && (!rootHandle() || rootHandle().cloud)) return "Выберите локальный каталог с проектами.";
    if (!canOpenTaskList(localSolver(), server())) return "Для расчёта без локального Решателя откройте Editor на сайте класса.";
  }
  const taskLaunchDisabled = () => Boolean(taskListUnavailable()) || operationsBlocked() || queueRestoring();

  function requestLocalSettings() {
    const request = localReady() && !localLaunchRestriction(server()) ? createNativeSettingsRequest(taskLaunchBinding()) : null;
    setSettingsRequest(request);
    if (request) window.location.href = request.uri;
  }

  function openTaskLaunch() {
    if (taskLaunchDisabled()) return;
    if (!taskLaunchRoot()) {
      setTaskLaunchRoot(rootHandle());
      setTaskLaunchBinding(workspaceBinding());
    }
    setLaunchStation(server()?.authorized ? server().station?.context : null);
    setTaskLaunchRect(taskQueueWindowRect(taskPanels));
    setTaskLaunchOpen(true);
    // При доступной очереди настройки ПК запрашиваются только при выборе локального режима.
    if (canSubmitToServer(server())) setSettingsRequest(null);
    else requestLocalSettings();
  }

  function openOMClient() {
    if (operationsBlocked()) return;
    const handle = loadedTaskHandle();
    if (handle?.cloud) {
      showTaskError("Для работы с клиентской моделью загрузите задание на локальный диск и откройте его для редактирования.");
      return;
    }
    if (!handle || selectionService.loadedTaskIsDemo()) {
      showTaskError(selectionService.loadedTaskIsDemo()
        ? "Для клиентской модели нужно обычное задание, сохранённое в каталоге проекта. Выберите его в списке и нажмите «Загрузить для редактирования», затем откройте «Клиентская модель». Демо не имеет каталога для сохранения OM-данных."
        : "Задание для редактирования не загружено. Выберите задание в списке и нажмите «Загрузить для редактирования» или дважды щёлкните по заданию. Затем откройте «Клиентская модель».");
      return;
    }
    setOMClientRequest({ handle, path: loadedTaskPath() });
  }

  async function bindWorkspace() {
    if (!diskHandle() || !catalogs().length || !localReady() || accessDisabled()) return;
    const disk = diskHandle(), revision = bindingRevision;
    setCatalogsBound(false);
    setBindingBusy(true);
    try {
      if (bindingRequest()) { openBindingUri(bindingRequest().uri); return; }
      const item = await findProjectDisk(await readRecentProjectDisks().catch(() => []), disk);
      if (!bindingIsCurrent(disk, revision)) return;
      const prepared = await prepareCatalogBinding(disk, catalogs(), diskLabel(item));
      if (!bindingIsCurrent(disk, revision)) return;
      setBindingRequest(prepared);
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        setBindingNotice("Подготовка завершена. Нажмите «Связать с Решателем на этом ПК» ещё раз, чтобы открыть окно выбора диска.");
      } else openBindingUri(prepared.uri);
    } catch (error) {
      if (bindingIsCurrent(disk, revision)) setBindingNotice("Не удалось связать каталоги: " + error.message);
    } finally {
      if (bindingIsCurrent(disk, revision)) setBindingBusy(false);
    }
  }

  async function pollWorkspaceBinding() {
    const expected = bindingRequest(), disk = diskHandle(), revision = bindingRevision;
    if (disposed || bindingPolling || bindingBusy() || !expected || !disk) return;
    bindingPolling = true;
    try {
      const result = await readCatalogBindingResult(disk, expected);
      if (!result || !bindingIsCurrent(disk, revision) || bindingRequest() !== expected) return;
      const root = rootHandle();
      const marker = root && !root.cloud ? await readWorkspaceBinding(root) : null;
      const queueRoot = taskLaunchRoot();
      const queueMarker = queueRoot && queueRoot !== root ? await readWorkspaceBinding(queueRoot) : marker;
      if (!bindingIsCurrent(disk, revision) || bindingRequest() !== expected) return;
      batch(() => {
        if (root === rootHandle()) setWorkspaceBinding(marker);
        if (queueRoot === taskLaunchRoot()) setTaskLaunchBinding(queueMarker);
        setBindingRequest(null);
        setCatalogsBound(result.state === "bound");
        setBindingNotice(result.state === "bound"
          ? `С Решателем связано каталогов: ${result.catalogs.length}. Можно продолжить работу.`
          : `Связано каталогов: ${result.catalogs.length} из ${expected.catalogs.length}. ${result.message || "Повторите связывание."}`);
      });
    } catch (error) {
      if (bindingIsCurrent(disk, revision)) setBindingNotice("Ожидание подтверждения Решателя: " + error.message);
    } finally { bindingPolling = false; }
  }

  onMount(() => {
    const timer = window.setInterval(() => { void pollWorkspaceBinding(); }, 1000);
    const onFocus = () => { void pollWorkspaceBinding(); setProtocolDownloadRevision(value => value + 1); };
    window.addEventListener("focus", onFocus);
    onCleanup(() => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    });
  });
  onCleanup(() => { disposed = true; bindingRevision += 1; directoryPickRevision += 1; lastTaskHistory.dispose(); });

  // получение полного пути
  const getFullPath = async (root, handle) => {
    const segments = await root.resolve(handle);
    if (!segments) return root.name;
    return catalogDisplayName(root) + "/" + segments.join("/");
  };

  // получение списка подкаталогов
  const getSubdirs = async (dirHandle) => {
    const dirs = [];
    for await (const [name, handle] of dirHandle.entries()) {
      if (handle.kind === "directory") {
        dirs.push({
          name,
          handle,
        });
      }
    }
    return sortTaskDirectories(dirs);
  };

  async function selectCatalog(catalog) {
    const requestId = invalidateBrowserSelection();
    const handle = catalog?.handle ?? null;
    batch(() => {
      setRootHandle(handle);
      setProjectBrowseNotice("");
      setRootName(handle ? "Корневой каталог: " + catalog.name : "");
      setWorkspaceBinding(null);
      setSettingsRequest(null);
      setProjects([]); setSelectedProject(""); setTasks([]); setSelectedTask(null);
      setTaskInfo(EMPTY_TASK_INFO); setTaskResultsText("");
    });
    if (!handle) { lastTaskHistory.dispose(); setLastTask(null); setLastTaskNotice(""); return; }
    if (handle.cloud) {
      lastTaskHistory.dispose(); setLastTask(null); setLastTaskNotice("");
      const subdirs = await getSubdirs(handle);
      if (!disposed && requestId === selectionRevision) setProjects(subdirs);
      return;
    }
    const historyRead = lastTaskHistory.open(handle);
    const [subdirs, marker] = await Promise.all([getSubdirs(handle), readWorkspaceBinding(handle).catch(() => null)]);
    if (disposed || requestId !== selectionRevision || handle !== rootHandle()) return;
    batch(() => {
      setProjects(subdirs); setWorkspaceBinding(marker);
      if (handle === taskLaunchRoot()) setTaskLaunchBinding(marker);
    });
    await historyRead;
  }

  // Проверка clark.app выполняется без изменений файлов и прежней привязки.
  const handlePickDirectory = async (saved = null) => {
    if (accessDisabled() || diskPicked()) return;
    const pickRevision = ++directoryPickRevision;
    setAccessBusy(true);
    try {
      const selected = await pickProjectDisk(window, saved);
      if (disposed || pickRevision !== directoryPickRevision) return;
      const previousName = rootHandle()?.name;
      bindingRevision += 1;
      batch(() => {
        selectProjectDisk(selected.handle, selected.localSolver); setCatalogs(selected.catalogs);
        setBindingRequest(null); setBindingNotice(""); setCatalogsBound(false);
      });
      await selectCatalog(selected.catalogs.find(item => item.name === previousName) ?? selected.catalogs[0]);
      if (disposed || pickRevision !== directoryPickRevision) return;
      setDiskPicked(true);
      try { await saveProjectDisk(selected.handle); }
      catch {
        if (!disposed && pickRevision === directoryPickRevision) {
          setBindingNotice("Диск открыт. Не удалось запомнить выбор. В Viewer выберите диск отдельно.");
        }
      }
    } catch (error) {
      if (disposed || pickRevision !== directoryPickRevision || isFilePickerCancellation(error)) return;
      if (saved) {
        setBindingNotice(error?.name === "NotAllowedError"
          ? "Доступ к диску не разрешён. Подтвердите доступ при повторном выборе или нажмите «Другой диск…»."
          : "Не удалось открыть сохранённый диск. Проверьте подключение или нажмите «Другой диск…».");
      } else setBindingNotice(getFilePickerErrorMessage(error, "выбрать диск с проектами"));
    } finally {
      if (!disposed && pickRevision === directoryPickRevision) setAccessBusy(false);
    }
  };

  async function handleCatalogChange(value) {
    if (accessDisabled()) return;
    setAccessBusy(true);
    try {
      await selectCatalog(cloud.catalogs().find(item => item.id === value) ?? catalogs().find(item => item.name === value));
    }
    catch (error) { showTaskError("Не удалось открыть каталог: " + error.message, catalogSelect); }
    finally { if (!disposed) setAccessBusy(false); }
  }

  async function finishCloudDownload(result) {
    directoryPickRevision++;
    bindingRevision++;
    batch(() => { selectProjectDisk(result.disk); setCatalogs(result.catalogs); setDiskPicked(true);
      setBindingRequest(null); setCatalogsBound(false); });
    await selectCatalog({ name: result.root.name, handle: result.root });
    setSelectedProject(result.parent.name);
    const list = await getSubdirs(result.parent);
    setTasks(list);
    const task = list.find(row => row.name === result.handle.name);
    if (task) await selectTaskCandidate(task);
    setBindingNotice("Загружено задание: " + [result.root.name, result.parent.name, result.handle.name].join("/"));
    await saveProjectDisk(result.disk).catch(() => {});
  }

  async function browseProjects() {
    const handle = rootHandle();
    if (!handle || navigationBlocked()) return;
    setProjectBrowseNotice("");
    const support = getFileSystemAccessSupport(window, { requireOpenFilePicker: true });
    if (!support.supported) { setProjectBrowseNotice(support.message); return; }
    try {
      const picked = await window.showOpenFilePicker({ id: "project-catalog-browse", startIn: handle,
        multiple: false, excludeAcceptAllOption: false });
      if (picked?.length && !disposed && handle === rootHandle()) setProjectBrowseNotice(
        "Работа с файлами в Проводнике выполняется через контекстное меню при нажатии правой кнопки мыши.");
    } catch (error) {
      if (!isFilePickerCancellation(error) && !disposed && handle === rootHandle()) {
        setProjectBrowseNotice(getFilePickerErrorMessage(error, "просмотреть каталог с проектами"));
      }
    }
  }

  async function refreshProjectInputs(handle, marker, snapshot) {
    const name = snapshot.projectName;
    if (!name || !snapshot.tasks.length || handle.cloud) return;
    if (!supportsProjectInputs(handle, marker)) {
      if (marker?.inputZonesVersion === 1) {
        setProjectZoneNotice("Доступна только проверка меток. Обновите CLARK и повторите привязку диска для разблокировки.");
        await fileZones.check(handle, marker);
      } else setProjectZoneNotice("Список обновлён. Для снятия меток Windows свяжите диск с обновлённым CLARK.");
      return;
    }
    const isCurrent = () => !disposed && handle === rootHandle() && name === selectedProject()
      && marker.workspaceId === workspaceBinding()?.workspaceId;
    setProjectZoneBusy(true);
    setProjectZoneNotice("CLARK проверяет исходные данные заданий и снимает метки Windows…");
    try {
      const result = await clearProjectInputZones(handle, marker, name, snapshot.tasks.map(task => task.name), { isCurrent });
      if (!isCurrent() || !result) return;
      const { taskCount, clearedCount, errorCount, blockedCount, unknownCount } = result;
      setProjectZoneNotice(`Заданий в списке — ${taskCount}. Снято меток — ${clearedCount}. Ошибок — ${errorCount}.`
        + (blockedCount ? ` С метками осталось заданий — ${blockedCount}.` : "")
        + (unknownCount ? ` Без подтверждения — ${unknownCount}.` : "")
        + (result.message ? " " + result.message : ""));
    } catch (error) {
      if (isCurrent()) setProjectZoneNotice("Не удалось подтвердить снятие меток Windows. " + error.message);
    } finally { if (!disposed) setProjectZoneBusy(false); }
  }

  async function refreshDirectoryLists(refreshProjects) {
    const handle = rootHandle(), name = selectedProject();
    if (!handle || navigationBlocked() || (!refreshProjects && (!name || projectZoneBusy()))) return;
    const request = invalidateBrowserSelection();
    const setBusy = refreshProjects ? setProjectListBusy : setTaskListBusy;
    if (!refreshProjects) setProjectZoneNotice("");
    setBusy(true);
    try {
      const snapshot = await readTaskDirectoryLists({ root: handle, projectName: name, projects: projects(), refreshProjects });
      if (disposed || request !== selectionRevision || handle !== rootHandle()) return;
      const selected = snapshot.tasks.find(item => item.name === selectedTask()?.name) ?? null;
      batch(() => {
        setProjects(snapshot.projects); setSelectedProject(snapshot.projectName); setTasks(snapshot.tasks);
        if (!selected) {
          setSelectedTask(null); setTaskInfo(EMPTY_TASK_INFO); setTaskResultsText("");
        }
      });
      if (!refreshProjects) void refreshProjectInputs(handle, workspaceBinding(), snapshot);
      if (selected) await selectTaskCandidate(selected);
      await taskStatus.refresh();
    } catch (error) {
      if (!disposed && request === selectionRevision) showTaskError(`Не удалось обновить список ${refreshProjects ? "проектов" : "заданий"}: ${error.message}`);
    } finally { if (!disposed) setBusy(false); }
  }
  const refreshProjects = () => refreshDirectoryLists(true);
  const refreshTasks = () => refreshDirectoryLists(false);

  // выбор проекта
  const handleProjectChange = async (event) => {
    if (navigationBlocked()) return;
    const projectName = event.currentTarget.value;
    const requestId = invalidateBrowserSelection();
    setSelectedProject(projectName);
    setTasks([]);
    setSelectedTask(null);
    setTaskInfo(EMPTY_TASK_INFO);
    setTaskResultsText("");
    if (!projectName) return;
    try {
      const root = rootHandle();
      if (!root) return;
      const projectHandle = await root.getDirectoryHandle(projectName);
      const taskDirs = await getSubdirs(projectHandle);
      if (requestId !== selectionRevision) return;
      setTasks(taskDirs);
    } catch (error) {
      console.error(
        "Ошибка получения списка заданий выбранного проекта",
        error,
      );
    }
  };

  async function navigateQueuedTask(entry) {
    const disk = diskHandle();
    const catalog = catalogs().find(item => item.name.toLowerCase() === entry.rootHandle?.name.toLowerCase());
    const parts = entry.taskPath.split("/");
    if (!catalog || parts.length !== 2) throw new Error("Каталог задания недоступен: " + entry.displayPath);
    await selectCatalog(catalog);
    if (disposed || disk !== diskHandle() || catalog.handle !== rootHandle()) return;
    const revision = selectionRevision;
    const project = projects().find(item => item.name.toLowerCase() === parts[0].toLowerCase());
    if (!project) throw new Error("Проект не найден: " + entry.displayPath);
    setSelectedProject(project.name);
    const rows = await getSubdirs(project.handle);
    if (disposed || disk !== diskHandle() || revision !== selectionRevision) return;
    setTasks(rows);
    const task = rows.find(item => item.name.toLowerCase() === parts[1].toLowerCase());
    if (!task) throw new Error("Задание не найдено: " + entry.displayPath);
    await selectTaskCandidate(task);
    if (disposed || revision !== selectionRevision || selectedTask()?.handle !== task.handle) return;
    queueMicrotask(() => {
      taskListElement?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
      taskListElement?.focus({ preventScroll: true });
    });
  }

  // выбор задания
  const commitTaskLoad = ({ task, fullPath, openEditor = true, lastTaskSnapshot, root = rootHandle() }) => {
    batch(() => {
      clearLoadedTaskState();
      selectionService.setLoadedTaskIsDemo(task.isDemo === true);
      selectionService.setLoadedTaskPath(fullPath);
      if (!task.isDemo) rememberTaskCatalog(task.handle, root);
      selectionService.setLoadedTaskHandle(task.handle);
    });
    if (openEditor && !task.isDemo && !task.handle.cloud) void lastTaskHistory.remember(lastTaskSnapshot);
    if (openEditor) props.onOpenTab?.(TABS.GENERAL.id);
    if (task.isDemo) void selectTaskCandidate(task);
    console.log("Выбранное задание:", fullPath);
  };

  const selectTaskCandidate = async (task, { external = false } = {}) => {
    if (galleryBusy() || protocolBusy() || (selectionReceiving() && !external)) return;
    taskLoadRevision += 1;
    const requestId = ++taskInfoRevision;
    const summaryRequest = ++inputSummaryRevision;
    setSelectedTask(task);
    setTaskInfo(EMPTY_TASK_INFO);
    setTaskResultsText("");

    const isCurrentSelection = () => !(
      requestId !== taskInfoRevision
      || selectedTask()?.handle !== task.handle
    );

    // Сводки читаются независимо: задержка или ошибка одной не скрывает другую.
    // Повторный выбор той же строки также перечитывает файлы после расчёта.
    await Promise.all([
      (async () => {
        try {
          const info = await readTaskSummary(task.handle);
          if (isCurrentSelection() && summaryRequest === inputSummaryRevision) setTaskInfo(info);
        } catch (error) {
          if (!isCurrentSelection() || summaryRequest !== inputSummaryRevision) return;
          console.error("Ошибка чтения информации о выбранном задании:", error);
          setTaskInfo({
            summaryText: "Ошибка чтения информации о задании: "
              + (error?.message || error?.name || String(error)),
          });
        }
      })(),
      (async () => {
        try {
          const text = await readTaskResultsSummary(task.handle);
          if (isCurrentSelection()) setTaskResultsText(text);
        } catch (error) {
          if (!isCurrentSelection()) return;
          console.error("Ошибка чтения результатов расчёта:", error);
          setTaskResultsText("Ошибка чтения результатов расчёта: "
            + (error?.message || error?.name || String(error)));
        }
      })(),
    ]);
  };

  // Refresh only the displayed input summary, never the loaded model or results.
  createEffect(on(() => props.savedSummary, saved => {
    const task = untrack(selectedTask), requestId = taskInfoRevision;
    if (!saved || !task || task.isDemo) return;
    const refreshRequest = ++summaryRefreshRevision;
    const current = () => !disposed && requestId === taskInfoRevision && task === selectedTask()
      && refreshRequest === summaryRefreshRevision;
    void (async () => {
      if (task.handle !== saved.taskHandle && !await task.handle.isSameEntry(saved.taskHandle)) return;
      if (!current()) return;
      const summaryRequest = ++inputSummaryRevision;
      const info = await readTaskSummary(task.handle);
      if (current() && summaryRequest === inputSummaryRevision) setTaskInfo(info);
    })().catch(error => {
      if (current()) setTaskInfo({ summaryText: "Ошибка чтения сводки: " + error.message });
    });
  }));

  const offerTaskLoad = (request) => {
    if (omClientState().busy) {
      showTaskError("Дождитесь завершения операции с OM-данными, затем загрузите другое задание.");
      return;
    }
    if (loadedTaskHandle() && (unsavedChangesService.hasDirty() || omClientState().dirty)) {
      setPendingTaskLoad(request);
      queueMicrotask(() => {
        if (!unsavedDialog.open) unsavedDialog.showModal();
        returnToEditingButton?.focus();
      });
      return;
    }
    commitTaskLoad(request);
  };

  const handleLaunchComplete = async (entries, action, context) => {
    const isCurrent = context.isCurrent;
    if (!isCurrent()) return;
    let report;
    if (action === "import") {
      report = { imported: 0, messages: [] };
      if (context.result.state === "completed") {
        const groups = new Map();
        for (const entry of entries) {
          const root = entry.rootHandle ?? context.root;
          if (!groups.has(root)) groups.set(root, []);
          groups.get(root).push({ path: entry.taskPath ?? entry.path, enabled: entry.enabled });
        }
        for (const [root, tasks] of groups) {
          if (!isCurrent()) return report;
          const imported = await importUsedTaskMaterials(root, tasks, { isCurrent });
          report.imported += imported?.imported ?? 0;
          report.messages.push(...(imported?.messages ?? []).map(message =>
            ({ ...message, path: `${root.name}/${message.path}` })));
        }
      } else {
        report.messages.push({ level: "info", path: "Список заданий",
          text: "Clark сообщил об ошибке импорта данных. Автоперенос XAP.lib не выполнялся: свежесть kvs.txt не подтверждена." });
      }
    }
    if (!isCurrent()) return report;
    const root = rootHandle(), task = selectedTask();
    if (!root || !task || task.handle.cloud || task.isDemo) return report;
    const segments = await root.resolve(task.handle);
    if (!isCurrent() || root !== rootHandle() || task !== selectedTask() || !segments) return report;
    const relativePath = segments.join("/").toLowerCase();
    if (!entries.some(entry => entry.enabled && (entry.rootHandle ?? context.root) === root
      && (entry.taskPath ?? entry.path).toLowerCase() === relativePath)) return report;
    if (action === "import") setPreviewRevision(value => value + 1);
    await taskStatus.refresh();
    await selectTaskCandidate(task);
    return report;
  };

  const requestDemoLoad = async () => {
    if (operation() || galleryBusy() || protocolBusy()) return;
    if (demoLoading()) return;
    const requestId = ++taskLoadRevision;
    setDemoLoading(true);
    try {
      const handle = await loadDemoTask();
      if (requestId !== taskLoadRevision) return;
      offerTaskLoad({
        task: { name: DEMO_TASK_NAME, handle, isDemo: true },
        fullPath: DEMO_TASK_NAME,
      });
    } catch (error) {
      if (requestId !== taskLoadRevision) return;
      showTaskError(
        "Демонстрационная задача не загружена: "
        + (error?.message || error?.name || String(error)),
      );
    } finally {
      setDemoLoading(false);
    }
  };

  const requestTaskLoad = async () => {
    if (operation() || galleryBusy() || protocolBusy()) return;
    const task = selectedTask();
    if (!task) return;
    const requestId = ++taskLoadRevision;

    try {
      const loaded = loadedTaskHandle();
      let same = task.handle === loaded;
      if (!same && loaded && typeof task.handle.isSameEntry === "function") {
        try { same = await task.handle.isSameEntry(loaded); }
        catch { /* A stale handle follows the regular task-opening path. */ }
      }
      if (requestId !== taskLoadRevision || selectedTask()?.handle !== task.handle) return;
      if (same && loaded === loadedTaskHandle()) {
        props.onOpenTab?.(TABS.GENERAL.id);
        return;
      }
      const root = rootHandle();
      if (!root) return;
      const lastTaskSnapshot = lastTaskHistory.capture(projects(), selectedProject(), tasks(), task);

      const [, fullPath] = await Promise.all([
        task.handle.getDirectoryHandle(DIRECTORIES.INPUT),
        getFullPath(root, task.handle),
      ]);
      if (requestId !== taskLoadRevision) return;

      offerTaskLoad({ task, fullPath, lastTaskSnapshot, root });
    } catch (error) {
      if (requestId !== taskLoadRevision) return;
      if (error?.name === "NotFoundError") {
        showLoadError(task.name);
        return;
      }
      console.error("Ошибка обработки задания:", error);
    }
  };

  const confirmTaskLoad = () => {
    const request = pendingTaskLoad();
    if (!request) return;
    setPendingTaskLoad(null);
    unsavedDialog.close();
    commitTaskLoad(request);
  };

  const returnToEditing = () => {
    setPendingTaskLoad(null);
    unsavedDialog.close();
    props.onReturnToEditing?.();
  };

  return (
    <div class="tasks-scroll-viewport">
    <div class="tasks-layout" ref={taskPanels}>
      <Show when={download()} keyed>{item => <CloudDownloadDialog task={item} project={selectedProject()} disk={diskHandle()}
      catalogs={catalogs()} onDone={finishCloudDownload} onClose={() => setDownload(null)} />}</Show>
      <TaskAccessDialog open={accessOpen() && props.active !== false && !props.helpOpen}
        disk={diskHandle()} picked={diskPicked()} count={catalogs().length} busy={accessBusy() || bindingBusy()}
        localSolver={localSolver()} serverCapabilities={props.serverCapabilities}
        notice={bindingNotice()} bound={catalogsBound()} onPick={handlePickDirectory} onBind={bindWorkspace} onClose={closeAccess} />
      <div class="task-browser-panel">
        <div class="task-browser-content">
          <div class="box task-catalog-box">
            <div class="task-project-heading">
              <h4><label for="projectCatalog">Каталоги с проектами</label></h4>
              <a class="task-app-link" href={pairedAppHref("editor", import.meta.env.BASE_URL)}
                target="_blank" rel="noopener noreferrer" title="Открыть Viewer в новой вкладке"
                aria-label="Открыть Viewer в новой вкладке">Viewer ↗</a>
            </div>
            <select id="projectCatalog" ref={catalogSelect} class="task-project-select" aria-label="Каталоги с проектами"
              value={cloud.value()} disabled={accessDisabled() || (!catalogs().length && !cloud.catalogs().length)}
              onChange={event => handleCatalogChange(event.currentTarget.value)}>
              <option value="" selected={!rootHandle()}>Выберите каталог</option>
              {catalogs().map(catalog => <option value={catalog.name} selected={cloud.value() === catalog.name}>{catalog.name}</option>)}
              {cloud.catalogs().map(item => <option value={item.id} selected={cloud.value() === item.id}>☁ {item.name}</option>)}
            </select>
            <Show when={cloud.error()}><span role="status">{cloud.error()} <button type="button" onClick={cloud.refresh}>Повторить</button></span></Show>
            <span id="rootName">{rootName()}</span>
          </div>
          <div class="box">
            <div class="task-project-heading">
              <h4><label for="listProject">Список проектов</label></h4>
              <div class="task-project-actions">
                <button type="button" class="task-project-browse" disabled={rootHandle()?.cloud || !rootHandle() || navigationBlocked()}
                  aria-label="Просмотр каталога с проектами" title="Просмотр каталога с проектами (выбор не изменяется)" onClick={browseProjects}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                    <path d="M3 7V5h7l2 2h9v13H3V7Z" /><path d="M3 10h18" />
                  </svg>
                </button>
                <button type="button" class="task-status-refresh" disabled={!rootHandle() || navigationBlocked()}
                  aria-label="Обновить список проектов" title="Обновить список проектов" aria-busy={projectListBusy()}
                  onClick={refreshProjects}>↻</button>
              </div>
            </div>
            <select
              id="listProject"
              class="task-project-select"
              value={selectedProject()}
              disabled={navigationBlocked()}
              onChange={handleProjectChange}
            >
              <ProjectSelectValue value={selectedProject()} placeholder="Выбрать проект" marked={selectedProject() === lastProjectName()} />
              <option value="" selected={!selectedProject()}>Выбрать проект</option>
              {projects().map((project) => (
                <option value={project.name} selected={project.name === selectedProject()}><Show when={project.name === lastProjectName()}><LastOpenedTaskMarker label="Последний открытый проект" /></Show>{project.name}</option>
              ))}
            </select>
            <Show when={projectBrowseNotice()}><p class="task-project-notice" role="status">{projectBrowseNotice()}</p></Show>
          </div>
          <div class="task-list-group">
            <div class="task-list-heading">
              <h4>Список заданий выбранного проекта</h4>
              <button
                type="button"
                class="task-demo-button"
                disabled={demoLoading() || galleryBusy() || protocolBusy()}
                aria-busy={demoLoading()}
                title="Загрузить демонстрационную задачу для редактирования"
                onClick={requestDemoLoad}
              >
                Демо
              </button>
              <button
                type="button"
                class="task-status-refresh"
                disabled={!selectedProject() || navigationBlocked() || taskStatus.busy() || projectZoneBusy()}
                aria-label="Обновить список заданий"
                aria-busy={taskListBusy() || taskStatus.busy() || projectZoneBusy()}
                title={supportsProjectInputs(rootHandle(), workspaceBinding())
                  ? "Обновить список заданий, проверить и снять блокировку Windows на запись с исходных данных всех заданий выбранного проекта"
                  : workspaceBinding()?.inputZonesVersion === 1
                    ? "Обновить список заданий и проверить метки Windows через CLARK" : "Обновить список заданий"}
                onClick={refreshTasks}
              >↻</button>
            </div>
            <Show when={projectZoneNotice()}><p class="task-project-notice" role="status">{projectZoneNotice()}</p></Show>
            <div
              id="listTask"
              class="listTask"
              ref={taskListElement}
              tabIndex="0"
            >
              {tasks().map((task) => (
                <div
                  classList={{
                    "listTask-item": true,
                    "task-status-row": true,
                    "is-zone-blocked": taskZone(task).blocked,
                    "is-zone-unknown": taskZone(task).unknown,
                    selected: selectedTask()?.handle === task.handle,
                  }}
                  draggable={taskLaunchOpen() && !navigationBlocked() && !task.isDemo && !task.handle.cloud}
                  onDragStart={event => {
                    if (!taskLaunchOpen() || navigationBlocked() || task.isDemo || task.handle.cloud) {
                      event.preventDefault(); return;
                    }
                    setDraggedTask({ rootHandle: rootHandle(), handle: task.handle });
                    event.dataTransfer.effectAllowed = "copy";
                    event.dataTransfer.setData(TASK_DRAG_TYPE, `${rootHandle().name}/${selectedProject()}/${task.name}`);
                    event.dataTransfer.setData("text/plain", `${rootHandle().name}/${selectedProject()}/${task.name}`);
                  }}
                  onDragEnd={() => setDraggedTask(null)}
                  onClick={() => selectTaskCandidate(task)}
                  onDblClick={() => {
                    if (selectedTask()?.handle === task.handle) void requestTaskLoad();
                  }}
                  title={[taskZone(task).message, task.handle.cloud ? "Двойной щелчок — открыть облачное задание для чтения"
                    : "Двойной щелчок — загрузить задание для редактирования"].filter(Boolean).join("\n")}
                >
                  <TaskStatusCells status={taskStatus(task.handle)} disabled={operationsBlocked() || Boolean(pendingTaskLoad())}
                    onOpenProtocols={() => { void openTestProtocols(task); }} />
                  <span class="task-status-name">
                    <span class="task-status-label"><Show when={isLastTask(task)}><LastOpenedTaskMarker label="Последнее открытое задание" /></Show>{task.name}</span>
                    <TaskProtocolDownload taskHandle={task.handle} taskName={task.name} record={protocolDownloads(task.handle)}
                      disabled={operationsBlocked() || Boolean(pendingTaskLoad())} />
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div class="task-browser-actions">
          <div class="task-load-slot" classList={{ "has-cloud-task": selectedTask()?.handle.cloud }}>
            <button
              class="task-load-button"
              aria-hidden={selectedTask()?.handle.cloud || undefined}
              disabled={selectedTask()?.handle.cloud || !selectedTask() || galleryBusy() || selectionReceiving() || protocolBusy()}
              onClick={requestTaskLoad}
            >
              <span class="task-load-label">
                <span class="task-load-leading">
                  <Show keyed when={loadedTaskPath()}>
                    {() => (
                      <span
                        class="task-load-confirmation"
                        role="status"
                        aria-label="Задание загружено"
                        title="Задание загружено"
                      >
                        ✓
                      </span>
                    )}
                  </Show>
                </span>
                <span class="task-load-text">Загрузить для редактирования</span>
                <span class="task-load-trailing" aria-hidden="true" />
              </span>
            </button>
            <Show when={selectedTask()?.handle.cloud}>
              <div class="cloud-task-actions">
                <button type="button" disabled={navigationBlocked()} onClick={() => setDownload(selectedTask())}>
                  <span>Загрузить на</span>{" "}<span>локальный диск</span>
                </button>
                <button type="button" disabled={navigationBlocked()} onClick={requestTaskLoad}>
                  <span>Открыть</span>{" "}<span>для чтения</span>
                </button>
              </div>
            </Show>
          </div>
          <button type="button" class="task-cross-open-button"
            disabled={!selectedTask() || selectedTask()?.isDemo || !selectionChannel.supported || navigationBlocked() || selectionSending()}
            aria-busy={selectionSending()}
            title="Выбрать каталог проектов, проект и задание в открытом Viewer; браузер может ограничить переключение вкладки"
            onClick={showInViewer}>Выбрать в Viewer</button>
          <button
            type="button"
            class="task-launch-open-button"
            disabled={taskLaunchDisabled()}
            title={taskListUnavailable()}
            onClick={openTaskLaunch}
          >
            Формирование списка заданий и запуск приложений
          </button>
          <button type="button" class="task-om-open-button"
            disabled={operationsBlocked()}
            title="Данные OM-модели и конфигурация обмена для загруженного в редактор задания"
            onClick={openOMClient}>Клиентская модель…</button>
          <Show when={registration()}>
            {action => <a href={action().href} target="_blank" rel="noopener noreferrer" title={action().notice}
              style={{ "grid-column": "1 / -1", color: "#a8d7ff", "text-align": "center", padding: "8px 0" }}>
              {action().label}
            </a>}
          </Show>
          <Show when={props.serverCapabilities?.deployment === "lan" && props.onOpenServerJobs && !registration()}>
            <button type="button" class="task-server-jobs-button" style={{ "grid-column": "1 / -1" }}
              disabled={navigationBlocked() || !props.serverCapabilities.authorized}
              title={props.serverCapabilities.authorized ? undefined : !props.serverCapabilities.apiAvailable
                ? "Служба серверных расчётов недоступна."
                : workstation() ? "Рабочее место не определено. Обратитесь к администратору."
                : "Нет доступа к заданиям. Проверьте права доменной учётной записи у администратора."}
              onClick={() => props.onOpenServerJobs({
                monitor: props.serverCapabilities.monitorAvailable,
                station: props.serverCapabilities.station, reportError: showTaskError,
                diskHandle: diskHandle(), rootHandle: rootHandle(), catalogs: catalogs(),
                refresh: () => refreshDirectoryLists(true),
              })}>{serverJobsTitle(workstation(), props.serverCapabilities.monitorAvailable)}<Show when={props.serverCapabilities?.readyCount > 0}>
                <span role="status"> · Готово к получению — {props.serverCapabilities.readyCount}</span>
              </Show></button>
          </Show>
        </div>
        <Show when={lastTaskNotice()}><p class="task-last-opened-notice" role="status">{lastTaskNotice()}</p></Show>
        <div class="task-panel-caption">выбор задания</div>
      </div>
      <div class="task-panel-splitter" role="separator" aria-orientation="vertical"
        aria-label="Ширина панели выбора задания" tabIndex="0"
        title="Перетащите границу; двойной щелчок — исходные пропорции" />
      <div class="task-summary-panel">
        <Show when={previewRevision()} keyed>
          {() => (
            <TaskGeometryPreview
              taskHandle={selectedTask()?.handle}
              loadedTaskHandle={loadedTaskHandle()}
              model={modelService.getModel()}
              active={props.active}
            />
          )}
        </Show>
        <div class="task-summary-content">
          <textarea
            class="task-summary-text"
            aria-label="Информация о выбранном задании"
            readOnly
            value={taskInfo().summaryText}
          />
        </div>
        <div class="task-panel-caption">исходные данные</div>
      </div>

      <div class="task-panel-splitter" role="separator" aria-orientation="vertical"
        aria-label="Ширина панели исходных данных" tabIndex="0"
        title="Перетащите границу; двойной щелчок — исходные пропорции" />
      <TaskMediaPanel taskHandle={selectedTask()?.handle} active={props.active}
        disabled={galleryDisabled()} refreshKey={previewRevision()} onBusyChange={setGalleryBusy}
        resultsSummary={taskResultsText()} />

      <TaskLaunchWindow
        open={taskLaunchVisible()}
        rootHandle={taskLaunchRoot()}
        diskHandle={diskHandle()} catalogs={catalogs()} draggedTask={draggedTask()}
        initialRect={taskLaunchRect()}
        onNavigate={navigateQueuedTask}
        onQueueChange={root => saveTaskQueueCatalog(diskHandle(), root.name)}
        localSolver={localSolver()} serverCapabilities={server()}
        launchStation={launchStation()}
        onServerSubmit={props.onServerSubmit} onLocalSettings={requestLocalSettings}
        binding={taskLaunchBinding()}
        settingsRequest={settingsRequest()}
        bindingBusy={bindingBusy()}
        blockedMessage={omClientState().busy ? "Дождитесь завершения операции с OM-данными."
          : omClientState().dirty ? `Сохраните или отмените изменения OM-модели: ${omClientState().path}.` : ""}
        onBusyChange={setLaunchBusy}
        onClose={() => setTaskLaunchOpen(false)}
        onSave={props.onSave}
        onBeforeImport={(_entries, loadedIncluded) => {
          if (loadedIncluded) clearLoadedTaskState();
        }}
        onLaunchComplete={handleLaunchComplete}
      />

      <OMClientWindow request={omClientRequest()} onStateChange={setOMClientState}
        onFilesChange={() => { void taskStatus.refresh(); }}
        amplitudes={modelService.getModel().amps ?? []} amplitudesDirty={unsavedChangesService.isDirty("amps")}
        taskModel={modelService.getModel()}
        dirtyParts={["amps", "elements", "regions", "moves", "general"].filter(part => unsavedChangesService.isDirty(part))}
        locked={launchBusy() || bindingBusy() || operationBusy()} />

      <SketchRequestDialog mode={props.active !== false && geometryMode() !== "planar2da" ? geometryMode() : null} project={rootHandle()?.cloud ? "" : selectedProject()}
        onSaveTask={saveGeometryTask} onClose={() => setGeometryMode(null)} />
      <PlanarImportDialog open={props.active !== false && geometryMode() === "planar2da"} project={rootHandle()?.cloud ? "" : selectedProject()}
        onSaveTask={saveGeometryTask} onClose={() => setGeometryMode(null)} />
      <TaskOperationDialog request={operation()} busy={operationBusy()} error={operationError()}
        failed={operationFailed()} onSubmit={submitTaskOperation} onClose={() => setOperation(null)} />

      <dialog
        class="task-load-error-dialog"
        aria-label="Ошибка выполнения действия"
        aria-describedby="task-error-message"
        ref={(el) => (taskErrorDialog = el)}
        onClose={() => {
          setTaskErrorMessage("");
          taskErrorReturnFocus?.focus();
          taskErrorReturnFocus = null;
        }}
      >
        <p id="task-error-message">{taskErrorMessage()}</p>
        <button
          type="button"
          ref={(el) => (taskErrorCloseButton = el)}
          onClick={() => taskErrorDialog.close()}
        >
          Закрыть
        </button>
      </dialog>

      <dialog
        class="task-unsaved-dialog"
        ref={(el) => (unsavedDialog = el)}
        onCancel={(event) => event.preventDefault()}
      >
        <p>
          В редакторе есть несохранённые изменения. Загрузить другое задание
          без сохранения текущих данных, включая данные клиентской модели OM?
        </p>
        <div class="task-unsaved-actions">
          <button onClick={confirmTaskLoad}>
            Загрузить без сохранения
          </button>
          <button
            ref={(el) => (returnToEditingButton = el)}
            onClick={returnToEditing}
          >
            Вернуться к редактированию
          </button>
        </div>
      </dialog>
    </div>
    </div>
  );
}
