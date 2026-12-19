import { promises as fsPromises } from "node:fs";
import path from "node:path";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import {
  RegisterImportExportDeps,
  ImportValidationError,
  assertImportedScene,
  excalidashManifestSchemaV1,
  findFirstDuplicate,
  getUserTrashCollectionId,
  sanitizeDrawingData,
} from "./shared";
import { internDrawingFiles } from "../../fileProcessing";
import { encodeSnapshotFieldAsync } from "../../snapshots/snapshotCodec";
import { openStreamZip } from "./streamZip";
import { parseExcalidrawEntryStream } from "./streamExcalidrawJson";

const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const FINISHED_JOB_TTL_MS = 10 * 60 * 1000;

const snapshotItemSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  elements: z.array(z.unknown()),
  appState: z.record(z.string(), z.unknown()),
  files: z.record(z.string(), z.unknown()),
  sharedFileIds: z.array(z.string().regex(/^[\w-]{1,200}$/)).optional(),
});

export type StreamingImportJob = {
  id: string;
  userId: string;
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

const jobsById = new Map<string, StreamingImportJob>();
const latestJobByUser = new Map<string, string>();

const pruneOldJobs = () => {
  const cutoff = Date.now() - FINISHED_JOB_TTL_MS;
  for (const [id, job] of jobsById) {
    if (job.finishedAt && new Date(job.finishedAt).getTime() < cutoff) {
      jobsById.delete(id);
      if (latestJobByUser.get(job.userId) === id) {
        latestJobByUser.delete(job.userId);
      }
    }
  }
};

const isSafeMulterTempFilename = (value: string): boolean =>
  /^[a-f0-9]{32}$/.test(value);

const resolveStagedUploadPath = async (
  filename: unknown,
  uploadRoot: string,
): Promise<string> => {
  const canonicalRoot = await fsPromises.realpath(path.resolve(uploadRoot));
  const basename = path.basename(typeof filename === "string" ? filename : "");
  if (!isSafeMulterTempFilename(basename)) {
    throw new ImportValidationError("Invalid upload path");
  }
  const candidate = path.resolve(canonicalRoot, basename);
  const prefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : `${canonicalRoot}${path.sep}`;
  if (!candidate.startsWith(prefix)) {
    throw new ImportValidationError("Invalid upload path");
  }
  return candidate;
};

const getInlineFileIds = (files: Record<string, unknown>): string[] =>
  Object.keys(files).filter((fileId) => {
    const entry = files[fileId] as { dataURL?: unknown } | null | undefined;
    return (
      typeof entry?.dataURL === "string" && entry.dataURL.startsWith("data:")
    );
  });

const parseIncludeHistory = (raw: unknown): boolean => {
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return true;
  const lower = raw.toLowerCase();
  return lower !== "0" && lower !== "false";
};

const parseJsonOrThrow = <T>(
  raw: string | undefined,
  fallback: T,
  label: string,
): T => {
  if (raw === undefined) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ImportValidationError(`Invalid JSON for ${label}`);
  }
};

