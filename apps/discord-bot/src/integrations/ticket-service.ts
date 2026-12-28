/* eslint-disable max-statements */

import type { GuildTicket } from "@terryscord/db/prisma/generated/client";
import {
  ChannelType,
  DiscordAPIError,
  OverwriteType,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
} from "discord.js";
import type {
  Guild,
  GuildBasedChannel,
  GuildMember,
  OverwriteData,
  TextChannel,
} from "discord.js";
import { log } from "evlog";

import {
  createTicketArchivedMessage,
  createTicketClosedMessage,
  createTicketDirectMessage,
  createTicketWelcomeMessage,
} from "@/discord/ticket-ui";
import { t } from "@/i18n";

import {
  attachTicketChannel,
  closeOrphanedTicket,
  deleteTicket,
  findOpenTicket,
  findTicketByChannel,
  getTicketSettings,
  reserveTicket,
  updateTicketStatus,
} from "./ticket-persistence";
import type { TicketTargetStatus } from "./ticket-persistence";

const CATEGORY_CHANNEL_LIMIT = 50;
const CHANNEL_NAME_MAX_LENGTH = 100;
// A reservation without a channel older than this was left by a crash.
const RESERVATION_TIMEOUT_MS = 60_000;

const READ_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
] as const;

const WRITE_PERMISSIONS = [
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
] as const;

const THREAD_PERMISSIONS = [
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.CreatePrivateThreads,
] as const;

/** Permissions the bot grants, or needs to create and lock ticket channels. */
export const TICKET_BOT_PERMISSIONS = [
  ...READ_PERMISSIONS,
  ...WRITE_PERMISSIONS,
  ...THREAD_PERMISSIONS,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageRoles,
] as const;

export type OpenTicketResult =
  | { channelId: string; type: "opened" }
  | { channelId: string | null; type: "alreadyOpen" }
  | { type: "notConfigured" };

export type TransitionTicketResult =
  | "alreadyArchived"
  | "alreadyClosed"
  | "busy"
  | "done"
  | "doneWithoutDm"
  | "notTicket";

const ticketsInTransition = new Set<string>();

// Administrators bypass overwrites, so they need no entry of their own.
const buildPermissionOverwrites = ({
  guild,
  status,
  userId,
}: {
  guild: Guild;
  status: GuildTicket["status"];
  userId: string;
}): OverwriteData[] => {
  const overwrites: OverwriteData[] = [
    {
      deny: [PermissionFlagsBits.ViewChannel],
      id: guild.roles.everyone.id,
      type: OverwriteType.Role,
    },
    {
      allow: [
        ...READ_PERMISSIONS,
        ...WRITE_PERMISSIONS,
        PermissionFlagsBits.ManageChannels,
      ],
      id: guild.client.user.id,
      type: OverwriteType.Member,
    },
  ];

  if (status === "OPEN") {
    overwrites.push({
      allow: [...READ_PERMISSIONS, ...WRITE_PERMISSIONS],
      id: userId,
      type: OverwriteType.Member,
    });
  }

  if (status === "CLOSED") {
    overwrites.push({
      allow: [...READ_PERMISSIONS],
      deny: [...WRITE_PERMISSIONS, ...THREAD_PERMISSIONS],
      id: userId,
      type: OverwriteType.Member,
    });
  }

  return overwrites;
};

const fetchChannel = async (
  guild: Guild,
  channelId: string
): Promise<GuildBasedChannel | null> => {
  const cachedChannel = guild.channels.cache.get(channelId);
  if (cachedChannel) {
    return cachedChannel;
  }

  try {
    return await guild.channels.fetch(channelId);
  } catch (error: unknown) {
    if (
      error instanceof DiscordAPIError &&
      error.code === RESTJSONErrorCodes.UnknownChannel
    ) {
      return null;
    }
    throw error;
  }
};

