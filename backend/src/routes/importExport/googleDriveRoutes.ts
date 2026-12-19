import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type express from "express";
import { z } from "zod";
import { config } from "../../config";
import { captureSentryException, withSentryMonitor } from "../../sentry";
import type { RegisterImportExportDeps } from "./shared";
import {
  type ExcalidashArchiveDeps,
  writeExcalidashBackupToWritable,
} from "./exportRoutes";
import type { StreamingImportJob } from "./streamingImportRoutes";

type StartImportFromDownloader = (options: {
  userId: string;
  fileName: string;
  includeHistory: boolean;
  download: (
    onProgress: (bytes: number, totalBytes: number) => void,
  ) => Promise<string>;
}) => StreamingImportJob | null;

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_DRIVE_API = "https://www.googleapis.com/drive/v3";
const GOOGLE_DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const BACKUP_FOLDER_NAME = "ExcaliDash Backups";
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB (multiple of 256 KiB)
const STATE_TTL_MS = 10 * 60 * 1000;
const SCHEDULER_INTERVAL_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

type DriveSchedule = "off" | "daily" | "weekly";

export type DriveBackupJob = {
  phase: "archiving" | "uploading" | "pruning";
  startedAt: string;
  drawingsDone: number;
  drawingsTotal: number;
  bytesUploaded: number;
  totalBytes: number;
};

const activeJobs = new Map<string, DriveBackupJob>();
let cachedEncKey: Buffer | null = null;

const getEncryptionKey = (): Buffer => {
  if (!cachedEncKey) {
    cachedEncKey = crypto.scryptSync(
      config.jwtSecret,
      "excalidash-gdrive-v1",
      32,
    );
  }
  return cachedEncKey;
};

const encryptSecret = (plaintext: string): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
};

const decryptSecret = (payload: string): string => {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted token format");
  }
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const data = Buffer.from(parts[3], "base64");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    iv,
  );
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
};

const getOAuthConfig = () => {
  const clientId = config.googleDrive.clientId || "";
  const clientSecret = config.googleDrive.clientSecret || "";
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
  };
};

const resolveRequestOrigin = (req: express.Request): string => {
  const forwardedProto = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const proto =
    forwardedProto === "https" || forwardedProto === "http"
      ? forwardedProto
      : req.protocol;
  const host = req.get("host") || "localhost:6767";
  const origin = `${proto}://${host}`;
  const parsed = new URL(origin);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Invalid request origin");
  }
  return parsed.origin;
};

type OAuthStatePayload = {
  userId: string;
  origin: string;
  exp: number;
};

const signState = (payload: OAuthStatePayload): string => {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = crypto
    .createHmac("sha256", getEncryptionKey())
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
};

const verifyState = (raw: string): OAuthStatePayload | null => {
  const dot = raw.indexOf(".");
  if (dot <= 0) return null;
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = crypto
    .createHmac("sha256", getEncryptionKey())
    .update(body)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as OAuthStatePayload;
    if (
      typeof parsed.userId !== "string" ||
      typeof parsed.origin !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    const url = new URL(parsed.origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return { ...parsed, origin: url.origin };
  } catch {
    return null;
  }
};

class ReconnectRequiredError extends Error {
  constructor(
    message = "Google Drive authorization expired. Please reconnect.",
  ) {
    super(message);
    this.name = "ReconnectRequiredError";
  }
}

const getValidAccessToken = async (
  prisma: RegisterImportExportDeps["prisma"],
  userId: string,
): Promise<{
  accessToken: string;
  record: NonNullable<
    Awaited<ReturnType<typeof prisma.googleDriveBackup.findUnique>>
  >;
}> => {
  const record = await prisma.googleDriveBackup.findUnique({
    where: { userId },
  });
  if (!record) {
    throw new Error("Google Drive is not connected.");
  }
  if (record.needsReconnect) {
    throw new ReconnectRequiredError();
  }
  if (
    record.accessTokenEncrypted &&
    record.accessTokenExpiresAt &&
    record.accessTokenExpiresAt.getTime() > Date.now() + 60_000
  ) {
    try {
      return {
        accessToken: decryptSecret(record.accessTokenEncrypted),
        record,
      };
    } catch {
      // Fall through to refresh.
    }
  }

  const { configured, clientId, clientSecret } = getOAuthConfig();
  if (!configured) {
    throw new Error("Google Drive backup is not configured on this server.");
  }
  let refreshToken: string;
  try {
    refreshToken = decryptSecret(record.refreshTokenEncrypted);
  } catch {
    await prisma.googleDriveBackup.update({
      where: { userId },
      data: { needsReconnect: true },
    });
    throw new ReconnectRequiredError();
  }

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    if (data.error === "invalid_grant") {
      await prisma.googleDriveBackup.update({
        where: { userId },
        data: { needsReconnect: true },
      });
      throw new ReconnectRequiredError();
    }
    throw new Error(
      data.error_description || data.error || "Failed to refresh Google token.",
    );
  }

  const expiresAt = new Date(
    Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000,
  );
  const updated = await prisma.googleDriveBackup.update({
    where: { userId },
    data: {
      accessTokenEncrypted: encryptSecret(data.access_token),
      accessTokenExpiresAt: expiresAt,
      needsReconnect: false,
    },
  });
  return { accessToken: data.access_token, record: updated };
};

