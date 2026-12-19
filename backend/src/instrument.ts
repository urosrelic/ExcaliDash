import fs from "fs";
import path from "path";
import { config } from "./config";
import { initSentry } from "./sentry";

const readReleaseVersion = (): string | undefined => {
  const backendRoot = path.resolve(__dirname, "../");
  const versionPaths = [
    path.resolve(backendRoot, "VERSION"),
    path.resolve(backendRoot, "../VERSION"),
  ];
  for (const versionPath of versionPaths) {
    try {
      const version = fs.readFileSync(versionPath, "utf8").trim();
      if (version) {
        const label = config.buildLabel;
        return label &&
          (label === version ||
            (label.startsWith(`${version}-dev.`) &&
              /^\d+\.\d+\.\d+-dev\.[0-9a-f]{7,40}$/.test(label)))
          ? label
          : version;
      }
    } catch {
      // Try next path.
    }
  }
  return undefined;
};

initSentry(readReleaseVersion());
