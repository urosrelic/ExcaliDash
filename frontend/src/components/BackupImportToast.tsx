import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { useBackupImport } from "../context/BackupImportContext";

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
};

export const BackupImportToast: React.FC = () => {
  const { upload, uploadError, job, dismiss } = useBackupImport();

  if (!upload && !uploadError && !job) return null;

  const isActive = Boolean(
    upload || job?.status === "downloading" || job?.status === "running",
  );
  const isSuccess = job?.status === "completed";
  const isError = Boolean(uploadError || job?.status === "failed");

  let title = "Backup import";
  let subtitle = "";
  let pct: number | null = null;

  if (upload) {
    title = "Uploading backup…";
    pct =
      upload.total > 0
        ? Math.min(100, Math.round((upload.loaded / upload.total) * 100))
        : null;
    subtitle = `${formatBytes(upload.loaded)} / ${formatBytes(upload.total)}${pct !== null ? ` (${pct}%)` : ""}`;
  } else if (job?.status === "downloading") {
    title = "Downloading from Drive…";
    pct =
      job.downloadTotalBytes > 0
        ? Math.min(
            100,
            Math.round((job.downloadBytes / job.downloadTotalBytes) * 100),
          )
        : null;
    subtitle = `${formatBytes(job.downloadBytes)}${job.downloadTotalBytes > 0 ? ` / ${formatBytes(job.downloadTotalBytes)}` : ""}${pct !== null ? ` (${pct}%)` : ""}`;
  } else if (job?.status === "running") {
    title = "Importing backup…";
    pct =
      job.drawingsTotal > 0
        ? Math.min(99, Math.round((job.drawingsDone / job.drawingsTotal) * 100))
        : null;
    const parts: string[] = [];
    if (job.drawingsTotal > 0) {
      parts.push(
        `Drawing ${Math.min(job.drawingsDone + 1, job.drawingsTotal)}/${job.drawingsTotal}`,
      );
    }
    if (job.snapshotsImported > 0) {
      parts.push(`${job.snapshotsImported} snapshots`);
    }
    if (job.currentDrawing) {
      parts.push(job.currentDrawing);
    }
    subtitle = parts.join(" · ") || "Reading archive…";
  } else if (isSuccess && job) {
    title = "Import complete";
    const totalDrawings = job.drawingsCreated + job.drawingsUpdated;
    const parts = [`${totalDrawings} drawing${totalDrawings === 1 ? "" : "s"}`];
    if (job.snapshotsImported > 0) {
      parts.push(`${job.snapshotsImported} snapshots`);
    } else if (!job.includeHistory && job.snapshotsSkipped > 0) {
      parts.push(`${job.snapshotsSkipped} history snapshots skipped`);
    }
    subtitle = `${parts.join(", ")}. Reload to see changes.`;
    pct = 100;
  } else if (isError) {
    title = "Import failed";
    subtitle = uploadError || job?.error || "Unknown error.";
  }

  const fileName = upload?.fileName || job?.fileName;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border-2 border-black bg-white p-3.5 shadow-[4px_4px_0_0_rgba(0,0,0,1)] dark:border-neutral-700 dark:bg-neutral-900 dark:shadow-[4px_4px_0_0_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 shrink-0">
          {isActive ? (
            <Loader2 size={18} className="animate-spin text-indigo-500" />
          ) : isSuccess ? (
            <CheckCircle2 size={18} className="text-emerald-500" />
          ) : (
            <AlertTriangle size={18} className="text-red-500" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-bold text-slate-900 dark:text-white">
              {title}
            </p>
            {!isActive && (
              <button
                type="button"
                onClick={dismiss}
                aria-label="Dismiss"
                className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              >
                <X size={14} />
              </button>
            )}
          </div>
          {fileName && (
            <p className="truncate text-xs text-slate-500 dark:text-neutral-400">
              {fileName}
            </p>
          )}
          {subtitle && (
            <p className="mt-1 truncate text-xs font-medium text-slate-700 tabular-nums dark:text-neutral-200">
              {subtitle}
            </p>
          )}
          {isActive && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-neutral-800">
              {pct !== null ? (
                <div
                  className="h-full rounded-full bg-indigo-500 transition-[width] duration-150 ease-out"
                  style={{ width: `${pct}%` }}
                />
              ) : (
                <div className="h-full w-full animate-pulse rounded-full bg-indigo-500/80" />
              )}
            </div>
          )}
          {isSuccess && (
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="ui-button-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs"
              >
                <RefreshCw size={13} />
                Reload
              </button>
              <button
                type="button"
                onClick={dismiss}
                className="ui-button-secondary px-2.5 py-1 text-xs"
              >
                Later
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
