-- CreateTable
CREATE TABLE "GoogleDriveBackup" (
    "userId" TEXT NOT NULL,
    "accountEmail" TEXT,
    "refreshTokenEncrypted" TEXT NOT NULL,
    "accessTokenEncrypted" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "folderId" TEXT,
    "schedule" TEXT NOT NULL DEFAULT 'off',
    "includeHistory" BOOLEAN NOT NULL DEFAULT false,
    "retentionCount" INTEGER NOT NULL DEFAULT 5,
    "lastBackupAt" TIMESTAMP(3),
    "lastBackupFileName" TEXT,
    "lastBackupSizeBytes" INTEGER,
    "lastBackupStatus" TEXT,
    "lastBackupError" TEXT,
    "needsReconnect" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleDriveBackup_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "GoogleDriveBackup" ADD CONSTRAINT "GoogleDriveBackup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
