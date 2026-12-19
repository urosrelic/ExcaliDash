import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { ImportValidationError } from "./shared";

export type ParsedExcalidrawStream = {
  typeRaw?: string;
  versionRaw?: string;
  sourceRaw?: string;
  elementsRaw?: string;
  appStateRaw?: string;
  filesRaw?: string;
  snapshotCount: number;
  totalBytes: number;
};

type CaptureTarget = "none" | "key" | "topValue" | "snapshot";

const isWs = (code: number): boolean =>
  code === 32 || code === 10 || code === 13 || code === 9;

const TOP_FIELDS = new Set([
  "type",
  "version",
  "source",
  "elements",
  "appState",
  "files",
]);

/**
 * Streams a top-level `.excalidraw` JSON object, capturing the base scene
 * fields (`elements`, `appState`, `files`, etc.) while streaming or skipping
 * `excalidash.history[i]` one snapshot object at a time so multi-gigabyte
 * backup entries never exceed V8's string limit or heap.
 */
export const parseExcalidrawEntryStream = async (
  stream: Readable,
  options: {
    includeHistory: boolean;
    maxBaseDrawingBytes: number;
    maxSnapshotBytes: number;
    onBaseFieldsReady?: (fields: {
      elementsRaw?: string;
      appStateRaw?: string;
      filesRaw?: string;
    }) => Promise<void>;
    onSnapshot?: (rawSnapshotJson: string, index: number) => Promise<void>;
  },
): Promise<ParsedExcalidrawStream> => {
  const {
    includeHistory,
    maxBaseDrawingBytes,
    maxSnapshotBytes,
    onBaseFieldsReady,
    onSnapshot,
  } = options;

  const decoder = new StringDecoder("utf8");
  const captured: Record<string, string> = {};
  let baseBytes = 0;
  let totalBytes = 0;
  let snapshotCount = 0;
  let baseReadyCalled = false;

  let inString = false;
  let escape = false;
  let depth = 0;

  // Context flags for the two object levels we inspect.
  let inExcalidash = false;
  let inHistoryArray = false;
  let awaitingKey = false;
  let awaitingColon = false;
  let awaitingValue = false;
  let currentKey = "";

  // Active capture buffer (using slice-based flushing for high throughput).
  let target: CaptureTarget = "none";
  let bufParts: string[] = [];
  let bufLen = 0;
  let valueStartDepth = 0;
  let valueIsComposite = false;
  let valueIsString = false;

  const resetBuf = () => {
    bufParts = [];
    bufLen = 0;
  };

  const pushSlice = (str: string, start: number, end: number) => {
    if (end <= start) return;
    const slice =
      start === 0 && end === str.length ? str : str.slice(start, end);
    bufLen += slice.length;
    if (target === "topValue" && baseBytes + bufLen > maxBaseDrawingBytes) {
      throw new ImportValidationError(
        "Drawing exceeds maximum allowed scene size",
      );
    }
    if (target === "snapshot" && bufLen > maxSnapshotBytes) {
      throw new ImportValidationError(
        "History snapshot exceeds maximum allowed size",
      );
    }
    bufParts.push(slice);
  };

  const drainBuf = (): string => {
    const out = bufParts.length === 1 ? bufParts[0] : bufParts.join("");
    resetBuf();
    return out;
  };

  const finishTopValue = () => {
    const raw = drainBuf().trim();
    if (TOP_FIELDS.has(currentKey)) {
      baseBytes += raw.length;
      if (baseBytes > maxBaseDrawingBytes) {
        throw new ImportValidationError(
          "Drawing exceeds maximum allowed scene size",
        );
      }
      captured[currentKey] = raw;
    }
    target = "none";
    currentKey = "";
    awaitingKey = false;
    awaitingColon = false;
    awaitingValue = false;
  };

  const maybeNotifyBaseReady = async () => {
    if (baseReadyCalled || !onBaseFieldsReady) return;
    baseReadyCalled = true;
    await onBaseFieldsReady({
      elementsRaw: captured.elements,
      appStateRaw: captured.appState,
      filesRaw: captured.files,
    });
  };

  const processText = async (text: string) => {
    let sliceStart = target !== "none" ? 0 : -1;
    const len = text.length;

    const flushUpTo = (idx: number) => {
      if (target !== "none" && sliceStart >= 0 && idx > sliceStart) {
        pushSlice(text, sliceStart, idx);
        sliceStart = idx;
      }
    };

    const startCapture = (next: CaptureTarget, idx: number) => {
      resetBuf();
      target = next;
      sliceStart = idx;
    };

    for (let i = 0; i < len; i++) {
      const code = text.charCodeAt(i);

      if (inString) {
        if (escape) {
          escape = false;
          continue;
        }
        if (code === 92 /* \ */) {
          escape = true;
          continue;
        }
        if (code === 34 /* " */) {
          inString = false;
          if (target === "key") {
            flushUpTo(i + 1);
            const rawKey = drainBuf();
            try {
              currentKey = JSON.parse(rawKey) as string;
            } catch {
              throw new ImportValidationError(
                "Invalid JSON key in backup drawing",
              );
            }
            target = "none";
            sliceStart = -1;
            awaitingKey = false;
            awaitingColon = true;
          } else if (
            target === "topValue" &&
            valueIsString &&
            depth === valueStartDepth
          ) {
            flushUpTo(i + 1);
            finishTopValue();
            sliceStart = -1;
          }
        }
        continue;
      }

      // If we are inside a primitive topValue (number/true/false/null), it ends on , } or whitespace.
      if (
        target === "topValue" &&
        !valueIsComposite &&
        !valueIsString &&
        depth === valueStartDepth &&
        (code === 44 /* , */ || code === 125 /* } */ || isWs(code))
      ) {
        flushUpTo(i);
        finishTopValue();
        sliceStart = -1;
        // Fall through to process `,` or `}`!
      }

      if (isWs(code)) continue;

      // Inside history array (depth >= 3 when inside array, waiting for `{` or `]`).
      if (inHistoryArray) {
        if (code === 34 /* " */) {
          inString = true;
          continue;
        }
        if (code === 123 /* { */) {
          if (depth === 3) {
            if (includeHistory && onSnapshot) {
              startCapture("snapshot", i);
            }
          }
          depth += 1;
          continue;
        }
        if (code === 125 /* } */) {
          depth -= 1;
          if (depth === 3) {
            const idx = snapshotCount;
            snapshotCount += 1;
            if (target === "snapshot") {
              flushUpTo(i + 1);
              const rawSnap = drainBuf();
              target = "none";
              sliceStart = -1;
              if (onSnapshot) {
                await onSnapshot(rawSnap, idx);
              }
            }
          }
          continue;
        }
        if (code === 91 /* [ */) {
          depth += 1;
          continue;
        }
        if (code === 93 /* ] */) {
          depth -= 1;
          if (depth === 2) {
            inHistoryArray = false;
            currentKey = "";
          }
          continue;
        }
        continue;
      }

      if (code === 34 /* " */) {
        inString = true;
        if (awaitingKey && (depth === 1 || (depth === 2 && inExcalidash))) {
          startCapture("key", i);
        } else if (awaitingValue && depth === 1 && TOP_FIELDS.has(currentKey)) {
          awaitingValue = false;
          valueStartDepth = depth;
          valueIsComposite = false;
          valueIsString = true;
          startCapture("topValue", i);
        } else if (
          awaitingValue &&
          (depth === 1 || (depth === 2 && inExcalidash))
        ) {
          awaitingValue = false;
          currentKey = "";
        }
        continue;
      }

      if (code === 123 /* { */) {
        if (depth === 0) {
          depth = 1;
          awaitingKey = true;
          continue;
        }
        if (awaitingValue && depth === 1) {
          awaitingValue = false;
          if (currentKey === "excalidash") {
            inExcalidash = true;
            currentKey = "";
            depth = 2;
            awaitingKey = true;
            continue;
          }
          if (TOP_FIELDS.has(currentKey)) {
            valueStartDepth = depth;
            valueIsComposite = true;
            valueIsString = false;
            startCapture("topValue", i);
          } else {
            currentKey = "";
          }
        } else if (awaitingValue && depth === 2 && inExcalidash) {
          awaitingValue = false;
          currentKey = "";
        }
        depth += 1;
        continue;
      }

      if (code === 125 /* } */) {
        depth -= 1;
        if (
          target === "topValue" &&
          valueIsComposite &&
          depth === valueStartDepth
        ) {
          flushUpTo(i + 1);
          finishTopValue();
          sliceStart = -1;
          continue;
        }
        if (depth === 1 && inExcalidash) {
          inExcalidash = false;
          awaitingKey = false;
          currentKey = "";
        }
        continue;
      }

      if (code === 91 /* [ */) {
        if (
          awaitingValue &&
          depth === 2 &&
          inExcalidash &&
          currentKey === "history"
        ) {
          awaitingValue = false;
          await maybeNotifyBaseReady();
          inHistoryArray = true;
          depth = 3;
          continue;
        }
        if (awaitingValue && depth === 1) {
          awaitingValue = false;
          if (TOP_FIELDS.has(currentKey)) {
            valueStartDepth = depth;
            valueIsComposite = true;
            valueIsString = false;
            startCapture("topValue", i);
          } else {
            currentKey = "";
          }
        } else if (awaitingValue && depth === 2 && inExcalidash) {
          awaitingValue = false;
          currentKey = "";
        }
        depth += 1;
        continue;
      }

      if (code === 93 /* ] */) {
        depth -= 1;
        if (
          target === "topValue" &&
          valueIsComposite &&
          depth === valueStartDepth
        ) {
          flushUpTo(i + 1);
          finishTopValue();
          sliceStart = -1;
        }
        continue;
      }

      if (code === 58 /* : */ && awaitingColon) {
        awaitingColon = false;
        awaitingValue = true;
        continue;
      }

      if (code === 44 /* , */) {
        if (depth === 1 || (depth === 2 && inExcalidash)) {
          awaitingKey = true;
          awaitingColon = false;
          awaitingValue = false;
          currentKey = "";
        }
        continue;
      }

      // Primitive value start (number, true, false, null).
      if (awaitingValue && depth === 1 && TOP_FIELDS.has(currentKey)) {
        awaitingValue = false;
        valueStartDepth = depth;
        valueIsComposite = false;
        valueIsString = false;
        startCapture("topValue", i);
      } else if (
        awaitingValue &&
        (depth === 1 || (depth === 2 && inExcalidash))
      ) {
        awaitingValue = false;
        currentKey = "";
      }
    }

    if (target !== "none" && sliceStart >= 0 && sliceStart < len) {
      pushSlice(text, sliceStart, len);
    }
  };

  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      const text = decoder.write(buf);
      if (text) await processText(text);
    }
    const trailing = decoder.end();
    if (trailing) await processText(trailing);
  } catch (err) {
    if (!stream.destroyed) stream.destroy();
    throw err;
  }

  if (depth !== 0 || inString) {
    throw new ImportValidationError(
      "Truncated or malformed JSON in backup drawing",
    );
  }

  await maybeNotifyBaseReady();

  return {
    typeRaw: captured.type,
    versionRaw: captured.version,
    sourceRaw: captured.source,
    elementsRaw: captured.elements,
    appStateRaw: captured.appState,
    filesRaw: captured.files,
    snapshotCount,
    totalBytes,
  };
};