const fetchDriveEmail = async (accessToken: string): Promise<string | null> => {
  try {
    const res = await fetch(
      `${GOOGLE_DRIVE_API}/about?fields=user(emailAddress)`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { user?: { emailAddress?: string } };
    return data.user?.emailAddress || null;
  } catch {
    return null;
  }
};

const findExistingBackupFolder = async (
  accessToken: string,
): Promise<string | null> => {
  const q = `name = '${BACKUP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const search = await fetch(
    `${GOOGLE_DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=createdTime%20asc&fields=files(id)&pageSize=1`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!search.ok) return null;
  const list = (await search.json()) as { files?: Array<{ id: string }> };
  return list.files?.[0]?.id ?? null;
};

const ensureBackupFolder = async (
  prisma: RegisterImportExportDeps["prisma"],
  userId: string,
  accessToken: string,
  existingFolderId: string | null,
): Promise<string> => {
  if (existingFolderId) {
    const check = await fetch(
      `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(existingFolderId)}?fields=id,trashed`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (check.ok) {
      const info = (await check.json()) as { id?: string; trashed?: boolean };
      if (info.id && !info.trashed) return info.id;
    }
  }

  const foundId = await findExistingBackupFolder(accessToken);
  if (foundId) {
    await prisma.googleDriveBackup.update({
      where: { userId },
      data: { folderId: foundId },
    });
    return foundId;
  }

  const create = await fetch(`${GOOGLE_DRIVE_API}/files?fields=id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: BACKUP_FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  if (!create.ok) {
    const text = await create.text().catch(() => "");
    throw new Error(
      `Failed to create Google Drive folder (${create.status}): ${text.slice(0, 200)}`,
    );
  }
  const created = (await create.json()) as { id: string };
  await prisma.googleDriveBackup.update({
    where: { userId },
    data: { folderId: created.id },
  });
  return created.id;
};

const uploadFileResumable = async (options: {
  accessToken: string;
  folderId: string;
  fileName: string;
  filePath: string;
  totalBytes: number;
  onProgress: (bytesUploaded: number) => void;
}): Promise<{ id: string; name: string }> => {
  const { accessToken, folderId, fileName, filePath, totalBytes, onProgress } =
    options;
  const initRes = await fetch(
    `${GOOGLE_DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id,name`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/zip",
        "X-Upload-Content-Length": String(totalBytes),
      },
      body: JSON.stringify({
        name: fileName,
        parents: [folderId],
        mimeType: "application/zip",
      }),
    },
  );
  if (!initRes.ok) {
    const text = await initRes.text().catch(() => "");
    throw new Error(
      `Failed to start Google Drive upload (${initRes.status}): ${text.slice(0, 200)}`,
    );
  }
  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) {
    throw new Error("Google Drive did not return a resumable upload URL.");
  }

  const fh = await fsp.open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(Math.min(UPLOAD_CHUNK_BYTES, totalBytes));
    let offset = 0;
    while (offset < totalBytes) {
      const toRead = Math.min(UPLOAD_CHUNK_BYTES, totalBytes - offset);
      const { bytesRead } = await fh.read(buffer, 0, toRead, offset);
      if (bytesRead <= 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      const end = offset + bytesRead - 1;
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Length": String(bytesRead),
          "Content-Range": `bytes ${offset}-${end}/${totalBytes}`,
        },
        body: chunk,
      });
      offset += bytesRead;
      onProgress(offset);

      if (putRes.status === 200 || putRes.status === 201) {
        return (await putRes.json()) as { id: string; name: string };
      }
      if (putRes.status !== 308) {
        const text = await putRes.text().catch(() => "");
        throw new Error(
          `Google Drive upload failed (${putRes.status}): ${text.slice(0, 200)}`,
        );
      }
    }
    throw new Error("Google Drive upload ended before completion.");
  } finally {
    await fh.close();
  }
};

