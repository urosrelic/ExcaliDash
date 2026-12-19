import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CaptureUpdateAction,
  FONT_FAMILY,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw";
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignEndHorizontal,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Code2,
  Pencil,
  Type,
} from "lucide-react";

const CUSTOM_TOOL_NAME = "sticky-note";
const DEFAULTS_STORAGE_KEY = "excalidash:sticky-note-defaults";
const DEFAULT_NOTE_SIZE = 220;
const MIN_DRAG_WIDTH = 140;
const MIN_DRAG_HEIGHT = 120;

const TEXT_COLORS = [
  { label: "Black", value: "#1e1e1e" },
  { label: "Red", value: "#e03131" },
  { label: "Green", value: "#2f9e44" },
  { label: "Blue", value: "#1971c2" },
  { label: "Orange", value: "#f08c00" },
] as const;

const BG_COLORS = [
  { label: "Yellow", value: "#ffe066" },
  { label: "Pink", value: "#fcc2d7" },
  { label: "Green", value: "#b2f2bb" },
  { label: "Blue", value: "#a5d8ff" },
  { label: "Peach", value: "#ffd8a8" },
] as const;

const ff = (FONT_FAMILY ?? {}) as Record<string, number>;
const FONT_FAMILIES = [
  { id: ff.Excalifont ?? 5, label: "Excalifont (Hand-drawn)", kind: "hand" },
  { id: ff.Nunito ?? 6, label: "Nunito (Normal)", kind: "normal" },
  { id: ff.Cascadia ?? 3, label: "Code (Monospace)", kind: "code" },
  { id: ff.Lilita ?? 7, label: "Lilita One (Display)", kind: "display" },
] as const;

const FONT_SIZES = [
  { label: "S", value: 16 },
  { label: "M", value: 20 },
  { label: "L", value: 28 },
  { label: "XL", value: 36 },
] as const;

type TextAlign = "left" | "center" | "right";
type VerticalAlign = "top" | "middle" | "bottom";

type StickyNoteStyle = {
  textColor: string;
  backgroundColor: string;
  fontFamily: number;
  fontSize: number;
  textAlign: TextAlign;
  verticalAlign: VerticalAlign;
  opacity: number;
};

const DEFAULT_STYLE: StickyNoteStyle = {
  textColor: "#1e1e1e",
  backgroundColor: "#ffe066",
  fontFamily: ff.Excalifont ?? 5,
  fontSize: 20,
  textAlign: "center",
  verticalAlign: "middle",
  opacity: 100,
};

const readStoredDefaults = (): StickyNoteStyle => {
  try {
    const raw = window.localStorage.getItem(DEFAULTS_STORAGE_KEY);
    if (!raw) return DEFAULT_STYLE;
    const parsed = JSON.parse(raw) as Partial<StickyNoteStyle>;
    return {
      textColor:
        typeof parsed.textColor === "string"
          ? parsed.textColor
          : DEFAULT_STYLE.textColor,
      backgroundColor:
        typeof parsed.backgroundColor === "string"
          ? parsed.backgroundColor
          : DEFAULT_STYLE.backgroundColor,
      fontFamily:
        typeof parsed.fontFamily === "number"
          ? parsed.fontFamily
          : DEFAULT_STYLE.fontFamily,
      fontSize:
        typeof parsed.fontSize === "number"
          ? parsed.fontSize
          : DEFAULT_STYLE.fontSize,
      textAlign:
        parsed.textAlign === "left" ||
        parsed.textAlign === "center" ||
        parsed.textAlign === "right"
          ? parsed.textAlign
          : DEFAULT_STYLE.textAlign,
      verticalAlign:
        parsed.verticalAlign === "top" ||
        parsed.verticalAlign === "middle" ||
        parsed.verticalAlign === "bottom"
          ? parsed.verticalAlign
          : DEFAULT_STYLE.verticalAlign,
      opacity:
        typeof parsed.opacity === "number"
          ? Math.min(100, Math.max(0, parsed.opacity))
          : DEFAULT_STYLE.opacity,
    };
  } catch {
    return DEFAULT_STYLE;
  }
};

