import React, { useCallback, useEffect, useRef, useState } from "react";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { Map as MapIcon, Maximize2, Minimize2, Scan, X } from "lucide-react";

type MinimapOverlayProps = {
  excalidrawAPIRef: React.MutableRefObject<any>;
  canvasTheme: "light" | "dark";
  isReady: boolean;
  isHistoryOpen: boolean;
  isMinimapOpen: boolean;
  onCloseMinimap: () => void;
  onZoomToFitAll: () => void;
};

const COMPACT_MINIMAP = { w: 224, h: 146 } as const;
const EXPANDED_MINIMAP = { w: 420, h: 276 } as const;

const getElementBounds = (
  el: any,
): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} | null => {
  if (!el || el.isDeleted) return null;
  const ox = typeof el.x === "number" ? el.x : 0;
  const oy = typeof el.y === "number" ? el.y : 0;
  if (Array.isArray(el.points) && el.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of el.points) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const sx = ox + pt[0];
      const sy = oy + pt[1];
      if (sx < minX) minX = sx;
      if (sy < minY) minY = sy;
      if (sx > maxX) maxX = sx;
      if (sy > maxY) maxY = sy;
    }
    if (Number.isFinite(minX)) {
      return { minX, minY, maxX, maxY };
    }
  }
  const w = typeof el.width === "number" ? Math.abs(el.width) : 0;
  const h = typeof el.height === "number" ? Math.abs(el.height) : 0;
  return { minX: ox, minY: oy, maxX: ox + w, maxY: oy + h };
};