export const registerStreamingImportRoutes = (
  deps: RegisterImportExportDeps,
) => {
  const {
    app,
    prisma,
    requireAuth,
    asyncHandler,
    upload,
    uploadDir,
    sanitizeText,
    validateImportedDrawing,
    ensureTrashCollection,
    invalidateDrawingsCache,
    removeFileIfExists,
    MAX_IMPORT_ARCHIVE_ENTRIES,
    MAX_IMPORT_COLLECTIONS,
    MAX_IMPORT_DRAWINGS,
    MAX_IMPORT_MANIFEST_BYTES,
    MAX_IMPORT_DRAWING_BYTES,
  } = deps;

  const runJob = async (
    job: StreamingImportJob,
    stagedPath: string,
  ): Promise<void> => {
    let zip: Awaited<ReturnType<typeof openStreamZip>> | null = null;
    try {
      zip = await openStreamZip(stagedPath, MAX_IMPORT_ARCHIVE_ENTRIES);

      const { text: rawManifest } = await zip.readEntryString(
        "excalidash.manifest.json",
        MAX_IMPORT_MANIFEST_BYTES,
        "Backup manifest exceeds maximum allowed size",
      );
      let manifestJson: unknown;
      try {
        manifestJson = JSON.parse(rawManifest);
      } catch {
        throw new ImportValidationError("Invalid backup manifest JSON");
      }
      const parsedManifest = excalidashManifestSchemaV1.safeParse(manifestJson);
      if (!parsedManifest.success) {
        throw new ImportValidationError(
          "Unsupported or invalid backup manifest",
        );
      }
      const manifest = parsedManifest.data;

      if (manifest.collections.length > MAX_IMPORT_COLLECTIONS) {
        throw new ImportValidationError(
          `Too many collections (max ${MAX_IMPORT_COLLECTIONS})`,
        );
      }
      if (manifest.drawings.length > MAX_IMPORT_DRAWINGS) {
        throw new ImportValidationError(
          `Too many drawings (max ${MAX_IMPORT_DRAWINGS})`,
        );
      }
      const dupCollection = findFirstDuplicate(
        manifest.collections.map((c) => c.id),
      );
      if (dupCollection) {
        throw new ImportValidationError(
          `Duplicate collection ID in manifest: ${dupCollection}`,
        );
      }
      const dupDrawing = findFirstDuplicate(manifest.drawings.map((d) => d.id));
      if (dupDrawing) {
        throw new ImportValidationError(
          `Duplicate drawing ID in manifest: ${dupDrawing}`,
        );
      }
      for (const d of manifest.drawings) {
        if (
          !zip.entries.has(d.filePath) ||
          zip.entries.get(d.filePath)?.isDirectory
        ) {
          throw new ImportValidationError(
            `Missing drawing file: ${d.filePath}`,
          );
        }
      }

      job.drawingsTotal = manifest.drawings.length;

      // Upsert collections first in a short transaction.
      const trashCollectionId = getUserTrashCollectionId(job.userId);
      const collectionIdMap = new Map<string, string>();
      const needsTrash =
        manifest.collections.some((c) => c.id === "trash") ||
        manifest.drawings.some((d) => d.collectionId === "trash");

      await prisma.$transaction(async (tx) => {
        if (needsTrash) await ensureTrashCollection(tx, job.userId);
        for (const c of manifest.collections) {
          if (c.id === "trash") {
            collectionIdMap.set("trash", trashCollectionId);
            continue;
          }
          const existing = await tx.collection.findUnique({
            where: { id: c.id },
          });
          const safeName = sanitizeText(c.name, 100) || "Collection";
          if (!existing) {
            await tx.collection.create({
              data: { id: c.id, name: safeName, userId: job.userId },
            });
            collectionIdMap.set(c.id, c.id);
            job.collectionsCreated += 1;
          } else if (existing.userId === job.userId) {
            await tx.collection.update({
              where: { id: c.id },
              data: { name: safeName },
            });
            collectionIdMap.set(c.id, c.id);
            job.collectionsUpdated += 1;
          } else {
            const newId = uuidv4();
            await tx.collection.create({
              data: { id: newId, name: safeName, userId: job.userId },
            });
            collectionIdMap.set(c.id, newId);
            job.collectionsCreated += 1;
          }
        }
      });

      const resolveCollectionId = (
        collectionId: string | null | undefined,
      ): string | null => {
        if (!collectionId) return null;
        if (collectionId === "trash") return trashCollectionId;
        return collectionIdMap.get(collectionId) || null;
      };

      // Stream each drawing and its snapshots one at a time.
      for (const d of manifest.drawings) {
        job.currentDrawing = d.name || "Untitled";
        const targetCollectionId = resolveCollectionId(d.collectionId);
        const safeDrawingName = sanitizeText(d.name, 200) || "Untitled";
        const existingDrawing = await prisma.drawing.findUnique({
          where: { id: d.id },
          select: { id: true, userId: true },
        });
        const isUpdate = existingDrawing?.userId === job.userId;
        const finalId = !existingDrawing || isUpdate ? d.id : uuidv4();

        const bundledFiles = new Map<
          string,
          { dataURL?: string; mimeType?: string }
        >();
        let drawingPersisted = false;
        let drawingHadBaseFields = false;
        let countedInStats = false;

        const internSceneFiles = async (
          files: Record<string, unknown>,
          sharedFileIds: string[] = [],
        ) => {
          const processed = (await internDrawingFiles(
            files as Record<string, any>,
            job.userId,
            finalId,
            prisma,
          )) as Record<string, any>;
          for (const fileId of getInlineFileIds(files)) {
            if (processed[fileId]) {
              bundledFiles.set(fileId, {
                dataURL: processed[fileId].dataURL,
                mimeType: processed[fileId].mimeType,
              });
            }
          }
          for (const fileId of sharedFileIds) {
            const cached = bundledFiles.get(fileId);
            if (cached && processed[fileId]) {
              processed[fileId] = {
                ...processed[fileId],
                ...(cached.dataURL ? { dataURL: cached.dataURL } : {}),
                ...(cached.mimeType ? { mimeType: cached.mimeType } : {}),
              };
            }
          }
          return processed;
        };

        const persistBaseDrawing = async (fields: {
          elementsRaw?: string;
          appStateRaw?: string;
          filesRaw?: string;
        }) => {
          const hasRealBase = fields.elementsRaw !== undefined;
          const elements = parseJsonOrThrow<unknown[]>(
            fields.elementsRaw,
            [],
            `${d.filePath}.elements`,
          );
          const appState = parseJsonOrThrow<Record<string, unknown>>(
            fields.appStateRaw,
            {},
            `${d.filePath}.appState`,
          );
          const files = parseJsonOrThrow<Record<string, unknown>>(
            fields.filesRaw,
            {},
            `${d.filePath}.files`,
          );

          const candidate = { elements, appState, files };
          assertImportedScene(candidate);
          if (!validateImportedDrawing(candidate)) {
            throw new ImportValidationError(
              `Invalid drawing data: ${d.filePath}`,
            );
          }
          const sanitized = sanitizeDrawingData(candidate);
          const processedFiles = await internSceneFiles(
            (sanitized.files || {}) as Record<string, unknown>,
          );

          const payload = {
            name: safeDrawingName,
            elements: JSON.stringify(sanitized.elements),
            appState: JSON.stringify(sanitized.appState),
            files: JSON.stringify(processedFiles),
            preview: sanitized.preview ?? null,
            version: d.version ?? 1,
            collectionId: targetCollectionId,
          };

          if (drawingPersisted || isUpdate) {
            await prisma.drawing.update({
              where: { id: finalId },
              data: payload,
            });
            if (!countedInStats) {
              job.drawingsUpdated += 1;
              countedInStats = true;
            }
          } else {
            await prisma.drawing.create({
              data: {
                id: finalId,
                userId: job.userId,
                ...payload,
              },
            });
            if (!countedInStats) {
              job.drawingsCreated += 1;
              countedInStats = true;
            }
          }
          drawingPersisted = true;
          if (hasRealBase) drawingHadBaseFields = true;
        };

        const entryStream = await zip.openEntryStream(d.filePath);
        const parsed = await parseExcalidrawEntryStream(entryStream, {
          includeHistory: job.includeHistory,
          maxBaseDrawingBytes: MAX_IMPORT_DRAWING_BYTES,
          maxSnapshotBytes: MAX_SNAPSHOT_BYTES,
          onBaseFieldsReady: async (fields) => {
            await persistBaseDrawing(fields);
          },
          onSnapshot: async (rawSnap) => {
            let snapJson: unknown;
            try {
              snapJson = JSON.parse(rawSnap);
            } catch {
              throw new ImportValidationError(
                `Invalid snapshot JSON in ${d.filePath}`,
              );
            }
            const validated = snapshotItemSchema.safeParse(snapJson);
            if (!validated.success) {
              throw new ImportValidationError(
                `Invalid snapshot structure in ${d.filePath}`,
              );
            }
            const snap = validated.data;
            const existingSnap = await prisma.drawingSnapshot.findUnique({
              where: { id: snap.id },
              select: { drawingId: true },
            });
            if (existingSnap?.drawingId === finalId) {
              job.snapshotsSkipped += 1;
              return;
            }
            const sanitizedSnap = sanitizeDrawingData({
              elements: snap.elements,
              appState: snap.appState,
              files: snap.files,
            });
            const processedSnapFiles = await internSceneFiles(
              (sanitizedSnap.files || {}) as Record<string, unknown>,
              snap.sharedFileIds || [],
            );
            const [encElements, encAppState, encFiles] = await Promise.all([
              encodeSnapshotFieldAsync(JSON.stringify(sanitizedSnap.elements)),
              encodeSnapshotFieldAsync(JSON.stringify(sanitizedSnap.appState)),
              encodeSnapshotFieldAsync(JSON.stringify(processedSnapFiles)),
            ]);
            await prisma.drawingSnapshot.create({
              data: {
                id: existingSnap ? uuidv4() : snap.id,
                drawingId: finalId,
                version: snap.version,
                createdAt: new Date(snap.createdAt),
                elements: encElements,
                appState: encAppState,
                files: encFiles,
              },
            });
            job.snapshotsImported += 1;
          },
        });

        // If `excalidash` appeared before `elements`, update now with the real base fields.
        if (!drawingHadBaseFields) {
          await persistBaseDrawing({
            elementsRaw: parsed.elementsRaw,
            appStateRaw: parsed.appStateRaw,
            filesRaw: parsed.filesRaw,
          });
        }

        if (!job.includeHistory && parsed.snapshotCount > 0) {
          job.snapshotsSkipped += parsed.snapshotCount;
        }
        job.drawingsDone += 1;
      }

      invalidateDrawingsCache();
      job.status = "completed";
      job.currentDrawing = null;
      job.finishedAt = new Date().toISOString();
    } catch (error) {
      console.error(`[StreamingImport] Job ${job.id} failed:`, error);
      job.status = "failed";
      job.error =
        error instanceof Error ? error.message : "Backup import failed.";
      job.finishedAt = new Date().toISOString();
    } finally {
      if (zip) await zip.close();
      await removeFileIfExists(stagedPath);
      pruneOldJobs();
    }
  };

  app.post(
    "/import/excalidash/async",
    requireAuth,
    upload.single("archive"),
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      if (!req.file) return res.status(400).json({ error: "No file uploaded" });
      pruneOldJobs();

      const existingId = latestJobByUser.get(req.user.id);
      const existingJob = existingId ? jobsById.get(existingId) : undefined;
      if (
        existingJob &&
        (existingJob.status === "running" ||
          existingJob.status === "downloading")
      ) {
        await removeFileIfExists(req.file.path);
        return res
          .status(409)
          .json({ error: "A backup import is already in progress." });
      }

      let stagedPath: string;
      try {
        stagedPath = await resolveStagedUploadPath(
          req.file.filename,
          uploadDir,
        );
      } catch (error) {
        if (error instanceof ImportValidationError) {
          return res
            .status(error.status)
            .json({ error: "Invalid upload", message: error.message });
        }
        throw error;
      }

      const includeHistory = parseIncludeHistory(
        req.body?.includeHistory ?? req.query.includeHistory,
      );
      const job: StreamingImportJob = {
        id: uuidv4(),
        userId: req.user.id,
        fileName: req.file.originalname || "backup.excalidash",
        includeHistory,
        status: "running",
        startedAt: new Date().toISOString(),
        finishedAt: null,
        downloadBytes: 0,
        downloadTotalBytes: 0,
        drawingsDone: 0,
        drawingsTotal: 0,
        snapshotsImported: 0,
        snapshotsSkipped: 0,
        currentDrawing: null,
        collectionsCreated: 0,
        collectionsUpdated: 0,
        drawingsCreated: 0,
        drawingsUpdated: 0,
        error: null,
      };
      jobsById.set(job.id, job);
      latestJobByUser.set(req.user.id, job.id);

      void runJob(job, stagedPath);
      res.status(202).json({ jobId: job.id, job });
    }),
  );

  app.get(
    "/import/excalidash/jobs",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      pruneOldJobs();
      const id = latestJobByUser.get(req.user.id);
      const job = id ? (jobsById.get(id) ?? null) : null;
      res.json({ job });
    }),
  );

  app.get(
    "/import/excalidash/jobs/:jobId",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      pruneOldJobs();
      const jobId = Array.isArray(req.params.jobId)
        ? req.params.jobId[0]
        : req.params.jobId;
      const job = jobsById.get(jobId);
      if (!job || job.userId !== req.user.id) {
        return res.status(404).json({ error: "Import job not found" });
      }
      res.json({ job });
    }),
  );

  app.delete(
    "/import/excalidash/jobs/:jobId",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const jobId = Array.isArray(req.params.jobId)
        ? req.params.jobId[0]
        : req.params.jobId;
      const job = jobsById.get(jobId);
      if (
        job &&
        job.userId === req.user.id &&
        job.status !== "running" &&
        job.status !== "downloading"
      ) {
        jobsById.delete(jobId);
        if (latestJobByUser.get(req.user.id) === jobId) {
          latestJobByUser.delete(req.user.id);
        }
      }
      res.json({ ok: true });
    }),
  );

  return {
    startFromDownloader: (options: {
      userId: string;
      fileName: string;
      includeHistory: boolean;
      download: (
        onProgress: (bytes: number, totalBytes: number) => void,
      ) => Promise<string>;
    }): StreamingImportJob | null => {
      pruneOldJobs();
      const existingId = latestJobByUser.get(options.userId);
      const existingJob = existingId ? jobsById.get(existingId) : undefined;
      if (
        existingJob &&
        (existingJob.status === "running" ||
          existingJob.status === "downloading")
      ) {
        return null;
      }
      const job: StreamingImportJob = {
        id: uuidv4(),
        userId: options.userId,
        fileName: options.fileName,
        includeHistory: options.includeHistory,
        status: "downloading",
        startedAt: new Date().toISOString(),
        finishedAt: null,
        downloadBytes: 0,
        downloadTotalBytes: 0,
        drawingsDone: 0,
        drawingsTotal: 0,
        snapshotsImported: 0,
        snapshotsSkipped: 0,
        currentDrawing: null,
        collectionsCreated: 0,
        collectionsUpdated: 0,
        drawingsCreated: 0,
        drawingsUpdated: 0,
        error: null,
      };
      jobsById.set(job.id, job);
      latestJobByUser.set(options.userId, job.id);

      void (async () => {
        try {
          const stagedPath = await options.download((bytes, total) => {
            job.downloadBytes = bytes;
            job.downloadTotalBytes = total;
          });
          job.status = "running";
          await runJob(job, stagedPath);
        } catch (error) {
          console.error(
            `[StreamingImport] Download for job ${job.id} failed:`,
            error,
          );
          job.status = "failed";
          job.error =
            error instanceof Error
              ? error.message
              : "Failed to download backup.";
          job.finishedAt = new Date().toISOString();
          pruneOldJobs();
        }
      })();

      return job;
    },
  };
};