// A deleted or full category must not prevent the operation: undefined leaves
// a new channel uncategorized and an existing one where it is.
const resolveUsableCategoryId = (
  guild: Guild,
  categoryId: string | null | undefined
): string | undefined => {
  if (!categoryId) {
    return undefined;
  }

  const category = guild.channels.cache.get(categoryId);
  const childCount = guild.channels.cache.filter(
    (channel) => channel.parentId === categoryId
  ).size;
  if (
    category?.type === ChannelType.GuildCategory &&
    childCount < CATEGORY_CHANNEL_LIMIT
  ) {
    return category.id;
  }

  log.warn({
    categoryId,
    guildId: guild.id,
    message: "Ticket category is missing or full",
  });
  return undefined;
};

const isOpenTicketAlive = async (
  guild: Guild,
  ticket: GuildTicket
): Promise<boolean> => {
  if (!ticket.channelId) {
    return Date.now() - ticket.createdAt.getTime() < RESERVATION_TIMEOUT_MS;
  }

  return (await fetchChannel(guild, ticket.channelId)) !== null;
};

const reserveOrFindTicket = async ({
  member,
  subject,
}: {
  member: GuildMember;
  subject: string;
}): Promise<{ existing: GuildTicket | null; reserved: GuildTicket | null }> => {
  const owner = { guildId: member.guild.id, userId: member.id };
  const reserved = await reserveTicket({ ...owner, subject });
  if (reserved) {
    return { existing: null, reserved };
  }

  const existing = await findOpenTicket(owner);
  if (existing && (await isOpenTicketAlive(member.guild, existing))) {
    return { existing, reserved: null };
  }

  if (existing) {
    await closeOrphanedTicket({ id: existing.id });
  }
  return {
    existing: null,
    reserved: await reserveTicket({ ...owner, subject }),
  };
};

const createTicketChannel = async ({
  categoryId,
  member,
  ticketId,
}: {
  categoryId: string;
  member: GuildMember;
  ticketId: number;
}): Promise<TextChannel> => {
  const { guild } = member;
  return await guild.channels.create({
    name: `ticket-${String(ticketId).padStart(4, "0")}-${member.user.username}`.slice(
      0,
      CHANNEL_NAME_MAX_LENGTH
    ),
    parent: resolveUsableCategoryId(guild, categoryId),
    permissionOverwrites: buildPermissionOverwrites({
      guild,
      status: "OPEN",
      userId: member.id,
    }),
    reason: t("ticket.audit.open", { ticketId, userTag: member.user.tag }),
    topic: t("ticket.channel.topic", { ticketId, userId: member.id }),
    type: ChannelType.GuildText,
  });
};

const rollbackTicket = async ({
  channel,
  ticketId,
}: {
  channel: TextChannel | null;
  ticketId: number;
}): Promise<void> => {
  // The row goes first, so the channel deletion event finds no open ticket and
  // does not tell the member that an administrator deleted it.
  const steps = [() => deleteTicket(ticketId), () => channel?.delete()];
  for (const step of steps) {
    try {
      await step();
    } catch (error: unknown) {
      log.error({
        err: error,
        message: "Failed to roll back ticket creation",
        ticketId,
      });
    }
  }
};

export const openTicket = async ({
  description,
  member,
  subject,
}: {
  description: string;
  member: GuildMember;
  subject: string;
}): Promise<OpenTicketResult> => {
  const settings = await getTicketSettings(member.guild.id);
  if (!settings) {
    return { type: "notConfigured" };
  }

  const { existing, reserved } = await reserveOrFindTicket({ member, subject });
  if (!reserved) {
    return { channelId: existing?.channelId ?? null, type: "alreadyOpen" };
  }

  let channel: TextChannel | null = null;
  try {
    channel = await createTicketChannel({
      categoryId: settings.categoryId,
      member,
      ticketId: reserved.id,
    });
    await attachTicketChannel({
      channelId: channel.id,
      ticketId: reserved.id,
    });
    await channel.send(
      createTicketWelcomeMessage({
        description,
        subject,
        ticketId: reserved.id,
        userId: member.id,
      })
    );
  } catch (error: unknown) {
    await rollbackTicket({ channel, ticketId: reserved.id });
    throw error;
  }

  log.info({
    channelId: channel.id,
    guildId: member.guild.id,
    message: "Ticket opened",
    ticketId: reserved.id,
    userId: member.id,
  });
  return { channelId: channel.id, type: "opened" };
};

