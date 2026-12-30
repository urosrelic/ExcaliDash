import type { Drawing } from "../types";
import { rehydrateFilesForExport } from "./rehydrateFiles";

const MAX_PDF_PAGE_PT = 4000;
const EXPORT_PADDING_PX = 24;
const TEXT_RENDER_SCALE = 6;
const KAPPA = 0.5522847498307936;

const textEncoder = new TextEncoder();

type RgbaColor = {
  r: number;
  g: number;
  b: number;
  a: number;
};

type Matrix2D = [number, number, number, number, number, number];

type PdfImageAsset = {
  name: string;
  pixelWidth: number;
  pixelHeight: number;
  rgbBytes: Uint8Array;
  rgbCompressed: boolean;
  alphaBytes: Uint8Array | null;
  alphaCompressed: boolean;
  isJpeg: boolean;
};

type VectorPdfPage = {
  pointWidth: number;
  pointHeight: number;
  contentStream: string;
  images: PdfImageAsset[];
  extGStates: Map<string, { ca: number; CA: number }>;
};

type InheritedStyle = {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeLinecap: string;
  strokeLinejoin: string;
  strokeDasharray: string;
  strokeDashoffset: number;
  fillRule: string;
  opacity: number;
  fillOpacity: number;
  strokeOpacity: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  textAnchor: string;
  dominantBaseline: string;
};

const DEFAULT_STYLE: InheritedStyle = {
  fill: "#000000",
  stroke: "none",
  strokeWidth: 1,
  strokeLinecap: "butt",
  strokeLinejoin: "miter",
  strokeDasharray: "none",
  strokeDashoffset: 0,
  fillRule: "nonzero",
  opacity: 1,
  fillOpacity: 1,
  strokeOpacity: 1,
  fontFamily: "sans-serif",
  fontSize: 16,
  fontWeight: "normal",
  fontStyle: "normal",
  textAnchor: "start",
  dominantBaseline: "alphabetic",
};

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
  orange: "#ffa500",
  purple: "#800080",
};

const fmt = (n: number): string => {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.abs(n) < 1e-6 ? 0 : Number(n.toFixed(4));
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

const sanitizePdfFilename = (name: string): string => {
  const cleaned = name
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ");
  const base = cleaned.length > 0 ? cleaned : "drawing";
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
};

const applyDarkModeFilter = (color: RgbaColor): RgbaColor => {
  // Exact equivalent of Excalidraw's CSS `filter: invert(93%) hue-rotate(180deg)`
  const r1 = 0.93 - 0.86 * color.r;
  const g1 = 0.93 - 0.86 * color.g;
  const b1 = 0.93 - 0.86 * color.b;
  return {
    r: clamp01(-0.574 * r1 + 1.43 * g1 + 0.144 * b1),
    g: clamp01(0.426 * r1 + 0.43 * g1 + 0.144 * b1),
    b: clamp01(0.426 * r1 + 1.43 * g1 - 0.856 * b1),
    a: color.a,
  };
};

const parseCssColor = (
  raw: string | null | undefined,
  darkMode: boolean,
): RgbaColor | null => {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "none" || trimmed === "transparent") return null;

  const value = NAMED_COLORS[trimmed] ?? trimmed;
  let parsed: RgbaColor | null = null;

  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16) / 255;
      const g = parseInt(hex[1] + hex[1], 16) / 255;
      const b = parseInt(hex[2] + hex[2], 16) / 255;
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      parsed = { r, g, b, a };
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      parsed = { r, g, b, a };
    }
  } else {
    const rgbMatch = value.match(
      /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/,
    );
    if (rgbMatch) {
      const r = clamp01(parseFloat(rgbMatch[1]) / 255);
      const g = clamp01(parseFloat(rgbMatch[2]) / 255);
      const b = clamp01(parseFloat(rgbMatch[3]) / 255);
      let a = 1;
      if (rgbMatch[4] !== undefined) {
        a = rgbMatch[4].endsWith("%")
          ? clamp01(parseFloat(rgbMatch[4]) / 100)
          : clamp01(parseFloat(rgbMatch[4]));
      }
      parsed = { r, g, b, a };
    }
  }

  if (!parsed || parsed.a <= 0) return null;
  return darkMode ? applyDarkModeFilter(parsed) : parsed;
};

const parseInlineStyle = (styleAttr: string | null): Record<string, string> => {
  const result: Record<string, string> = {};
  if (!styleAttr) return result;
  for (const part of styleAttr.split(";")) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key && val) result[key] = val;
  }
  return result;
};

const getAttrOrStyle = (
  el: Element,
  inlineStyle: Record<string, string>,
  name: string,
): string | null => {
  if (inlineStyle[name] !== undefined) return inlineStyle[name];
  const attr = el.getAttribute(name);
  return attr !== null && attr.trim() !== "" ? attr.trim() : null;
};

const resolveStyle = (el: Element, parent: InheritedStyle): InheritedStyle => {
  const inline = parseInlineStyle(el.getAttribute("style"));
  const next: InheritedStyle = { ...parent };

  const fill = getAttrOrStyle(el, inline, "fill");
  if (fill !== null) next.fill = fill;

  const stroke = getAttrOrStyle(el, inline, "stroke");
  if (stroke !== null) next.stroke = stroke;

  const strokeWidth = getAttrOrStyle(el, inline, "stroke-width");
  if (strokeWidth !== null) {
    const n = parseFloat(strokeWidth);
    if (Number.isFinite(n)) next.strokeWidth = n;
  }

  const linecap = getAttrOrStyle(el, inline, "stroke-linecap");
  if (linecap !== null) next.strokeLinecap = linecap;

  const linejoin = getAttrOrStyle(el, inline, "stroke-linejoin");
  if (linejoin !== null) next.strokeLinejoin = linejoin;

  const dasharray = getAttrOrStyle(el, inline, "stroke-dasharray");
  if (dasharray !== null) next.strokeDasharray = dasharray;

  const dashoffset = getAttrOrStyle(el, inline, "stroke-dashoffset");
  if (dashoffset !== null) {
    const n = parseFloat(dashoffset);
    if (Number.isFinite(n)) next.strokeDashoffset = n;
  }

  const fillRule = getAttrOrStyle(el, inline, "fill-rule");
  if (fillRule !== null) next.fillRule = fillRule;

  const opacity = getAttrOrStyle(el, inline, "opacity");
  if (opacity !== null) {
    const n = parseFloat(opacity);
    if (Number.isFinite(n)) next.opacity = clamp01(parent.opacity * n);
  }

  const fillOpacity = getAttrOrStyle(el, inline, "fill-opacity");
  if (fillOpacity !== null) {
    const n = parseFloat(fillOpacity);
    if (Number.isFinite(n)) next.fillOpacity = clamp01(n);
  }

  const strokeOpacity = getAttrOrStyle(el, inline, "stroke-opacity");
  if (strokeOpacity !== null) {
    const n = parseFloat(strokeOpacity);
    if (Number.isFinite(n)) next.strokeOpacity = clamp01(n);
  }

  const fontFamily = getAttrOrStyle(el, inline, "font-family");
  if (fontFamily !== null) next.fontFamily = fontFamily;

  const fontSize = getAttrOrStyle(el, inline, "font-size");
  if (fontSize !== null) {
    const n = parseFloat(fontSize);
    if (Number.isFinite(n) && n > 0) next.fontSize = n;
  }

  const fontWeight = getAttrOrStyle(el, inline, "font-weight");
  if (fontWeight !== null) next.fontWeight = fontWeight;

  const fontStyle = getAttrOrStyle(el, inline, "font-style");
  if (fontStyle !== null) next.fontStyle = fontStyle;

  const textAnchor = getAttrOrStyle(el, inline, "text-anchor");
  if (textAnchor !== null) next.textAnchor = textAnchor;

  const dominantBaseline = getAttrOrStyle(el, inline, "dominant-baseline");
  if (dominantBaseline !== null) next.dominantBaseline = dominantBaseline;

  return next;
};

