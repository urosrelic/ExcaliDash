import React from "react";
import type { DrawingSnapshotFull } from "../../api";
import { HistoryPreviewCanvas } from "./HistoryPreviewCanvas";
import { MinimapOverlay } from "./MinimapOverlay";
import { StickyNoteTool } from "./StickyNoteTool";
import {
  PenPressureRuntime,
  type PressureMode,
} from "./PenPressureControl";
import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import {
  ArrowLeft,
  CloudOff,
  Download,
  FileText,
  History,
  Loader2,
  Map as MapIcon,
  Moon,
  Share2,
  Sun,
} from "lucide-react";
import clsx from "clsx";
import { Toaster } from "sonner";
import { LanguageSelector } from "../../components/LanguageSelector";
import { InlineEditInput } from "../../components/InlineEditInput";
import { GridControlPopover } from "../../components/GridControlPopover";
import { ShareModal } from "../../components/ShareModal";
import { UserAvatar as ProfileAvatar } from "../../components/UserAvatar";
import type { UserIdentity } from "../../utils/identity";
import { UIOptions, validateEmbeddableUrl } from "./shared";
import type { Peer } from "./useEditorCollaboration";

type EditorViewProps = {
  id?: string;
  accessLevel: "none" | "view" | "edit" | "owner";
  autosaveFailing: boolean;
  canEdit: boolean;
  drawingName: string;
  editorContainerRef: React.RefObject<HTMLDivElement>;
  excalidrawAPIRef: React.MutableRefObject<any>;
  initialData: any;
  isReady: boolean;
  isHistoryOpen: boolean;
  historyPreview: DrawingSnapshotFull | null;
  historyButtonRef: React.RefObject<HTMLButtonElement>;
  shareButtonRef: React.RefObject<HTMLButtonElement>;
  isRenaming: boolean;
  isSavingOnLeave: boolean;
  isSceneLoading: boolean;
  langCode: string;
  loadError: string | null;
  me: UserIdentity;
  newName: string;
  peers: Peer[];
  followedUserId: string | null;
  onToggleFollow: (peer: Peer) => void;
  theme: string;
  onBackClick: () => void;
  onBackIntent: () => void;
  onCanvasChange: (
    elements: readonly any[],
    appState: any,
    files?: Record<string, any>,
  ) => void;
  onCanvasDropCapture: (event: React.DragEvent<HTMLDivElement>) => void;
  onExportClick: () => void;
  onExportPdfClick: () => void;
  onLibraryChange: (items: readonly any[]) => void;
  onNavigateHome: () => void;
  onNewNameChange: (value: string) => void;
  onPointerUpdate: (payload: any) => void;
  onRenameCancel: () => void;
  onRenameStart: () => void;
  onRenameSubmit: () => void;
  onSetExcalidrawAPI: (api: any) => void;
  onSetLangCode: (langCode: string) => void;
  gridStep: number;
  onSetGridStep: (gridStep: number) => void;
  onShareOpen: () => void;
  isShareOpen: boolean;
  onCloseShare: () => void;
  onHistoryOpen: () => void;
  onToggleTheme: () => void;
  isMinimapOpen: boolean;
  onToggleMinimap: () => void;
  onZoomToFitAll: () => void;
  pressureMode: PressureMode;
  pressureSensitivity: number;
  penModeEnabled: boolean;
  onChangePressureMode: (mode: PressureMode) => void;
};

const PdfFileIcon = ({ size = 20 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className="shrink-0"
  >
    <path
      d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M14 2v6h6"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect
      x="4.5"
      y="12.5"
      width="15"
      height="7"
      rx="1.8"
      fill="currentColor"
    />
    <text
      x="12"
      y="17.8"
      textAnchor="middle"
      fontSize="5.4"
      fontWeight="800"
      fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
      letterSpacing="0.3"
      className="fill-white dark:fill-neutral-900"
    >
      PDF
    </text>
  </svg>
);

const CollaboratorAvatar = ({
  user,
  label,
  inactive = false,
  followed = false,
  onClick,
}: {
  user: UserIdentity;
  label: string;
  inactive?: boolean;
  followed?: boolean;
  onClick?: () => void;
}) => {
  const title = onClick
    ? `${followed ? "Stop following" : "Follow"} ${label}`
    : label;
  const avatar = (
    <ProfileAvatar
      name={user.name}
      size="toolbar"
      className={clsx(
        "transition-all duration-300",
        inactive && "opacity-30 grayscale",
      )}
    />
  );
  return (
    <div className="relative group" data-testid="collaborator-avatar">
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          aria-pressed={followed}
          aria-label={title}
          className={clsx(
            "block rounded-[38%]",
            followed &&
              "ring-2 ring-indigo-500 ring-offset-2 dark:ring-offset-neutral-900",
          )}
        >
          {avatar}
        </button>
      ) : (
        avatar
      )}
      <div className="pointer-events-none absolute right-0 top-full z-50 mt-2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100">
        {title}
      </div>
    </div>
  );
};