/** Returns false when the member cannot be reached, e.g. with DMs disabled. */
const notifyTicketOwner = async ({
  channelId,
  event,
  guild,
  reason,
  ticket,
}: {
  channelId: string;
  event: TicketTargetStatus | "DELETED";
  guild: Guild;
  reason: string | null;
  ticket: GuildTicket;
}): Promise<boolean> => {
  try {
    await guild.client.users.send(
      ticket.userId,
      createTicketDirectMessage({
        channelId,
        event,
        guildName: guild.name,
        reason,
        subject: ticket.subject,
        ticketId: ticket.id,
      })
    );
    return true;
  } catch (error: unknown) {
    log.warn({
      err: error,
      message: "Failed to send ticket direct message",
      ticketId: ticket.id,
      userId: ticket.userId,
    });
    return false;
  }
};

/** Closes the ticket of a channel deleted by hand and tells its member. */
export const handleTicketChannelDelete = async ({
  channelId,
  guild,
}: {
  channelId: string;
  guild: Guild;
}): Promise<void> => {
  const ticket = await closeOrphanedTicket({ channelId });
  if (ticket) {
    await notifyTicketOwner({
      channelId,
      event: "DELETED",
      guild,
      reason: null,
      ticket,
    });
  }
};

const announceTransition = async ({
  actorId,
  channel,
  reason,
  target,
}: {
  actorId: string;
  channel: TextChannel;
  reason: string;
  target: TicketTargetStatus;
}): Promise<void> => {
  try {
    await channel.send(
      target === "CLOSED"
        ? createTicketClosedMessage({ actorId, reason })
        : createTicketArchivedMessage({ actorId, reason })
    );
  } catch (error: unknown) {
    log.warn({
      channelId: channel.id,
      err: error,
      message: "Failed to announce ticket status change",
    });
  }
};

const applyTransition = async ({
  actorId,
  channelId,
  guild,
  reason,
  target,
}: {
  actorId: string;
  channelId: string;
  guild: Guild;
  reason: string;
  target: TicketTargetStatus;
}): Promise<TransitionTicketResult> => {
  const ticket = await findTicketByChannel(channelId);
  const channel = ticket ? await fetchChannel(guild, channelId) : null;
  if (!ticket || channel?.type !== ChannelType.GuildText) {
    return "notTicket";
  }
  if (ticket.status === "ARCHIVED") {
    return "alreadyArchived";
  }
  if (ticket.status === target) {
    return "alreadyClosed";
  }

  const settings =
    target === "ARCHIVED" ? await getTicketSettings(guild.id) : null;

  // Discord goes first: the edit is idempotent, so a failure on either side
  // leaves a ticket the admin can simply close or archive again.
  await channel.edit({
    parent: resolveUsableCategoryId(guild, settings?.archiveCategoryId),
    permissionOverwrites: buildPermissionOverwrites({
      guild,
      status: target,
      userId: ticket.userId,
    }),
    reason: t(
      target === "CLOSED" ? "ticket.audit.close" : "ticket.audit.archive",
      { actorId, ticketId: ticket.id }
    ),
  });
  await updateTicketStatus({ actorId, status: target, ticketId: ticket.id });
  await announceTransition({ actorId, channel, reason, target });
  const notified = await notifyTicketOwner({
    channelId,
    event: target,
    guild,
    reason,
    ticket,
  });

  log.info({
    actorId,
    channelId,
    guildId: guild.id,
    message: "Ticket status changed",
    status: target,
    ticketId: ticket.id,
  });
  return notified ? "done" : "doneWithoutDm";
};

/** Callers must check that the actor is an administrator. */
export const transitionTicket = async (options: {
  actorId: string;
  channelId: string;
  guild: Guild;
  reason: string;
  target: TicketTargetStatus;
}): Promise<TransitionTicketResult> => {
  const { channelId } = options;
  if (ticketsInTransition.has(channelId)) {
    return "busy";
  }

  ticketsInTransition.add(channelId);
  try {
    return await applyTransition(options);
  } finally {
    ticketsInTransition.delete(channelId);
  }
};
