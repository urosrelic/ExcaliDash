import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { PenTool } from "lucide-react";
import clsx from "clsx";

export type PressureMode = "off" | "auto" | "pen";

const PRESSURE_MODE_KEY = "excalidash:pen-pressure-mode";
const PRESSURE_SENSITIVITY_KEY = "excalidash:pen-pressure-sensitivity";
const PEN_MODE_KEY = "excalidash:pen-palm-rejection";
// In Excalidraw's perfect-freehand config (size = strokeWidth * 4.25, thinning = 0.6),
// pressure = 0.02 yields a crisp constant width (~1.85x strokeWidth: 1.8px / 3.7px / 7.4px)
// matching Excalidraw's "Pressure Off" uniform pen instead of a thick 5.5x marker.
const UNIFORM_PRESSURE = 0.02;

export const readStoredPressureMode = (): PressureMode => {
  try {
    const raw = window.localStorage.getItem(PRESSURE_MODE_KEY);
    if (raw === "off" || raw === "auto" || raw === "pen") return raw;
  } catch {
    // ignore
  }
  return "auto";
};

export const readStoredPressureSensitivity = (): number => {
  try {
    const raw = Number(window.localStorage.getItem(PRESSURE_SENSITIVITY_KEY));
    if (Number.isFinite(raw) && raw >= 0.4 && raw <= 2.2) return raw;
  } catch {
    // ignore
  }
  return 1.0;
};

export const readStoredPenMode = (): boolean => {
  try {
    return window.localStorage.getItem(PEN_MODE_KEY) === "true";
  } catch {
    // ignore
  }
  return false;
};

const randomInt32 = (): number => Math.floor(Math.random() * 2_000_000_000) + 1;

const clampPressure = (p: number): number => Math.max(0.05, Math.min(1, p));

const shapePressureCurve = (raw: number, sensitivity: number): number => {
  const base = Number.isFinite(raw) && raw > 0 ? raw : 0.5;
  // sensitivity > 1 boosts pressure response; < 1 softens it
  const gamma = 1 / Math.max(0.4, Math.min(2.2, sensitivity));
  return clampPressure(Math.pow(clampPressure(base), gamma));
};

const resamplePressures = (
  samples: readonly number[],
  targetLength: number,
  sensitivity: number,
): number[] => {
  if (targetLength <= 0) return [];
  if (samples.length === 0) {
    return new Array(targetLength).fill(UNIFORM_PRESSURE);
  }
  if (samples.length === targetLength) {
    return samples.map((p) => shapePressureCurve(p, sensitivity));
  }
  const out = new Array<number>(targetLength);
  const maxSrc = samples.length - 1;
  const denom = Math.max(1, targetLength - 1);
  for (let i = 0; i < targetLength; i++) {
    const pos = (i / denom) * maxSrc;
    const lo = Math.floor(pos);
    const hi = Math.min(maxSrc, Math.ceil(pos));
    const t = pos - lo;
    const interp = samples[lo] * (1 - t) + samples[hi] * t;
    out[i] = shapePressureCurve(interp, sensitivity);
  }
  return out;
};

const UniformWaveIcon = () => (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    width="18"
    height="18"
  >
    <path d="M4 14.5C5.6 9.5 7.2 9.5 8.8 13.5C10.4 17.5 12 17.5 13.6 12C15.2 7.5 16.8 8 18.4 12.5C19 14.2 19.6 14.5 20.2 13.2" />
  </svg>
);

const PressureWaveIcon = () => (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    width="18"
    height="18"
  >
    {/* Thin entry */}
    <path d="M4 14.5C4.8 12.2 5.6 10.6 6.4 10.4" strokeWidth="1.5" />
    {/* Thick pressure middle stroke */}
    <path
      d="M6.4 10.4C7.4 10.2 8.2 12 9 14.2C9.9 16.5 11.1 16.8 12.2 14.5C13.2 12.4 14.1 9.4 15.3 9.2C16.5 9 17.3 11.4 18.2 13.5"
      strokeWidth="3.2"
    />
    {/* Thin tapered exit */}
    <path d="M18.2 13.5C18.9 14.7 19.6 14.5 20.2 13.2" strokeWidth="1.5" />
  </svg>
);

type PressureControlBodyProps = {
  pressureMode: PressureMode;
  sensitivity: number;
  penModeEnabled: boolean;
  onChangeMode: (mode: PressureMode) => void;
  onChangeSensitivity: (value: number) => void;
  onTogglePenMode: () => void;
  compact?: boolean;
};