const multiplyMatrix = (m1: Matrix2D, m2: Matrix2D): Matrix2D => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
];

const parseTransformAttribute = (transform: string | null): Matrix2D | null => {
  if (!transform || !transform.trim()) return null;
  const regex = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  let result: Matrix2D = [1, 0, 0, 1, 0, 0];
  let matched = false;

  while ((match = regex.exec(transform)) !== null) {
    matched = true;
    const fn = match[1].toLowerCase();
    const nums = (
      match[2].match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) || []
    ).map(Number);

    let m: Matrix2D = [1, 0, 0, 1, 0, 0];
    if (fn === "matrix" && nums.length >= 6) {
      m = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (fn === "translate" && nums.length >= 1) {
      m = [1, 0, 0, 1, nums[0], nums[1] ?? 0];
    } else if (fn === "scale" && nums.length >= 1) {
      m = [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0];
    } else if (fn === "rotate" && nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length >= 3) {
        const cx = nums[1];
        const cy = nums[2];
        m = multiplyMatrix(
          multiplyMatrix([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]),
          [1, 0, 0, 1, -cx, -cy],
        );
      } else {
        m = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === "skewx" && nums.length >= 1) {
      m = [1, 0, Math.tan((nums[0] * Math.PI) / 180), 1, 0, 0];
    } else if (fn === "skewy" && nums.length >= 1) {
      m = [1, Math.tan((nums[0] * Math.PI) / 180), 0, 1, 0, 0];
    }
    result = multiplyMatrix(result, m);
  }

  return matched ? result : null;
};

const arcToCubicBeziers = (
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  xAxisRotationDeg: number,
  largeArcFlag: number,
  sweepFlag: number,
  x2: number,
  y2: number,
): Array<[number, number, number, number, number, number]> => {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) {
    return [[x1, y1, x2, y2, x2, y2]];
  }

  const phi = (xAxisRotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const coef =
    (largeArcFlag === sweepFlag ? -1 : 1) *
    Math.sqrt(den === 0 ? 0 : num / den);
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const angleBetween = (
    ux: number,
    uy: number,
    vx: number,
    vy: number,
  ): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cosA = len === 0 ? 1 : Math.max(-1, Math.min(1, dot / len));
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(cosA);
  };

  const vx1 = (x1p - cxp) / rx;
  const vy1 = (y1p - cyp) / ry;
  const vx2 = (-x1p - cxp) / rx;
  const vy2 = (-y1p - cyp) / ry;

  const theta1 = angleBetween(1, 0, vx1, vy1);
  let deltaTheta = angleBetween(vx1, vy1, vx2, vy2);
  if (!sweepFlag && deltaTheta > 0) deltaTheta -= 2 * Math.PI;
  if (sweepFlag && deltaTheta < 0) deltaTheta += 2 * Math.PI;

  const segments = Math.max(1, Math.ceil(Math.abs(deltaTheta) / (Math.PI / 2)));
  const delta = deltaTheta / segments;
  const alpha = (4 / 3) * Math.tan(delta / 4);

  const mapPoint = (px: number, py: number): [number, number] => [
    cosPhi * rx * px - sinPhi * ry * py + cx,
    sinPhi * rx * px + cosPhi * ry * py + cy,
  ];

  const curves: Array<[number, number, number, number, number, number]> = [];
  for (let i = 0; i < segments; i++) {
    const a1 = theta1 + i * delta;
    const a2 = a1 + delta;
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);

    const [cp1x, cp1y] = mapPoint(cos1 - alpha * sin1, sin1 + alpha * cos1);
    const [cp2x, cp2y] = mapPoint(cos2 + alpha * sin2, sin2 - alpha * cos2);
    const [ex, ey] = mapPoint(cos2, sin2);
    curves.push([cp1x, cp1y, cp2x, cp2y, ex, ey]);
  }
  return curves;
};

