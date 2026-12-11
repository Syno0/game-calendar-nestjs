-- Une notification retirée de la cloche est masquée, plus effacée : sa ligne
-- garde la `dedupeKey` qui empêche la passe horaire de la recréer.
ALTER TABLE "Notification" ADD COLUMN "dismissedAt" TIMESTAMP(3);