export const PressureControlBody: React.FC<PressureControlBodyProps> = ({
  pressureMode,
  sensitivity,
  penModeEnabled,
  onChangeMode,
  onChangeSensitivity,
  onTogglePenMode,
  compact = false,
}) => {
  const modes: ReadonlyArray<{
    id: PressureMode;
    label: string;
    title: string;
  }> = [
    {
      id: "off",
      label: "Off",
      title: "Uniform stroke width (no pressure tapering)",
    },
    {
      id: "auto",
      label: "Auto",
      title:
        "Velocity-simulated pressure (mouse) or hardware pressure (stylus)",
    },
    {
      id: "pen",
      label: "Stylus",
      title: "Force real stylus / tablet pressure with adjustable sensitivity",
    },
  ];

  return (
    <div
      className={clsx(
        "w-full space-y-2 text-xs",
        compact
          ? "px-2 py-1.5"
          : "pt-2 border-t border-slate-200/80 dark:border-neutral-700/80",
      )}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-neutral-200">
          <PenTool size={13} />
          Pressure
        </span>
        <span className="text-[10px] text-slate-400 dark:text-neutral-500">
          {pressureMode === "off"
            ? "Uniform"
            : pressureMode === "pen"
              ? `${Math.round(sensitivity * 100)}%`
              : "Auto"}
        </span>
      </div>

      <div className="flex items-center gap-1">
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            title={m.title}
            onClick={() => onChangeMode(m.id)}
            className={clsx(
              "flex-1 rounded-md py-1 text-[11px] font-semibold transition-colors",
              pressureMode === m.id
                ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/60 dark:text-indigo-300"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700",
            )}
          >
            {m.label}
          </button>
        ))}
      </div>

      {pressureMode === "pen" ? (
        <div>
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-neutral-400 mb-1">
            <span>Sensitivity</span>
            <span className="font-mono">{sensitivity.toFixed(1)}×</span>
          </div>
          <input
            type="range"
            min={0.4}
            max={2.2}
            step={0.1}
            value={sensitivity}
            onChange={(e) => onChangeSensitivity(Number(e.target.value))}
            aria-label="Pen pressure sensitivity"
            className="w-full h-1.5 accent-indigo-600 cursor-pointer"
          />
        </div>
      ) : null}

      <div className="flex items-center justify-between pt-0.5">
        <span
          className="text-[11px] font-medium text-slate-600 dark:text-neutral-300"
          title="Ignore touch/palm input while drawing with a stylus"
        >
          Pen mode (palm reject)
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={penModeEnabled}
          onClick={onTogglePenMode}
          className={clsx(
            "relative inline-flex h-4 w-8 shrink-0 items-center rounded-full transition-colors",
            penModeEnabled
              ? "bg-indigo-600"
              : "bg-slate-300 dark:bg-neutral-600",
          )}
        >
          <span
            className={clsx(
              "inline-block h-3 w-3 rounded-full bg-white shadow transition-transform",
              penModeEnabled ? "translate-x-4" : "translate-x-0.5",
            )}
          />
        </button>
      </div>
    </div>
  );
};

type PenPressureRuntimeProps = {
  containerRef: React.RefObject<HTMLDivElement>;
  excalidrawAPIRef: React.MutableRefObject<any>;
  canEdit: boolean;
  isReady: boolean;
  isHistoryOpen: boolean;
  pressureMode: PressureMode;
  sensitivity: number;
  penModeEnabled: boolean;
  onChangeMode: (mode: PressureMode) => void;
};

