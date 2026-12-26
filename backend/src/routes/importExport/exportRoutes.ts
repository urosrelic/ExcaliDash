import { Readable, type Writable } from "node:stream";
import { ZipArchive } from "archiver";
import {
  RegisterImportExportDeps,
  assertSafeArchivePath,
  getUserTrashCollectionId,
  isTrashCollectionId,
  makeUniqueName,
  sanitizePathSegment,
  toPublicTrashCollectionId,
} from "./shared";
import {
  embedDrawingFilesForExport,
  MissingBackupImagesError,
} from "./exportFiles";
import { decodeSnapshotField } from "../../snapshots/snapshotCodec";

const safeRawJson = (
  raw: string | null | undefined,
  fallback: "[]" | "{}",
): string => {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  return trimmed[0] === fallback[0] ? trimmed : fallback;
};

const SNAPSHOT_VALIDATE_BATCH_SIZE = 25;

// Empirical deflate-level-6 multipliers relative to stored DB length:
// - raw JSON shrinks to ~35%
// - base64 brotli (`br1:`) inflates 4/3 vs raw brotli, deflate is ~1.2x raw brotli -> ~0.95x
// - already-compressed image bytes base64-encoded then deflated -> ~1.05x
const RAW_JSON_ZIP_RATIO = 0.35;
const BROTLI_B64_ZIP_RATIO = 0.95;
const IMAGE_ZIP_RATIO = 1.05;

const parseIncludeHistory = (raw: unknown): boolean => {
  if (typeof raw !== "string") return true;
  const lower = raw.toLowerCase();
  return lower !== "0" && lower !== "false";
};

export type ExcalidashArchiveDeps = Pick<
  RegisterImportExportDeps,
  "prisma" | "getBackendVersion" | "parseJsonField"
>;

export const estimateExcalidashExportSize = async (
  prisma: RegisterImportExportDeps["prisma"],
  userId: string,
  includeHistory: boolean,
) => {
  const [drawingRow] = await prisma.$queryRaw<
    Array<{ cnt: bigint | number; raw_bytes: bigint | number }>
  >`
    SELECT
      COUNT(*) AS cnt,
      COALESCE(SUM(LENGTH("elements") + LENGTH("appState") + LENGTH("files")), 0) AS raw_bytes
    FROM "Drawing"
    WHERE "userId" = ${userId}
  `;
  const [fileRow] = await prisma.$queryRaw<
    Array<{ size_bytes: bigint | number }>
  >`
    SELECT COALESCE(SUM("sizeBytes"), 0) AS size_bytes
    FROM "DrawingFile"
    WHERE "drawingId" IN (SELECT "id" FROM "Drawing" WHERE "userId" = ${userId})
  `;
  const [snapRow] = await prisma.$queryRaw<
    Array<{
      cnt: bigint | number;
      br_bytes: bigint | number;
      raw_bytes: bigint | number;
      meta_bytes: bigint | number;
    }>
  >`
    SELECT
      COUNT(*) AS cnt,
      COALESCE(SUM(CASE WHEN "elements" LIKE 'br1:%' THEN LENGTH("elements") ELSE 0 END), 0) AS br_bytes,
      COALESCE(SUM(CASE WHEN "elements" LIKE 'br1:%' THEN 0 ELSE LENGTH("elements") END), 0) AS raw_bytes,
      COALESCE(SUM(LENGTH("appState") + LENGTH("files")), 0) AS meta_bytes
    FROM "DrawingSnapshot"
    WHERE "drawingId" IN (SELECT "id" FROM "Drawing" WHERE "userId" = ${userId})
  `;

  const drawingBytes = Number(drawingRow?.raw_bytes ?? 0) * RAW_JSON_ZIP_RATIO;
  const imageBytes = Number(fileRow?.size_bytes ?? 0) * IMAGE_ZIP_RATIO;
  const snapshotBytes = includeHistory
    ? Number(snapRow?.br_bytes ?? 0) * BROTLI_B64_ZIP_RATIO +
      (Number(snapRow?.raw_bytes ?? 0) + Number(snapRow?.meta_bytes ?? 0)) *
        RAW_JSON_ZIP_RATIO
    : 0;
  const zipOverhead = 4096 + Number(drawingRow?.cnt ?? 0) * 512;

  return {
    estimatedBytes: Math.max(
      1024,
      Math.round(drawingBytes + imageBytes + snapshotBytes + zipOverhead),
    ),
    drawingCount: Number(drawingRow?.cnt ?? 0),
    snapshotCount: Number(snapRow?.cnt ?? 0),
    includeHistory,
  };
};

