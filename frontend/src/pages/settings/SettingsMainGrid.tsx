import {
  Archive,
  CopyPlus,
  Languages,
  Loader2,
  Monitor,
  Moon,
  PanelLeft,
  Sun,
  Zap,
  ZapOff,
} from "lucide-react";
import type * as api from "../../api";
import { PlayfulSelect } from "../../components/PlayfulSelect";
import { PlayfulSwitch } from "../../components/PlayfulSwitch";
import { UpdateSettingsCard } from "./UpdateSettingsCard";
import {
  SettingsCard,
  SettingsRow,
  settingsPrimaryButtonClass,
} from "./SettingsRow";
import { useLocale } from "../../context/useLocale";
import {
  MIN_IMAGE_COMPRESSION_THRESHOLD_MB,
  MAX_IMAGE_COMPRESSION_THRESHOLD_MB,
  normalizeImageCompressionThreshold,
} from "../../utils/imageCompressionSettings";

export type BackupExportProgress = {
  phase: "preparing" | "downloading";
  loaded: number;
  total?: number;
  isEstimate?: boolean;
};

export type BackupExportEstimate = {
  estimatedBytes: number;
  drawingCount: number;
  snapshotCount: number;
  includeHistory: boolean;
};

const formatExportBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
};

type SettingsMainGridProps = {
  exportBackup: () => void;
  exportProgress?: BackupExportProgress | null;
  exportEstimate?: BackupExportEstimate | null;
  exportIncludeHistory?: boolean;
  onExportIncludeHistoryChange?: (include: boolean) => void;
  theme: "light" | "dark";
  themePreference: api.ThemePreference;
  onThemePreferenceChange: (preference: api.ThemePreference) => void;
  imageCompression: boolean;
  toggleImageCompression: () => void;
  imageCompressionThresholdMb: number;
  onImageCompressionThresholdChange: (value: number) => void;
  compactSidebar: boolean;
  onCompactSidebarChange: (enabled: boolean) => void;
  appendDroppedDrawings: boolean;
  onAppendDroppedDrawingsChange: (enabled: boolean) => void;
  updateChannel: api.UpdateChannel;
  updateInfo: api.UpdateInfo | null;
  updateLoading: boolean;
  updateError: string | null;
  onUpdateChannelChange: (channel: api.UpdateChannel) => void;
  onCheckForUpdates: () => void;
};