export const MinimapOverlay: React.FC<MinimapOverlayProps> = ({
  excalidrawAPIRef,
  canvasTheme,
  isReady,
  isHistoryOpen,
  isMinimapOpen,
  onCloseMinimap,
  onZoomToFitAll,
}) => {
  const [isMinimapExpanded, setIsMinimapExpanded] = useState(false);
  const minimapW = isMinimapExpanded ? EXPANDED_MINIMAP.w : COMPACT_MINIMAP.w;
  const minimapH = isMinimapExpanded ? EXPANDED_MINIMAP.h : COMPACT_MINIMAP.h;
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapTransformRef = useRef<{
    minX: number;
    minY: number;
    scale: number;
    padX: number;
    padY: number;
  } | null>(null);
  const draggingMinimapRef = useRef(false);

  const drawMinimap = useCallback(() => {
    const canvas = canvasRef.current;
    const api = excalidrawAPIRef.current;
    if (!canvas || !api) return;

    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== minimapW * dpr || canvas.height !== minimapH * dpr) {
      canvas.width = minimapW * dpr;
      canvas.height = minimapH * dpr;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const isDarkCanvas = canvasTheme === "dark";
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = isDarkCanvas ? "#121212" : "#ffffff";
    ctx.fillRect(0, 0, minimapW, minimapH);

    const elements: readonly any[] = (api.getSceneElements?.() || []).filter(
      (el: any) => el && !el.isDeleted,
    );
    const appState = api.getAppState?.() || {};
    const zoom = appState?.zoom?.value || 1;
    const scrollX = appState?.scrollX || 0;
    const scrollY = appState?.scrollY || 0;
    const viewW = (appState?.width || window.innerWidth) / zoom;
    const viewH = (appState?.height || window.innerHeight) / zoom;
    const viewMinX = -scrollX;
    const viewMinY = -scrollY;
    const viewMaxX = viewMinX + viewW;
    const viewMaxY = viewMinY + viewH;

    let minX = viewMinX;
    let minY = viewMinY;
    let maxX = viewMaxX;
    let maxY = viewMaxY;

    const boxes: Array<{
      el: any;
      box: { minX: number; minY: number; maxX: number; maxY: number };
    }> = [];
    for (const el of elements) {
      const box = getElementBounds(el);
      if (!box) continue;
      boxes.push({ el, box });
      if (box.minX < minX) minX = box.minX;
      if (box.minY < minY) minY = box.minY;
      if (box.maxX > maxX) maxX = box.maxX;
      if (box.maxY > maxY) maxY = box.maxY;
    }

    const spanW = Math.max(100, maxX - minX);
    const spanH = Math.max(100, maxY - minY);
    const pad = 12;
    const scale = Math.min(
      (minimapW - pad * 2) / spanW,
      (minimapH - pad * 2) / spanH,
    );
    const padX = (minimapW - spanW * scale) / 2;
    const padY = (minimapH - spanH * scale) / 2;

    mapTransformRef.current = { minX, minY, scale, padX, padY };

    const toX = (sx: number) => padX + (sx - minX) * scale;
    const toY = (sy: number) => padY + (sy - minY) * scale;

    const mapStrokeColor = (raw?: string): string => {
      if (!raw || raw === "transparent") {
        return isDarkCanvas ? "#e2e8f0" : "#1e293b";
      }
      if (
        isDarkCanvas &&
        (raw.toLowerCase() === "#1e1e1e" || raw.toLowerCase() === "#000000")
      ) {
        return "#f1f5f9";
      }
      return raw;
    };

    // Draw frames first with readable title labels
    let frameIndex = 0;
    for (const { el, box } of boxes) {
      if (el.type !== "frame" && el.type !== "magicframe") continue;
      frameIndex++;
      const x = toX(box.minX);
      const y = toY(box.minY);
      const w = Math.max(4, (box.maxX - box.minX) * scale);
      const h = Math.max(4, (box.maxY - box.minY) * scale);
      ctx.fillStyle = isDarkCanvas
        ? "rgba(99, 102, 241, 0.14)"
        : "rgba(99, 102, 241, 0.08)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = isDarkCanvas
        ? "rgba(129, 140, 248, 0.85)"
        : "rgba(79, 70, 229, 0.75)";
      ctx.lineWidth = 1.25;
      ctx.strokeRect(x, y, w, h);

      const label =
        typeof el.name === "string" && el.name.trim()
          ? el.name.trim()
          : `Frame ${frameIndex}`;
      if (w >= 26) {
        ctx.save();
        ctx.font = isMinimapExpanded
          ? "600 10px Inter, system-ui, sans-serif"
          : "600 8px Inter, system-ui, sans-serif";
        ctx.fillStyle = isDarkCanvas ? "#c7d2fe" : "#3730a3";
        ctx.textBaseline = "bottom";
        const maxChars = Math.max(
          4,
          Math.floor(w / (isMinimapExpanded ? 6 : 5)),
        );
        const clipped =
          label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
        ctx.fillText(clipped, x + 2, Math.max(10, y - 2));
        ctx.restore();
      }
    }

    // Draw elements
    for (const { el, box } of boxes) {
      if (el.type === "frame" || el.type === "magicframe") continue;
      if (
        (el.type === "freedraw" || el.type === "line" || el.type === "arrow") &&
        Array.isArray(el.points) &&
        el.points.length >= 2
      ) {
        const ox = el.x ?? 0;
        const oy = el.y ?? 0;
        const step = Math.max(1, Math.floor(el.points.length / 60));
        ctx.beginPath();
        ctx.moveTo(toX(ox + el.points[0][0]), toY(oy + el.points[0][1]));
        for (let i = step; i < el.points.length; i += step) {
          ctx.lineTo(toX(ox + el.points[i][0]), toY(oy + el.points[i][1]));
        }
        const last = el.points[el.points.length - 1];
        ctx.lineTo(toX(ox + last[0]), toY(oy + last[1]));
        ctx.strokeStyle = mapStrokeColor(el.strokeColor);
        ctx.lineWidth = Math.max(
          1.35,
          Math.min(3, (el.strokeWidth || 2) * scale * 2.2),
        );
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      } else if (el.type === "text") {
        const x = toX(box.minX);
        const y = toY(box.minY);
        const w = Math.max(4, (box.maxX - box.minX) * scale);
        const h = Math.max(3, (box.maxY - box.minY) * scale);
        const text = typeof el.text === "string" ? el.text.trim() : "";
        const scaledFontPx = (el.fontSize || 18) * scale;
        ctx.fillStyle = mapStrokeColor(el.strokeColor);
        if (text && scaledFontPx >= 5.5) {
          ctx.save();
          ctx.font = `600 ${Math.min(14, Math.max(6, scaledFontPx))}px Inter, system-ui, sans-serif`;
          ctx.textBaseline = "top";
          const firstLine = text.split("\n")[0];
          ctx.fillText(firstLine, x, y, Math.max(16, w + 8));
          ctx.restore();
        } else {
          const lines = Math.max(
            1,
            Math.min(4, text ? text.split("\n").length : 1),
          );
          const barH = Math.max(1.5, Math.min(3, h / (lines * 1.6)));
          const gap = h / lines;
          ctx.globalAlpha = 0.78;
          for (let l = 0; l < lines; l++) {
            ctx.fillRect(
              x,
              y + l * gap,
              w * (l === lines - 1 && lines > 1 ? 0.7 : 1),
              barH,
            );
          }
          ctx.globalAlpha = 1;
        }
      } else {
        const x = toX(box.minX);
        const y = toY(box.minY);
        const w = Math.max(3, (box.maxX - box.minX) * scale);
        const h = Math.max(3, (box.maxY - box.minY) * scale);
        if (el.backgroundColor && el.backgroundColor !== "transparent") {
          ctx.fillStyle = el.backgroundColor;
          ctx.fillRect(x, y, w, h);
        }
        ctx.strokeStyle = mapStrokeColor(el.strokeColor);
        ctx.lineWidth = 1.1;
        ctx.strokeRect(x, y, w, h);
      }
    }

    // Draw current viewport box
    const vx = toX(viewMinX);
    const vy = toY(viewMinY);
    const vw = Math.max(8, viewW * scale);
    const vh = Math.max(8, viewH * scale);
    ctx.fillStyle = isDarkCanvas
      ? "rgba(129, 140, 248, 0.18)"
      : "rgba(79, 70, 229, 0.12)";
    ctx.fillRect(vx, vy, vw, vh);
    ctx.strokeStyle = isDarkCanvas ? "#818cf8" : "#4f46e5";
    ctx.lineWidth = 1.75;
    ctx.strokeRect(vx, vy, vw, vh);

    ctx.restore();
  }, [canvasTheme, excalidrawAPIRef, isMinimapExpanded, minimapH, minimapW]);

  // Keep clear of the Slides and Library sidebars, which open on the same side.
  const avoidSidebar = useCallback(() => {
    const root = rootRef.current;
    const container = root?.parentElement;
    if (!root || !container) return;
    const covered =
      container.querySelector(".excalidraw .sidebar")?.getBoundingClientRect()
        .width ?? 0;
    const fits = container.clientWidth - covered >= root.offsetWidth + 24;
    root.style.right = covered && fits ? `${covered + 12}px` : "";
    root.style.visibility = fits ? "" : "hidden";
  }, []);

  useEffect(() => {
    if (!isReady || !isMinimapOpen || isHistoryOpen) return;
    const update = () => {
      avoidSidebar();
      drawMinimap();
    };
    update();
    const timer = window.setInterval(update, 220);
    return () => window.clearInterval(timer);
  }, [avoidSidebar, drawMinimap, isHistoryOpen, isMinimapOpen, isReady]);

  const panToMinimapClientPos = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      const tf = mapTransformRef.current;
      const api = excalidrawAPIRef.current;
      if (!canvas || !tf || !api) return;
      const rect = canvas.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const sceneX = tf.minX + (mx - tf.padX) / tf.scale;
      const sceneY = tf.minY + (my - tf.padY) / tf.scale;

      const appState = api.getAppState?.() || {};
      const zoom = appState?.zoom?.value || 1;
      const viewW = (appState?.width || window.innerWidth) / zoom;
      const viewH = (appState?.height || window.innerHeight) / zoom;

      api.updateScene({
        appState: {
          scrollX: -(sceneX - viewW / 2),
          scrollY: -(sceneY - viewH / 2),
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      drawMinimap();
    },
    [drawMinimap, excalidrawAPIRef],
  );

  if (isHistoryOpen || !isMinimapOpen) return null;

  return (
    <div
      ref={rootRef}
      className="pointer-events-auto absolute bottom-14 right-3 z-20 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xl transition-all dark:border-neutral-700 dark:bg-neutral-900"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-neutral-800 dark:bg-neutral-900">
        <span className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-slate-700 dark:text-neutral-200 select-none">
          <MapIcon size={12} className="text-indigo-500" />
          Minimap
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onZoomToFitAll}
            title="Fit all content on canvas (Shift+1)"
            className="rounded p-1 text-slate-600 hover:bg-slate-200 hover:text-indigo-600 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-indigo-300"
          >
            <Scan size={12} />
          </button>
          <button
            type="button"
            onClick={() => setIsMinimapExpanded((prev) => !prev)}
            title={isMinimapExpanded ? "Shrink minimap" : "Expand minimap"}
            aria-label={isMinimapExpanded ? "Shrink minimap" : "Expand minimap"}
            className="rounded p-1 text-slate-600 hover:bg-slate-200 hover:text-indigo-600 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-indigo-300"
          >
            {isMinimapExpanded ? (
              <Minimize2 size={12} />
            ) : (
              <Maximize2 size={12} />
            )}
          </button>
          <button
            type="button"
            onClick={onCloseMinimap}
            title="Hide minimap (Shift+M)"
            aria-label="Hide minimap"
            className="rounded p-1 text-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-white"
          >
            <X size={12} />
          </button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        style={{ width: minimapW, height: minimapH }}
        className="block cursor-pointer"
        onPointerDown={(e) => {
          e.preventDefault();
          draggingMinimapRef.current = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          panToMinimapClientPos(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!draggingMinimapRef.current) return;
          panToMinimapClientPos(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          draggingMinimapRef.current = false;
        }}
        onPointerCancel={() => {
          draggingMinimapRef.current = false;
        }}
      />
    </div>
  );
};