export const svgPathToPdfOps = (d: string): string => {
  const ops: string[] = [];
  let i = 0;
  const len = d.length;

  const skipWs = () => {
    while (
      i < len &&
      (d[i] === " " ||
        d[i] === "\t" ||
        d[i] === "\n" ||
        d[i] === "\r" ||
        d[i] === ",")
    ) {
      i++;
    }
  };

  const readNumber = (): number | null => {
    skipWs();
    if (i >= len) return null;
    const start = i;
    if (d[i] === "+" || d[i] === "-") i++;
    let hasDigits = false;
    while (i < len && d[i] >= "0" && d[i] <= "9") {
      i++;
      hasDigits = true;
    }
    if (i < len && d[i] === ".") {
      i++;
      while (i < len && d[i] >= "0" && d[i] <= "9") {
        i++;
        hasDigits = true;
      }
    }
    if (!hasDigits) {
      i = start;
      return null;
    }
    if (i < len && (d[i] === "e" || d[i] === "E")) {
      const expStart = i;
      i++;
      if (i < len && (d[i] === "+" || d[i] === "-")) i++;
      let hasExpDigits = false;
      while (i < len && d[i] >= "0" && d[i] <= "9") {
        i++;
        hasExpDigits = true;
      }
      if (!hasExpDigits) i = expStart;
    }
    return parseFloat(d.slice(start, i));
  };

  const readFlag = (): number | null => {
    skipWs();
    if (i >= len) return null;
    if (d[i] === "0" || d[i] === "1") {
      return d[i++] === "1" ? 1 : 0;
    }
    return null;
  };

  let cmd = "";
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCubicX = 0;
  let lastCubicY = 0;
  let lastQuadX = 0;
  let lastQuadY = 0;
  let prevCmd = "";

  while (i < len) {
    skipWs();
    if (i >= len) break;
    const ch = d[i];
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z")) {
      cmd = ch;
      i++;
    } else if (!cmd) {
      break;
    }

    const isRel = cmd >= "a" && cmd <= "z";
    const upper = cmd.toUpperCase();

    if (upper === "Z") {
      ops.push("h");
      cx = sx;
      cy = sy;
      prevCmd = upper;
      cmd = "";
      continue;
    }

    if (upper === "M") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) break;
      cx = isRel ? cx + x : x;
      cy = isRel ? cy + y : y;
      sx = cx;
      sy = cy;
      ops.push(`${fmt(cx)} ${fmt(cy)} m`);
      prevCmd = "M";
      cmd = isRel ? "l" : "L";
      continue;
    }

    if (upper === "L") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) break;
      cx = isRel ? cx + x : x;
      cy = isRel ? cy + y : y;
      ops.push(`${fmt(cx)} ${fmt(cy)} l`);
      prevCmd = "L";
      continue;
    }

    if (upper === "H") {
      const x = readNumber();
      if (x === null) break;
      cx = isRel ? cx + x : x;
      ops.push(`${fmt(cx)} ${fmt(cy)} l`);
      prevCmd = "H";
      continue;
    }

    if (upper === "V") {
      const y = readNumber();
      if (y === null) break;
      cy = isRel ? cy + y : y;
      ops.push(`${fmt(cx)} ${fmt(cy)} l`);
      prevCmd = "V";
      continue;
    }

    if (upper === "C") {
      const x1 = readNumber();
      const y1 = readNumber();
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (
        x1 === null ||
        y1 === null ||
        x2 === null ||
        y2 === null ||
        x === null ||
        y === null
      )
        break;
      const ax1 = isRel ? cx + x1 : x1;
      const ay1 = isRel ? cy + y1 : y1;
      const ax2 = isRel ? cx + x2 : x2;
      const ay2 = isRel ? cy + y2 : y2;
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      ops.push(
        `${fmt(ax1)} ${fmt(ay1)} ${fmt(ax2)} ${fmt(ay2)} ${fmt(ax)} ${fmt(ay)} c`,
      );
      lastCubicX = ax2;
      lastCubicY = ay2;
      cx = ax;
      cy = ay;
      prevCmd = "C";
      continue;
    }

    if (upper === "S") {
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x2 === null || y2 === null || x === null || y === null) break;
      const ax1 = prevCmd === "C" || prevCmd === "S" ? 2 * cx - lastCubicX : cx;
      const ay1 = prevCmd === "C" || prevCmd === "S" ? 2 * cy - lastCubicY : cy;
      const ax2 = isRel ? cx + x2 : x2;
      const ay2 = isRel ? cy + y2 : y2;
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      ops.push(
        `${fmt(ax1)} ${fmt(ay1)} ${fmt(ax2)} ${fmt(ay2)} ${fmt(ax)} ${fmt(ay)} c`,
      );
      lastCubicX = ax2;
      lastCubicY = ay2;
      cx = ax;
      cy = ay;
      prevCmd = "S";
      continue;
    }

    if (upper === "Q") {
      const qx = readNumber();
      const qy = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (qx === null || qy === null || x === null || y === null) break;
      const aqx = isRel ? cx + qx : qx;
      const aqy = isRel ? cy + qy : qy;
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      const cp1x = cx + (2 / 3) * (aqx - cx);
      const cp1y = cy + (2 / 3) * (aqy - cy);
      const cp2x = ax + (2 / 3) * (aqx - ax);
      const cp2y = ay + (2 / 3) * (aqy - ay);
      ops.push(
        `${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(ax)} ${fmt(ay)} c`,
      );
      lastQuadX = aqx;
      lastQuadY = aqy;
      cx = ax;
      cy = ay;
      prevCmd = "Q";
      continue;
    }

    if (upper === "T") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) break;
      const aqx = prevCmd === "Q" || prevCmd === "T" ? 2 * cx - lastQuadX : cx;
      const aqy = prevCmd === "Q" || prevCmd === "T" ? 2 * cy - lastQuadY : cy;
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      const cp1x = cx + (2 / 3) * (aqx - cx);
      const cp1y = cy + (2 / 3) * (aqy - cy);
      const cp2x = ax + (2 / 3) * (aqx - ax);
      const cp2y = ay + (2 / 3) * (aqy - ay);
      ops.push(
        `${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(ax)} ${fmt(ay)} c`,
      );
      lastQuadX = aqx;
      lastQuadY = aqy;
      cx = ax;
      cy = ay;
      prevCmd = "T";
      continue;
    }

    if (upper === "A") {
      const rx = readNumber();
      const ry = readNumber();
      const rot = readNumber();
      const largeArc = readFlag();
      const sweep = readFlag();
      const x = readNumber();
      const y = readNumber();
      if (
        rx === null ||
        ry === null ||
        rot === null ||
        largeArc === null ||
        sweep === null ||
        x === null ||
        y === null
      ) {
        break;
      }
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      const curves = arcToCubicBeziers(
        cx,
        cy,
        rx,
        ry,
        rot,
        largeArc,
        sweep,
        ax,
        ay,
      );
      for (const [c1x, c1y, c2x, c2y, ex, ey] of curves) {
        ops.push(
          `${fmt(c1x)} ${fmt(c1y)} ${fmt(c2x)} ${fmt(c2y)} ${fmt(ex)} ${fmt(ey)} c`,
        );
      }
      cx = ax;
      cy = ay;
      prevCmd = "A";
      continue;
    }

    break;
  }

  return ops.join("\n");
};