const darkenHex = (hex: string, amount = 0.14): string => {
  const clean = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return "rgba(0,0,0,0.12)";
  const r = Math.max(
    0,
    Math.round(parseInt(clean.slice(0, 2), 16) * (1 - amount)),
  );
  const g = Math.max(
    0,
    Math.round(parseInt(clean.slice(2, 4), 16) * (1 - amount)),
  );
  const b = Math.max(
    0,
    Math.round(parseInt(clean.slice(4, 6), 16) * (1 - amount)),
  );
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
};

const viewportToSceneCoords = (
  clientX: number,
  clientY: number,
  appState: {
    scrollX: number;
    scrollY: number;
    offsetLeft: number;
    offsetTop: number;
    zoom: { value: number };
  },
) => ({
  x: (clientX - appState.offsetLeft) / appState.zoom.value - appState.scrollX,
  y: (clientY - appState.offsetTop) / appState.zoom.value - appState.scrollY,
});

const isStickyContainer = (el: any): boolean =>
  Boolean(
    el &&
    !el.isDeleted &&
    el.type === "rectangle" &&
    el.customData?.stickyNote === true,
  );

const StickyNoteIcon = () => (
  <svg
    aria-hidden="true"
    focusable="false"
    role="img"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    width="16"
    height="16"
  >
    <path d="M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />
    <path d="M15 20v-4a1 1 0 0 1 1-1h4" />
    <path d="M8 9h8" />
    <path d="M8 13h5" />
  </svg>
);

type StickyNoteToolProps = {
  containerRef: React.RefObject<HTMLDivElement>;
  excalidrawAPIRef: React.MutableRefObject<any>;
  canEdit: boolean;
  isReady: boolean;
  isHistoryOpen: boolean;
};

