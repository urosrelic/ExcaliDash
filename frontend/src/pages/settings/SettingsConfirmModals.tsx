import { useState } from "react";
import type React from "react";
import { ConfirmModal } from "../../components/ConfirmModal";
import * as api from "../../api";

type LegacyDbImportConfirmation = {
  isOpen: boolean;
  file: File | null;
  info: null | {
    drawings: number;
    collections: number;
    legacyLatestMigration: string | null;
    currentLatestMigration: string | null;
  };
};

type BackupImportConfirmation = {
  isOpen: boolean;
  file: File | null;
  info: null | {
    formatVersion: number;
    exportedAt: string;
    excalidashBackendVersion: string | null;
    collections: number;
    drawings: number;
    missingImages: number;
  };
};

type DialogState = { isOpen: boolean; message: string };
type SuccessDialogState = { isOpen: boolean; message: React.ReactNode };
type AuthToggleConfirm = { isOpen: boolean; nextEnabled: boolean | null };

type SettingsConfirmModalsProps = {
  legacyDbImportConfirmation: LegacyDbImportConfirmation;
  setLegacyDbImportConfirmation: React.Dispatch<
    React.SetStateAction<LegacyDbImportConfirmation>
  >;
  importError: DialogState;
  setImportError: React.Dispatch<React.SetStateAction<DialogState>>;
  importSuccess: SuccessDialogState;
  setImportSuccess: React.Dispatch<React.SetStateAction<SuccessDialogState>>;
  authToggleConfirm: AuthToggleConfirm;
  setAuthToggleConfirm: React.Dispatch<React.SetStateAction<AuthToggleConfirm>>;
  authDisableFinalConfirmOpen: boolean;
  setAuthDisableFinalConfirmOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setAuthEnabled: (enabled: boolean) => Promise<void>;
  backupImportConfirmation: BackupImportConfirmation;
  setBackupImportConfirmation: React.Dispatch<
    React.SetStateAction<BackupImportConfirmation>
  >;
  backupImportSuccess: boolean;
  setBackupImportSuccess: React.Dispatch<React.SetStateAction<boolean>>;
  backupExportDialog: DialogState & { canRecover: boolean; recovered: boolean };
  closeBackupExportDialog: () => void;
  exportRecoveryCopy: () => void;
  backupImportError: DialogState;
  setBackupImportError: React.Dispatch<React.SetStateAction<DialogState>>;
  setBackupImportLoading: React.Dispatch<React.SetStateAction<boolean>>;
  onStartBackupImport?: (file: File, includeHistory: boolean) => void;
};