const shapeElementToPdfPath = (el: Element): string => {
  const tag = el.tagName.toLowerCase();
  if (tag === "path") {
    const d = el.getAttribute("d");
    return d ? svgPathToPdfOps(d) : "";
  }
  if (tag === "rect") {
    const x = parseFloat(el.getAttribute("x") || "0");
    const y = parseFloat(el.getAttribute("y") || "0");
    const w = parseFloat(el.getAttribute("width") || "0");
    const h = parseFloat(el.getAttribute("height") || "0");
    if (w <= 0 || h <= 0) return "";
    let rx = parseFloat(el.getAttribute("rx") || "0");
    let ry = parseFloat(el.getAttribute("ry") || "0");
    if (!Number.isFinite(rx)) rx = 0;
    if (!Number.isFinite(ry)) ry = 0;
    if (rx > 0 && ry === 0) ry = rx;
    if (ry > 0 && rx === 0) rx = ry;
    rx = Math.min(rx, w / 2);
    ry = Math.min(ry, h / 2);
    if (rx <= 0 || ry <= 0) {
      return `${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)} re`;
    }
    const kx = rx * KAPPA;
    const ky = ry * KAPPA;
    return [
      `${fmt(x + rx)} ${fmt(y)} m`,
      `${fmt(x + w - rx)} ${fmt(y)} l`,
      `${fmt(x + w - rx + kx)} ${fmt(y)} ${fmt(x + w)} ${fmt(y + ry - ky)} ${fmt(x + w)} ${fmt(y + ry)} c`,
      `${fmt(x + w)} ${fmt(y + h - ry)} l`,
      `${fmt(x + w)} ${fmt(y + h - ry + ky)} ${fmt(x + w - rx + kx)} ${fmt(y + h)} ${fmt(x + w - rx)} ${fmt(y + h)} c`,
      `${fmt(x + rx)} ${fmt(y + h)} l`,
      `${fmt(x + rx - kx)} ${fmt(y + h)} ${fmt(x)} ${fmt(y + h - ry + ky)} ${fmt(x)} ${fmt(y + h - ry)} c`,
      `${fmt(x)} ${fmt(y + ry)} l`,
      `${fmt(x)} ${fmt(y + ry - ky)} ${fmt(x + rx - kx)} ${fmt(y)} ${fmt(x + rx)} ${fmt(y)} c`,
      "h",
    ].join("\n");
  }
  if (tag === "circle" || tag === "ellipse") {
    const cx = parseFloat(el.getAttribute("cx") || "0");
    const cy = parseFloat(el.getAttribute("cy") || "0");
    const rx = parseFloat(
      el.getAttribute(tag === "circle" ? "r" : "rx") || "0",
    );
    const ry = parseFloat(
      el.getAttribute(tag === "circle" ? "r" : "ry") || "0",
    );
    if (rx <= 0 || ry <= 0) return "";
    const kx = rx * KAPPA;
    const ky = ry * KAPPA;
    return [
      `${fmt(cx + rx)} ${fmt(cy)} m`,
      `${fmt(cx + rx)} ${fmt(cy + ky)} ${fmt(cx + kx)} ${fmt(cy + ry)} ${fmt(cx)} ${fmt(cy + ry)} c`,
      `${fmt(cx - kx)} ${fmt(cy + ry)} ${fmt(cx - rx)} ${fmt(cy + ky)} ${fmt(cx - rx)} ${fmt(cy)} c`,
      `${fmt(cx - rx)} ${fmt(cy - ky)} ${fmt(cx - kx)} ${fmt(cy - ry)} ${fmt(cx)} ${fmt(cy - ry)} c`,
      `${fmt(cx + kx)} ${fmt(cy - ry)} ${fmt(cx + rx)} ${fmt(cy - ky)} ${fmt(cx + rx)} ${fmt(cy)} c`,
      "h",
    ].join("\n");
  }
  if (tag === "line") {
    const x1 = parseFloat(el.getAttribute("x1") || "0");
    const y1 = parseFloat(el.getAttribute("y1") || "0");
    const x2 = parseFloat(el.getAttribute("x2") || "0");
    const y2 = parseFloat(el.getAttribute("y2") || "0");
    return `${fmt(x1)} ${fmt(y1)} m\n${fmt(x2)} ${fmt(y2)} l`;
  }
  if (tag === "polyline" || tag === "polygon") {
    const pts = (el.getAttribute("points") || "")
      .trim()
      .match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi);
    if (!pts || pts.length < 4) return "";
    const ops: string[] = [`${fmt(Number(pts[0]))} ${fmt(Number(pts[1]))} m`];
    for (let idx = 2; idx + 1 < pts.length; idx += 2) {
      ops.push(`${fmt(Number(pts[idx]))} ${fmt(Number(pts[idx + 1]))} l`);
    }
    if (tag === "polygon") ops.push("h");
    return ops.join("\n");
  }
  return "";
};

const deflateZlib = async (
  bytes: Uint8Array,
): Promise<{ data: Uint8Array; compressed: boolean }> => {
  if (typeof CompressionStream === "undefined") {
    return { data: bytes, compressed: false };
  }
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy])
      .stream()
      .pipeThrough(new CompressionStream("deflate"));
    const compressedBuffer = await new Response(stream).arrayBuffer();
    return { data: new Uint8Array(compressedBuffer), compressed: true };
  } catch {
    return { data: bytes, compressed: false };
  }
};

const canvasToPdfImageAsset = async (
  canvas: HTMLCanvasElement,
  name: string,
  preferLossless: boolean,
): Promise<PdfImageAsset> => {
  const pixelWidth = Math.max(1, canvas.width);
  const pixelHeight = Math.max(1, canvas.height);

  if (!preferLossless) {
    const ctx = canvas.getContext("2d");
    const imgData = ctx?.getImageData(0, 0, pixelWidth, pixelHeight);
    let hasTransparency = false;
    if (imgData) {
      const d = imgData.data;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] < 255) {
          hasTransparency = true;
          break;
        }
      }
    }
    if (!hasTransparency) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.95),
      );
      if (blob) {
        return {
          name,
          pixelWidth,
          pixelHeight,
          rgbBytes: new Uint8Array(await blob.arrayBuffer()),
          rgbCompressed: false,
          alphaBytes: null,
          alphaCompressed: false,
          isJpeg: true,
        };
      }
    }
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not get 2D context for image export");
  }
  const rgba = ctx.getImageData(0, 0, pixelWidth, pixelHeight).data;
  const pixelCount = pixelWidth * pixelHeight;
  const rgbRaw = new Uint8Array(pixelCount * 3);
  const alphaRaw = new Uint8Array(pixelCount);
  let hasAlpha = false;

  for (let p = 0; p < pixelCount; p++) {
    const si = p * 4;
    const di = p * 3;
    rgbRaw[di] = rgba[si];
    rgbRaw[di + 1] = rgba[si + 1];
    rgbRaw[di + 2] = rgba[si + 2];
    const a = rgba[si + 3];
    alphaRaw[p] = a;
    if (a < 255) hasAlpha = true;
  }

  const rgbDeflated = await deflateZlib(rgbRaw);
  const alphaDeflated = hasAlpha ? await deflateZlib(alphaRaw) : null;

  return {
    name,
    pixelWidth,
    pixelHeight,
    rgbBytes: rgbDeflated.data,
    rgbCompressed: rgbDeflated.compressed,
    alphaBytes: alphaDeflated ? alphaDeflated.data : null,
    alphaCompressed: alphaDeflated ? alphaDeflated.compressed : false,
    isJpeg: false,
  };
};

const loadImageElement = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode embedded image"));
    img.src = src;
  });

const getSvgHref = (el: Element): string | null =>
  el.getAttribute("href") ||
  el.getAttribute("xlink:href") ||
  el.getAttributeNS("http://www.w3.org/1999/xlink", "href") ||
  null;

const resolveSvgLength = (
  raw: string | null,
  reference: number,
  fallback = 0,
): number => {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? (pct / 100) * reference : fallback;
  }
  const n = parseFloat(trimmed);
  return Number.isFinite(n) ? n : fallback;
};

