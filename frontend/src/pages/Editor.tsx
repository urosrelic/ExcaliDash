import "@excalidraw/excalidraw/index.css";
import * as api from "../api";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
} from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { getInitialLangCode } from "../components/LanguageSelector";
import type { UserIdentity } from "../utils/identity";
import { translateCurrent } from "../i18n";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { usePreference } from "../context/PreferencesContext";
import { useEditorChrome } from "./editor/useEditorChrome";
import { useEditorIdentity } from "./editor/useEditorIdentity";
import { EditorDialogs } from "./editor/EditorDialogs";
import { EditorView } from "./editor/EditorView";
import { useLibraryImportFromUrl } from "./editor/useLibraryImportFromUrl";
import { useEditorSnapshotGuards } from "./editor/useEditorSnapshotGuards";
import { useEditorSceneLoader } from "./editor/useEditorSceneLoader";
import { useEditorCollaboration } from "./editor/useEditorCollaboration";
import { useEditorPersistence } from "./editor/useEditorPersistence";
import { useEditorCanvasHandlers } from "./editor/useEditorCanvasHandlers";
import { useEditorCommands } from "./editor/useEditorCommands";
import { useEditorElementTracking } from "./editor/useEditorElementTracking";
import { useEditorBroadcast } from "./editor/useEditorBroadcast";
import { useEditorFileUploads } from "./editor/useEditorFileUploads";
import { useEditorSceneApi } from "./editor/useEditorSceneApi";
import { useEditorGridStep } from "./editor/useEditorGridStep";
import { useEditorDefaultElementStyle } from "./editor/useEditorDefaultElementStyle";
import type { DefaultElementStyle } from "../utils/defaultElementStyle";
import { freezeScene, useSceneStore } from "./editor/useSceneStore";
import type { SceneBase } from "./editor/sceneBase";
import { useKeyboardLayoutFix } from "./editor/useKeyboardLayoutFix";
import { useKeepTextEditingOnWindowBlur } from "./editor/useKeepTextEditingOnWindowBlur";
import { useToolbarLetterShortcuts } from "./editor/useToolbarLetterShortcuts";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { createCommittedScene } from "../utils/sync";
import { DEFAULT_GRID_STEP } from "../components/GridStepSelector";
import { sceneCacheUserId } from "../utils/sceneCache";
import { toast } from "sonner";
import {
  readStoredPenMode,
  readStoredPressureMode,
  readStoredPressureSensitivity,
  type PressureMode,
} from "./editor/PenPressureControl";

const MINIMAP_STORAGE_KEY = "excalidash:minimap-open";

const readStoredBool = (key: string, fallback: boolean): boolean => {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // ignore
  }
  return fallback;
};

export const Editor: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  // Keep a departing drawing's queue and refs alive for its unmount flush,
  // while the next drawing starts with its own scene, version and permissions.
  return <ExcalidrawEditor key={id} />;
};