export const EditorView: React.FC<EditorViewProps> = ({
  id,
  accessLevel,
  autosaveFailing,
  canEdit,
  drawingName,
  editorContainerRef,
  excalidrawAPIRef,
  initialData,
  isReady,
  isHistoryOpen,
  historyPreview,
  historyButtonRef,
  shareButtonRef,
  isRenaming,
  isSavingOnLeave,
  isSceneLoading,
  langCode,
  loadError,
  me,
  newName,
  peers,
  followedUserId,
  onToggleFollow,
  theme,
  onBackClick,
  onBackIntent,
  onCanvasChange,
  onCanvasDropCapture,
  onExportClick,
  onExportPdfClick,
  onLibraryChange,
  onNavigateHome,
  onNewNameChange,
  onPointerUpdate,
  onRenameCancel,
  onRenameStart,
  onRenameSubmit,
  onSetExcalidrawAPI,
  onSetLangCode,
  gridStep,
  onSetGridStep,
  onShareOpen,
  isShareOpen,
  onCloseShare,
  onHistoryOpen,
  onToggleTheme,
  isMinimapOpen,
  onToggleMinimap,
  onZoomToFitAll,
  pressureMode,
  pressureSensitivity,
  penModeEnabled,
  onChangePressureMode,
}) => (
  <div
    className="h-screen flex flex-col bg-white dark:bg-neutral-950 overflow-hidden"
    onKeyDownCapture={(event) => {
      if (event.altKey && event.shiftKey && event.code === "KeyD") {
        event.preventDefault();
        event.stopPropagation();
        onToggleTheme();
      }
    }}
  >
    <header className="h-16 bg-white dark:bg-neutral-900 border-b border-gray-200 dark:border-neutral-800 flex items-center px-4 justify-between z-10 fixed top-0 left-0 right-0">
      <div className="flex items-center gap-4">
        <button
          onClick={onBackClick}
          onPointerEnter={onBackIntent}
          onFocus={onBackIntent}
          disabled={isSavingOnLeave}
          className={`flex items-center gap-2 p-2 hover:bg-gray-100 dark:hover:bg-neutral-800 rounded-full text-gray-600 dark:text-gray-300 disabled:opacity-50 disabled:cursor-wait transition-all duration-200 ${isSavingOnLeave ? "pr-4" : ""}`}
        >
          {isSavingOnLeave ? (
            <>
              <Loader2 size={20} className="animate-spin" />
              <span className="text-sm font-medium">Saving changes...</span>
            </>
          ) : (
            <ArrowLeft size={20} />
          )}
        </button>
        {isRenaming ? (
          <InlineEditInput
            aria-label="Drawing name"
            value={newName}
            onChange={(e) => onNewNameChange(e.target.value)}
            onCommit={onRenameSubmit}
            onCancel={onRenameCancel}
            className="font-medium text-gray-900 dark:text-white bg-transparent px-2 py-1 border-2 border-indigo-500 rounded-md outline-none min-w-[200px]"
            style={{ width: `${Math.max(200, newName.length * 9 + 20)}px` }}
          />
        ) : (
          <h1
            className="font-medium text-gray-900 dark:text-white px-2 py-1 hover:bg-gray-100 dark:hover:bg-neutral-800 rounded cursor-text"
            onDoubleClick={onRenameStart}
          >
            {drawingName}
          </h1>
        )}
      </div>
      <div className="flex items-center gap-3">
        {canEdit && autosaveFailing ? (
          <span
            className="flex items-center gap-1.5 text-xs font-semibold px-2 py-1 rounded-full bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-200 border border-red-200 dark:border-red-800"
            title="Your recent changes could not be saved. Check your connection and try again."
            role="status"
          >
            <CloudOff size={14} />
            Unsaved changes
          </span>
        ) : null}
        {!canEdit ? (
          <span className="text-xs font-semibold px-2 py-1 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200 border border-amber-200 dark:border-amber-800">
            Read-only
          </span>
        ) : null}
        {canEdit && id ? (
          <button
            ref={historyButtonRef}
            onClick={onHistoryOpen}
            className="ui-toolbar-button"
            title="Version History"
          >
            <History size={20} />
          </button>
        ) : null}
        {accessLevel === "owner" && id ? (
          <div className="relative inline-flex">
            <button
              ref={shareButtonRef}
              onClick={onShareOpen}
              className="ui-toolbar-button"
              title="Share"
            >
              <Share2 size={20} />
            </button>
          </div>
        ) : null}
        <div className="h-6 w-px bg-gray-300 dark:bg-gray-700" />
        <GridControlPopover
          excalidrawAPIRef={excalidrawAPIRef}
          isReady={isReady}
          gridStep={gridStep}
          onSetGridStep={onSetGridStep}
        />
        <button
          type="button"
          onClick={onToggleMinimap}
          aria-pressed={isMinimapOpen}
          className={clsx(
            "ui-toolbar-button",
            isMinimapOpen &&
              "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300",
          )}
          title={isMinimapOpen ? "Hide minimap (Shift+M)" : "Show minimap (Shift+M)"}
          aria-label={isMinimapOpen ? "Hide minimap" : "Show minimap"}
        >
          <MapIcon size={18} />
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          className="ui-toolbar-button"
          title={
            theme === "dark"
              ? "Switch to light mode (Shift+Alt+D)"
              : "Switch to dark mode (Shift+Alt+D)"
          }
          aria-label={
            theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
          }
        >
          {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <div className="h-6 w-px bg-gray-300 dark:bg-gray-700" />
        <button
          onClick={onExportClick}
          className="ui-toolbar-button"
          title="Export drawing (.excalidraw)"
        >
          <Download size={20} />
        </button>
        <button
          onClick={onExportPdfClick}
          className="ui-toolbar-button"
          title="Export as PDF (each Frame becomes a page when 2+ Frames exist)"
          aria-label="Export as PDF"
        >
          <PdfFileIcon size={20} />
        </button>
        <div className="h-6 w-px bg-gray-300 dark:bg-gray-700" />
        <div className="flex items-center">
          <CollaboratorAvatar user={me} label={`${me.name} (You)`} />
          {peers.length > 0 ? (
            <>
              <div className="h-6 w-px bg-gray-300 dark:bg-gray-700 mx-2" />
              <div className="flex items-center gap-2">
                {peers.map((peer) => (
                  <CollaboratorAvatar
                    key={peer.id}
                    user={peer}
                    label={peer.name}
                    inactive={!peer.isActive}
                    followed={peer.id === followedUserId}
                    onClick={() => onToggleFollow(peer)}
                  />
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </header>
    {accessLevel === "owner" && id ? (
      <ShareModal
        drawingId={id}
        drawingName={drawingName}
        isOpen={isShareOpen}
        onClose={onCloseShare}
        anchorRef={shareButtonRef}
      />
    ) : null}
    <div
      ref={editorContainerRef}
      className="relative w-full flex-1"
      onDropCapture={(event) => {
        if (isHistoryOpen) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        onCanvasDropCapture(event);
      }}
      style={{
        height: "calc(100vh - 4rem)",
        marginTop: "4rem",
      }}
    >
      {loadError ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-white dark:bg-neutral-950 px-6">
          <div className="text-center">
            <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
              Unable to open drawing
            </h2>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
              {loadError}
            </p>
          </div>
          <button onClick={onNavigateHome} className="ui-button-secondary px-4">
            Back to dashboard
          </button>
        </div>
      ) : initialData ? (
        <Excalidraw
          key={id}
          theme={theme === "dark" ? "dark" : "light"}
          langCode={langCode}
          initialData={initialData}
          onChange={onCanvasChange}
          onPointerUpdate={onPointerUpdate}
          onLibraryChange={onLibraryChange}
          excalidrawAPI={onSetExcalidrawAPI}
          UIOptions={UIOptions}
          validateEmbeddable={validateEmbeddableUrl}
          viewModeEnabled={!canEdit || isHistoryOpen}
        >
          <MainMenu>
            <MainMenu.Item onSelect={onToggleTheme} shortcut="Shift+Alt+D">
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </MainMenu.Item>
            <MainMenu.Item
              icon={<MapIcon size={16} />}
              onSelect={onToggleMinimap}
              shortcut="⇧M"
            >
              {isMinimapOpen ? "Hide minimap" : "Show minimap"}
            </MainMenu.Item>
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.Item
              icon={<FileText size={16} />}
              onSelect={onExportPdfClick}
            >
              Export as PDF
            </MainMenu.Item>
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
            <MainMenu.DefaultItems.Help />
            <MainMenu.Separator />
            <MainMenu.ItemCustom>
              <LanguageSelector langCode={langCode} onChange={onSetLangCode} />
            </MainMenu.ItemCustom>
          </MainMenu>
        </Excalidraw>
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-gray-500 dark:text-gray-400">
          <span className="text-sm font-medium">
            {isSceneLoading ? "Loading drawing..." : "Preparing canvas..."}
          </span>
        </div>
      )}
      {historyPreview ? (
        <HistoryPreviewCanvas
          snapshot={historyPreview}
          theme={theme}
          langCode={langCode}
        />
      ) : null}
      <MinimapOverlay
        excalidrawAPI={excalidrawAPIRef}
        canvasTheme={theme === "dark" ? "dark" : "light"}
        isReady={isReady}
        isHistoryOpen={isHistoryOpen}
        isMinimapOpen={isMinimapOpen}
        onCloseMinimap={onToggleMinimap}
        onZoomToFitAll={onZoomToFitAll}
      />
      <PenPressureRuntime
        containerRef={editorContainerRef}
        excalidrawAPI={excalidrawAPIRef}
        canEdit={canEdit}
        isReady={isReady}
        isHistoryOpen={isHistoryOpen}
        pressureMode={pressureMode}
        sensitivity={pressureSensitivity}
        penModeEnabled={penModeEnabled}
        onChangeMode={onChangePressureMode}
      />
      <StickyNoteTool
        containerRef={editorContainerRef}
        excalidrawAPI={excalidrawAPIRef}
        canEdit={canEdit}
        isReady={isReady}
        isHistoryOpen={isHistoryOpen}
      />
      <Toaster position="bottom-center" />
    </div>
  </div>
);