export const SettingsMainGrid = ({
  exportBackup,
  exportProgress,
  exportEstimate,
  exportIncludeHistory = true,
  onExportIncludeHistoryChange,
  theme,
  themePreference,
  onThemePreferenceChange,
  imageCompression,
  toggleImageCompression,
  imageCompressionThresholdMb,
  onImageCompressionThresholdChange,
  compactSidebar,
  onCompactSidebarChange,
  appendDroppedDrawings,
  onAppendDroppedDrawingsChange,
  updateChannel,
  updateInfo,
  updateLoading,
  updateError,
  onUpdateChannelChange,
  onCheckForUpdates,
}: SettingsMainGridProps) => {
  const { language, setLanguage, t } = useLocale();

  return (
    <SettingsCard>
      <SettingsRow
        icon={<Languages size={20} />}
        tileClassName="border-black bg-emerald-400 text-black dark:border-neutral-700 dark:bg-emerald-400 dark:text-black"
        title={t("settings.language")}
      >
        <PlayfulSelect
          ariaLabel={t("settings.language")}
          value={language}
          onChange={setLanguage}
          align="right"
          portal
          options={[
            { value: "en", label: "English" },
            { value: "zh-CN", label: "简体中文" },
            ...(language !== "en" && language !== "zh-CN"
              ? [{ value: language, label: `${language} (editor language)` }]
              : []),
          ]}
          buttonClassName="h-10 min-w-[150px] px-3"
          menuClassName="min-w-[170px]"
        />
      </SettingsRow>

      <SettingsRow
        icon={theme === "light" ? <Sun size={20} /> : <Moon size={20} />}
        tileClassName="border-black bg-amber-400 text-black dark:border-neutral-700 dark:bg-amber-400 dark:text-black"
        title="Appearance"
        description={
          themePreference === "system"
            ? `Following your system (${theme})`
            : undefined
        }
      >
        <PlayfulSelect
          ariaLabel="Theme"
          value={themePreference}
          onChange={(value) =>
            onThemePreferenceChange(
              value === "light" || value === "dark" ? value : "system",
            )
          }
          options={[
            { value: "light", label: "Light", icon: <Sun size={14} /> },
            { value: "dark", label: "Dark", icon: <Moon size={14} /> },
            { value: "system", label: "System", icon: <Monitor size={14} /> },
          ]}
        />
      </SettingsRow>

      <SettingsRow
        icon={<PanelLeft size={20} />}
        tileClassName="border-black bg-violet-400 text-black dark:border-neutral-700 dark:bg-violet-400 dark:text-black"
        title="Compact sidebar"
        description="Keep account actions in the avatar menu"
      >
        <PlayfulSwitch
          checked={compactSidebar}
          onChange={onCompactSidebarChange}
          ariaLabel="Toggle compact sidebar"
        />
      </SettingsRow>

      <SettingsRow
        icon={<CopyPlus size={20} />}
        tileClassName="border-black bg-rose-400 text-black dark:border-neutral-700 dark:bg-rose-400 dark:text-black"
        title="Append dropped drawings"
        description="Add to the open drawing instead of replacing it."
      >
        <PlayfulSwitch
          checked={appendDroppedDrawings}
          onChange={onAppendDroppedDrawingsChange}
          ariaLabel="Toggle appending dropped drawings"
        />
      </SettingsRow>

      <SettingsRow
        icon={imageCompression ? <Zap size={20} /> : <ZapOff size={20} />}
        tileClassName="border-black bg-blue-400 text-black dark:border-neutral-700 dark:bg-blue-400 dark:text-black"
        title="Optimized images"
        description={
          imageCompression
            ? `Compress images over ${imageCompressionThresholdMb} MB`
            : "Original quality"
        }
      >
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-neutral-300">
            <input
              aria-label="Image compression threshold in MB"
              type="number"
              min={MIN_IMAGE_COMPRESSION_THRESHOLD_MB}
              max={MAX_IMAGE_COMPRESSION_THRESHOLD_MB}
              step="0.05"
              key={imageCompressionThresholdMb}
              defaultValue={imageCompressionThresholdMb}
              disabled={!imageCompression}
              onBlur={(event) => {
                const input = event.currentTarget;
                const value = Number.isFinite(input.valueAsNumber)
                  ? normalizeImageCompressionThreshold(input.valueAsNumber)
                  : imageCompressionThresholdMb;
                input.value = String(value);
                if (value !== imageCompressionThresholdMb) {
                  onImageCompressionThresholdChange(value);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              className="ui-input w-24 text-sm tabular-nums disabled:opacity-50"
            />
            <span>MB</span>
          </label>
          <PlayfulSwitch
            checked={imageCompression}
            onChange={() => toggleImageCompression()}
            ariaLabel="Toggle image optimization"
          />
        </div>
      </SettingsRow>

      <SettingsRow
        icon={<Archive size={20} />}
        tileClassName="border-black bg-indigo-400 text-black dark:border-neutral-700 dark:bg-indigo-400 dark:text-black"
        title="Export backup"
        description={
          exportProgress ? (
            <div className="mt-1.5 w-full max-w-xs">
              {(() => {
                const hasTotal =
                  typeof exportProgress.total === "number" &&
                  exportProgress.total > 0;
                const rawPct = hasTotal
                  ? Math.round(
                      (exportProgress.loaded / exportProgress.total!) * 100,
                    )
                  : 0;
                const pct = exportProgress.isEstimate
                  ? Math.min(99, rawPct)
                  : Math.min(100, rawPct);
                const prefix = exportProgress.isEstimate ? "~" : "";
                return (
                  <>
                    <div className="mb-1 flex items-center justify-between text-xs font-medium text-slate-600 dark:text-neutral-300 tabular-nums">
                      <span>
                        {exportProgress.phase === "preparing"
                          ? `Preparing backup…${hasTotal ? ` (${prefix}${formatExportBytes(exportProgress.total!)})` : ""}`
                          : `Downloading… ${formatExportBytes(exportProgress.loaded)}${hasTotal ? ` / ${prefix}${formatExportBytes(exportProgress.total!)}` : ""}`}
                      </span>
                      {hasTotal && exportProgress.phase === "downloading" ? (
                        <span>
                          {prefix}
                          {pct}%
                        </span>
                      ) : null}
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full border border-black/20 bg-slate-200 dark:border-neutral-700 dark:bg-neutral-800">
                      {hasTotal && exportProgress.phase === "downloading" ? (
                        <div
                          className="h-full rounded-full bg-indigo-500 transition-[width] duration-150 ease-out"
                          style={{ width: `${pct}%` }}
                        />
                      ) : (
                        <div className="h-full w-full animate-pulse rounded-full bg-indigo-500/80" />
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          ) : (
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-neutral-400">
              {onExportIncludeHistoryChange ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                  <input
                    type="checkbox"
                    checked={exportIncludeHistory}
                    onChange={(event) =>
                      onExportIncludeHistoryChange(event.target.checked)
                    }
                    className="h-3.5 w-3.5 accent-indigo-500"
                  />
                  <span>
                    Include history
                    {exportEstimate && exportEstimate.snapshotCount > 0
                      ? ` (${exportEstimate.snapshotCount})`
                      : ""}
                  </span>
                </label>
              ) : null}
              {exportEstimate ? (
                <span className="tabular-nums">
                  Est. ~{formatExportBytes(exportEstimate.estimatedBytes)}
                </span>
              ) : null}
            </div>
          )
        }
      >
        <button
          onClick={exportBackup}
          disabled={Boolean(exportProgress)}
          className={`${settingsPrimaryButtonClass} inline-flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-60`}
        >
          {exportProgress ? (
            <>
              <Loader2 size={16} className="animate-spin" />
              Exporting…
            </>
          ) : (
            "Export"
          )}
        </button>
      </SettingsRow>

      <UpdateSettingsCard
        updateChannel={updateChannel}
        updateInfo={updateInfo}
        updateLoading={updateLoading}
        updateError={updateError}
        onChannelChange={onUpdateChannelChange}
        onCheckForUpdates={onCheckForUpdates}
      />
    </SettingsCard>
  );
};