const ExcalidrawEditor: React.FC = () => {
  useKeyboardLayoutFix();
  useKeepTextEditingOnWindowBlur();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, toggleTheme } = useTheme();
  const { user, authEnabled, loading: isAuthLoading } = useAuth();
  const [accessLevel, setAccessLevel] = useState<
    "none" | "view" | "edit" | "owner"
  >("none");
  const canEdit = accessLevel === "edit" || accessLevel === "owner";
  const [drawingName, setDrawingName] = useState(() =>
    typeof location.state?.drawingName === "string"
      ? location.state.drawingName
      : translateCurrent("editor.defaultName"),
  );
  const [isRenaming, setIsRenaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [initialData, setInitialData] = useState<any>(null);
  const [isSceneLoading, setIsSceneLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSavingOnLeave, setIsSavingOnLeave] = useState(false);
  const [appendDroppedDrawings] = usePreference("appendDroppedDrawings", false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [langCode, setLangCode] = usePreference(
    "language",
    getInitialLangCode(),
  );
  const [gridStep, setGridStep] = usePreference("gridStep", DEFAULT_GRID_STEP);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isMinimapOpen, setIsMinimapOpen] = useState(() =>
    readStoredBool(MINIMAP_STORAGE_KEY, true),
  );
  const [pressureMode, setPressureMode] = useState<PressureMode>(
    readStoredPressureMode,
  );
  const [pressureSensitivity] = useState<number>(readStoredPressureSensitivity);
  const [penModeEnabled] = useState<boolean>(readStoredPenMode);
  const [boardDefaultStyle, setBoardDefaultStyle] =
    useState<DefaultElementStyle | null>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const [historyPreview, setHistoryPreview] =
    useState<api.DrawingSnapshotFull | null>(null);
  useEditorChrome({ drawingName });
  const me: UserIdentity = useEditorIdentity(user);
  const [isReady, setIsReady] = useState(false);
  const [isSceneConfirmed, setIsSceneConfirmed] = useState(false);
  const { elementVersionMap, hasElementChanged, recordElementVersion } =
    useEditorElementTracking();
  const isBootstrappingScene = useRef(true);
  const hasHydratedInitialScene = useRef(false);
  const isUnmounting = useRef(false);
  const latestElementsRef = useRef<readonly any[]>([]);
  const initialSceneElementsRef = useRef<readonly any[]>([]);
  const latestFilesRef = useRef<any>(null);
  const lastSyncedFilesRef = useRef<Record<string, any>>({});
  const lastSyncedElementOrderRef = useRef<readonly string[] | null>(null);
  const lastPersistedFilesRef = useRef<Record<string, any>>({});
  // fileId -> stored ref URL for images uploaded via the per-file endpoint.
  const uploadedFileRefsRef = useRef<Record<string, string>>({});
  const latestAppStateRef = useRef<any>(null);
  const debouncedSaveRef = useRef<
    | ((
        drawingId: string,
        elements: readonly any[],
        appState: any,
        files?: Record<string, any>,
      ) => void)
    | null
  >(null);
  const currentDrawingVersionRef = useRef<number | null>(null);
  const sceneBaseRef = useRef<SceneBase | null>(null);
  const draftRecoveredRef = useRef(false);
  const lastPersistedElementsRef = useRef<readonly any[]>([]);
  const [committedScene] = useState(createCommittedScene);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const suspiciousBlankLoadRef = useRef(false);
  const hasSceneChangesSinceLoadRef = useRef(false);
  const localSceneRevisionRef = useRef(0);
  const savedSceneRevisionRef = useRef(0);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const excalidrawAPI = useRef<any>(null);
  const { resolveSafeSnapshot, normalizeImageElementStatus } =
    useEditorSnapshotGuards({
      committedScene,
      lastPersistedElementsRef,
      initialSceneElementsRef,
      latestElementsRef,
    });
  const flushBroadcastRef = useRef<() => void>(() => undefined);
  useLayoutEffect(
    () => () => {
      flushBroadcastRef.current();
      freezeScene(excalidrawAPI);
    },
    [],
  );
  const sceneStoreRefs = React.useMemo(
    () => ({
      sceneBase: sceneBaseRef,
      currentDrawingVersion: currentDrawingVersionRef,
      excalidrawAPI,
      localSceneRevision: localSceneRevisionRef,
      savedSceneRevision: savedSceneRevisionRef,
      latestAppState: latestAppStateRef,
      suspiciousBlankLoad: suspiciousBlankLoadRef,
      uploadedRefs: uploadedFileRefsRef,
    }),
    [],
  );
  const sceneStore = useSceneStore({
    drawingId: id,
    drawingName,
    userId: isAuthLoading ? null : sceneCacheUserId(user, authEnabled),
    canEdit,
    refs: sceneStoreRefs,
    resolveSafeSnapshot,
  });
  const markSceneChanged = useCallback(() => {
    hasSceneChangesSinceLoadRef.current = true;
    localSceneRevisionRef.current++;
    sceneStore?.saveDraftSoon();
  }, [sceneStore]);
  const handleDraftRecovered = useCallback(() => {
    draftRecoveredRef.current = true;
  }, []);
  useEffect(() => {
    isUnmounting.current = false;
    return () => {
      isUnmounting.current = true;
    };
  }, []);
  const handleSocketAccessDenied = useCallback(() => {
    sceneStore?.forget();
    if (!id || !location.pathname.startsWith("/editor/")) return;
    navigate(`/shared/${id}${location.search}${location.hash}`, {
      replace: true,
    });
  }, [
    id,
    location.hash,
    location.pathname,
    location.search,
    navigate,
    sceneStore,
  ]);
  const handleReadOnly = useCallback(() => setAccessLevel("view"), []);
  const {
    peers,
    followedUserId,
    toggleFollow,
    socketMeRef,
    socketRef,
    isSyncing,
    onPointerUpdate,
  } = useEditorCollaboration({
    drawingId: id,
    me,
    isReady: isReady && isSceneConfirmed,
    excalidrawAPI,
    lastSyncedFilesRef,
    lastSyncedElementOrderRef,
    latestElementsRef,
    latestFilesRef,
    recordElementVersion,
    onAccessDenied: handleSocketAccessDenied,
    currentDrawingVersionRef,
    onReadOnly: handleReadOnly,
    latestAppStateRef,
    onBoardDefaultStyle: setBoardDefaultStyle,
    committedScene,
    sceneBaseRef,
    onRemoteVersion: sceneStore?.cacheSceneSoon,
  });
  const { scanNow: scanFileUploads } = useEditorFileUploads({
    canEdit,
    drawingId: id,
    isReady,
    excalidrawAPI,
    latestFiles: latestFilesRef,
    uploadedRefs: uploadedFileRefsRef,
  });
  const { emitFilesDeltaIfNeeded, fitInitialScene, setExcalidrawAPI } =
    useEditorSceneApi({
      canEdit,
      drawingId: id,
      excalidrawAPIRef: excalidrawAPI,
      isSyncing,
      socketRef,
      socketMeRef,
      lastSyncedFilesRef,
      latestFilesRef,
      latestElementsRef,
      latestAppStateRef,
      debouncedSaveRef,
      markSceneChanged,
      uploadedRefs: uploadedFileRefsRef,
      scanFileUploads,
      setIsReady,
    });
  useEditorGridStep({ excalidrawAPI, isReady, gridStep });
  useToolbarLetterShortcuts({ containerRef: editorContainerRef, isReady });
  // State mirror of the Excalidraw API so the Slides panel re-renders when it is set.
  const [slidesAPI, setSlidesAPI] = useState<any>(null);
  const handleSetExcalidrawAPI = useCallback(
    (excalidrawApi: any) => {
      setExcalidrawAPI(excalidrawApi);
      setSlidesAPI(excalidrawApi);
    },
    [setExcalidrawAPI],
  );
  const persistenceRefs = React.useMemo(
    () => ({
      committedScene,
      currentDrawingVersion: currentDrawingVersionRef,
      debouncedSave: debouncedSaveRef,
      excalidrawAPI,
      isSyncing,
      isUnmounting,
      localSceneRevision: localSceneRevisionRef,
      savedSceneRevision: savedSceneRevisionRef,
      lastPersistedElements: lastPersistedElementsRef,
      lastPersistedFiles: lastPersistedFilesRef,
      lastSyncedFiles: lastSyncedFilesRef,
      latestAppState: latestAppStateRef,
      latestElements: latestElementsRef,
      latestFiles: latestFilesRef,
      saveQueue: saveQueueRef,
      suspiciousBlankLoad: suspiciousBlankLoadRef,
      uploadedRefs: uploadedFileRefsRef,
      sceneBase: sceneBaseRef,
      socket: socketRef,
    }),
    [committedScene, isSyncing, socketRef],
  );
  const {
    autosaveFailing,
    debouncedSave,
    debouncedSaveLibrary,
    debouncedSavePreview,
    enqueueSceneSave,
    saveDataRef,
    savePreviewRef,
    historyRestorePendingRef,
    runHistoryRestore,
  } = useEditorPersistence({
    drawingId: id,
    canEdit,
    refs: persistenceRefs,
    user,
    normalizeImageElementStatus,
    resolveSafeSnapshot,
    onReadOnly: handleReadOnly,
    sceneStore,
  });
  const {
    resolveInitialStyleAppState,
    handleSetBoardDefaultStyle,
    handleClearBoardDefaultStyle,
  } = useEditorDefaultElementStyle({
    drawingId: id,
    canEdit,
    isReady,
    excalidrawAPI,
    enqueueSceneSave,
    setBoardDefaultStyle,
  });
  const { broadcastChanges, flushBroadcastChanges } = useEditorBroadcast({
    drawingId: id,
    excalidrawAPI,
    lastSyncedElementOrderRef,
    lastSyncedFilesRef,
    latestAppStateRef,
    latestFilesRef,
    socketMeRef,
    socketRef,
    uploadedRefs: uploadedFileRefsRef,
    debouncedSave,
    debouncedSavePreview,
    hasElementChanged,
    recordElementVersion,
    markSceneChanged,
  });
  useLayoutEffect(() => {
    flushBroadcastRef.current = flushBroadcastChanges;
  }, [flushBroadcastChanges]);
  const sceneLoaderRefs = React.useMemo(
    () => ({
      committedScene,
      elementVersionMap,
      saveQueue: saveQueueRef,
      latestElements: latestElementsRef,
      initialSceneElements: initialSceneElementsRef,
      latestFiles: latestFilesRef,
      isSyncing,
      lastSyncedFiles: lastSyncedFilesRef,
      lastSyncedElementOrder: lastSyncedElementOrderRef,
      lastPersistedFiles: lastPersistedFilesRef,
      currentDrawingVersion: currentDrawingVersionRef,
      sceneBase: sceneBaseRef,
      lastPersistedElements: lastPersistedElementsRef,
      suspiciousBlankLoad: suspiciousBlankLoadRef,
      hasSceneChangesSinceLoad: hasSceneChangesSinceLoadRef,
      localSceneRevision: localSceneRevisionRef,
      savedSceneRevision: savedSceneRevisionRef,
      excalidrawAPI,
      latestAppState: latestAppStateRef,
      isBootstrappingScene,
      hasHydratedInitialScene,
    }),
    [committedScene, elementVersionMap, isSyncing],
  );
  const handleLibraryChange = useEditorSceneLoader({
    id,
    user,
    isReady,
    canEdit,
    debouncedSaveLibrary,
    location,
    navigate,
    refs: sceneLoaderRefs,
    setAccessLevel,
    setDrawingName,
    setInitialData,
    setIsReady,
    setIsSceneLoading,
    setLoadError,
    setIsSceneConfirmed,
    sceneStore,
    onDraftRecovered: handleDraftRecovered,
    recordElementVersion,
    normalizeImageElementStatus,
    resolveInitialStyleAppState,
  });
  useLibraryImportFromUrl({ excalidrawAPIRef: excalidrawAPI, isReady, user });
  const canvasHandlerRefs = React.useMemo(
    () => ({
      debouncedSave: debouncedSaveRef,
      excalidrawAPI,
      hasHydratedInitialScene,
      initialSceneElements: initialSceneElementsRef,
      isBootstrappingScene,
      isSyncing,
      isUnmounting,
      latestAppState: latestAppStateRef,
      latestElements: latestElementsRef,
      latestFiles: latestFilesRef,
      lastPersistedElements: lastPersistedElementsRef,
      lastPersistedFiles: lastPersistedFilesRef,
      suspiciousBlankLoad: suspiciousBlankLoadRef,
    }),
    [isSyncing],
  );
  const { handleCanvasChange, handleCanvasDropCapture, generateIdForFile } =
    useEditorCanvasHandlers({
      appendDroppedDrawings,
      canEdit,
      debouncedSavePreview,
      drawingId: id,
      emitFilesDeltaIfNeeded,
      isReady,
      markSceneChanged,
      refs: canvasHandlerRefs,
      resolveSafeSnapshot,
      broadcastChanges,
    });
  const handleSceneChange = useCallback<typeof handleCanvasChange>(
    (elements, appState, files) => {
      fitInitialScene(appState);
      handleCanvasChange(elements, appState, files);
      if (id && canEdit && draftRecoveredRef.current && !appState.isLoading) {
        draftRecoveredRef.current = false;
        markSceneChanged();
        debouncedSave(id, elements, appState, files);
        toast.success(translateCurrent("editor.toast.draftRecovered"));
      }
    },
    [
      canEdit,
      debouncedSave,
      fitInitialScene,
      handleCanvasChange,
      id,
      markSceneChanged,
    ],
  );
  const commandRefs = React.useMemo(
    () => ({
      currentDrawingVersion: currentDrawingVersionRef,
      historyRestorePending: historyRestorePendingRef,
      excalidrawAPI,
      hasSceneChangesSinceLoad: hasSceneChangesSinceLoadRef,
      localSceneRevision: localSceneRevisionRef,
      savedSceneRevision: savedSceneRevisionRef,
      latestAppState: latestAppStateRef,
      latestElements: latestElementsRef,
      latestFiles: latestFilesRef,
      lastPersistedElements: lastPersistedElementsRef,
      lastPersistedFiles: lastPersistedFilesRef,
      saveData: saveDataRef,
      savePreview: savePreviewRef,
      suspiciousBlankLoad: suspiciousBlankLoadRef,
      uploadedRefs: uploadedFileRefsRef,
      sceneBase: sceneBaseRef,
    }),
    [historyRestorePendingRef, saveDataRef, savePreviewRef],
  );
  const {
    handleBackClick,
    handleBackIntent,
    handleExportClick,
    handleExportPdfClick,
    handleRenameStart,
    handleRenameSubmit,
  } = useEditorCommands({
    canEdit,
    drawingId: id,
    drawingName,
    enqueueSceneSave,
    flushBroadcastChanges,
    saveDraft: sceneStore?.saveDraftNow,
    isSavingOnLeave,
    newName,
    refs: commandRefs,
    resolveSafeSnapshot,
    setDrawingName,
    setIsRenaming,
    setIsSavingOnLeave,
    setNewName,
  });

  const handleToggleMinimap = useCallback(() => {
    setIsMinimapOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MINIMAP_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleZoomToFitAll = useCallback(() => {
    const api = excalidrawAPI.current;
    if (!api || typeof api.scrollToContent !== "function") return;
    const live = (api.getSceneElements?.() || []).filter(
      (el: any) => el && !el.isDeleted,
    );
    if (live.length === 0) return;
    api.scrollToContent(live, {
      fitToViewport: true,
      viewportZoomFactor: 0.88,
      animate: true,
    });
  }, []);

  // Shortcut: Shift+M toggles Minimap
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement) {
        const tag = e.target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          e.target.isContentEditable
        ) {
          return;
        }
      }
      if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === "KeyM") {
        e.preventDefault();
        handleToggleMinimap();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleToggleMinimap]);

  const handleChangePressureMode = useCallback((mode: PressureMode) => {
    setPressureMode(mode);
    try {
      window.localStorage.setItem("excalidash:pen-pressure-mode", mode);
    } catch {
      // ignore
    }
  }, []);

  const handleToggleTheme = useCallback(() => {
    const nextTheme: "light" | "dark" = theme === "dark" ? "light" : "dark";
    toggleTheme();
    const api = excalidrawAPI.current;
    if (api) {
      api.updateScene?.({
        appState: { theme: nextTheme },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      window.requestAnimationFrame(() => {
        excalidrawAPI.current?.refresh?.();
      });
    }
  }, [theme, toggleTheme]);

  return (
    <>
      <EditorView
        id={id}
        accessLevel={accessLevel}
        autosaveFailing={autosaveFailing}
        canEdit={canEdit}
        drawingName={drawingName}
        editorContainerRef={editorContainerRef}
        excalidrawAPIRef={excalidrawAPI}
        initialData={initialData}
        isReady={isReady}
        isHistoryOpen={isHistoryOpen}
        historyPreview={isHistoryOpen ? historyPreview : null}
        historyButtonRef={historyButtonRef}
        shareButtonRef={shareButtonRef}
        isRenaming={isRenaming}
        isSavingOnLeave={isSavingOnLeave}
        isSceneLoading={isSceneLoading}
        langCode={langCode}
        loadError={loadError}
        me={me}
        newName={newName}
        peers={peers}
        followedUserId={followedUserId}
        onToggleFollow={toggleFollow}
        theme={theme}
        onBackClick={handleBackClick}
        onBackIntent={handleBackIntent}
        onCanvasChange={handleSceneChange}
        onCanvasDropCapture={handleCanvasDropCapture}
        generateIdForFile={generateIdForFile}
        onExportClick={handleExportClick}
        onExportPdfClick={handleExportPdfClick}
        onLibraryChange={handleLibraryChange}
        onNavigateHome={() => navigate("/")}
        onNewNameChange={setNewName}
        onPointerUpdate={onPointerUpdate}
        onRenameCancel={() => setIsRenaming(false)}
        onRenameStart={handleRenameStart}
        onRenameSubmit={handleRenameSubmit}
        onSetExcalidrawAPI={handleSetExcalidrawAPI}
        slidesAPI={isReady ? slidesAPI : null}
        onSetLangCode={setLangCode}
        gridStep={gridStep}
        onSetGridStep={setGridStep}
        onShareOpen={() => setIsShareOpen(true)}
        isShareOpen={isShareOpen}
        onCloseShare={() => setIsShareOpen(false)}
        onHistoryOpen={() => setIsHistoryOpen(true)}
        onToggleTheme={handleToggleTheme}
        isMinimapOpen={isMinimapOpen}
        onToggleMinimap={handleToggleMinimap}
        onZoomToFitAll={handleZoomToFitAll}
        pressureMode={pressureMode}
        pressureSensitivity={pressureSensitivity}
        penModeEnabled={penModeEnabled}
        onChangePressureMode={handleChangePressureMode}
        hasBoardDefaultStyle={boardDefaultStyle !== null}
        onSetBoardDefaultStyle={() => void handleSetBoardDefaultStyle()}
        onClearBoardDefaultStyle={() => void handleClearBoardDefaultStyle()}
      />
      <EditorDialogs
        drawingId={id}
        historyButtonRef={historyButtonRef}
        getCurrentVersion={() => currentDrawingVersionRef.current}
        isHistoryOpen={isHistoryOpen}
        onPreviewHistory={setHistoryPreview}
        onRestoreSnapshot={(snapshotId) =>
          runHistoryRestore(
            id!,
            () => api.restoreDrawingSnapshot(id!, snapshotId),
            flushBroadcastChanges,
          )
        }
        onCloseHistory={() => setIsHistoryOpen(false)}
      />
    </>
  );
};