export const writeExcalidashBackupToWritable = async (
  deps: ExcalidashArchiveDeps,
  options: {
    userId: string;
    exportSource: string;
    includeHistory: boolean;
    recovery: boolean;
    output: Writable;
    onBeforeStream?: (info: {
      missingImagesCount: number;
      estimatedBytes: number;
    }) => void;
    onDrawingProgress?: (completed: number, total: number) => void;
    waitForOutputFinish?: boolean;
  },
): Promise<{
  missingImagesCount: number;
  drawingCount: number;
  snapshotCount: number;
}> => {
  const { prisma, getBackendVersion, parseJsonField } = deps;
  const {
    userId,
    exportSource,
    includeHistory,
    recovery,
    output,
    onBeforeStream,
    onDrawingProgress,
    waitForOutputFinish = false,
  } = options;
  const trashCollectionId = getUserTrashCollectionId(userId);
  const exportedAt = new Date().toISOString();
  const drawings = await prisma.drawing.findMany({
    where: { userId },
    select: {
      id: true,
      name: true,
      collectionId: true,
      version: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { snapshots: true } },
    },
  });
  const userCollections = await prisma.collection.findMany({
    where: { userId },
  });

  const hasInternalTrashCollection = userCollections.some(
    (collection) => collection.id === trashCollectionId,
  );
  const normalizedUserCollections = userCollections.filter(
    (collection) => !(hasInternalTrashCollection && collection.id === "trash"),
  );
  const hasTrashDrawings = drawings.some((drawing) =>
    isTrashCollectionId(drawing.collectionId, userId),
  );
  const collectionsToExport = [...normalizedUserCollections];
  if (
    hasTrashDrawings &&
    !collectionsToExport.some((collection) =>
      isTrashCollectionId(collection.id, userId),
    )
  ) {
    const trash = await prisma.collection.findFirst({
      where: {
        userId,
        id: { in: [trashCollectionId, "trash"] },
      },
    });
    if (trash) collectionsToExport.push(trash);
  }

  const usedFolderNames = new Set<string>();
  const unorganizedFolder = makeUniqueName("Unorganized", usedFolderNames);
  const folderByCollectionId = new Map<string, string>();
  for (const collection of collectionsToExport) {
    const base = sanitizePathSegment(collection.name, "Collection");
    const folder = makeUniqueName(base, usedFolderNames);
    folderByCollectionId.set(collection.id, folder);
  }

  type DrawingManifestSource = (typeof drawings)[number];
  const drawingsManifest = drawings.map((drawing: DrawingManifestSource) => {
    const folder = drawing.collectionId
      ? folderByCollectionId.get(drawing.collectionId) || unorganizedFolder
      : unorganizedFolder;
    const fileNameBase = sanitizePathSegment(drawing.name, "Untitled");
    const fileName = `${fileNameBase}__${drawing.id.slice(0, 8)}.excalidraw`;
    return {
      id: drawing.id,
      name: drawing.name,
      filePath: `${folder}/${fileName}`,
      collectionId: toPublicTrashCollectionId(drawing.collectionId, userId),
      version: drawing.version,
      createdAt: drawing.createdAt.toISOString(),
      updatedAt: drawing.updatedAt.toISOString(),
    };
  });

  const manifestCollections = collectionsToExport
    .map((collection) => ({
      id: toPublicTrashCollectionId(collection.id, userId) || collection.id,
      name: isTrashCollectionId(collection.id, userId)
        ? "Trash"
        : collection.name,
      folder:
        folderByCollectionId.get(collection.id) ||
        sanitizePathSegment(collection.name, "Collection"),
      createdAt: collection.createdAt.toISOString(),
      updatedAt: collection.updatedAt.toISOString(),
    }))
    .filter(
      (collection, index, all) =>
        all.findIndex((c) => c.id === collection.id) === index,
    );

  const missingImages = new Map<
    string,
    { drawingId: string; fileId: string }
  >();
  const manifest = {
    format: "excalidash" as const,
    formatVersion: 1 as const,
    exportedAt,
    excalidashBackendVersion: getBackendVersion(),
    userId,
    unorganizedFolder,
    collections: manifestCollections,
    drawings: drawingsManifest,
    missingImages: [] as { drawingId: string; fileId: string }[],
  };

  const makeMissingReporter = (drawingId: string) => (fileId: string) =>
    missingImages.set(JSON.stringify([drawingId, fileId]), {
      drawingId,
      fileId,
    });

  const loadStoredFiles = (drawingId: string) =>
    prisma.drawingFile.findMany({
      where: { drawingId },
      select: {
        fileId: true,
        mimeType: true,
        storage: true,
        s3Key: true,
        data: true,
      },
    });

  const snapshotIdsByDrawingId = new Map<string, string[]>();

  // Pass 1: validate managed images before writing any bytes.
  for (const drawing of drawings) {
    const reportMissing = recovery
      ? makeMissingReporter(drawing.id)
      : undefined;
    const [scene, storedFiles] = await Promise.all([
      prisma.drawing.findUnique({
        where: { id: drawing.id },
        select: { files: true },
      }),
      loadStoredFiles(drawing.id),
    ]);
    const managedDataUrls = new Map<string, string>();
    await embedDrawingFilesForExport(
      parseJsonField(scene?.files, {} as Record<string, unknown>),
      storedFiles,
      reportMissing,
      managedDataUrls,
    );

    if (!includeHistory || drawing._count.snapshots === 0) {
      snapshotIdsByDrawingId.set(drawing.id, []);
      continue;
    }
    const orderedIds = (
      await prisma.drawingSnapshot.findMany({
        where: { drawingId: drawing.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      })
    ).map((row) => row.id);
    snapshotIdsByDrawingId.set(drawing.id, orderedIds);

    for (let i = 0; i < orderedIds.length; i += SNAPSHOT_VALIDATE_BATCH_SIZE) {
      const batchIds = orderedIds.slice(i, i + SNAPSHOT_VALIDATE_BATCH_SIZE);
      const batch = await prisma.drawingSnapshot.findMany({
        where: { id: { in: batchIds } },
        select: { id: true, files: true },
      });
      for (const raw of batch) {
        const decodedFiles = decodeSnapshotField(raw.files);
        await embedDrawingFilesForExport(
          parseJsonField(decodedFiles, {} as Record<string, unknown>),
          storedFiles,
          reportMissing,
          managedDataUrls,
        );
      }
    }
  }

  manifest.missingImages = [...missingImages.values()];
  for (const meta of drawingsManifest) {
    assertSafeArchivePath(meta.filePath);
  }

  let estimatedBytes = 0;
  try {
    estimatedBytes = (
      await estimateExcalidashExportSize(prisma, userId, includeHistory)
    ).estimatedBytes;
  } catch {
    // Non-fatal: export still streams without an estimate.
  }

  onBeforeStream?.({
    missingImagesCount: missingImages.size,
    estimatedBytes,
  });

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const abortArchive = () => {
    try {
      archive.abort();
    } catch {}
  };

  let archiveFailed: Error | null = null;
  const outputFinished = waitForOutputFinish
    ? new Promise<void>((resolve, reject) => {
        output.once("finish", resolve);
        output.once("error", reject);
      })
    : null;

  const onOutputClose = () => {
    if (output.writableEnded) return;
    abortArchive();
  };
  output.on("close", onOutputClose);

  archive.on("error", (err) => {
    archiveFailed = err instanceof Error ? err : new Error(String(err));
    console.error("Archive error:", err);
    abortArchive();
    if (!output.destroyed) output.destroy(archiveFailed);
  });
  archive.pipe(output);

  archive.append(JSON.stringify(manifest, null, 2), {
    name: "excalidash.manifest.json",
  });

  const drawingsManifestById = new Map(drawingsManifest.map((d) => [d.id, d]));

  async function* streamDrawingJson(
    drawing: DrawingManifestSource,
  ): AsyncGenerator<string, void, void> {
    const reportMissing = recovery
      ? makeMissingReporter(drawing.id)
      : undefined;
    const storedFiles = await loadStoredFiles(drawing.id);
    const managedDataUrls = new Map<string, string>();
    const bundledDataUrls = new Map<string, string>();

    {
      const scene = await prisma.drawing.findUnique({
        where: { id: drawing.id },
        select: { elements: true, appState: true, files: true },
      });
      const liveFiles = await embedDrawingFilesForExport(
        parseJsonField(scene?.files, {} as Record<string, unknown>),
        storedFiles,
        reportMissing,
        managedDataUrls,
      );
      for (const [fileId, file] of Object.entries(liveFiles)) {
        const dataURL = (file as { dataURL?: unknown } | null)?.dataURL;
        if (typeof dataURL === "string" && dataURL.startsWith("data:"))
          bundledDataUrls.set(fileId, dataURL);
      }
      yield `{"type":"excalidraw","version":2,"source":${JSON.stringify(exportSource)},"elements":`;
      yield safeRawJson(scene?.elements, "[]");
      yield `,"appState":`;
      yield safeRawJson(scene?.appState, "{}");
      yield `,"files":${JSON.stringify(liveFiles)}`;
      yield `,"excalidash":{"drawingId":${JSON.stringify(drawing.id)},"collectionId":${JSON.stringify(drawing.collectionId ?? null)},"exportedAt":${JSON.stringify(exportedAt)},"history":[`;
    }

    const snapshotIds = snapshotIdsByDrawingId.get(drawing.id) ?? [];
    let isFirst = true;
    for (const snapshotId of snapshotIds) {
      const raw = await prisma.drawingSnapshot.findUnique({
        where: { id: snapshotId },
        select: {
          id: true,
          version: true,
          createdAt: true,
          elements: true,
          appState: true,
          files: true,
        },
      });
      if (!raw) continue;
      const files = await embedDrawingFilesForExport(
        parseJsonField(
          decodeSnapshotField(raw.files),
          {} as Record<string, unknown>,
        ),
        storedFiles,
        reportMissing,
        managedDataUrls,
      );
      const sharedFileIds: string[] = [];
      for (const [fileId, file] of Object.entries(files)) {
        if (!file || typeof file !== "object" || Array.isArray(file)) continue;
        const { dataURL, ...metadata } = file as Record<string, unknown>;
        if (typeof dataURL !== "string" || !dataURL.startsWith("data:"))
          continue;
        if (bundledDataUrls.get(fileId) === dataURL) {
          files[fileId] = metadata;
          sharedFileIds.push(fileId);
        } else {
          bundledDataUrls.set(fileId, dataURL);
        }
      }
      yield `${isFirst ? "" : ","}{"id":${JSON.stringify(raw.id)},"version":${JSON.stringify(raw.version)},"createdAt":${JSON.stringify(raw.createdAt.toISOString())},"elements":`;
      yield safeRawJson(decodeSnapshotField(raw.elements), "[]");
      yield `,"appState":`;
      yield safeRawJson(decodeSnapshotField(raw.appState), "{}");
      yield `,"files":${JSON.stringify(files)}`;
      if (sharedFileIds.length) {
        yield `,"sharedFileIds":${JSON.stringify(sharedFileIds)}`;
      }
      yield `}`;
      isFirst = false;
    }

    yield `]}}`;
  }

  const appendStreamAndDrain = (stream: Readable, name: string) =>
    new Promise<void>((resolve, reject) => {
      if (archiveFailed) {
        stream.destroy();
        return reject(archiveFailed);
      }
      const onEntry = (entry?: { name?: string }) => {
        if (entry?.name && entry.name !== name) return;
        cleanup();
        resolve();
      };
      const onError = (err: unknown) => {
        cleanup();
        if (!stream.destroyed) stream.destroy();
        reject(err);
      };
      const onClose = () => {
        if (output.writableEnded) return;
        cleanup();
        if (!stream.destroyed) stream.destroy();
        reject(new Error("Output stream closed during export"));
      };
      const cleanup = () => {
        archive.off("entry", onEntry);
        archive.off("error", onError);
        stream.off("error", onError);
        output.off("close", onClose);
      };
      archive.on("entry", onEntry);
      archive.on("error", onError);
      stream.on("error", onError);
      output.on("close", onClose);
      archive.append(stream, { name });
    });

  let completed = 0;
  try {
    for (const drawing of drawings) {
      const meta = drawingsManifestById.get(drawing.id);
      if (!meta) continue;
      const entryStream = Readable.from(streamDrawingJson(drawing), {
        objectMode: false,
        highWaterMark: 64 * 1024,
      });
      await appendStreamAndDrain(entryStream, meta.filePath);
      completed += 1;
      onDrawingProgress?.(completed, drawings.length);
    }

    const snapshotCount = includeHistory
      ? drawings.reduce((count, drawing) => count + drawing._count.snapshots, 0)
      : 0;
    const readme = `ExcaliDash Backup (.excalidash)

This file is a zip archive containing a versioned ExcaliDash manifest and your drawings,
organized into folders by collection.

Files:
- excalidash.manifest.json (required)
- <Collection Folder>/*.excalidraw

ExportedAt: ${exportedAt}
FormatVersion: 1
BackendVersion: ${getBackendVersion()}
Collections: ${collectionsToExport.length}
Drawings: ${drawings.length}
History snapshots: ${snapshotCount}
Missing images: ${missingImages.size}
${missingImages.size ? "WARNING: Some image bytes were already missing from storage. Their original references are preserved, but this backup cannot recover those images. See missingImages in the manifest.\n" : ""}
History is included in each drawing's excalidash.history field. Restore with a version of ExcaliDash that supports backup history; older importers ignore it.
`;
    archive.append(readme, { name: "README.txt" });
    await archive.finalize();
    if (outputFinished) await outputFinished;
    return {
      missingImagesCount: missingImages.size,
      drawingCount: drawings.length,
      snapshotCount,
    };
  } catch (error) {
    abortArchive();
    if (!output.destroyed)
      output.destroy(error instanceof Error ? error : undefined);
    throw error;
  } finally {
    output.off("close", onOutputClose);
  }
};

