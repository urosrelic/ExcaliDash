import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudUpload,
  Download,
  ExternalLink,
  Loader2,
  Unlink,
} from "lucide-react";
import { toast } from "sonner";
import * as api from "../../api";
import { useBackupImport } from "../../context/BackupImportContext";
import {
  SettingsCard,
  SettingsRow,
  settingsButtonClass,
  settingsPrimaryButtonClass,
  settingsSelectClass,
} from "./SettingsRow";

type DriveSchedule = "off" | "daily" | "weekly";

type DriveBackupJob = {
  phase: "archiving" | "uploading" | "pruning";
  startedAt: string;
  drawingsDone: number;
  drawingsTotal: number;
  bytesUploaded: number;
  totalBytes: number;
};

type GoogleDriveStatus = {
  configured: boolean;
  connected: boolean;
  accountEmail: string | null;
  schedule: DriveSchedule;
  includeHistory: boolean;
  retentionCount: number;
  lastBackupAt: string | null;
  lastBackupFileName: string | null;
  lastBackupSizeBytes: number | null;
  lastBackupStatus: "success" | "error" | null;
  lastBackupError: string | null;
  needsReconnect: boolean;
  activeJob: DriveBackupJob | null;
};

type DriveFile = {
  id: string;
  name: string;
  sizeBytes: number;
  createdTime: string | null;
  webViewLink: string | null;
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
};

const formatDate = (iso: string): string => {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
};

type GoogleDriveBackupCardProps = {
  enabled: boolean;
};

