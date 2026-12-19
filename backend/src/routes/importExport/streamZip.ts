import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { ImportValidationError } from "./shared";

const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_LOC_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CD_HEADER_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;
const MAX_EOCD_SEARCH = 65557; // 22 + 65535 max comment

export type StreamZipEntry = {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
};

export type StreamZipArchive = {
  entries: Map<string, StreamZipEntry>;
  openEntryStream: (name: string) => Promise<Readable>;
  readEntryString: (
    name: string,
    maxBytes: number,
    limitMessage?: string,
  ) => Promise<{ text: string; size: number }>;
  close: () => Promise<void>;
};

const isUnsafeEntryPath = (name: string): boolean => {
  if (!name || name.includes("\0") || name.includes("\\")) return true;
  if (name.startsWith("/")) return true;
  const parts = name.split("/");
  return parts.some((p) => p === "..");
};

const readExact = async (
  fh: fsp.FileHandle,
  length: number,
  position: number,
): Promise<Buffer> => {
  const buf = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await fh.read(
      buf,
      offset,
      length - offset,
      position + offset,
    );
    if (bytesRead <= 0) {
      throw new ImportValidationError("Truncated or corrupted backup archive");
    }
    offset += bytesRead;
  }
  return buf;
};

export const openStreamZip = async (
  filePath: string,
  maxEntries: number,
): Promise<StreamZipArchive> => {
  const fh = await fsp.open(filePath, "r");
  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (fileSize < 22) {
      throw new ImportValidationError("Invalid or empty ZIP archive");
    }

    const searchLen = Math.min(fileSize, MAX_EOCD_SEARCH);
    const tailPos = fileSize - searchLen;
    const tail = await readExact(fh, searchLen, tailPos);

    let eocdOffset = -1;
    for (let i = searchLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        const commentLen = tail.readUInt16LE(i + 20);
        if (i + 22 + commentLen === searchLen) {
          eocdOffset = i;
          break;
        }
      }
    }
    if (eocdOffset === -1) {
      throw new ImportValidationError(
        "Invalid backup archive (missing ZIP directory)",
      );
    }

    let entryCount = tail.readUInt16LE(eocdOffset + 10);
    let cdSize = tail.readUInt32LE(eocdOffset + 12);
    let cdOffset = tail.readUInt32LE(eocdOffset + 16);

    // Handle ZIP64 EOCD if sentinel values are present.
    if (
      entryCount === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff
    ) {
      const locAbsPos = tailPos + eocdOffset - 20;
      if (locAbsPos < 0) {
        throw new ImportValidationError("Invalid ZIP64 archive");
      }
      const loc = await readExact(fh, 20, locAbsPos);
      if (loc.readUInt32LE(0) !== ZIP64_EOCD_LOC_SIG) {
        throw new ImportValidationError("Invalid ZIP64 locator");
      }
      const z64Offset = Number(loc.readBigUInt64LE(8));
      const z64 = await readExact(fh, 56, z64Offset);
      if (z64.readUInt32LE(0) !== ZIP64_EOCD_SIG) {
        throw new ImportValidationError("Invalid ZIP64 directory record");
      }
      entryCount = Number(z64.readBigUInt64LE(32));
      cdSize = Number(z64.readBigUInt64LE(40));
      cdOffset = Number(z64.readBigUInt64LE(48));
    }

    if (entryCount > maxEntries) {
      throw new ImportValidationError(
        `Archive contains too many entries (max ${maxEntries})`,
      );
    }
    if (cdOffset + cdSize > fileSize || cdSize > 64 * 1024 * 1024) {
      throw new ImportValidationError("Invalid ZIP central directory bounds");
    }

    const cdBuf = await readExact(fh, cdSize, cdOffset);
    const entries = new Map<string, StreamZipEntry>();
    let pos = 0;

    for (let i = 0; i < entryCount; i++) {
      if (pos + 46 > cdSize || cdBuf.readUInt32LE(pos) !== CD_HEADER_SIG) {
        throw new ImportValidationError(
          "Corrupted ZIP central directory entry",
        );
      }
      const versionMadeBy = cdBuf.readUInt16LE(pos + 4);
      const flags = cdBuf.readUInt16LE(pos + 8);
      const compressionMethod = cdBuf.readUInt16LE(pos + 10);
      let compressedSize = cdBuf.readUInt32LE(pos + 20);
      let uncompressedSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const extAttr = cdBuf.readUInt32LE(pos + 38);
      let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

      const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
      if (headerEnd > cdSize) {
        throw new ImportValidationError(
          "Truncated ZIP central directory entry",
        );
      }

      if (flags & 0x1) {
        throw new ImportValidationError(
          "Encrypted ZIP archives are not supported",
        );
      }

      const name = cdBuf
        .subarray(pos + 46, pos + 46 + nameLen)
        .toString("utf8");
      if (isUnsafeEntryPath(name)) {
        throw new ImportValidationError(`Unsafe path in archive: ${name}`);
      }

      // Reject Unix symlinks.
      if (versionMadeBy >> 8 === 3) {
        const mode = (extAttr >>> 16) & 0o170000;
        if (mode === 0o120000) {
          throw new ImportValidationError(
            "Symbolic links are not allowed in backups",
          );
        }
      }

      // Parse ZIP64 extra field (0x0001) when needed.
      if (
        uncompressedSize === 0xffffffff ||
        compressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        let ep = pos + 46 + nameLen;
        const extraEnd = ep + extraLen;
        while (ep + 4 <= extraEnd) {
          const fieldId = cdBuf.readUInt16LE(ep);
          const fieldSize = cdBuf.readUInt16LE(ep + 2);
          ep += 4;
          if (fieldId === 0x0001 && ep + fieldSize <= extraEnd) {
            let zp = ep;
            if (uncompressedSize === 0xffffffff && zp + 8 <= ep + fieldSize) {
              uncompressedSize = Number(cdBuf.readBigUInt64LE(zp));
              zp += 8;
            }
            if (compressedSize === 0xffffffff && zp + 8 <= ep + fieldSize) {
              compressedSize = Number(cdBuf.readBigUInt64LE(zp));
              zp += 8;
            }
            if (localHeaderOffset === 0xffffffff && zp + 8 <= ep + fieldSize) {
              localHeaderOffset = Number(cdBuf.readBigUInt64LE(zp));
              zp += 8;
            }
            break;
          }
          ep += fieldSize;
        }
      }

      const isDirectory = name.endsWith("/");
      entries.set(name, {
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        isDirectory,
      });
      pos = headerEnd;
    }

    const openEntryStream = async (name: string): Promise<Readable> => {
      const entry = entries.get(name);
      if (!entry || entry.isDirectory) {
        throw new ImportValidationError(`Missing archive entry: ${name}`);
      }
      if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
        throw new ImportValidationError(
          `Unsupported compression method (${entry.compressionMethod}) for ${name}`,
        );
      }
      const lfh = await readExact(fh, 30, entry.localHeaderOffset);
      if (lfh.readUInt32LE(0) !== LOCAL_HEADER_SIG) {
        throw new ImportValidationError(
          `Corrupted local ZIP header for ${name}`,
        );
      }
      const lfhNameLen = lfh.readUInt16LE(26);
      const lfhExtraLen = lfh.readUInt16LE(28);
      const dataStart = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
      if (entry.compressedSize === 0) {
        return Readable.from([]);
      }
      const dataEnd = dataStart + entry.compressedSize - 1;
      if (dataEnd >= fileSize) {
        throw new ImportValidationError(`Truncated entry data for ${name}`);
      }
      const raw = fs.createReadStream(filePath, {
        start: dataStart,
        end: dataEnd,
        highWaterMark: 256 * 1024,
      });
      if (entry.compressionMethod === 0) {
        return raw;
      }
      const inflate = zlib.createInflateRaw({ chunkSize: 256 * 1024 });
      raw.on("error", (err) => inflate.destroy(err));
      inflate.on("close", () => {
        if (!raw.destroyed) raw.destroy();
      });
      raw.pipe(inflate);
      return inflate;
    };

    const readEntryString = async (
      name: string,
      maxBytes: number,
      limitMessage = "Archive entry exceeds maximum allowed size",
    ): Promise<{ text: string; size: number }> => {
      const stream = await openEntryStream(name);
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of stream) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.length;
          if (size > maxBytes) {
            stream.destroy();
            throw new ImportValidationError(limitMessage);
          }
          chunks.push(buf);
        }
      } catch (err) {
        if (!stream.destroyed) stream.destroy();
        throw err;
      }
      return { text: Buffer.concat(chunks).toString("utf8"), size };
    };

    return {
      entries,
      openEntryStream,
      readEntryString,
      close: async () => {
        await fh.close().catch(() => {});
      },
    };
  } catch (err) {
    await fh.close().catch(() => {});
    throw err;
  }
};
