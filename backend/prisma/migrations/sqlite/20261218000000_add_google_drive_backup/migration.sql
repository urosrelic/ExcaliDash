-- CreateTable
CREATE TABLE "GoogleDriveBackup" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "accountEmail" TEXT,
    "refreshTokenEncrypted" TEXT NOT NULL,
    "accessTokenEncrypted" TEXT,
    "accessTokenExpiresAt" DATETIME,
    "folderId" TEXT,
    "schedule" TEXT NOT NULL DEFAULT 'off',
    "includeHistory" BOOLEAN NOT NULL DEFAULT false,
    "retentionCount" INTEGER NOT NULL DEFAULT 5,
    "lastBackupAt" DATETIME,
    "lastBackupFileName" TEXT,
    "lastBackupSizeBytes" INTEGER,
    "lastBackupStatus" TEXT,
    "lastBackupError" TEXT,
    "needsReconnect" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GoogleDriveBackup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