export const SettingsConfirmModals = ({
  legacyDbImportConfirmation,
  setLegacyDbImportConfirmation,
  importError,
  setImportError,
  importSuccess,
  setImportSuccess,
  authToggleConfirm,
  setAuthToggleConfirm,
  authDisableFinalConfirmOpen,
  setAuthDisableFinalConfirmOpen,
  setAuthEnabled,
  backupImportConfirmation,
  setBackupImportConfirmation,
  backupImportSuccess,
  setBackupImportSuccess,
  backupExportDialog,
  closeBackupExportDialog,
  exportRecoveryCopy,
  backupImportError,
  setBackupImportError,
  setBackupImportLoading: _setBackupImportLoading,
  onStartBackupImport,
}: SettingsConfirmModalsProps) => {
  const [importIncludeHistory, setImportIncludeHistory] = useState(true);
  const formatFileMb = (bytes: number) =>
    bytes >= 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return (
    <>
      <ConfirmModal
        isOpen={legacyDbImportConfirmation.isOpen}
        title="Merge legacy database?"
        message={
          <div className="space-y-2 text-left">
            <div>
              This merges legacy data into your account without replacing the
              server database.
            </div>
            {legacyDbImportConfirmation.info && (
              <div className="space-y-1 text-sm text-slate-700 dark:text-neutral-200">
                <div>Drawings: {legacyDbImportConfirmation.info.drawings}</div>
                <div>
                  Collections: {legacyDbImportConfirmation.info.collections}
                </div>
                <div>
                  Legacy migration:{" "}
                  {legacyDbImportConfirmation.info.legacyLatestMigration ||
                    "Unknown"}
                </div>
                <div>
                  Current migration:{" "}
                  {legacyDbImportConfirmation.info.currentLatestMigration ||
                    "Unknown"}
                </div>
              </div>
            )}
          </div>
        }
        confirmText="Merge import"
        cancelText="Cancel"
        onConfirm={async () => {
          const file = legacyDbImportConfirmation.file;
          if (!file) return;
          setLegacyDbImportConfirmation({
            isOpen: false,
            file: null,
            info: null,
          });
          const formData = new FormData();
          formData.append("db", file);
          try {
            const response = await api.api.post<{
              collections: { created: number; updated: number };
              drawings: { created: number; updated: number };
            }>("/import/sqlite/legacy", formData, {
              headers: { "Content-Type": "multipart/form-data" },
            });
            setImportSuccess({
              isOpen: true,
              message: `Legacy database imported. Collections: +${response.data.collections.created} / ~${response.data.collections.updated}. Drawings: +${response.data.drawings.created} / ~${response.data.drawings.updated}.`,
            });
          } catch (err: unknown) {
            let message = "Failed to import legacy database.";
            if (api.isAxiosError(err)) {
              message =
                err.response?.data?.message ||
                err.response?.data?.error ||
                message;
            }
            setImportError({ isOpen: true, message });
          }
        }}
        onCancel={() =>
          setLegacyDbImportConfirmation({
            isOpen: false,
            file: null,
            info: null,
          })
        }
      />
      <ConfirmModal
        isOpen={importError.isOpen}
        title="Import failed"
        message={importError.message}
        confirmText="OK"
        showCancel={false}
        isDangerous={false}
        onConfirm={() => setImportError({ isOpen: false, message: "" })}
        onCancel={() => setImportError({ isOpen: false, message: "" })}
      />
      <ConfirmModal
        isOpen={importSuccess.isOpen}
        title="Import successful"
        message={importSuccess.message}
        confirmText="OK"
        showCancel={false}
        isDangerous={false}
        variant="success"
        onConfirm={() => setImportSuccess({ isOpen: false, message: "" })}
        onCancel={() => setImportSuccess({ isOpen: false, message: "" })}
      />
      <ConfirmModal
        isOpen={authToggleConfirm.isOpen}
        title={
          authToggleConfirm.nextEnabled
            ? "Enable authentication?"
            : "Disable authentication?"
        }
        message={
          authToggleConfirm.nextEnabled ? (
            "This will require users to sign in. You will be prompted to set up an admin account immediately."
          ) : (
            <div className="space-y-2 text-left">
              <div>
                This will turn off authentication for the entire instance.
              </div>
              <div className="font-semibold text-rose-700 dark:text-rose-300">
                Recommendation: keep authentication enabled unless this instance
                is fully private.
              </div>
            </div>
          )
        }
        confirmText={authToggleConfirm.nextEnabled ? "Enable" : "Continue"}
        cancelText="Cancel"
        isDangerous={!authToggleConfirm.nextEnabled}
        onConfirm={async () => {
          const nextEnabled = authToggleConfirm.nextEnabled;
          setAuthToggleConfirm({ isOpen: false, nextEnabled: null });
          if (typeof nextEnabled !== "boolean") return;
          if (!nextEnabled) {
            setAuthDisableFinalConfirmOpen(true);
            return;
          }
          await setAuthEnabled(nextEnabled);
        }}
        onCancel={() =>
          setAuthToggleConfirm({ isOpen: false, nextEnabled: null })
        }
      />
      <ConfirmModal
        isOpen={authDisableFinalConfirmOpen}
        title="Final warning: disable authentication?"
        message={
          <div className="space-y-2 text-left">
            <div>
              With authentication off, any user who can access this URL can view
              and modify all drawings and settings. They can also turn
              authentication back on and lock you out.
            </div>
            <div className="font-semibold text-rose-700 dark:text-rose-300">
              This is only safe on a trusted private network.
            </div>
          </div>
        }
        confirmText="Disable Authentication"
        cancelText="Keep Enabled (Recommended)"
        isDangerous
        onConfirm={async () => {
          setAuthDisableFinalConfirmOpen(false);
          await setAuthEnabled(false);
        }}
        onCancel={() => setAuthDisableFinalConfirmOpen(false)}
      />
      <ConfirmModal
        isOpen={backupImportConfirmation.isOpen}
        title="Import backup?"
        message={
          <div className="space-y-3 text-left">
            <p>
              This will merge drawings and collections from{" "}
              <strong className="break-all">
                {backupImportConfirmation.file?.name || "backup"}
              </strong>
              {backupImportConfirmation.file
                ? ` (${formatFileMb(backupImportConfirmation.file.size)})`
                : ""}{" "}
              into your account.
            </p>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 p-2.5 text-xs select-none dark:border-neutral-700">
              <input
                type="checkbox"
                checked={importIncludeHistory}
                onChange={(e) => setImportIncludeHistory(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 accent-indigo-500"
              />
              <span>
                <strong className="block text-slate-900 dark:text-white">
                  Include version history
                </strong>
                <span className="text-slate-500 dark:text-neutral-400">
                  Uncheck to automatically skip history snapshots during import
                  for a faster restore.
                </span>
              </span>
            </label>
            <p className="text-xs text-slate-500 dark:text-neutral-400">
              Upload and import will run in the background — you can keep using
              ExcaliDash while it finishes.
            </p>
          </div>
        }
        confirmText="Start Import"
        cancelText="Cancel"
        isDangerous={false}
        onConfirm={() => {
          const file = backupImportConfirmation.file;
          setBackupImportConfirmation({
            isOpen: false,
            file: null,
            info: null,
          });
          if (!file) return;
          if (onStartBackupImport) {
            onStartBackupImport(file, importIncludeHistory);
          }
        }}
        onCancel={() =>
          setBackupImportConfirmation({ isOpen: false, file: null, info: null })
        }
      />
      <ConfirmModal
        isOpen={backupImportSuccess}
        title="Backup Imported"
        message="Backup imported successfully."
        confirmText="OK"
        showCancel={false}
        isDangerous={false}
        variant="success"
        onConfirm={() => setBackupImportSuccess(false)}
        onCancel={() => setBackupImportSuccess(false)}
      />
      <ConfirmModal
        isOpen={backupExportDialog.isOpen}
        title={
          backupExportDialog.recovered
            ? "Recovery Copy Exported"
            : "Backup Export Failed"
        }
        message={backupExportDialog.message}
        confirmText={
          backupExportDialog.canRecover ? "Export Recovery Copy" : "OK"
        }
        cancelText="Cancel"
        showCancel={backupExportDialog.canRecover}
        isDangerous={false}
        onConfirm={
          backupExportDialog.canRecover
            ? exportRecoveryCopy
            : closeBackupExportDialog
        }
        onCancel={closeBackupExportDialog}
      />
      <ConfirmModal
        isOpen={backupImportError.isOpen}
        title="Backup Import Failed"
        message={backupImportError.message}
        confirmText="OK"
        cancelText=""
        showCancel={false}
        isDangerous={false}
        onConfirm={() => setBackupImportError({ isOpen: false, message: "" })}
        onCancel={() => setBackupImportError({ isOpen: false, message: "" })}
      />
    </>
  );
};
