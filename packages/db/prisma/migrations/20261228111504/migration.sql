-- CreateEnum
CREATE TYPE "guild_ticket_status" AS ENUM ('OPEN', 'CLOSED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "guild_ticket_setting" (
    "guildId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "archiveCategoryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guild_ticket_setting_pkey" PRIMARY KEY ("guildId")
);

-- CreateTable
CREATE TABLE "guild_ticket" (
    "id" SERIAL NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" "guild_ticket_status" NOT NULL DEFAULT 'OPEN',
    "channelId" TEXT,
    "openKey" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "archivedAt" TIMESTAMP(3),
    "archivedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guild_ticket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "guild_ticket_channelId_key" ON "guild_ticket"("channelId");

-- CreateIndex
CREATE UNIQUE INDEX "guild_ticket_openKey_key" ON "guild_ticket"("openKey");
