-- Alertes par e-mail : réglage global et par jeu, actifs par défaut.
ALTER TABLE "User" ADD COLUMN "emailNotifications" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "lastEmailAt" TIMESTAMP(3);

ALTER TABLE "Favorite" ADD COLUMN "emailNotifications" BOOLEAN NOT NULL DEFAULT true;

-- Les notifications déjà écrites prennent `skipped` : elles ont été vues dans
-- la cloche, les envoyer d'un coup à l'ouverture des e-mails ferait un premier
-- message plein de nouvelles périmées. Seules les suivantes partent.
ALTER TABLE "Notification" ADD COLUMN "emailStatus" TEXT NOT NULL DEFAULT 'skipped';
ALTER TABLE "Notification" ALTER COLUMN "emailStatus" SET DEFAULT 'pending';
CREATE INDEX "Notification_emailStatus_idx" ON "Notification"("emailStatus");

CREATE TABLE "EmailUsage" (
    "day" DATE NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "EmailUsage_pkey" PRIMARY KEY ("day")
);
