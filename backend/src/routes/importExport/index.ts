import { registerExcalidashImportRoutes } from "./excalidashImportRoutes";
import { registerExcalidashExportRoute } from "./exportRoutes";
import { registerGoogleDriveBackupRoutes } from "./googleDriveRoutes";
import { registerLegacySqliteImportRoutes } from "./legacySqliteImportRoutes";
import { registerStreamingImportRoutes } from "./streamingImportRoutes";
import { RegisterImportExportDeps } from "./shared";

export const registerImportExportRoutes = (deps: RegisterImportExportDeps) => {
  registerExcalidashExportRoute(deps);
  const streamingImport = registerStreamingImportRoutes(deps);
  registerGoogleDriveBackupRoutes(deps, streamingImport.startFromDownloader);
  registerExcalidashImportRoutes(deps);
  registerLegacySqliteImportRoutes(deps);
};

export type { RegisterImportExportDeps } from "./shared";
