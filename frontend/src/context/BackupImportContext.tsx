import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import * as api from "../api";
import { useAuth } from "./AuthContext";

export type BackupImportJob = {
  id: string;
  fileName: string;
  includeHistory: boolean;
  status: "downloading" | "running" | "completed" | "failed";
  startedAt: string;
  finishedAt: string | null;
  downloadBytes: number;
  downloadTotalBytes: number;
  drawingsDone: number;
  drawingsTotal: number;
  snapshotsImported: number;
  snapshotsSkipped: number;
  currentDrawing: string | null;
  collectionsCreated: number;
  collectionsUpdated: number;
  drawingsCreated: number;
  drawingsUpdated: number;
  error: string | null;
};

export type BackupUploadState = {
  fileName: string;
  loaded: number;
  total: number;
};

type BackupImportContextValue = {
  upload: BackupUploadState | null;
  uploadError: string | null;
  job: BackupImportJob | null;
  isBusy: boolean;
  startFileImport: (file: File, includeHistory: boolean) => Promise<boolean>;
  startDriveRestore: (
    fileId: string,
    fileName: string,
    includeHistory: boolean,
  ) => Promise<boolean>;
  dismiss: () => void;
};

const BackupImportContext = createContext<BackupImportContextValue | null>(null);

export const BackupImportProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { authEnabled, user } = useAuth();
  const [upload, setUpload] = useState<BackupUploadState | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [job, setJob] = useState<BackupImportJob | null>(null);
  const dismissedJobIdRef = useRef<string | null>(null);

  const pollLatestJob = useCallback(async () => {
    try {
      const res = await api.api.get<{ job: BackupImportJob | null }>(
        "/import/excalidash/jobs",
      );
      const next = res.data.job;
      if (!next) {
        setJob(null);
        return;
      }
      if (
        next.id === dismissedJobIdRef.current &&
        next.status !== "running" &&
        next.status !== "downloading"
      ) {
        return;
      }
      setJob(next);
    } catch {
      // Ignore transient poll errors.
    }
  }, []);

  useEffect(() => {
    if (authEnabled === null || (authEnabled && !user)) return;
    void pollLatestJob();
  }, [authEnabled, user, pollLatestJob]);

  useEffect(() => {
    if (!job || (job.status !== "running" && job.status !== "downloading")) {
      return;
    }
    const timer = window.setInterval(() => void pollLatestJob(), 1200);
    return () => window.clearInterval(timer);
  }, [job, pollLatestJob]);

  const startFileImport = useCallback(
    async (file: File, includeHistory: boolean): Promise<boolean> => {
      if (
        upload ||
        job?.status === "running" ||
        job?.status === "downloading"
      ) {
        return false;
      }
      setUploadError(null);
      setJob(null);
      dismissedJobIdRef.current = null;
      setUpload({ fileName: file.name, loaded: 0, total: file.size });

      try {
        const formData = new FormData();
        formData.append("archive", file);
        formData.append("includeHistory", includeHistory ? "true" : "false");
        const res = await api.api.post<{ jobId: string; job: BackupImportJob }>(
          "/import/excalidash/async",
          formData,
          {
            headers: { "Content-Type": "multipart/form-data" },
            onUploadProgress: (event) => {
              setUpload({
                fileName: file.name,
                loaded: event.loaded ?? 0,
                total: event.total && event.total > 0 ? event.total : file.size,
              });
            },
          },
        );
        setUpload(null);
        setJob(res.data.job);
        return true;
      } catch (err) {
        let message = "Failed to upload backup file.";
        if (api.isAxiosError(err)) {
          message =
            err.response?.data?.message ||
            err.response?.data?.error ||
            message;
        }
        setUpload(null);
        setUploadError(String(message));
        return false;
      }
    },
    [upload, job?.status],
  );

  const startDriveRestore = useCallback(
    async (
      fileId: string,
      fileName: string,
      includeHistory: boolean,
    ): Promise<boolean> => {
      if (
        upload ||
        job?.status === "running" ||
        job?.status === "downloading"
      ) {
        return false;
      }
      setUploadError(null);
      dismissedJobIdRef.current = null;
      try {
        const res = await api.api.post<{ jobId: string; job: BackupImportJob }>(
          "/export/google-drive/restore",
          { fileId, fileName, includeHistory },
        );
        setJob(res.data.job);
        return true;
      } catch (err) {
        let message = "Failed to start restore from Google Drive.";
        if (api.isAxiosError(err)) {
          message =
            err.response?.data?.message ||
            err.response?.data?.error ||
            message;
        }
        setUploadError(String(message));
        return false;
      }
    },
    [upload, job?.status],
  );

  const dismiss = useCallback(() => {
    setUploadError(null);
    if (job && job.status !== "running" && job.status !== "downloading") {
      dismissedJobIdRef.current = job.id;
      void api.api.delete(`/import/excalidash/jobs/${encodeURIComponent(job.id)}`).catch(() => {});
      setJob(null);
    }
  }, [job]);

  const isBusy = Boolean(
    upload || job?.status === "running" || job?.status === "downloading",
  );

  return (
    <BackupImportContext.Provider
      value={{
        upload,
        uploadError,
        job,
        isBusy,
        startFileImport,
        startDriveRestore,
        dismiss,
      }}
    >
      {children}
    </BackupImportContext.Provider>
  );
};

export const useBackupImport = (): BackupImportContextValue => {
  const ctx = useContext(BackupImportContext);
  if (!ctx) {
    throw new Error("useBackupImport must be used inside BackupImportProvider");
  }
  return ctx;
};
