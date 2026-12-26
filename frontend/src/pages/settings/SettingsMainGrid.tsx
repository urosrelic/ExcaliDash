import {
  Archive,
  CopyPlus,
  PanelLeft,
  Languages,
  Loader2,
  Monitor,
  Moon,
  Sun,
  Zap,
  ZapOff,
} from "lucide-react";
import type * as api from "../../api";
import { PlayfulSelect } from "../../components/PlayfulSelect";
import { PlayfulSwitch } from "../../components/PlayfulSwitch";
import { UpdateSettingsCard } from "./UpdateSettingsCard";
import { DefaultElementStyleCard } from "./DefaultElementStyleCard";
import type { DefaultElementStyle } from "../../utils/defaultElementStyle";
import {
  SettingsCard,
  SettingsRow,
  settingsPrimaryButtonClass,
} from "./SettingsRow";
import { useLocale } from "../../context/useLocale";
import { localeForLanguageCode, LOCALES, SUPPORTED_LOCALES } from "../../i18n";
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
  defaultElementStyle: DefaultElementStyle | null;
  onDefaultElementStyleChange: (style: DefaultElementStyle | null) => void;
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
  defaultElementStyle,
  onDefaultElementStyleChange,
  updateChannel,
  updateInfo,
  updateLoading,
  updateError,
  onUpdateChannelChange,
  onCheckForUpdates,
}: SettingsMainGridProps) => {
  const { language, setLanguage, t } = useLocale();
  const selectedLocale = localeForLanguageCode(language);

  return (
    <SettingsCard>
      <SettingsRow
        icon={<Languages size={20} />}
        tileClassName="bg-emerald-400"
        title={t("settings.language")}
      >
        <PlayfulSelect
          ariaLabel={t("settings.language")}
          value={
            selectedLocale ? LOCALES[selectedLocale].languageCode : language
          }
          onChange={setLanguage}
          align="right"
          portal
          options={[
            ...SUPPORTED_LOCALES.map((locale) => ({
              value: LOCALES[locale].languageCode,
              label: LOCALES[locale].label,
            })),
            ...(!selectedLocale
              ? [
                  {
                    value: language,
                    label: t("settings.editorLanguage", { language }),
                  },
                ]
              : []),
          ]}
          buttonClassName="sm:min-w-[150px]"
        />
      </SettingsRow>

      <SettingsRow
        icon={theme === "light" ? <Sun size={20} /> : <Moon size={20} />}
        tileClassName="bg-amber-400"
        title={t("settings.appearance")}
      >
        <PlayfulSelect
          ariaLabel={t("settings.theme")}
          value={themePreference}
          onChange={(value) =>
            onThemePreferenceChange(
              value === "light" || value === "dark" ? value : "system",
            )
          }
          align="right"
          portal
          options={[
            {
              value: "light",
              label: t("settings.theme.light"),
              icon: <Sun size={14} />,
            },
            {
              value: "dark",
              label: t("settings.theme.dark"),
              icon: <Moon size={14} />,
            },
            {
              value: "system",
              label: t("settings.theme.system"),
              icon: <Monitor size={14} />,
            },
          ]}
        />
      </SettingsRow>

      <SettingsRow
        icon={<PanelLeft size={20} />}
        tileClassName="bg-violet-400"
        title={t("settings.compactSidebar")}
        description={t("settings.compactSidebarDescription")}
      >
        <PlayfulSwitch
          checked={compactSidebar}
          onChange={onCompactSidebarChange}
          ariaLabel={t("settings.toggleCompactSidebar")}
        />
      </SettingsRow>

      <SettingsRow
        icon={<CopyPlus size={20} />}
        tileClassName="bg-rose-400"
        title={t("settings.appendDropped")}
        description={t("settings.appendDroppedDescription")}
      >
        <PlayfulSwitch
          checked={appendDroppedDrawings}
          onChange={onAppendDroppedDrawingsChange}
          ariaLabel={t("settings.toggleAppendDropped")}
        />
      </SettingsRow>

      <DefaultElementStyleCard
        style={defaultElementStyle}
        onChange={onDefaultElementStyleChange}
      />

      <SettingsRow
        icon={imageCompression ? <Zap size={20} /> : <ZapOff size={20} />}
        tileClassName="bg-blue-400"
        title={t("settings.optimizedImages")}
        description={
          imageCompression
            ? t("settings.compressImagesOver", {
                size: imageCompressionThresholdMb,
              })
            : undefined
        }
      >
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-neutral-300">
            <input
              aria-label={t("settings.compressionThreshold")}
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
              className="ui-input w-24 tabular-nums"
            />
            <span>{t("settings.megabytes")}</span>
          </label>
          <PlayfulSwitch
            checked={imageCompression}
            onChange={() => toggleImageCompression()}
            ariaLabel={t("settings.toggleImageOptimization")}
          />
        </div>
      </SettingsRow>

      <SettingsRow
        icon={<Archive size={20} />}
        tileClassName="bg-indigo-400"
        title={t("settings.exportBackup")}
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
              {t("drawing.menu.exporting")}
            </>
          ) : (
            t("drawing.menu.export")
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
