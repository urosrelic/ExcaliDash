import React, { useCallback, useEffect, useRef, useState } from "react";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { ChevronDown, Grid3x3, Magnet } from "lucide-react";
import clsx from "clsx";
import { clampGridStep } from "./GridStepSelector";

const GRID_SIZE_PRESETS = [10, 20, 30, 40, 50] as const;
const GRID_STEP_PRESETS = [1, 4, 5, 10] as const;
const DEFAULT_GRID_SIZE = 20;

type GridControlsProps = {
  excalidrawAPIRef: React.MutableRefObject<any>;
  isReady: boolean;
  gridStep: number;
  onSetGridStep: (step: number) => void;
};

const useGridControls = ({
  excalidrawAPIRef,
  isReady,
  gridStep,
  onSetGridStep,
  pollMs,
}: GridControlsProps & { pollMs?: number }) => {
  const [gridEnabled, setGridEnabled] = useState(false);
  const [gridSize, setGridSize] = useState<number>(DEFAULT_GRID_SIZE);
  const [snapEnabled, setSnapEnabled] = useState(false);

  const syncFromScene = useCallback(() => {
    const appState = excalidrawAPIRef.current?.getAppState?.();
    if (!appState) return;
    setGridEnabled(Boolean(appState.gridModeEnabled));
    if (typeof appState.gridSize === "number" && appState.gridSize > 0) {
      setGridSize(appState.gridSize);
    }
    setSnapEnabled(Boolean(appState.objectsSnapModeEnabled));
  }, [excalidrawAPIRef]);

  useEffect(() => {
    if (!isReady) return;
    syncFromScene();
    if (!pollMs) return;
    const interval = window.setInterval(syncFromScene, pollMs);
    return () => window.clearInterval(interval);
  }, [isReady, pollMs, syncFromScene]);

  const applyAppState = useCallback(
    (patch: Record<string, any>) => {
      const api = excalidrawAPIRef.current;
      if (!api || typeof api.updateScene !== "function") return;
      api.updateScene({
        appState: patch,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    },
    [excalidrawAPIRef],
  );

  const handleToggleGrid = useCallback(() => {
    const nextEnabled = !gridEnabled;
    const currentSize =
      typeof excalidrawAPIRef.current?.getAppState?.()?.gridSize === "number" &&
      excalidrawAPIRef.current.getAppState().gridSize > 0
        ? excalidrawAPIRef.current.getAppState().gridSize
        : gridSize || DEFAULT_GRID_SIZE;
    setGridEnabled(nextEnabled);
    setGridSize(currentSize);
    applyAppState({
      gridModeEnabled: nextEnabled,
      gridSize: currentSize,
      gridStep: clampGridStep(gridStep),
    });
  }, [applyAppState, excalidrawAPIRef, gridEnabled, gridSize, gridStep]);

  const handleSetGridSize = useCallback(
    (nextSize: number) => {
      const clamped = Math.max(5, Math.min(100, Math.round(nextSize)));
      setGridSize(clamped);
      setGridEnabled(true);
      applyAppState({
        gridModeEnabled: true,
        gridSize: clamped,
      });
    },
    [applyAppState],
  );

  const handleSetStep = useCallback(
    (nextStep: number) => {
      const clamped = clampGridStep(nextStep);
      onSetGridStep(clamped);
      setGridEnabled(true);
      applyAppState({
        gridModeEnabled: true,
        gridSize: gridSize || DEFAULT_GRID_SIZE,
        gridStep: clamped,
      });
    },
    [applyAppState, gridSize, onSetGridStep],
  );

  const handleToggleSnap = useCallback(() => {
    const next = !snapEnabled;
    setSnapEnabled(next);
    applyAppState({ objectsSnapModeEnabled: next });
  }, [applyAppState, snapEnabled]);

  return {
    gridEnabled,
    gridSize,
    snapEnabled,
    syncFromScene,
    handleToggleGrid,
    handleSetGridSize,
    handleSetStep,
    handleToggleSnap,
  };
};

export const GridControlPopover: React.FC<GridControlsProps> = (props) => {
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const {
    gridEnabled,
    gridSize,
    snapEnabled,
    syncFromScene,
    handleToggleGrid,
    handleSetGridSize,
    handleSetStep,
    handleToggleSnap,
  } = useGridControls({ ...props, pollMs: 250 });

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <div
        className={clsx(
          "inline-flex items-center rounded-xl border transition-colors",
          gridEnabled
            ? "border-indigo-300 bg-indigo-50 dark:border-indigo-700 dark:bg-indigo-950/60"
            : "border-transparent bg-transparent",
        )}
      >
        <button
          type="button"
          onClick={handleToggleGrid}
          aria-pressed={gridEnabled}
          aria-label="Toggle grid"
          title={gridEnabled ? "Hide grid (⌘')" : "Show grid (⌘')"}
          className={clsx(
            "inline-flex h-9 w-9 items-center justify-center rounded-l-xl transition-colors",
            gridEnabled
              ? "text-indigo-600 hover:bg-indigo-100/80 dark:text-indigo-300 dark:hover:bg-indigo-900/50"
              : "text-slate-600 hover:bg-slate-100 hover:text-indigo-600 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-indigo-300",
          )}
        >
          <Grid3x3 size={18} />
        </button>
        <button
          type="button"
          onClick={() => {
            syncFromScene();
            setIsOpen((prev) => !prev);
          }}
          aria-expanded={isOpen}
          aria-label="Grid settings"
          title="Grid settings"
          className={clsx(
            "inline-flex h-9 w-6 items-center justify-center rounded-r-xl transition-colors",
            gridEnabled
              ? "text-indigo-600 hover:bg-indigo-100/80 dark:text-indigo-300 dark:hover:bg-indigo-900/50"
              : "text-slate-500 hover:bg-slate-100 hover:text-indigo-600 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-indigo-300",
          )}
        >
          <ChevronDown
            size={14}
            className={clsx("transition-transform", isOpen && "rotate-180")}
          />
        </button>
      </div>

      {isOpen ? (
        <div
          className="ui-popover absolute right-0 top-full z-50 mt-2 w-64 p-3.5 text-sm"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-100 dark:border-neutral-800">
            <span className="font-semibold text-slate-800 dark:text-neutral-100 flex items-center gap-1.5">
              <Grid3x3 size={15} />
              Grid
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={gridEnabled}
              onClick={handleToggleGrid}
              className={clsx(
                "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
                gridEnabled
                  ? "bg-indigo-600"
                  : "bg-slate-300 dark:bg-neutral-700",
              )}
            >
              <span
                className={clsx(
                  "inline-block h-4 w-4 rounded-full bg-white shadow transition-transform",
                  gridEnabled ? "translate-x-4" : "translate-x-0.5",
                )}
              />
            </button>
          </div>

          <div className="mt-3 space-y-3">
            <div>
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-neutral-300 mb-1.5">
                <span>Cell size</span>
                <span className="font-mono text-slate-500 dark:text-neutral-400">
                  {gridSize}px
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={gridSize}
                onChange={(e) => handleSetGridSize(Number(e.target.value))}
                className="w-full h-1.5 accent-indigo-600 cursor-pointer"
                aria-label="Grid cell size"
              />
              <div className="mt-1.5 flex items-center gap-1">
                {GRID_SIZE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleSetGridSize(preset)}
                    className={clsx(
                      "flex-1 rounded-md py-1 text-[11px] font-semibold transition-colors",
                      gridSize === preset
                        ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700",
                    )}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-neutral-300 mb-1.5">
                <span>Major line every</span>
                <span className="font-mono text-slate-500 dark:text-neutral-400">
                  {props.gridStep} cells
                </span>
              </div>
              <div className="flex items-center gap-1">
                {GRID_STEP_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleSetStep(preset)}
                    className={clsx(
                      "flex-1 rounded-md py-1 text-[11px] font-semibold transition-colors",
                      props.gridStep === preset
                        ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700",
                    )}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-neutral-800 flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600 dark:text-neutral-300 flex items-center gap-1.5">
                <Magnet size={14} />
                Snap to objects
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={snapEnabled}
                onClick={handleToggleSnap}
                className={clsx(
                  "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
                  snapEnabled
                    ? "bg-indigo-600"
                    : "bg-slate-300 dark:bg-neutral-700",
                )}
              >
                <span
                  className={clsx(
                    "inline-block h-4 w-4 rounded-full bg-white shadow transition-transform",
                    snapEnabled ? "translate-x-4" : "translate-x-0.5",
                  )}
                />
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export const GridMenuSection: React.FC<GridControlsProps> = (props) => {
  const {
    gridEnabled,
    gridSize,
    snapEnabled,
    handleToggleGrid,
    handleSetGridSize,
    handleSetStep,
    handleToggleSnap,
  } = useGridControls(props);

  return (
    <div
      className="w-full px-2 py-1.5 space-y-2 text-xs"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-neutral-200">
          <Grid3x3 size={14} />
          Show grid
          <span className="text-[10px] text-slate-400 dark:text-neutral-500">
            ⌘&apos;
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={gridEnabled}
          onClick={handleToggleGrid}
          className={clsx(
            "relative inline-flex h-4 w-8 shrink-0 items-center rounded-full transition-colors",
            gridEnabled
              ? "bg-indigo-600"
              : "bg-slate-300 dark:bg-neutral-600",
          )}
        >
          <span
            className={clsx(
              "inline-block h-3 w-3 rounded-full bg-white shadow transition-transform",
              gridEnabled ? "translate-x-4" : "translate-x-0.5",
            )}
          />
        </button>
      </div>

      <div>
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-neutral-400 mb-1">
          <span>Grid size</span>
          <span className="font-mono">{gridSize}px</span>
        </div>
        <input
          type="range"
          min={5}
          max={100}
          step={5}
          value={gridSize}
          onChange={(e) => handleSetGridSize(Number(e.target.value))}
          className="w-full h-1.5 accent-indigo-600 cursor-pointer"
          aria-label="Grid size"
        />
        <div className="mt-1 flex items-center gap-1">
          {GRID_SIZE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => handleSetGridSize(preset)}
              className={clsx(
                "flex-1 rounded py-0.5 text-[10px] font-semibold transition-colors",
                gridSize === preset
                  ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/60 dark:text-indigo-300"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-neutral-800 dark:text-neutral-300",
              )}
            >
              {preset}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-neutral-400 mb-1">
          <span>Major line every</span>
          <span className="font-mono">{props.gridStep}</span>
        </div>
        <div className="flex items-center gap-1">
          {GRID_STEP_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => handleSetStep(preset)}
              className={clsx(
                "flex-1 rounded py-0.5 text-[10px] font-semibold transition-colors",
                props.gridStep === preset
                  ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/60 dark:text-indigo-300"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-neutral-800 dark:text-neutral-300",
              )}
            >
              {preset}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-neutral-800">
        <span className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-neutral-200">
          <Magnet size={13} />
          Snap to objects
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={snapEnabled}
          onClick={handleToggleSnap}
          className={clsx(
            "relative inline-flex h-4 w-8 shrink-0 items-center rounded-full transition-colors",
            snapEnabled
              ? "bg-indigo-600"
              : "bg-slate-300 dark:bg-neutral-600",
          )}
        >
          <span
            className={clsx(
              "inline-block h-3 w-3 rounded-full bg-white shadow transition-transform",
              snapEnabled ? "translate-x-4" : "translate-x-0.5",
            )}
          />
        </button>
      </div>
    </div>
  );
};