const parseViewBoxAttr = (
  raw: string | null,
): { minX: number; minY: number; vbW: number; vbH: number } | null => {
  if (!raw) return null;
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
  const [minX, minY, vbW, vbH] = parts;
  if (vbW <= 0 || vbH <= 0) return null;
  return { minX, minY, vbW, vbH };
};

const computeViewBoxMatrix = (
  vb: { minX: number; minY: number; vbW: number; vbH: number },
  targetW: number,
  targetH: number,
  preserveAspectRatio: string | null,
): Matrix2D => {
  const tokens = (preserveAspectRatio || "xMidYMid meet")
    .trim()
    .split(/\s+/)
    .filter((t) => t !== "defer");
  const align = tokens[0] || "xMidYMid";
  const meetOrSlice = tokens[1] || "meet";

  if (align.toLowerCase() === "none") {
    const sx = targetW / vb.vbW;
    const sy = targetH / vb.vbH;
    return [sx, 0, 0, sy, -vb.minX * sx, -vb.minY * sy];
  }

  const sx = targetW / vb.vbW;
  const sy = targetH / vb.vbH;
  const s = meetOrSlice === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);

  const alignX = align.startsWith("xMin")
    ? 0
    : align.startsWith("xMax")
      ? 1
      : 0.5;
  const alignY = align.endsWith("YMin")
    ? 0
    : align.endsWith("YMax")
      ? 1
      : 0.5;

  const tx = (targetW - vb.vbW * s) * alignX - vb.minX * s;
  const ty = (targetH - vb.vbH * s) * alignY - vb.minY * s;
  return [s, 0, 0, s, tx, ty];
};

const renderTextElementToAsset = async (
  el: Element,
  style: InheritedStyle,
  fillColor: RgbaColor,
  assetName: string,
): Promise<{
  asset: PdfImageAsset;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
} | null> => {
  const text = el.textContent ?? "";
  if (!text || !text.trim()) return null;

  const x = parseFloat(el.getAttribute("x") || "0");
  const y = parseFloat(el.getAttribute("y") || "0");
  const fontSize = Math.max(1, style.fontSize);
  const fontCss = `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`;

  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) return null;
  mctx.font = fontCss;
  const metrics = mctx.measureText(text);

  const textWidth = Math.max(
    metrics.width,
    (metrics.actualBoundingBoxLeft || 0) +
      (metrics.actualBoundingBoxRight || 0),
    fontSize * 0.5,
  );
  const ascent =
    metrics.actualBoundingBoxAscent && metrics.actualBoundingBoxAscent > 0
      ? metrics.actualBoundingBoxAscent
      : fontSize * 0.95;
  const descent =
    metrics.actualBoundingBoxDescent && metrics.actualBoundingBoxDescent > 0
      ? metrics.actualBoundingBoxDescent
      : fontSize * 0.35;

  const padX = Math.max(4, fontSize * 0.2);
  const padY = Math.max(4, fontSize * 0.2);

  let baselineOffsetY = 0;
  const db = style.dominantBaseline.toLowerCase();
  if (db === "central" || db === "middle") {
    baselineOffsetY = (ascent - descent) / 2;
  } else if (
    db === "hanging" ||
    db === "text-before-edge" ||
    db === "text-top"
  ) {
    baselineOffsetY = ascent;
  } else if (db === "text-after-edge" || db === "text-bottom") {
    baselineOffsetY = -descent;
  }

  let alignOffsetX = 0;
  let canvasTextAlign: CanvasTextAlign = "left";
  const anchor = style.textAnchor.toLowerCase();
  if (anchor === "middle") {
    alignOffsetX = -textWidth / 2;
    canvasTextAlign = "center";
  } else if (anchor === "end") {
    alignOffsetX = -textWidth;
    canvasTextAlign = "right";
  }

  const boxW = textWidth + padX * 2;
  const boxH = ascent + descent + padY * 2;
  const boxX = x + alignOffsetX - padX;
  const boxY = y + baselineOffsetY - ascent - padY;

  const scale = Math.min(
    TEXT_RENDER_SCALE,
    Math.max(2, Math.floor(3000 / Math.max(boxW, boxH, 1))),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(boxW * scale));
  canvas.height = Math.max(1, Math.ceil(boxH * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.scale(scale, scale);
  ctx.font = fontCss;
  ctx.textAlign = canvasTextAlign;
  ctx.textBaseline = "alphabetic";
  const r = Math.round(fillColor.r * 255);
  const g = Math.round(fillColor.g * 255);
  const b = Math.round(fillColor.b * 255);
  ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;

  const drawX =
    canvasTextAlign === "center"
      ? boxW / 2
      : canvasTextAlign === "right"
        ? boxW - padX
        : padX;
  const drawY = padY + ascent;
  ctx.fillText(text, drawX, drawY);

  const asset = await canvasToPdfImageAsset(canvas, assetName, true);
  return { asset, boxX, boxY, boxW, boxH };
};

const getSvgViewBox = (
  svg: SVGSVGElement,
): { minX: number; minY: number; vbW: number; vbH: number } => {
  const viewBoxAttr = svg.getAttribute("viewBox");
  let minX = 0;
  let minY = 0;
  let vbW = parseFloat(svg.getAttribute("width") || "800");
  let vbH = parseFloat(svg.getAttribute("height") || "600");

  if (viewBoxAttr) {
    const parts = viewBoxAttr
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      [minX, minY, vbW, vbH] = parts;
    }
  }
  return {
    minX,
    minY,
    vbW: Math.max(1, vbW),
    vbH: Math.max(1, vbH),
  };
};