export const registerExcalidashExportRoute = (
  deps: RegisterImportExportDeps,
) => {
  const { app, prisma, requireAuth, asyncHandler, MAX_UPLOAD_SIZE_BYTES } =
    deps;

  app.get(
    "/export/excalidash/estimate",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const includeHistory = parseIncludeHistory(req.query.includeHistory);
      const estimate = await estimateExcalidashExportSize(
        prisma,
        req.user.id,
        includeHistory,
      );
      res.json(estimate);
    }),
  );

  app.get(
    "/export/excalidash",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const includeHistory = parseIncludeHistory(req.query.includeHistory);
      const recovery = req.query.recovery === "1";
      const extParam =
        typeof req.query.ext === "string" ? req.query.ext.toLowerCase() : "";
      const date = new Date().toISOString().split("T")[0];
      const filename =
        extParam === "zip"
          ? `excalidash-backup-${date}.excalidash.zip`
          : `excalidash-backup-${date}.excalidash`;

      try {
        await writeExcalidashBackupToWritable(deps, {
          userId: req.user.id,
          exportSource: `${req.protocol}://${req.get("host")}`,
          includeHistory,
          recovery,
          output: res,
          onBeforeStream: ({ missingImagesCount, estimatedBytes }) => {
            res.setHeader(
              "X-Excalidash-Missing-Images",
              String(missingImagesCount),
            );
            if (estimatedBytes > 0) {
              res.setHeader(
                "X-Excalidash-Estimated-Bytes",
                String(estimatedBytes),
              );
            }
            // The archive is streamed, so its final size is only known to the
            // client, which compares the download against this limit.
            res.setHeader(
              "X-Excalidash-Upload-Limit",
              String(MAX_UPLOAD_SIZE_BYTES),
            );
            res.setHeader("X-Accel-Buffering", "no");
            res.setHeader("Content-Type", "application/zip");
            res.setHeader(
              "Content-Disposition",
              `attachment; filename="${missingImagesCount ? filename.replace("backup-", "recovery-") : filename}"`,
            );
          },
        });
      } catch (error) {
        if (!res.headersSent) {
          if (error instanceof MissingBackupImagesError) {
            return res.status(409).json({
              error: "Backup images missing",
              code: "BACKUP_MISSING_IMAGES",
              message:
                "Some drawing images have no stored bytes. Restore the missing image data, or export an incomplete recovery copy to preserve the available drawings and history.",
            });
          }
          throw error;
        }
        console.error("Export streaming failed:", error);
      }
    }),
  );
};