const pruneOldDriveBackups = async (
  accessToken: string,
  folderId: string,
  retentionCount: number,
) => {
  if (retentionCount <= 0) return;
  const q = `'${folderId}' in parents and trashed = false`;
  const res = await fetch(
    `${GOOGLE_DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=createdTime%20desc&fields=files(id,name)&pageSize=100`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!res.ok) return;
  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string }>;
  };
  const files = data.files || [];
  if (files.length <= retentionCount) return;
  const toDelete = files.slice(retentionCount);
  for (const file of toDelete) {
    await fetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(file.id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => {});
  }
};

const runBackupForUser = async (
  deps: ExcalidashArchiveDeps,
  userId: string,
  options?: { includeHistoryOverride?: boolean; exportSource?: string },
): Promise<void> => {
  const { prisma } = deps;
  if (activeJobs.has(userId)) {
    throw new Error("A Google Drive backup is already in progress.");
  }
  const job: DriveBackupJob = {
    phase: "archiving",
    startedAt: new Date().toISOString(),
    drawingsDone: 0,
    drawingsTotal: 0,
    bytesUploaded: 0,
    totalBytes: 0,
  };
  activeJobs.set(userId, job);

  const tmpPath = path.join(
    os.tmpdir(),
    `excalidash-gdrive-${userId}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.excalidash`,
  );

  try {
    const { accessToken, record } = await getValidAccessToken(prisma, userId);
    const includeHistory =
      options?.includeHistoryOverride ?? record.includeHistory;
    const stamp = new Date()
      .toISOString()
      .replace(/:/g, "-")
      .replace(/\.\d{3}Z$/, "Z");
    const fileName = `excalidash-backup-${stamp}.excalidash`;

    const ws = fs.createWriteStream(tmpPath);
    await writeExcalidashBackupToWritable(deps, {
      userId,
      exportSource:
        options?.exportSource ||
        config.frontendUrl?.split(",")[0]?.trim() ||
        "excalidash",
      includeHistory,
      recovery: true,
      output: ws,
      waitForOutputFinish: true,
      onDrawingProgress: (done, total) => {
        job.drawingsDone = done;
        job.drawingsTotal = total;
      },
    });

    const stat = await fsp.stat(tmpPath);
    job.phase = "uploading";
    job.totalBytes = stat.size;
    job.bytesUploaded = 0;

    const folderId = await ensureBackupFolder(
      prisma,
      userId,
      accessToken,
      record.folderId,
    );
    await uploadFileResumable({
      accessToken,
      folderId,
      fileName,
      filePath: tmpPath,
      totalBytes: stat.size,
      onProgress: (bytesUploaded) => {
        job.bytesUploaded = bytesUploaded;
      },
    });

    job.phase = "pruning";
    await pruneOldDriveBackups(accessToken, folderId, record.retentionCount);

    await prisma.googleDriveBackup.update({
      where: { userId },
      data: {
        lastBackupAt: new Date(),
        lastBackupFileName: fileName,
        lastBackupSizeBytes: stat.size <= 2_147_483_647 ? stat.size : null,
        lastBackupStatus: "success",
        lastBackupError: null,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Google Drive backup failed.";
    console.error(`[GoogleDrive] Backup failed for user ${userId}:`, error);
    await prisma.googleDriveBackup
      .update({
        where: { userId },
        data: {
          lastBackupStatus: "error",
          lastBackupError: message.slice(0, 500),
          ...(error instanceof ReconnectRequiredError
            ? { needsReconnect: true }
            : {}),
        },
      })
      .catch(() => {});
  } finally {
    activeJobs.delete(userId);
    await fsp.unlink(tmpPath).catch(() => {});
  }
};

const updateSettingsSchema = z.object({
  schedule: z.enum(["off", "daily", "weekly"]).optional(),
  includeHistory: z.boolean().optional(),
  retentionCount: z.number().int().min(1).max(30).optional(),
});

export const registerGoogleDriveBackupRoutes = (
  deps: RegisterImportExportDeps,
  startImportFromDownloader?: StartImportFromDownloader,
) => {
  const { app, prisma, requireAuth, asyncHandler } = deps;

  app.get(
    "/export/google-drive/status",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      res.setHeader("Cache-Control", "no-store");
      const { configured } = getOAuthConfig();
      const record = configured
        ? await prisma.googleDriveBackup.findUnique({
            where: { userId: req.user.id },
          })
        : null;
      const activeJob = activeJobs.get(req.user.id) ?? null;
      res.json({
        configured,
        connected: Boolean(record),
        accountEmail: record?.accountEmail ?? null,
        schedule: (record?.schedule as DriveSchedule | undefined) ?? "off",
        includeHistory: record?.includeHistory ?? false,
        retentionCount: record?.retentionCount ?? 5,
        lastBackupAt: record?.lastBackupAt?.toISOString() ?? null,
        lastBackupFileName: record?.lastBackupFileName ?? null,
        lastBackupSizeBytes: record?.lastBackupSizeBytes ?? null,
        lastBackupStatus: record?.lastBackupStatus ?? null,
        lastBackupError: record?.lastBackupError ?? null,
        needsReconnect: record?.needsReconnect ?? false,
        activeJob,
      });
    }),
  );

  app.post(
    "/export/google-drive/connect",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const { configured, clientId } = getOAuthConfig();
      if (!configured) {
        return res
          .status(503)
          .json({
            error: "Google Drive backup is not configured on this server.",
          });
      }
      const origin = resolveRequestOrigin(req);
      const redirectUri = `${origin}/api/export/google-drive/callback`;
      const state = signState({
        userId: req.user.id,
        origin,
        exp: Date.now() + STATE_TTL_MS,
      });
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: GOOGLE_DRIVE_SCOPE,
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state,
      });
      res.json({ url: `${GOOGLE_AUTH_URL}?${params.toString()}` });
    }),
  );

  app.get(
    "/export/google-drive/callback",
    asyncHandler(async (req, res) => {
      const rawState =
        typeof req.query.state === "string" ? req.query.state : "";
      const state = verifyState(rawState);
      if (!state) {
        return res.status(400).send("Invalid or expired Google OAuth state.");
      }
      const redirectSettings = (query: string) =>
        res.redirect(`${state.origin}/settings?${query}`);

      if (typeof req.query.error === "string") {
        return redirectSettings(
          `gdrive=error&reason=${encodeURIComponent(req.query.error)}`,
        );
      }
      const code = typeof req.query.code === "string" ? req.query.code : "";
      if (!code) {
        return redirectSettings("gdrive=error&reason=missing_code");
      }

      const { configured, clientId, clientSecret } = getOAuthConfig();
      if (!configured) {
        return redirectSettings("gdrive=error&reason=not_configured");
      }

      const redirectUri = `${state.origin}/api/export/google-drive/callback`;
      const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      });
      const tokenData = (await tokenRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
      };
      if (!tokenRes.ok || !tokenData.access_token) {
        console.error("[GoogleDrive] Token exchange failed:", tokenData);
        return redirectSettings("gdrive=error&reason=token_exchange_failed");
      }

      const existing = await prisma.googleDriveBackup.findUnique({
        where: { userId: state.userId },
      });
      const refreshTokenEncrypted = tokenData.refresh_token
        ? encryptSecret(tokenData.refresh_token)
        : existing?.refreshTokenEncrypted;
      if (!refreshTokenEncrypted) {
        return redirectSettings("gdrive=error&reason=missing_refresh_token");
      }

      const email = await fetchDriveEmail(tokenData.access_token);
      const discoveredFolderId =
        existing?.folderId ||
        (await findExistingBackupFolder(tokenData.access_token).catch(
          () => null,
        ));
      const expiresAt = new Date(
        Date.now() + Math.max(60, Number(tokenData.expires_in || 3600)) * 1000,
      );

      await prisma.googleDriveBackup.upsert({
        where: { userId: state.userId },
        create: {
          userId: state.userId,
          accountEmail: email,
          folderId: discoveredFolderId,
          refreshTokenEncrypted,
          accessTokenEncrypted: encryptSecret(tokenData.access_token),
          accessTokenExpiresAt: expiresAt,
          needsReconnect: false,
        },
        update: {
          accountEmail: email ?? existing?.accountEmail ?? null,
          ...(discoveredFolderId ? { folderId: discoveredFolderId } : {}),
          refreshTokenEncrypted,
          accessTokenEncrypted: encryptSecret(tokenData.access_token),
          accessTokenExpiresAt: expiresAt,
          needsReconnect: false,
          lastBackupError: null,
        },
      });

      return redirectSettings("gdrive=connected");
    }),
  );

  app.put(
    "/export/google-drive/settings",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const parsed = updateSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid backup settings." });
      }
      const existing = await prisma.googleDriveBackup.findUnique({
        where: { userId: req.user.id },
      });
      if (!existing) {
        return res
          .status(404)
          .json({ error: "Google Drive is not connected." });
      }
      const updated = await prisma.googleDriveBackup.update({
        where: { userId: req.user.id },
        data: parsed.data,
      });
      res.json({
        schedule: updated.schedule,
        includeHistory: updated.includeHistory,
        retentionCount: updated.retentionCount,
      });
    }),
  );

  app.post(
    "/export/google-drive/backup",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      if (!getOAuthConfig().configured) {
        return res
          .status(503)
          .json({
            error: "Google Drive backup is not configured on this server.",
          });
      }
      const existing = await prisma.googleDriveBackup.findUnique({
        where: { userId: req.user.id },
      });
      if (!existing) {
        return res
          .status(404)
          .json({ error: "Google Drive is not connected." });
      }
      if (existing.needsReconnect) {
        return res.status(409).json({
          error: "Google Drive authorization expired. Please reconnect.",
        });
      }
      if (activeJobs.has(req.user.id)) {
        return res
          .status(409)
          .json({ error: "A Google Drive backup is already in progress." });
      }

      const includeHistoryOverride =
        typeof req.body?.includeHistory === "boolean"
          ? req.body.includeHistory
          : undefined;
      let exportSource = "excalidash";
      try {
        exportSource = resolveRequestOrigin(req);
      } catch {}

      void runBackupForUser(deps, req.user.id, {
        includeHistoryOverride,
        exportSource,
      });

      res.status(202).json({
        started: true,
        activeJob: activeJobs.get(req.user.id) ?? null,
      });
    }),
  );

  app.get(
    "/export/google-drive/files",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      res.setHeader("Cache-Control", "no-store");
      try {
        const { accessToken, record } = await getValidAccessToken(
          prisma,
          req.user.id,
        );
        let folderId = record.folderId;
        if (!folderId) {
          folderId = await findExistingBackupFolder(accessToken);
          if (folderId) {
            await prisma.googleDriveBackup.update({
              where: { userId: req.user.id },
              data: { folderId },
            });
          } else {
            return res.json({ files: [] });
          }
        }
        const q = `'${folderId}' in parents and trashed = false`;
        const listRes = await fetch(
          `${GOOGLE_DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=createdTime%20desc&fields=files(id,name,size,createdTime,webViewLink)&pageSize=20`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (!listRes.ok) {
          return res.json({ files: [] });
        }
        const data = (await listRes.json()) as {
          files?: Array<{
            id: string;
            name: string;
            size?: string;
            createdTime?: string;
            webViewLink?: string;
          }>;
        };
        res.json({
          files: (data.files || []).map((f) => ({
            id: f.id,
            name: f.name,
            sizeBytes: Number(f.size || 0),
            createdTime: f.createdTime || null,
            webViewLink: f.webViewLink || null,
          })),
        });
      } catch (error) {
        if (error instanceof ReconnectRequiredError) {
          return res.status(409).json({ error: error.message });
        }
        throw error;
      }
    }),
  );

  app.post(
    "/export/google-drive/restore",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      if (!startImportFromDownloader) {
        return res.status(503).json({ error: "Restore is unavailable." });
      }
      const fileId =
        typeof req.body?.fileId === "string" ? req.body.fileId.trim() : "";
      if (!fileId || !/^[\w-]{1,200}$/.test(fileId)) {
        return res.status(400).json({ error: "Invalid Google Drive file ID." });
      }
      const fileName =
        typeof req.body?.fileName === "string" && req.body.fileName.trim()
          ? req.body.fileName.trim().slice(0, 200)
          : "drive-backup.excalidash";
      const includeHistory =
        typeof req.body?.includeHistory === "boolean"
          ? req.body.includeHistory
          : true;

      let accessToken: string;
      try {
        ({ accessToken } = await getValidAccessToken(prisma, req.user.id));
      } catch (error) {
        if (error instanceof ReconnectRequiredError) {
          return res.status(409).json({ error: error.message });
        }
        throw error;
      }

      const userId = req.user.id;
      const job = startImportFromDownloader({
        userId,
        fileName,
        includeHistory,
        download: async (onProgress) => {
          const tmpPath = path.join(
            deps.uploadDir,
            crypto.randomBytes(16).toString("hex"),
          );
          try {
            const driveRes = await fetch(
              `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
              { headers: { Authorization: `Bearer ${accessToken}` } },
            );
            if (!driveRes.ok || !driveRes.body) {
              const text = await driveRes.text().catch(() => "");
              throw new Error(
                `Failed to download from Google Drive (${driveRes.status}): ${text.slice(0, 200)}`,
              );
            }
            const total = Number(driveRes.headers.get("content-length") || 0);
            let received = 0;
            const nodeStream = Readable.fromWeb(
              driveRes.body as unknown as import("node:stream/web").ReadableStream,
            );
            nodeStream.on("data", (chunk: Buffer) => {
              received += chunk.length;
              onProgress(received, total);
            });
            await pipeline(nodeStream, fs.createWriteStream(tmpPath));
            return tmpPath;
          } catch (err) {
            await fsp.unlink(tmpPath).catch(() => {});
            throw err;
          }
        },
      });
      if (!job) {
        return res
          .status(409)
          .json({ error: "A backup import is already in progress." });
      }
      res.status(202).json({ jobId: job.id, job });
    }),
  );

  app.delete(
    "/export/google-drive/disconnect",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const existing = await prisma.googleDriveBackup.findUnique({
        where: { userId: req.user.id },
      });
      if (existing) {
        try {
          const token = decryptSecret(existing.refreshTokenEncrypted);
          await fetch(
            `${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(token)}`,
            { method: "POST" },
          ).catch(() => {});
        } catch {}
        await prisma.googleDriveBackup.delete({
          where: { userId: req.user.id },
        });
      }
      res.json({ disconnected: true });
    }),
  );
};

export const startGoogleDriveBackupScheduler = (
  deps: ExcalidashArchiveDeps,
): (() => void) => {
  let running = false;
  const tick = async () => {
    if (running || !getOAuthConfig().configured) return;
    running = true;
    try {
      await withSentryMonitor(
        "google-drive-backup-scheduler",
        async () => {
          const records = await deps.prisma.googleDriveBackup.findMany({
            where: {
              schedule: { in: ["daily", "weekly"] },
              needsReconnect: false,
            },
          });
          const now = Date.now();
          for (const record of records) {
            if (activeJobs.has(record.userId)) continue;
            const interval = record.schedule === "weekly" ? WEEK_MS : DAY_MS;
            const last = record.lastBackupAt?.getTime() ?? 0;
            if (now - last < interval) continue;
            console.log(
              `[GoogleDrive] Running scheduled ${record.schedule} backup for user ${record.userId}`,
            );
            await runBackupForUser(deps, record.userId);
          }
        },
        {
          schedule: { type: "interval", value: 30, unit: "minute" },
          checkinMargin: 5,
          maxRuntime: 30,
        },
      );
    } catch (error) {
      console.error("[GoogleDrive] Scheduler tick failed:", error);
      captureSentryException(error, { job: "google-drive-backup-scheduler" });
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), SCHEDULER_INTERVAL_MS);
  timer.unref();
  // Also run once 2 minutes after startup to catch any overdue scheduled backup.
  const startupTimer = setTimeout(() => void tick(), 2 * 60 * 1000);
  startupTimer.unref();

  return () => {
    clearInterval(timer);
    clearTimeout(startupTimer);
  };
};
