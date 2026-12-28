import type {
  GuildTicket,
  GuildTicketSetting,
} from "@terryscord/db/prisma/generated/client";

export type TicketTargetStatus = "ARCHIVED" | "CLOSED";

const UNIQUE_CONSTRAINT_ERROR_CODE = "P2002";

// Imported lazily, like the other integrations, so the bot can load its
// commands without a database configured.
const loadPrismaClient = async () => {
  const databaseModule = await import("@terryscord/db");
  return databaseModule.default;
};

const buildOpenKey = (guildId: string, userId: string): string =>
  `${guildId}:${userId}`;

const isUniqueConstraintError = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  error.code === UNIQUE_CONSTRAINT_ERROR_CODE;

export const getTicketSettings = async (
  guildId: string
): Promise<GuildTicketSetting | null> => {
  const prisma = await loadPrismaClient();
  return await prisma.guildTicketSetting.findUnique({ where: { guildId } });
};

export const saveTicketSettings = async ({
  archiveCategoryId,
  categoryId,
  guildId,
}: {
  archiveCategoryId: string | null;
  categoryId: string;
  guildId: string;
}): Promise<void> => {
  const prisma = await loadPrismaClient();
  await prisma.guildTicketSetting.upsert({
    create: { archiveCategoryId, categoryId, guildId },
    update: { archiveCategoryId, categoryId },
    where: { guildId },
  });
};

/** Returns null when the member already has an open ticket in the guild. */
export const reserveTicket = async ({
  guildId,
  subject,
  userId,
}: {
  guildId: string;
  subject: string;
  userId: string;
}): Promise<GuildTicket | null> => {
  const prisma = await loadPrismaClient();
  try {
    return await prisma.guildTicket.create({
      data: {
        guildId,
        openKey: buildOpenKey(guildId, userId),
        subject,
        userId,
      },
    });
  } catch (error: unknown) {
    if (isUniqueConstraintError(error)) {
      return null;
    }
    throw error;
  }
};

export const findOpenTicket = async ({
  guildId,
  userId,
}: {
  guildId: string;
  userId: string;
}): Promise<GuildTicket | null> => {
  const prisma = await loadPrismaClient();
  return await prisma.guildTicket.findUnique({
    where: { openKey: buildOpenKey(guildId, userId) },
  });
};

export const findTicketByChannel = async (
  channelId: string
): Promise<GuildTicket | null> => {
  const prisma = await loadPrismaClient();
  return await prisma.guildTicket.findUnique({ where: { channelId } });
};

export const attachTicketChannel = async ({
  channelId,
  ticketId,
}: {
  channelId: string;
  ticketId: number;
}): Promise<void> => {
  const prisma = await loadPrismaClient();
  await prisma.guildTicket.update({
    data: { channelId },
    where: { id: ticketId },
  });
};

export const deleteTicket = async (ticketId: number): Promise<void> => {
  const prisma = await loadPrismaClient();
  await prisma.guildTicket.deleteMany({ where: { id: ticketId } });
};

export const updateTicketStatus = async ({
  actorId,
  status,
  ticketId,
}: {
  actorId: string;
  status: TicketTargetStatus;
  ticketId: number;
}): Promise<void> => {
  const prisma = await loadPrismaClient();
  const now = new Date();
  await prisma.guildTicket.update({
    data: {
      openKey: null,
      status,
      ...(status === "CLOSED"
        ? { closedAt: now, closedByUserId: actorId }
        : { archivedAt: now, archivedByUserId: actorId }),
    },
    where: { id: ticketId },
  });
};

/** Closes an open ticket whose channel no longer exists. Returns it, or null if none was open. */
export const closeOrphanedTicket = async (
  where: { channelId: string } | { id: number }
): Promise<GuildTicket | null> => {
  const prisma = await loadPrismaClient();
  const [ticket] = await prisma.guildTicket.updateManyAndReturn({
    data: { closedAt: new Date(), openKey: null, status: "CLOSED" },
    where: { ...where, status: "OPEN" },
  });
  return ticket ?? null;
};
