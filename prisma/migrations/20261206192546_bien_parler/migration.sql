-- CreateTable
CREATE TABLE "OralSession" (
    "id" TEXT NOT NULL,
    "childId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "score" INTEGER,
    "wpm" INTEGER,
    "fillers" INTEGER NOT NULL DEFAULT 0,
    "seconds" INTEGER NOT NULL DEFAULT 0,
    "day" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OralSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OralSession_childId_createdAt_idx" ON "OralSession"("childId", "createdAt");

-- AddForeignKey
ALTER TABLE "OralSession" ADD CONSTRAINT "OralSession_childId_fkey" FOREIGN KEY ("childId") REFERENCES "Child"("id") ON DELETE CASCADE ON UPDATE CASCADE;