export const PenPressureRuntime: React.FC<PenPressureRuntimeProps> = ({
  containerRef,
  excalidrawAPIRef,
  canEdit,
  isReady,
  isHistoryOpen,
  pressureMode,
  sensitivity,
  penModeEnabled,
  onChangeMode,
}) => {
  const [panelSlot, setPanelSlot] = useState<HTMLElement | null>(null);
  const [showInLeftPanel, setShowInLeftPanel] = useState(false);

  const modeRef = useRef(pressureMode);
  const sensitivityRef = useRef(sensitivity);
  useEffect(() => {
    modeRef.current = pressureMode;
    sensitivityRef.current = sensitivity;
  }, [pressureMode, sensitivity]);
  const knownStrokeIdsRef = useRef<Set<string>>(new Set());
  const capturedPressuresRef = useRef<number[]>([]);
  const isDrawingRef = useRef(false);

  // Sync global flag read directly by patched Excalidraw freedraw engine (v2)
  useEffect(() => {
    (globalThis as any).__EXCALIDASH_PRESSURE_OFF__ = pressureMode === "off";
    return () => {
      (globalThis as any).__EXCALIDASH_PRESSURE_OFF__ = false;
    };
  }, [pressureMode]);

  // Sync Excalidraw's built-in penMode (palm rejection)
  useEffect(() => {
    const api = excalidrawAPIRef?.current;
    if (!isReady || !api || typeof api.updateScene !== "function") return;
    if (Boolean(api.getAppState?.()?.penMode) === penModeEnabled) return;
    api.updateScene({
      appState: { penMode: penModeEnabled },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, [excalidrawAPIRef, isReady, penModeEnabled]);

  // Apply chosen pressure mode to currently selected freedraw elements too
  const applyModeToSelected = useCallback(
    (nextMode: PressureMode, nextSensitivity: number) => {
      const api = excalidrawAPIRef.current;
      if (!api || !canEdit) return;
      const appState = api.getAppState?.();
      const selectedIds = appState?.selectedElementIds || {};
      const all: any[] = api.getSceneElementsIncludingDeleted?.() || [];
      let changed = false;
      const now = Date.now();

      const updated = all.map((el) => {
        if (
          !el ||
          el.isDeleted ||
          el.type !== "freedraw" ||
          !selectedIds[el.id]
        ) {
          return el;
        }
        changed = true;
        const count = Array.isArray(el.points) ? el.points.length : 0;
        if (nextMode === "off") {
          return {
            ...el,
            simulatePressure: false,
            pressures: [],
            version: (el.version ?? 1) + 1,
            versionNonce: randomInt32(),
            updated: now,
          };
        }
        if (nextMode === "auto") {
          return {
            ...el,
            simulatePressure: true,
            pressures: [],
            version: (el.version ?? 1) + 1,
            versionNonce: randomInt32(),
            updated: now,
          };
        }
        const existingP: number[] =
          Array.isArray(el.pressures) && el.pressures.length > 0
            ? el.pressures
            : new Array(count).fill(0.5);
        return {
          ...el,
          simulatePressure: false,
          pressures: resamplePressures(existingP, count, nextSensitivity),
          version: (el.version ?? 1) + 1,
          versionNonce: randomInt32(),
          updated: now,
        };
      });

      if (changed) {
        api.updateScene({
          elements: updated,
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
      }
    },
    [canEdit, excalidrawAPIRef],
  );

  const handleModeChange = useCallback(
    (nextMode: PressureMode) => {
      onChangeMode(nextMode);
      applyModeToSelected(nextMode, sensitivityRef.current);
    },
    [applyModeToSelected, onChangeMode],
  );

  // Mount Pressure section natively inside Excalidraw's left stroke-style panel when Draw (P) or freedraw is selected
  useEffect(() => {
    const container = containerRef?.current;
    if (!container || !canEdit || !isReady || isHistoryOpen) {
      setPanelSlot(null);
      setShowInLeftPanel(false);
      return;
    }

    let currentSlot: HTMLElement | null = null;

    const syncSlot = () => {
      const api = excalidrawAPIRef.current;
      const appState = api?.getAppState?.();
      const toolType = appState?.activeTool?.type;
      const selectedIds = appState?.selectedElementIds || {};
      const hasSelectedFreedraw = (api?.getSceneElements?.() || []).some(
        (el: any) =>
          el && !el.isDeleted && el.type === "freedraw" && selectedIds[el.id],
      );
      const shouldShow = toolType === "freedraw" || hasSelectedFreedraw;
      setShowInLeftPanel(shouldShow);

      const panelCol =
        container.querySelector(".selected-shape-actions .panelColumn") ||
        container.querySelector(".App-menu__left .panelColumn") ||
        container.querySelector(".selected-shape-actions .Island");
      if (!shouldShow || !panelCol) {
        if (currentSlot && currentSlot.parentElement) {
          currentSlot.remove();
        }
        currentSlot = null;
        setPanelSlot(null);
        return;
      }

      // Find the Opacity section so Pressure sits right between Stroke width and Opacity
      const children = Array.from(panelCol.children);
      const opacitySection = children.find(
        (child) =>
          child.getAttribute("data-pen-pressure-slot") !== "true" &&
          (Boolean(child.querySelector('input[type="range"]')) ||
            /opacity/i.test(child.textContent || "")),
      );

      const existing = panelCol.querySelector(
        '[data-pen-pressure-slot="true"]',
      ) as HTMLElement | null;
      if (existing) {
        if (opacitySection && existing.nextElementSibling !== opacitySection) {
          opacitySection.before(existing);
        }
        if (currentSlot !== existing) {
          currentSlot = existing;
          setPanelSlot(existing);
        }
        return;
      }

      const slot = document.createElement("fieldset");
      slot.setAttribute("data-pen-pressure-slot", "true");
      if (opacitySection) {
        opacitySection.before(slot);
      } else {
        panelCol.appendChild(slot);
      }
      currentSlot = slot;
      setPanelSlot(slot);
    };

    syncSlot();
    const observer = new MutationObserver(syncSlot);
    observer.observe(container, { childList: true, subtree: true });
    const timer = window.setInterval(syncSlot, 250);

    return () => {
      observer.disconnect();
      window.clearInterval(timer);
      if (currentSlot && currentSlot.parentElement) {
        currentSlot.remove();
      }
      setPanelSlot(null);
    };
  }, [canEdit, containerRef, excalidrawAPIRef, isHistoryOpen, isReady]);

  // Capture stylus pressure while drawing when explicit "pen" sensitivity mode is selected
  useEffect(() => {
    const container = containerRef?.current;
    if (!container || !canEdit || !isReady || isHistoryOpen) return;
    if (pressureMode !== "pen") return;

    const snapshotStrokes = () => {
      const els = excalidrawAPIRef.current?.getSceneElements?.() || [];
      knownStrokeIdsRef.current = new Set(
        els
          .filter((el: any) => el && !el.isDeleted && el.type === "freedraw")
          .map((el: any) => el.id),
      );
    };
    snapshotStrokes();

    const handlePointerDownCapture = (e: PointerEvent) => {
      if (
        !(e.target instanceof Element) ||
        !e.target.closest(".excalidraw__canvas")
      ) {
        return;
      }
      const toolType =
        excalidrawAPIRef.current?.getAppState?.()?.activeTool?.type;
      if (toolType !== "freedraw") return;
      snapshotStrokes();
      isDrawingRef.current = true;
      capturedPressuresRef.current = [e.pressure > 0 ? e.pressure : 0.5];
    };

    const handlePointerMoveBubble = (e: PointerEvent) => {
      if (!isDrawingRef.current) return;
      capturedPressuresRef.current.push(e.pressure > 0 ? e.pressure : 0.5);
    };

    const handlePointerUp = () => {
      if (!isDrawingRef.current) return;
      isDrawingRef.current = false;
      const sens = sensitivityRef.current;
      const samples = [...capturedPressuresRef.current];
      capturedPressuresRef.current = [];

      window.setTimeout(() => {
        const api = excalidrawAPIRef.current;
        if (!api) return;
        const all: any[] = api.getSceneElementsIncludingDeleted?.() || [];
        let changed = false;
        const now = Date.now();

        const updated = all.map((el) => {
          if (
            !el ||
            el.isDeleted ||
            el.type !== "freedraw" ||
            knownStrokeIdsRef.current.has(el.id)
          ) {
            return el;
          }
          knownStrokeIdsRef.current.add(el.id);
          const count = Array.isArray(el.points) ? el.points.length : 0;
          if (count === 0) return el;
          changed = true;

          const realSamples =
            Array.isArray(el.pressures) && el.pressures.length === count
              ? el.pressures
              : samples;
          return {
            ...el,
            simulatePressure: false,
            pressures: resamplePressures(realSamples, count, sens),
            version: (el.version ?? 1) + 1,
            versionNonce: randomInt32(),
            updated: now,
          };
        });

        if (changed) {
          api.updateScene({
            elements: updated,
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        }
      }, 15);
    };

    container.addEventListener("pointerdown", handlePointerDownCapture, true);
    window.addEventListener("pointermove", handlePointerMoveBubble, false);
    window.addEventListener("pointerup", handlePointerUp, false);
    window.addEventListener("pointercancel", handlePointerUp, false);

    return () => {
      container.removeEventListener(
        "pointerdown",
        handlePointerDownCapture,
        true,
      );
      window.removeEventListener("pointermove", handlePointerMoveBubble, false);
      window.removeEventListener("pointerup", handlePointerUp, false);
      window.removeEventListener("pointercancel", handlePointerUp, false);
    };
  }, [
    canEdit,
    containerRef,
    excalidrawAPIRef,
    isHistoryOpen,
    isReady,
    pressureMode,
  ]);

  if (!panelSlot || !showInLeftPanel) return null;

  const isPressureOn = pressureMode !== "off";

  return createPortal(
    <>
      <legend>Pressure</legend>
      <div className="buttonList">
        <button
          type="button"
          className={!isPressureOn ? "active" : undefined}
          title="No pressure (uniform stroke width)"
          aria-label="No pressure"
          aria-pressed={!isPressureOn}
          onClick={() => handleModeChange("off")}
        >
          <UniformWaveIcon />
        </button>
        <button
          type="button"
          className={isPressureOn ? "active" : undefined}
          title="Pressure sensitive (variable stroke width)"
          aria-label="Pressure sensitive"
          aria-pressed={isPressureOn}
          onClick={() => handleModeChange("auto")}
        >
          <PressureWaveIcon />
        </button>
      </div>
    </>,
    panelSlot,
  );
};