export const GoogleDriveBackupCard: React.FC<GoogleDriveBackupCardProps> = ({
  enabled,
}) => {
  const backupImport = useBackupImport();
  const [status, setStatus] = useState<GoogleDriveStatus | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<
    null | "connect" | "backup" | "disconnect" | "save"
  >(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const [files, setFiles] = useState<DriveFile[]>([]);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await api.api.get<GoogleDriveStatus>(
        "/export/google-drive/status",
      );
      setStatus(res.data);
      return res.data;
    } catch {
      return null;
    }
  }, []);

  const fetchFiles = useCallback(async () => {
    setFilesLoading(true);
    try {
      const res = await api.api.get<{ files: DriveFile[] }>(
        "/export/google-drive/files",
      );
      setFiles(res.data.files || []);
    } catch {
      setFiles([]);
    } finally {
      setFilesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void fetchStatus();
  }, [enabled, fetchStatus]);

  useEffect(() => {
    if (!enabled) return;
    const params = new URLSearchParams(window.location.search);
    const gdrive = params.get("gdrive");
    if (!gdrive) return;
    if (gdrive === "connected") {
      toast.success("Google Drive connected.");
    } else if (gdrive === "error") {
      const reason = params.get("reason") || "unknown";
      toast.error(`Google Drive connection failed (${reason}).`);
    }
    params.delete("gdrive");
    params.delete("reason");
    const next = params.toString();
    window.history.replaceState(
      {},
      "",
      `${window.location.pathname}${next ? `?${next}` : ""}`,
    );
    void fetchStatus();
  }, [enabled, fetchStatus]);

  useEffect(() => {
    if (!status?.activeJob) return;
    const timer = window.setInterval(async () => {
      const next = await fetchStatus();
      if (next && !next.activeJob) {
        if (next.lastBackupStatus === "success") {
          toast.success("Google Drive backup completed.");
          if (filesOpen) void fetchFiles();
        } else if (next.lastBackupStatus === "error") {
          toast.error(next.lastBackupError || "Google Drive backup failed.");
        }
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [status?.activeJob, fetchStatus, filesOpen, fetchFiles]);

  if (!enabled || !status || !status.configured) return null;

  const handleConnect = async () => {
    setBusyAction("connect");
    try {
      const res = await api.api.post<{ url: string }>(
        "/export/google-drive/connect",
      );
      window.location.href = res.data.url;
    } catch {
      toast.error("Failed to start Google Drive sign-in.");
      setBusyAction(null);
    }
  };

  const handleBackupNow = async () => {
    setBusyAction("backup");
    try {
      await api.api.post("/export/google-drive/backup");
      await fetchStatus();
    } catch (err) {
      let msg = "Failed to start Google Drive backup.";
      if (api.isAxiosError(err) && err.response?.data?.error) {
        msg = String(err.response.data.error);
      }
      toast.error(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    setBusyAction("disconnect");
    try {
      await api.api.delete("/export/google-drive/disconnect");
      setFiles([]);
      setFilesOpen(false);
      await fetchStatus();
      toast.success("Google Drive disconnected.");
    } catch {
      toast.error("Failed to disconnect Google Drive.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateSettings = async (patch: {
    schedule?: DriveSchedule;
    includeHistory?: boolean;
    retentionCount?: number;
  }) => {
    setBusyAction("save");
    try {
      await api.api.put("/export/google-drive/settings", patch);
      setStatus((prev) => (prev ? { ...prev, ...patch } : prev));
    } catch {
      toast.error("Failed to save Google Drive backup settings.");
    } finally {
      setBusyAction(null);
    }
  };

  const toggleFiles = () => {
    const next = !filesOpen;
    setFilesOpen(next);
    if (next && !filesLoading) void fetchFiles();
  };

  const job = status.activeJob;
  const uploadPct =
    job && job.phase === "uploading" && job.totalBytes > 0
      ? Math.min(100, Math.round((job.bytesUploaded / job.totalBytes) * 100))
      : null;

  return (
    <div className="mt-6">
      <SettingsCard>
        <SettingsRow
          icon={<Cloud size={20} />}
          tileClassName="border-black bg-emerald-400 text-black dark:border-neutral-700 dark:bg-emerald-400 dark:text-black"
          title="Google Drive backup"
          description={
            !status.connected ? (
              <span>
                Save manual or scheduled backups to your own Google Drive
                (ExcaliDash Backups folder only).
              </span>
            ) : job ? (
              <div className="mt-1.5 w-full max-w-xs">
                <div className="mb-1 flex items-center justify-between text-xs font-medium text-slate-600 dark:text-neutral-300 tabular-nums">
                  <span>
                    {job.phase === "archiving"
                      ? `Creating archive…${job.drawingsTotal > 0 ? ` (${job.drawingsDone}/${job.drawingsTotal})` : ""}`
                      : job.phase === "uploading"
                        ? `Uploading… ${formatBytes(job.bytesUploaded)} / ${formatBytes(job.totalBytes)}`
                        : "Cleaning up old backups…"}
                  </span>
                  {uploadPct !== null ? <span>{uploadPct}%</span> : null}
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full border border-black/20 bg-slate-200 dark:border-neutral-700 dark:bg-neutral-800">
                  {uploadPct !== null ? (
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-[width] duration-150 ease-out"
                      style={{ width: `${uploadPct}%` }}
                    />
                  ) : (
                    <div className="h-full w-full animate-pulse rounded-full bg-emerald-500/80" />
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-0.5 text-xs">
                <div className="text-slate-600 dark:text-neutral-300">
                  Connected
                  {status.accountEmail ? ` as ${status.accountEmail}` : ""}
                </div>
                {status.needsReconnect ? (
                  <div className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                    <AlertTriangle size={13} />
                    Authorization expired — reconnect required.
                  </div>
                ) : status.lastBackupStatus === "error" &&
                  status.lastBackupError ? (
                  <div className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                    <AlertTriangle size={13} />
                    Last backup failed: {status.lastBackupError}
                  </div>
                ) : status.lastBackupAt ? (
                  <div className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 size={13} />
                    Last backup: {formatDate(status.lastBackupAt)}
                    {status.lastBackupSizeBytes
                      ? ` (${formatBytes(status.lastBackupSizeBytes)})`
                      : ""}
                  </div>
                ) : (
                  <div className="text-slate-500 dark:text-neutral-400">
                    No backups uploaded yet.
                  </div>
                )}
              </div>
            )
          }
        >
          {!status.connected ? (
            <button
              onClick={() => void handleConnect()}
              disabled={busyAction !== null}
              className={`${settingsPrimaryButtonClass} inline-flex items-center gap-2 disabled:opacity-60`}
            >
              {busyAction === "connect" ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Cloud size={16} />
              )}
              Connect Google Drive
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {status.needsReconnect ? (
                <button
                  onClick={() => void handleConnect()}
                  disabled={busyAction !== null}
                  className={`${settingsPrimaryButtonClass} inline-flex items-center gap-2 disabled:opacity-60`}
                >
                  Reconnect
                </button>
              ) : (
                <button
                  onClick={() => void handleBackupNow()}
                  disabled={Boolean(job) || busyAction !== null}
                  className={`${settingsPrimaryButtonClass} inline-flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  {job || busyAction === "backup" ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Backing up…
                    </>
                  ) : (
                    <>
                      <CloudUpload size={16} />
                      Back up now
                    </>
                  )}
                </button>
              )}
              <button
                onClick={() => void handleDisconnect()}
                disabled={Boolean(job) || busyAction !== null}
                className={`${settingsButtonClass} inline-flex items-center gap-1.5 disabled:opacity-60`}
                title="Disconnect Google Drive"
              >
                <Unlink size={15} />
                Disconnect
              </button>
            </div>
          )}
        </SettingsRow>

        {status.connected && (
          <>
            <SettingsRow
              title="Automatic backup"
              description="Runs in the background and keeps only the newest backups in ExcaliDash Backups."
            >
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <select
                  aria-label="Backup schedule"
                  value={status.schedule}
                  disabled={busyAction === "save"}
                  onChange={(e) =>
                    void handleUpdateSettings({
                      schedule: e.target.value as DriveSchedule,
                    })
                  }
                  className={settingsSelectClass}
                >
                  <option value="off">Off</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                </select>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-neutral-300">
                  <span>Keep</span>
                  <select
                    aria-label="Backups to keep"
                    value={status.retentionCount}
                    disabled={busyAction === "save"}
                    onChange={(e) =>
                      void handleUpdateSettings({
                        retentionCount: Number(e.target.value),
                      })
                    }
                    className={`${settingsSelectClass} py-1.5 text-xs`}
                  >
                    {[3, 5, 10, 20].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-neutral-300 select-none">
                  <input
                    type="checkbox"
                    checked={status.includeHistory}
                    disabled={busyAction === "save"}
                    onChange={(e) =>
                      void handleUpdateSettings({
                        includeHistory: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  <span>Include history</span>
                </label>
              </div>
            </SettingsRow>

            <div className="px-4 py-2.5 sm:px-5">
              <button
                type="button"
                onClick={toggleFiles}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-neutral-400 dark:hover:text-white"
              >
                {filesOpen ? (
                  <ChevronDown size={14} />
                ) : (
                  <ChevronRight size={14} />
                )}
                Recent backups on Drive
              </button>
              {filesOpen && (
                <div className="mt-2 space-y-1.5 text-xs">
                  {filesLoading ? (
                    <div className="inline-flex items-center gap-1.5 text-slate-500 dark:text-neutral-400">
                      <Loader2 size={13} className="animate-spin" />
                      Loading…
                    </div>
                  ) : files.length === 0 ? (
                    <div className="text-slate-500 dark:text-neutral-400">
                      No backup files found in ExcaliDash Backups.
                    </div>
                  ) : (
                    files.map((file) => (
                      <div
                        key={file.id}
                        className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-1.5 dark:border-neutral-800"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-medium text-slate-800 dark:text-neutral-200">
                            {file.name}
                          </span>
                          {file.createdTime ? (
                            <span className="ml-2 text-slate-500 dark:text-neutral-400">
                              {formatDate(file.createdTime)}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-2.5 tabular-nums text-slate-500 dark:text-neutral-400">
                          <span>{formatBytes(file.sizeBytes)}</span>
                          {confirmRestoreId === file.id ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={backupImport.isBusy}
                                onClick={() => {
                                  setConfirmRestoreId(null);
                                  void backupImport.startDriveRestore(
                                    file.id,
                                    file.name,
                                    true,
                                  );
                                }}
                                className="rounded bg-emerald-600 px-2 py-0.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                With history
                              </button>
                              <button
                                type="button"
                                disabled={backupImport.isBusy}
                                onClick={() => {
                                  setConfirmRestoreId(null);
                                  void backupImport.startDriveRestore(
                                    file.id,
                                    file.name,
                                    false,
                                  );
                                }}
                                className="rounded bg-slate-600 px-2 py-0.5 font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                              >
                                No history
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRestoreId(null)}
                                className="px-1 text-slate-500 hover:text-slate-800 dark:hover:text-neutral-200"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={backupImport.isBusy}
                              onClick={() => setConfirmRestoreId(file.id)}
                              className="inline-flex items-center gap-1 font-medium text-emerald-600 hover:underline disabled:opacity-50 dark:text-emerald-400"
                            >
                              <Download size={12} />
                              Restore
                            </button>
                          )}
                          {file.webViewLink ? (
                            <a
                              href={file.webViewLink}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400"
                            >
                              Open
                              <ExternalLink size={12} />
                            </a>
                          ) : null}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </SettingsCard>
    </div>
  );
};