export const StickyNoteTool: React.FC<StickyNoteToolProps> = ({
  containerRef,
  excalidrawAPIRef,
  canEdit,
  isReady,
  isHistoryOpen,
}) => {
  const [isActive, setIsActive] = useState(false);
  const [defaults, setDefaults] = useState<StickyNoteStyle>(readStoredDefaults);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [panelStyle, setPanelStyle] = useState<StickyNoteStyle>(defaults);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const [dragBox, setDragBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const isActiveRef = useRef(isActive);
  const defaultsRef = useRef(defaults);
  useEffect(() => {
    isActiveRef.current = isActive;
    defaultsRef.current = defaults;
  }, [isActive, defaults]);
  const spacePressedRef = useRef(false);
  const dragOriginRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    sceneX: number;
    sceneY: number;
  } | null>(null);

  const saveDefaults = useCallback((next: StickyNoteStyle) => {
    defaultsRef.current = next;
    setDefaults(next);
    try {
      window.localStorage.setItem(DEFAULTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }, []);

  const activate = useCallback(() => {
    const api = excalidrawAPIRef.current;
    if (!api || !canEdit || isHistoryOpen) return;
    if (typeof api.setActiveTool === "function") {
      api.setActiveTool({ type: "custom", customType: CUSTOM_TOOL_NAME });
    }
    setPanelStyle(defaultsRef.current);
    isActiveRef.current = true;
    setIsActive(true);
  }, [canEdit, excalidrawAPIRef, isHistoryOpen]);

  const deactivate = useCallback(
    (switchToSelection = false) => {
      isActiveRef.current = false;
      setIsActive(false);
      setDragBox(null);
      dragOriginRef.current = null;
      if (switchToSelection) {
        const api = excalidrawAPIRef.current;
        if (api && typeof api.setActiveTool === "function") {
          api.setActiveTool({ type: "selection" });
        }
      }
    },
    [excalidrawAPIRef],
  );

  const toggle = useCallback(() => {
    if (isActiveRef.current) deactivate(true);
    else activate();
  }, [activate, deactivate]);

  useEffect(() => {
    if (!canEdit || isHistoryOpen) deactivate(false);
  }, [canEdit, isHistoryOpen, deactivate]);

  // Allow Hamburger menu to activate Sticky Note
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    const onActivateEvent = (e: Event) => {
      if ((e as CustomEvent<string>).detail === CUSTOM_TOOL_NAME) activate();
    };
    window.addEventListener("excalidash:activate-tool", onActivateEvent);
    return () =>
      window.removeEventListener("excalidash:activate-tool", onActivateEvent);
  }, [activate]);

  // Sync active tool & selected sticky notes
  useEffect(() => {
    if (!isReady || !canEdit || isHistoryOpen) {
      setSelectedNoteIds([]);
      return;
    }
    let lastSig = "";
    const sync = () => {
      const api = excalidrawAPIRef?.current;
      if (!api?.getAppState || !api?.getSceneElements) return;
      const appState = api.getAppState();
      const tool = appState?.activeTool;
      if (
        isActiveRef.current &&
        tool &&
        (tool.type !== "custom" || tool.customType !== CUSTOM_TOOL_NAME)
      ) {
        deactivate(false);
      }

      const elements: any[] = api.getSceneElements();
      const byId = new Map<string, any>(elements.map((el) => [el.id, el]));
      const selectedMap: Record<string, boolean> =
        appState?.selectedElementIds || {};
      const selectedIds = Object.keys(selectedMap).filter(
        (id) => selectedMap[id],
      );
      const editingEl =
        appState?.editingTextElement || appState?.editingElement;

      const noteSet = new Set<string>();
      let allSticky = selectedIds.length > 0;

      for (const id of selectedIds) {
        const el = byId.get(id);
        if (!el) continue;
        if (isStickyContainer(el)) {
          noteSet.add(el.id);
        } else if (el.type === "text" && el.containerId) {
          const parent = byId.get(el.containerId);
          if (isStickyContainer(parent)) {
            noteSet.add(parent.id);
          } else {
            allSticky = false;
          }
        } else {
          allSticky = false;
        }
      }

      if (editingEl?.type === "text" && editingEl.containerId) {
        const parent = byId.get(editingEl.containerId);
        if (isStickyContainer(parent)) {
          noteSet.add(parent.id);
          if (selectedIds.length === 0) allSticky = true;
        }
      }

      const nextIds = allSticky ? [...noteSet] : [];
      const firstNote = nextIds.length > 0 ? byId.get(nextIds[0]) : null;
      const firstText = firstNote
        ? elements.find(
            (el) => el.type === "text" && el.containerId === firstNote.id,
          )
        : null;

      const sig = firstNote
        ? `${nextIds.join(",")}|${firstNote.backgroundColor}|${firstNote.opacity}|${firstText?.strokeColor}|${firstText?.fontFamily}|${firstText?.fontSize}|${firstText?.textAlign}|${firstText?.verticalAlign}`
        : "";

      if (sig !== lastSig) {
        lastSig = sig;
        setSelectedNoteIds(nextIds);
        if (firstNote) {
          setPanelStyle({
            textColor: firstText?.strokeColor || defaultsRef.current.textColor,
            backgroundColor:
              firstNote.backgroundColor || defaultsRef.current.backgroundColor,
            fontFamily: firstText?.fontFamily ?? defaultsRef.current.fontFamily,
            fontSize: firstText?.fontSize ?? defaultsRef.current.fontSize,
            textAlign:
              (firstText?.textAlign as TextAlign) ||
              defaultsRef.current.textAlign,
            verticalAlign:
              (firstText?.verticalAlign as VerticalAlign) ||
              defaultsRef.current.verticalAlign,
            opacity: firstNote.opacity ?? 100,
          });
        }
      }
    };

    sync();
    const interval = window.setInterval(sync, 120);
    return () => window.clearInterval(interval);
  }, [canEdit, deactivate, excalidrawAPIRef, isHistoryOpen, isReady]);

  // Toggle CSS classes on container for cursor & hiding native shape panel
  useEffect(() => {
    const container = containerRef?.current;
    if (!container) return;
    const active = isActive && canEdit && !isHistoryOpen;
    const selected = selectedNoteIds.length > 0 && canEdit && !isHistoryOpen;
    container.classList.toggle("sticky-note-active", active);
    container.classList.toggle("sticky-note-selected", selected);
    return () => {
      container.classList.remove("sticky-note-active", "sticky-note-selected");
    };
  }, [canEdit, containerRef, isActive, isHistoryOpen, selectedNoteIds.length]);

  // Mount Sticky Note button right after Text (T) in Excalidraw's toolbar
  useEffect(() => {
    const container = containerRef?.current;
    if (!container || !canEdit || !isReady) {
      setPortalHost(null);
      return;
    }

    let currentHost: HTMLSpanElement | null = null;
    const ensureSlot = () => {
      const textInput =
        container.querySelector('input[data-testid="toolbar-text"]') ||
        container.querySelector('[data-testid="toolbar-text"]');
      const textLabel =
        textInput?.closest("label") ||
        container.querySelector('label.ToolIcon[title*="Text"]');
      if (!textLabel?.parentElement) return;

      const existing = textLabel.parentElement.querySelector(
        '[data-sticky-note-slot="true"]',
      ) as HTMLSpanElement | null;
      if (existing) {
        if (existing.previousElementSibling !== textLabel) {
          textLabel.after(existing);
        }
        if (currentHost !== existing) {
          currentHost = existing;
          setPortalHost(existing);
        }
        return;
      }

      const slot = document.createElement("span");
      slot.setAttribute("data-sticky-note-slot", "true");
      slot.style.display = "inline-flex";
      slot.style.alignItems = "center";
      textLabel.after(slot);
      currentHost = slot;
      setPortalHost(slot);
    };

    ensureSlot();
    const observer = new MutationObserver(ensureSlot);
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      currentHost?.remove();
      setPortalHost(null);
    };
  }, [canEdit, containerRef, isReady]);

  // Keyboard shortcut: N activates sticky note tool, Escape exits
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      );
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space") spacePressedRef.current = true;
      if (isTypingTarget(e.target)) return;
      if (
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.code === "KeyN"
      ) {
        e.preventDefault();
        e.stopPropagation();
        toggle();
        return;
      }
      if (isActiveRef.current && e.key === "Escape") {
        e.preventDefault();
        deactivate(true);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") spacePressedRef.current = false;
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
    };
  }, [deactivate, toggle]);

  // Click or drag on canvas to place a sticky note and start typing immediately
  useEffect(() => {
    const container = containerRef?.current;
    if (!container || !isActive || !canEdit || isHistoryOpen) return;

    const isCanvasTarget = (target: EventTarget | null): boolean =>
      target instanceof Element &&
      Boolean(target.closest(".excalidraw__canvas"));

    const placeStickyNote = (
      x: number,
      y: number,
      width: number,
      height: number,
    ) => {
      const api = excalidrawAPIRef.current;
      if (!api) return;
      const style = defaultsRef.current;

      const created = convertToExcalidrawElements([
        {
          type: "rectangle",
          x,
          y,
          width,
          height,
          backgroundColor: style.backgroundColor,
          strokeColor: darkenHex(style.backgroundColor, 0.14),
          fillStyle: "solid",
          strokeWidth: 1,
          roughness: 0,
          roundness: { type: 3 },
          opacity: style.opacity,
          customData: { stickyNote: true },
          label: {
            text: " ",
            fontSize: style.fontSize,
            fontFamily: style.fontFamily as any,
            textAlign: style.textAlign,
            verticalAlign: style.verticalAlign,
            strokeColor: style.textColor,
          },
        },
      ]);

      const noteContainer = created.find((el: any) => el.type === "rectangle");
      const existing = api.getSceneElementsIncludingDeleted();
      const normalized = created.map((el: any) =>
        el.type === "text" ? { ...el, opacity: style.opacity } : el,
      );

      api.updateScene({
        elements: [...existing, ...normalized],
        appState: noteContainer
          ? { selectedElementIds: { [noteContainer.id]: true } }
          : undefined,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });

      deactivate(true);

      window.requestAnimationFrame(() => {
        const excalidrawRoot =
          container.querySelector(".excalidraw") || container;
        excalidrawRoot.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (!isActiveRef.current || !isCanvasTarget(e.target)) return;
      if (e.button !== 0 || spacePressedRef.current) return;
      if (dragOriginRef.current !== null) return;

      const api = excalidrawAPIRef.current;
      if (!api) return;
      const pt = viewportToSceneCoords(e.clientX, e.clientY, api.getAppState());
      e.preventDefault();
      e.stopPropagation();
      dragOriginRef.current = {
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        sceneX: pt.x,
        sceneY: pt.y,
      };
    };

    const handlePointerMove = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      const dx = e.clientX - origin.clientX;
      const dy = e.clientY - origin.clientY;
      if (Math.hypot(dx, dy) < 8) {
        setDragBox(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const rect = container.getBoundingClientRect();
      setDragBox({
        left: Math.min(origin.clientX, e.clientX) - rect.left,
        top: Math.min(origin.clientY, e.clientY) - rect.top,
        width: Math.abs(dx),
        height: Math.abs(dy),
      });
    };

    const handlePointerUp = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      dragOriginRef.current = null;
      setDragBox(null);

      const api = excalidrawAPIRef.current;
      if (!api) return;
      const endPt = viewportToSceneCoords(
        e.clientX,
        e.clientY,
        api.getAppState(),
      );
      if (
        Math.hypot(e.clientX - origin.clientX, e.clientY - origin.clientY) < 12
      ) {
        placeStickyNote(
          origin.sceneX - DEFAULT_NOTE_SIZE / 2,
          origin.sceneY - DEFAULT_NOTE_SIZE / 2,
          DEFAULT_NOTE_SIZE,
          DEFAULT_NOTE_SIZE,
        );
      } else {
        placeStickyNote(
          Math.min(origin.sceneX, endPt.x),
          Math.min(origin.sceneY, endPt.y),
          Math.max(MIN_DRAG_WIDTH, Math.abs(endPt.x - origin.sceneX)),
          Math.max(MIN_DRAG_HEIGHT, Math.abs(endPt.y - origin.sceneY)),
        );
      }
    };

    const handlePointerCancel = () => {
      dragOriginRef.current = null;
      setDragBox(null);
    };

    container.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("pointercancel", handlePointerCancel, true);
    return () => {
      container.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("pointercancel", handlePointerCancel, true);
    };
  }, [
    canEdit,
    containerRef,
    deactivate,
    excalidrawAPIRef,
    isActive,
    isHistoryOpen,
  ]);

  const applyStylePatch = useCallback(
    (patch: Partial<StickyNoteStyle>) => {
      const next = { ...panelStyle, ...patch };
      setPanelStyle(next);
      saveDefaults({ ...defaultsRef.current, ...patch });

      if (selectedNoteIds.length === 0) return;
      const api = excalidrawAPIRef.current;
      if (!api?.getSceneElementsIncludingDeleted || !api?.updateScene) return;

      const idSet = new Set(selectedNoteIds);
      const now = Date.now();
      const updated = api.getSceneElementsIncludingDeleted().map((el: any) => {
        if (idSet.has(el.id) && el.type === "rectangle") {
          const nextBg = patch.backgroundColor ?? el.backgroundColor;
          return {
            ...el,
            backgroundColor: nextBg,
            strokeColor:
              patch.backgroundColor !== undefined
                ? darkenHex(nextBg, 0.14)
                : el.strokeColor,
            opacity: patch.opacity ?? el.opacity,
            version: (el.version ?? 1) + 1,
            versionNonce: Math.floor(Math.random() * 2_000_000_000),
            updated: now,
          };
        }
        if (el.type === "text" && el.containerId && idSet.has(el.containerId)) {
          return {
            ...el,
            strokeColor: patch.textColor ?? el.strokeColor,
            fontFamily: patch.fontFamily ?? el.fontFamily,
            fontSize: patch.fontSize ?? el.fontSize,
            textAlign: patch.textAlign ?? el.textAlign,
            verticalAlign: patch.verticalAlign ?? el.verticalAlign,
            opacity: patch.opacity ?? el.opacity,
            version: (el.version ?? 1) + 1,
            versionNonce: Math.floor(Math.random() * 2_000_000_000),
            updated: now,
          };
        }
        return el;
      });

      api.updateScene({
        elements: updated,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      if (typeof api.refresh === "function") api.refresh();
    },
    [excalidrawAPIRef, panelStyle, saveDefaults, selectedNoteIds],
  );

  const reorderLayers = useCallback(
    (direction: "back" | "backward" | "forward" | "front") => {
      if (selectedNoteIds.length === 0) return;
      const api = excalidrawAPIRef.current;
      if (!api?.getSceneElementsIncludingDeleted || !api?.updateScene) return;

      const idSet = new Set(selectedNoteIds);
      const isTarget = (el: any) =>
        idSet.has(el.id) || (el.type === "text" && idSet.has(el.containerId));
      const all: any[] = [...api.getSceneElementsIncludingDeleted()];
      const moving = all.filter(isTarget);
      const rest = all.filter((el) => !isTarget(el));
      if (moving.length === 0) return;

      let next: any[];
      if (direction === "back") {
        next = [...moving, ...rest];
      } else if (direction === "front") {
        next = [...rest, ...moving];
      } else if (direction === "backward") {
        const firstIdx = all.findIndex(isTarget);
        const insertAt = Math.max(0, firstIdx - 1);
        next = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
      } else {
        let lastIdx = all.length - 1;
        while (lastIdx >= 0 && !isTarget(all[lastIdx])) lastIdx--;
        const beforeCount = all
          .slice(0, lastIdx + 1)
          .filter((el) => !isTarget(el)).length;
        const insertAt = Math.min(rest.length, beforeCount + 1);
        next = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
      }

      api.updateScene({
        elements: next,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      if (typeof api.refresh === "function") api.refresh();
    },
    [excalidrawAPIRef, selectedNoteIds],
  );

  const showLeftPanel =
    canEdit && !isHistoryOpen && (isActive || selectedNoteIds.length > 0);
  const currentStyle = selectedNoteIds.length > 0 ? panelStyle : defaults;

  const segBtnStyle = (active: boolean): React.CSSProperties => ({
    background: active
      ? "var(--color-surface-primary-container, #e0dfff)"
      : "var(--color-surface-low, #f6f6f9)",
    color: active
      ? "var(--color-on-primary-container, #030064)"
      : "var(--icon-fill-color, #1b1b1f)",
  });

  return (
    <>
      {portalHost
        ? createPortal(
            <button
              type="button"
              onClick={toggle}
              aria-pressed={isActive}
              aria-label="Sticky Note — N"
              title="Sticky Note — N"
              className={`ToolIcon ToolIcon_type_button ToolIcon_size_medium${isActive ? " sticky-note-tool-selected" : ""}`}
              style={{
                width: "var(--lg-button-size, 2.25rem)",
                height: "var(--lg-button-size, 2.25rem)",
                borderRadius: "var(--border-radius-lg, 0.5rem)",
                border: "none",
                background: isActive
                  ? "var(--color-surface-primary-container, #e0dfff)"
                  : "transparent",
                color: isActive
                  ? "var(--color-on-primary-container, #030064)"
                  : "var(--icon-fill-color, currentColor)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                position: "relative",
                padding: 0,
              }}
            >
              <div className="ToolIcon__icon" aria-hidden="true">
                <StickyNoteIcon />
              </div>
              <span className="ToolIcon__keybinding">N</span>
            </button>,
            portalHost,
          )
        : null}

      {showLeftPanel ? (
        <aside
          aria-label="Sticky note properties"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute left-4 top-[68px] z-20 w-[202px] rounded-xl p-3 select-none"
          style={{
            background: "var(--island-bg-color, #ffffff)",
            boxShadow:
              "var(--shadow-island, 0px 0px .9310142993927002px 0px rgba(0, 0, 0, .17), 0px 0px 3.1270833015441895px 0px rgba(0, 0, 0, .08), 0px 7px 14px 0px rgba(0, 0, 0, .05))",
            color: "var(--text-primary-color, #1b1b1f)",
          }}
        >
          <div className="space-y-3 text-[11px]">
            {/* Text color */}
            <div>
              <div className="mb-1.5 font-medium opacity-80">Text color</div>
              <div className="flex items-center gap-1.5">
                {TEXT_COLORS.map((c) => {
                  const active =
                    currentStyle.textColor.toLowerCase() ===
                    c.value.toLowerCase();
                  return (
                    <button
                      key={c.value}
                      type="button"
                      title={c.label}
                      onClick={() => applyStylePatch({ textColor: c.value })}
                      className={`h-[22px] w-[22px] rounded-[5px] border transition-transform ${
                        active
                          ? "ring-2 ring-indigo-500 ring-offset-1 dark:ring-offset-neutral-900"
                          : "border-black/15 hover:scale-105"
                      }`}
                      style={{ backgroundColor: c.value }}
                    />
                  );
                })}
                <div className="mx-0.5 h-5 w-px bg-black/10 dark:bg-white/15" />
                <label
                  title="Custom text color"
                  className="relative h-[24px] w-[24px] shrink-0 cursor-pointer overflow-hidden rounded-[6px] border border-black/20"
                  style={{ backgroundColor: currentStyle.textColor }}
                >
                  <input
                    type="color"
                    value={
                      /^#[0-9a-fA-F]{6}$/.test(currentStyle.textColor)
                        ? currentStyle.textColor
                        : "#1e1e1e"
                    }
                    onChange={(e) =>
                      applyStylePatch({ textColor: e.target.value })
                    }
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
              </div>
            </div>

            {/* Background */}
            <div>
              <div className="mb-1.5 font-medium opacity-80">Background</div>
              <div className="flex items-center gap-1.5">
                {BG_COLORS.map((c) => {
                  const active =
                    currentStyle.backgroundColor.toLowerCase() ===
                    c.value.toLowerCase();
                  return (
                    <button
                      key={c.value}
                      type="button"
                      title={c.label}
                      onClick={() =>
                        applyStylePatch({ backgroundColor: c.value })
                      }
                      className={`h-[22px] w-[22px] rounded-[5px] border transition-transform ${
                        active
                          ? "ring-2 ring-indigo-500 ring-offset-1 dark:ring-offset-neutral-900"
                          : "border-black/15 hover:scale-105"
                      }`}
                      style={{ backgroundColor: c.value }}
                    />
                  );
                })}
                <div className="mx-0.5 h-5 w-px bg-black/10 dark:bg-white/15" />
                <label
                  title="Custom background color"
                  className="relative h-[24px] w-[24px] shrink-0 cursor-pointer overflow-hidden rounded-[6px] border border-black/20"
                  style={{ backgroundColor: currentStyle.backgroundColor }}
                >
                  <input
                    type="color"
                    value={
                      /^#[0-9a-fA-F]{6}$/.test(currentStyle.backgroundColor)
                        ? currentStyle.backgroundColor
                        : "#ffe066"
                    }
                    onChange={(e) =>
                      applyStylePatch({ backgroundColor: e.target.value })
                    }
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
              </div>
            </div>

            {/* Font family */}
            <div>
              <div className="mb-1.5 font-medium opacity-80">Font family</div>
              <div className="grid grid-cols-4 gap-1.5">
                {FONT_FAMILIES.map((f) => {
                  const active = currentStyle.fontFamily === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      title={f.label}
                      onClick={() => applyStylePatch({ fontFamily: f.id })}
                      className="flex h-8 items-center justify-center rounded-lg transition-colors"
                      style={segBtnStyle(active)}
                    >
                      {f.kind === "hand" ? (
                        <Pencil size={15} />
                      ) : f.kind === "normal" ? (
                        <Type size={15} />
                      ) : f.kind === "code" ? (
                        <Code2 size={15} />
                      ) : (
                        <span className="font-serif text-sm font-black">A</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Font size */}
            <div>
              <div className="mb-1.5 font-medium opacity-80">Font size</div>
              <div className="grid grid-cols-4 gap-1.5">
                {FONT_SIZES.map((s) => {
                  const active = currentStyle.fontSize === s.value;
                  return (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => applyStylePatch({ fontSize: s.value })}
                      className="flex h-8 items-center justify-center rounded-lg text-xs font-medium transition-colors"
                      style={segBtnStyle(active)}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Text align */}
            <div>
              <div className="mb-1.5 font-medium opacity-80">Text align</div>
              <div className="space-y-1.5">
                <div className="grid grid-cols-3 gap-1.5 w-[132px]">
                  {(
                    [
                      { value: "left", icon: AlignLeft, label: "Align left" },
                      {
                        value: "center",
                        icon: AlignCenter,
                        label: "Align center",
                      },
                      {
                        value: "right",
                        icon: AlignRight,
                        label: "Align right",
                      },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        title={item.label}
                        onClick={() =>
                          applyStylePatch({ textAlign: item.value })
                        }
                        className="flex h-8 items-center justify-center rounded-lg transition-colors"
                        style={segBtnStyle(
                          currentStyle.textAlign === item.value,
                        )}
                      >
                        <Icon size={15} />
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-3 gap-1.5 w-[132px]">
                  {(
                    [
                      {
                        value: "top",
                        icon: AlignStartHorizontal,
                        label: "Align top",
                      },
                      {
                        value: "middle",
                        icon: AlignCenterHorizontal,
                        label: "Align middle",
                      },
                      {
                        value: "bottom",
                        icon: AlignEndHorizontal,
                        label: "Align bottom",
                      },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        title={item.label}
                        onClick={() =>
                          applyStylePatch({ verticalAlign: item.value })
                        }
                        className="flex h-8 items-center justify-center rounded-lg transition-colors"
                        style={segBtnStyle(
                          currentStyle.verticalAlign === item.value,
                        )}
                      >
                        <Icon size={15} />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Opacity */}
            <div>
              <div className="mb-1.5 font-medium opacity-80">Opacity</div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={currentStyle.opacity}
                onChange={(e) =>
                  applyStylePatch({ opacity: Number(e.target.value) })
                }
                className="w-full accent-indigo-500 cursor-pointer"
              />
              <div className="flex items-center justify-between text-[10px] opacity-70 tabular-nums">
                <span>0</span>
                <span>{currentStyle.opacity}</span>
              </div>
            </div>

            {/* Layers */}
            {selectedNoteIds.length > 0 && (
              <div>
                <div className="mb-1.5 font-medium opacity-80">Layers</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      {
                        dir: "back",
                        icon: ArrowDownToLine,
                        label: "Send to back",
                      },
                      {
                        dir: "backward",
                        icon: ArrowDown,
                        label: "Send backward",
                      },
                      { dir: "forward", icon: ArrowUp, label: "Bring forward" },
                      {
                        dir: "front",
                        icon: ArrowUpToLine,
                        label: "Bring to front",
                      },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.dir}
                        type="button"
                        title={item.label}
                        onClick={() => reorderLayers(item.dir)}
                        className="flex h-8 items-center justify-center rounded-lg transition-colors hover:brightness-95"
                        style={segBtnStyle(false)}
                      >
                        <Icon size={15} />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </aside>
      ) : null}

      {dragBox ? (
        <div
          className="pointer-events-none absolute z-30 rounded-lg border-2 border-dashed"
          style={{
            left: dragBox.left,
            top: dragBox.top,
            width: dragBox.width,
            height: dragBox.height,
            backgroundColor: `${defaults.backgroundColor}bb`,
            borderColor: darkenHex(defaults.backgroundColor, 0.2),
          }}
        />
      ) : null}
    </>
  );
};