const convertSvgToVectorPdfPage = async (
  svg: SVGSVGElement,
  darkMode: boolean,
  backgroundColor?: string,
): Promise<VectorPdfPage> => {
  const { minX, minY, vbW, vbH } = getSvgViewBox(svg);

  // Convert CSS pixels (96 DPI) to PDF points (72 pt/in), safely capped below PDF viewer limits
  let scale = 0.75;
  let pointWidth = vbW * scale;
  let pointHeight = vbH * scale;
  const maxEdge = Math.max(pointWidth, pointHeight);
  if (maxEdge > MAX_PDF_PAGE_PT) {
    const ratio = MAX_PDF_PAGE_PT / maxEdge;
    scale *= ratio;
    pointWidth *= ratio;
    pointHeight *= ratio;
  }

  const clipPaths = new Map<string, Element>();
  svg.querySelectorAll("clipPath[id]").forEach((cp) => {
    const id = cp.getAttribute("id");
    if (id) clipPaths.set(id, cp);
  });

  const defsById = new Map<string, Element>();
  svg.querySelectorAll("[id]").forEach((node) => {
    const id = node.getAttribute("id");
    if (id && !defsById.has(id)) defsById.set(id, node);
  });

  const images: PdfImageAsset[] = [];
  const imageAssetByHref = new Map<string, string>();
  const extGStates = new Map<string, { ca: number; CA: number }>();
  const getExtGStateName = (ca: number, CA: number): string => {
    const caKey = Math.round(clamp01(ca) * 1000);
    const CAKey = Math.round(clamp01(CA) * 1000);
    const key = `GS_${caKey}_${CAKey}`;
    if (!extGStates.has(key)) {
      extGStates.set(key, { ca: caKey / 1000, CA: CAKey / 1000 });
    }
    return key;
  };

  const ops: string[] = [];

  // Fill entire page with solid background color to avoid viewer edge artifacts
  const bg = parseCssColor(backgroundColor || "#ffffff", darkMode);
  if (bg) {
    ops.push("q");
    ops.push(`${fmt(bg.r)} ${fmt(bg.g)} ${fmt(bg.b)} rg`);
    ops.push(`0 0 ${fmt(pointWidth)} ${fmt(pointHeight)} re f`);
    ops.push("Q");
  }

  // Map SVG (minX..minX+vbW, minY..minY+vbH, Y-down) to PDF (0..pointWidth, pointHeight..0, Y-up)
  ops.push("q");
  ops.push(
    `${fmt(scale)} 0 0 ${fmt(-scale)} ${fmt(-minX * scale)} ${fmt(pointHeight + minY * scale)} cm`,
  );

  const emitClipPath = (clipId: string) => {
    const cp = clipPaths.get(clipId);
    if (!cp) return;
    const clipOps: string[] = [];
    for (const child of Array.from(cp.children)) {
      const pathStr = shapeElementToPdfPath(child);
      if (pathStr) clipOps.push(pathStr);
    }
    if (clipOps.length > 0) {
      ops.push(clipOps.join("\n"));
      ops.push("W n");
    }
  };

  const walkNode = async (
    el: Element,
    parentStyle: InheritedStyle,
    viewport: { width: number; height: number },
    useStack: Set<string>,
  ): Promise<void> => {
    const tag = el.tagName.toLowerCase();
    if (
      tag === "defs" ||
      tag === "symbol" ||
      tag === "style" ||
      tag === "metadata" ||
      tag === "title" ||
      tag === "desc" ||
      tag === "clippath" ||
      tag === "mask"
    ) {
      return;
    }

    const inline = parseInlineStyle(el.getAttribute("style"));
    if (inline.display === "none" || el.getAttribute("display") === "none")
      return;
    if (
      inline.visibility === "hidden" ||
      el.getAttribute("visibility") === "hidden"
    )
      return;

    const style = resolveStyle(el, parentStyle);
    const matrix = parseTransformAttribute(el.getAttribute("transform"));
    const clipAttr = getAttrOrStyle(el, inline, "clip-path");
    const clipMatch = clipAttr?.match(/url\(\s*#([^)\s]+)\s*\)/);

    const needsGroup = Boolean(matrix || clipMatch);
    if (needsGroup) {
      ops.push("q");
      if (matrix) {
        ops.push(
          `${fmt(matrix[0])} ${fmt(matrix[1])} ${fmt(matrix[2])} ${fmt(matrix[3])} ${fmt(matrix[4])} ${fmt(matrix[5])} cm`,
        );
      }
      if (clipMatch) {
        emitClipPath(clipMatch[1]);
      }
    }

    if (tag === "svg" || tag === "g" || tag === "a") {
      for (const child of Array.from(el.children)) {
        await walkNode(child, style, viewport, useStack);
      }
    } else if (tag === "use") {
      const href = getSvgHref(el);
      if (href && href.startsWith("#")) {
        const targetId = href.slice(1);
        const target = defsById.get(targetId);
        if (target && !useStack.has(targetId)) {
          const nextUseStack = new Set(useStack);
          nextUseStack.add(targetId);
          const ux = resolveSvgLength(el.getAttribute("x"), viewport.width, 0);
          const uy = resolveSvgLength(el.getAttribute("y"), viewport.height, 0);
          const targetTag = target.tagName.toLowerCase();

          if (targetTag === "symbol") {
            const symbolViewBox = parseViewBoxAttr(
              target.getAttribute("viewBox"),
            );
            const useW = resolveSvgLength(
              el.getAttribute("width") ?? target.getAttribute("width"),
              viewport.width,
              symbolViewBox ? symbolViewBox.vbW : viewport.width,
            );
            const useH = resolveSvgLength(
              el.getAttribute("height") ?? target.getAttribute("height"),
              viewport.height,
              symbolViewBox ? symbolViewBox.vbH : viewport.height,
            );
            if (useW > 0 && useH > 0) {
              ops.push("q");
              if (ux !== 0 || uy !== 0) {
                ops.push(`1 0 0 1 ${fmt(ux)} ${fmt(uy)} cm`);
              }
              const targetInline = parseInlineStyle(
                target.getAttribute("style"),
              );
              const overflow = getAttrOrStyle(target, targetInline, "overflow");
              if (overflow !== "visible") {
                ops.push(`0 0 ${fmt(useW)} ${fmt(useH)} re`);
                ops.push("W n");
              }
              let nextViewport = { width: useW, height: useH };
              if (symbolViewBox) {
                const vbMatrix = computeViewBoxMatrix(
                  symbolViewBox,
                  useW,
                  useH,
                  target.getAttribute("preserveAspectRatio"),
                );
                ops.push(
                  `${fmt(vbMatrix[0])} ${fmt(vbMatrix[1])} ${fmt(vbMatrix[2])} ${fmt(vbMatrix[3])} ${fmt(vbMatrix[4])} ${fmt(vbMatrix[5])} cm`,
                );
                nextViewport = {
                  width: symbolViewBox.vbW,
                  height: symbolViewBox.vbH,
                };
              }
              const symbolStyle = resolveStyle(target, style);
              for (const child of Array.from(target.children)) {
                await walkNode(child, symbolStyle, nextViewport, nextUseStack);
              }
              ops.push("Q");
            }
          } else {
            ops.push("q");
            if (ux !== 0 || uy !== 0) {
              ops.push(`1 0 0 1 ${fmt(ux)} ${fmt(uy)} cm`);
            }
            await walkNode(target, style, viewport, nextUseStack);
            ops.push("Q");
          }
        }
      }
    } else if (tag === "text") {
      const fillColor = parseCssColor(style.fill, darkMode);
      if (fillColor) {
        const alpha = clamp01(style.opacity * style.fillOpacity * fillColor.a);
        if (alpha > 0) {
          const assetName = `Im${images.length}`;
          const rendered = await renderTextElementToAsset(
            el,
            style,
            fillColor,
            assetName,
          );
          if (rendered) {
            images.push(rendered.asset);
            ops.push("q");
            if (alpha < 0.999) {
              const gsName = getExtGStateName(alpha, alpha);
              ops.push(`/${gsName} gs`);
            }
            ops.push(
              `${fmt(rendered.boxW)} 0 0 ${fmt(-rendered.boxH)} ${fmt(rendered.boxX)} ${fmt(rendered.boxY + rendered.boxH)} cm`,
            );
            ops.push(`/${assetName} Do`);
            ops.push("Q");
          }
        }
      }
    } else if (tag === "image") {
      const href = getSvgHref(el);
      const x = resolveSvgLength(el.getAttribute("x"), viewport.width, 0);
      const y = resolveSvgLength(el.getAttribute("y"), viewport.height, 0);
      const w = resolveSvgLength(el.getAttribute("width"), viewport.width, 0);
      const h = resolveSvgLength(el.getAttribute("height"), viewport.height, 0);
      if (href && w > 0 && h > 0) {
        try {
          let assetName = imageAssetByHref.get(href);
          if (!assetName) {
            const img = await loadImageElement(href);
            const canvas = document.createElement("canvas");
            const maxDim = 2400;
            const naturalW = img.naturalWidth || w;
            const naturalH = img.naturalHeight || h;
            const imgScale = Math.min(
              1,
              maxDim / Math.max(naturalW, naturalH, 1),
            );
            canvas.width = Math.max(1, Math.round(naturalW * imgScale));
            canvas.height = Math.max(1, Math.round(naturalH * imgScale));
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              assetName = `Im${images.length}`;
              const asset = await canvasToPdfImageAsset(
                canvas,
                assetName,
                false,
              );
              images.push(asset);
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                imageAssetByHref.set(href, assetName);
              }
            }
          }
          if (assetName) {
            ops.push("q");
            if (style.opacity < 0.999) {
              const gsName = getExtGStateName(style.opacity, style.opacity);
              ops.push(`/${gsName} gs`);
            }
            ops.push(`${fmt(w)} 0 0 ${fmt(-h)} ${fmt(x)} ${fmt(y + h)} cm`);
            ops.push(`/${assetName} Do`);
            ops.push("Q");
          }
        } catch (err) {
          console.warn("Skipping image in PDF export:", err);
        }
      }
    } else {
      const pathOps = shapeElementToPdfPath(el);
      if (pathOps) {
        const fillColor = parseCssColor(style.fill, darkMode);
        const strokeColor = parseCssColor(style.stroke, darkMode);
        const fillAlpha = fillColor
          ? clamp01(style.opacity * style.fillOpacity * fillColor.a)
          : 0;
        const strokeAlpha =
          strokeColor && style.strokeWidth > 0
            ? clamp01(style.opacity * style.strokeOpacity * strokeColor.a)
            : 0;
        const doFill = Boolean(fillColor && fillAlpha > 0);
        const doStroke = Boolean(strokeColor && strokeAlpha > 0);

        if (doFill || doStroke) {
          ops.push("q");
          if (fillAlpha < 0.999 || strokeAlpha < 0.999) {
            const gsName = getExtGStateName(
              doFill ? fillAlpha : 1,
              doStroke ? strokeAlpha : 1,
            );
            ops.push(`/${gsName} gs`);
          }
          if (doFill && fillColor) {
            ops.push(
              `${fmt(fillColor.r)} ${fmt(fillColor.g)} ${fmt(fillColor.b)} rg`,
            );
          }
          if (doStroke && strokeColor) {
            ops.push(
              `${fmt(strokeColor.r)} ${fmt(strokeColor.g)} ${fmt(strokeColor.b)} RG`,
            );
            ops.push(`${fmt(style.strokeWidth)} w`);
            const cap =
              style.strokeLinecap === "round"
                ? 1
                : style.strokeLinecap === "square"
                  ? 2
                  : 0;
            const join =
              style.strokeLinejoin === "round"
                ? 1
                : style.strokeLinejoin === "bevel"
                  ? 2
                  : 0;
            ops.push(`${cap} J`);
            ops.push(`${join} j`);
            if (style.strokeDasharray && style.strokeDasharray !== "none") {
              const dashes = style.strokeDasharray
                .split(/[\s,]+/)
                .map(Number)
                .filter((n) => Number.isFinite(n) && n >= 0);
              if (dashes.length > 0) {
                ops.push(
                  `[${dashes.map(fmt).join(" ")}] ${fmt(style.strokeDashoffset)} d`,
                );
              }
            }
          }
          ops.push(pathOps);
          const evenOdd = style.fillRule.toLowerCase() === "evenodd";
          if (doFill && doStroke) {
            ops.push(evenOdd ? "B*" : "B");
          } else if (doFill) {
            ops.push(evenOdd ? "f*" : "f");
          } else {
            ops.push("S");
          }
          ops.push("Q");
        }
      }
    }

    if (needsGroup) {
      ops.push("Q");
    }
  };

  await walkNode(svg, DEFAULT_STYLE, { width: vbW, height: vbH }, new Set());
  ops.push("Q");

  return {
    pointWidth: Math.max(1, pointWidth),
    pointHeight: Math.max(1, pointHeight),
    contentStream: ops.join("\n"),
    images,
    extGStates,
  };
};

