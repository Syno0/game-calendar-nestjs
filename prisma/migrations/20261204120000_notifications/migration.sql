-- La référence de la passe des notifications, posée favori par favori. Toutes
-- nulles au départ : la première passe les remplit sans rien signaler.
ALTER TABLE "Favorite" ADD COLUMN "watchedAt" TIMESTAMP(3);
ALTER TABLE "Favorite" ADD COLUMN "watchedReleaseAt" TIMESTAMP(3);
ALTER TABLE "Favorite" ADD COLUMN "watchedDateLabel" TEXT;
ALTER TABLE "Favorite" ADD COLUMN "watchedPrecision" TEXT;
ALTER TABLE "Favorite" ADD COLUMN "watchedStatus" TEXT;
ALTER TABLE "Favorite" ADD COLUMN "watchedMetacritic" INTEGER;

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "igdbGameId" INTEGER NOT NULL,
    "gameName" TEXT NOT NULL,
    "coverUrl" TEXT,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Notification_userId_dedupeKey_key" ON "Notification"("userId", "dedupeKey");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