export const buildVectorPdf = async (
  pages: readonly VectorPdfPage[],
): Promise<Uint8Array> => {
  if (pages.length === 0) {
    throw new Error("Cannot create PDF with zero pages");
  }

  const chunks: Uint8Array[] = [];
  let offset = 0;
  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushAscii = (text: string) => {
    pushBytes(textEncoder.encode(text));
  };

  // PDF 1.4 header + binary marker bytes
  pushBytes(
    new Uint8Array([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3,
      0xcf, 0xd3, 0x0a,
    ]),
  );

  let nextObjId = 3;
  const pagePlans = pages.map((page) => {
    const pageObjId = nextObjId++;
    const contentObjId = nextObjId++;
    const imagePlans = page.images.map((img) => {
      const imgObjId = nextObjId++;
      const smaskObjId = img.alphaBytes ? nextObjId++ : null;
      return { img, imgObjId, smaskObjId };
    });
    const gsPlans = Array.from(page.extGStates.entries()).map(
      ([name, val]) => ({
        name,
        val,
        objId: nextObjId++,
      }),
    );
    return { page, pageObjId, contentObjId, imagePlans, gsPlans };
  });

  const totalObjects = nextObjId - 1;
  const objectOffsets = new Array<number>(totalObjects + 1).fill(0);

  // Object 1: Catalog
  objectOffsets[1] = offset;
  pushAscii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // Object 2: Pages
  objectOffsets[2] = offset;
  pushAscii(
    `2 0 obj\n<< /Type /Pages /Kids [${pagePlans.map((p) => `${p.pageObjId} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`,
  );

  for (const plan of pagePlans) {
    const w = fmt(plan.page.pointWidth);
    const h = fmt(plan.page.pointHeight);

    const xObjectEntries = plan.imagePlans
      .map((ip) => `/${ip.img.name} ${ip.imgObjId} 0 R`)
      .join(" ");
    const extGStateEntries = plan.gsPlans
      .map((gs) => `/${gs.name} ${gs.objId} 0 R`)
      .join(" ");

    const resourcesParts: string[] = [];
    if (xObjectEntries) resourcesParts.push(`/XObject << ${xObjectEntries} >>`);
    if (extGStateEntries)
      resourcesParts.push(`/ExtGState << ${extGStateEntries} >>`);

    objectOffsets[plan.pageObjId] = offset;
    pushAscii(
      `${plan.pageObjId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
        `/Resources << ${resourcesParts.join(" ")} >> ` +
        `/Contents ${plan.contentObjId} 0 R >>\n` +
        `endobj\n`,
    );

    const rawContent = textEncoder.encode(plan.page.contentStream);
    const compressedContent = await deflateZlib(rawContent);
    objectOffsets[plan.contentObjId] = offset;
    pushAscii(
      `${plan.contentObjId} 0 obj\n` +
        `<< ${compressedContent.compressed ? "/Filter /FlateDecode " : ""}/Length ${compressedContent.data.length} >>\n` +
        `stream\n`,
    );
    pushBytes(compressedContent.data);
    pushAscii("\nendstream\nendobj\n");

    for (const ip of plan.imagePlans) {
      const { img, imgObjId, smaskObjId } = ip;
      const filterStr = img.isJpeg
        ? "/Filter /DCTDecode "
        : img.rgbCompressed
          ? "/Filter /FlateDecode "
          : "";
      const smaskStr = smaskObjId ? `/SMask ${smaskObjId} 0 R ` : "";

      objectOffsets[imgObjId] = offset;
      pushAscii(
        `${imgObjId} 0 obj\n` +
          `<< /Type /XObject /Subtype /Image /Width ${img.pixelWidth} /Height ${img.pixelHeight} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 ${filterStr}${smaskStr}/Length ${img.rgbBytes.length} >>\n` +
          `stream\n`,
      );
      pushBytes(img.rgbBytes);
      pushAscii("\nendstream\nendobj\n");

      if (smaskObjId && img.alphaBytes) {
        objectOffsets[smaskObjId] = offset;
        pushAscii(
          `${smaskObjId} 0 obj\n` +
            `<< /Type /XObject /Subtype /Image /Width ${img.pixelWidth} /Height ${img.pixelHeight} ` +
            `/ColorSpace /DeviceGray /BitsPerComponent 8 ${img.alphaCompressed ? "/Filter /FlateDecode " : ""}/Length ${img.alphaBytes.length} >>\n` +
            `stream\n`,
        );
        pushBytes(img.alphaBytes);
        pushAscii("\nendstream\nendobj\n");
      }
    }

    for (const gs of plan.gsPlans) {
      objectOffsets[gs.objId] = offset;
      pushAscii(
        `${gs.objId} 0 obj\n` +
          `<< /Type /ExtGState /ca ${fmt(gs.val.ca)} /CA ${fmt(gs.val.CA)} >>\n` +
          `endobj\n`,
      );
    }
  }

  const xrefOffset = offset;
  pushAscii(`xref\n0 ${totalObjects + 1}\n`);
  pushAscii("0000000000 65535 f \n");
  for (let objId = 1; objId <= totalObjects; objId++) {
    const paddedOffset = String(objectOffsets[objId]).padStart(10, "0");
    pushAscii(`${paddedOffset} 00000 n \n`);
  }

  pushAscii(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const output = new Uint8Array(offset);
  let cursor = 0;
  for (const chunk of chunks) {
    output.set(chunk, cursor);
    cursor += chunk.length;
  }
  return output;
};

const sortFramesReadingOrder = (frames: readonly any[]): any[] => {
  if (frames.length <= 1) return [...frames];
  const avgHeight =
    frames.reduce(
      (sum, frame) =>
        sum + (typeof frame.height === "number" ? Math.abs(frame.height) : 400),
      0,
    ) / frames.length;
  const rowTolerance = Math.max(50, avgHeight * 0.45);

  return [...frames].sort((a, b) => {
    const ay = typeof a.y === "number" ? a.y : 0;
    const by = typeof b.y === "number" ? b.y : 0;
    if (Math.abs(ay - by) > rowTolerance) {
      return ay - by;
    }
    const ax = typeof a.x === "number" ? a.x : 0;
    const bx = typeof b.x === "number" ? b.x : 0;
    return ax - bx;
  });
};

const downloadPdfBytes = (pdfBytes: Uint8Array, filename: string): void => {
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = sanitizePdfFilename(filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

export const exportFromEditorToPdf = async (
  drawingId: string,
  name: string,
  elements: readonly any[],
  appState: Record<string, any>,
  files: Record<string, any>,
  options?: { darkMode?: boolean },
): Promise<number> => {
  const liveElements = elements.filter((el) => el && !el.isDeleted);
  if (liveElements.length === 0) {
    throw new Error("Cannot export an empty drawing to PDF");
  }

  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const [embeddedFiles, { exportToSvg }] = await Promise.all([
    rehydrateFilesForExport(files || {}, drawingId),
    import("@excalidraw/excalidraw"),
  ]);

  const darkMode = options?.darkMode ?? false;
  const frames = liveElements.filter(
    (el) => el.type === "frame" || el.type === "magicframe",
  );

  const bgColor = appState?.viewBackgroundColor ?? "#ffffff";
  const renderGroup = async (
    groupElements: readonly any[],
    isFramePage: boolean,
  ): Promise<VectorPdfPage> => {
    const svg = await exportToSvg({
      elements: groupElements as any,
      appState: {
        viewBackgroundColor: bgColor,
        exportBackground: true,
        exportWithDarkMode: false,
        ...(isFramePage
          ? {
              frameRendering: {
                enabled: true,
                clip: true,
                name: false,
                outline: false,
              },
            }
          : {}),
      } as any,
      files: embeddedFiles as any,
      exportPadding: isFramePage ? 16 : EXPORT_PADDING_PX,
    });
    return convertSvgToVectorPdfPage(svg, darkMode, bgColor);
  };

  const pages: VectorPdfPage[] = [];
  if (frames.length > 1) {
    const orderedFrames = sortFramesReadingOrder(frames);
    for (const frame of orderedFrames) {
      const frameElements = liveElements.filter(
        (el) => el.id === frame.id || el.frameId === frame.id,
      );
      if (frameElements.length === 0) continue;
      pages.push(await renderGroup(frameElements, true));
    }
  } else {
    pages.push(await renderGroup(liveElements, false));
  }

  const pdfBytes = await buildVectorPdf(pages);
  downloadPdfBytes(pdfBytes, name);
  return pages.length;
};

export const exportDrawingToPdf = async (
  drawing: Drawing,
  options?: { darkMode?: boolean; filename?: string },
): Promise<number> => {
  return exportFromEditorToPdf(
    drawing.id,
    options?.filename || drawing.name,
    drawing.elements || [],
    drawing.appState || {},
    drawing.files || {},
    { darkMode: options?.darkMode },
  );
};
