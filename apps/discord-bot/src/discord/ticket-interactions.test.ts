/* eslint-disable max-statements */

import { beforeEach, describe, expect, it, mock } from "bun:test";

import type { GuildTicket } from "@terryscord/db/prisma/generated/client";
import {
  ChannelType,
  Collection,
  DiscordAPIError,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from "discord.js";
import type { Guild, Interaction, OverwriteData } from "discord.js";

const settings = {
  archiveCategoryId: "archives",
  categoryId: "tickets",
  guildId: "guild",
};
const tickets = new Map<number, GuildTicket>();
const guildState = { configured: true };

const findTicket = (predicate: (ticket: GuildTicket) => boolean) =>
  [...tickets.values()].find(predicate) ?? null;

// oxlint-disable-next-line jest/require-hook
mock.module("@/i18n", () => ({ t: (key: string) => key }));
// oxlint-disable-next-line jest/require-hook
mock.module("@/integrations/ticket-persistence", () => ({
  attachTicketChannel: ({
    channelId,
    ticketId,
  }: {
    channelId: string;
    ticketId: number;
  }) => {
    Object.assign(tickets.get(ticketId) ?? {}, { channelId });
  },
  closeOrphanedTicket: (where: Partial<GuildTicket>) => {
    const ticket = findTicket(
      ({ channelId, id, status }) =>
        status === "OPEN" && (id === where.id || channelId === where.channelId)
    );
    return ticket
      ? Object.assign(ticket, { openKey: null, status: "CLOSED" })
      : null;
  },
  deleteTicket: (id: number) => tickets.delete(id),
  findOpenTicket: ({ guildId, userId }: { guildId: string; userId: string }) =>
    findTicket((ticket) => ticket.openKey === `${guildId}:${userId}`),
  findTicketByChannel: (channelId: string) =>
    findTicket((ticket) => ticket.channelId === channelId),
  getTicketSettings: () => (guildState.configured ? settings : null),
  reserveTicket: (input: {
    guildId: string;
    subject: string;
    userId: string;
  }) => {
    const openKey = `${input.guildId}:${input.userId}`;
    if (findTicket((ticket) => ticket.openKey === openKey)) {
      return null;
    }
    const ticket = {
      ...input,
      channelId: null,
      createdAt: new Date(),
      id: tickets.size + 1,
      openKey,
      status: "OPEN",
    } as GuildTicket;
    tickets.set(ticket.id, ticket);
    return ticket;
  },
  updateTicketStatus: ({
    status,
    ticketId,
  }: {
    status: GuildTicket["status"];
    ticketId: number;
  }) => {
    Object.assign(tickets.get(ticketId) ?? {}, { openKey: null, status });
  },
}));

const { handleTicketInteraction } = await import("./ticket-interactions");
const { handleTicketChannelDelete } =
  await import("@/integrations/ticket-service");

interface FakeChannel {
  delete: () => Promise<unknown>;
  edit: (options: Partial<FakeChannel> & { parent?: string }) => Promise<void>;
  id: string;
  parentId: string | null;
  permissionOverwrites: OverwriteData[];
  send: ReturnType<typeof mock>;
  type: ChannelType;
}

const createFakeGuild = () => {
  const channels = new Collection<string, FakeChannel>();
  let failSends = false;
  const sendDm = mock(async (_userId: string, _message: unknown) => {
    await Promise.resolve();
  });

  const addChannel = (
    id: string,
    type: ChannelType,
    parentId: string | null = null,
    permissionOverwrites: OverwriteData[] = []
  ) => {
    const channel: FakeChannel = {
      delete: async () => await channels.delete(id),
      edit: async (options) => {
        channel.parentId = options.parent ?? channel.parentId;
        channel.permissionOverwrites =
          options.permissionOverwrites ?? channel.permissionOverwrites;
        await Promise.resolve();
      },
      id,
      parentId,
      permissionOverwrites,
      send: mock(async () => {
        await Promise.resolve();
        if (failSends) {
          throw new Error("Missing Access");
        }
      }),
      type,
    };
    channels.set(id, channel);
    return channel;
  };

  addChannel("tickets", ChannelType.GuildCategory);
  addChannel("archives", ChannelType.GuildCategory);

  const guild = {
    channels: {
      cache: channels,
      create: async (options: {
        name: string;
        parent?: string;
        permissionOverwrites: OverwriteData[];
      }) =>
        await addChannel(
          `channel-${channels.size}`,
          ChannelType.GuildText,
          options.parent ?? null,
          options.permissionOverwrites
        ),
      fetch: async () => {
        await Promise.resolve();
        throw new DiscordAPIError(
          { code: RESTJSONErrorCodes.UnknownChannel, message: "Unknown" },
          RESTJSONErrorCodes.UnknownChannel,
          404,
          "GET",
          "",
          {}
        );
      },
    },
    client: { user: { id: "bot" }, users: { send: sendDm } },
    id: "guild",
    name: "Guild",
    roles: { everyone: { id: "everyone" } },
  };

  return {
    addChannel,
    channels,
    guild,
    sendDm,
    setFailSends: (value: boolean) => {
      failSends = value;
    },
    ticketChannels: () => [
      ...channels
        .filter((channel) => channel.type === ChannelType.GuildText)
        .values(),
    ],
  };
};

describe("ticket lifecycle", () => {
  let fake: ReturnType<typeof createFakeGuild>;

  const interact = async ({
    admin = false,
    channelId = "lobby",
    customId,
    kind = "button",
    userId = "user",
  }: {
    admin?: boolean;
    channelId?: string;
    customId: string;
    kind?: "button" | "modal";
    userId?: string;
  }) => {
    const replies: string[] = [];
    const reply = async ({
      embeds,
    }: {
      embeds: { data: { description: string } }[];
    }) => {
      replies.push(embeds[0]?.data.description ?? "");
      await Promise.resolve();
    };
    const interaction = {
      channelId,
      customId,
      deferReply: async () => {
        interaction.deferred = true;
        await Promise.resolve();
      },
      deferred: false,
      editReply: reply,
      fields: { getTextInputValue: (id: string) => id },
      guild: fake.guild,
      guildId: "guild",
      inCachedGuild: () => true,
      isButton: () => kind === "button",
      isModalSubmit: () => kind === "modal",
      member: {
        guild: fake.guild,
        id: userId,
        user: { tag: userId, username: userId },
      },
      memberPermissions: new PermissionsBitField(
        admin ? PermissionFlagsBits.Administrator : []
      ),
      reply,
      showModal: mock(),
      user: { id: userId },
    };
    const handled = await handleTicketInteraction(
      interaction as unknown as Interaction
    );
    return { handled, reply: replies.at(-1), showModal: interaction.showModal };
  };

  const open = async (userId = "user") =>
    await interact({ customId: "ticket:form", kind: "modal", userId });

  const openChannel = async (): Promise<FakeChannel> => {
    await open();
    const [channel] = fake.ticketChannels();
    if (!channel) {
      throw new Error("No ticket channel was created");
    }
    return channel;
  };

  const overwriteFor = (channel: FakeChannel, id: string) => {
    const overwrite = channel.permissionOverwrites.find(
      (entry) => entry.id === id
    );
    return overwrite
      ? {
          allow: new PermissionsBitField(overwrite.allow ?? []),
          deny: new PermissionsBitField(overwrite.deny ?? []),
        }
      : null;
  };

  beforeEach(() => {
    tickets.clear();
    guildState.configured = true;
    fake = createFakeGuild();
  });

  it("shows the form when the panel button is clicked", async () => {
    const { showModal } = await interact({ customId: "ticket:open" });
    expect(showModal).toHaveBeenCalledTimes(1);
  });

  it("ignores interactions of other features", async () => {
    const { handled } = await interact({ customId: "giveaway:enter:1" });
    expect(handled).toBe(false);
  });

  it("creates a private channel linked to the ticket", async () => {
    const channel = await openChannel();

    expect(tickets.get(1)).toMatchObject({
      channelId: channel.id,
      status: "OPEN",
      userId: "user",
    });
    expect(channel.parentId).toBe("tickets");
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(
      overwriteFor(channel, "everyone")?.deny.has(
        PermissionFlagsBits.ViewChannel
      )
    ).toBe(true);
    expect(
      overwriteFor(channel, "user")?.allow.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
      ])
    ).toBe(true);
  });

  it("refuses to open a ticket before setup", async () => {
    guildState.configured = false;
    const { reply } = await open();
    expect(reply).toBe("ticket.errors.notConfigured");
    expect(fake.ticketChannels()).toHaveLength(0);
  });

  it("creates a single ticket for simultaneous submissions", async () => {
    await Promise.all([open(), open()]);
    expect(fake.ticketChannels()).toHaveLength(1);

    const { reply } = await open();
    expect(reply).toBe("ticket.errors.alreadyOpen");
    await open("other-user");
    expect(fake.ticketChannels()).toHaveLength(2);
  });

  it("allows a new ticket when the previous channel was deleted", async () => {
    const channel = await openChannel();
    fake.channels.delete(channel.id);

    const { reply } = await open();
    expect(reply).toBe("ticket.success.opened");
    expect(tickets.get(1)?.status).toBe("CLOSED");
  });

  it("rolls back when the welcome message cannot be sent", async () => {
    fake.setFailSends(true);
    const { reply } = await open();

    expect(reply).toBe("ticket.errors.unexpected");
    expect(fake.ticketChannels()).toHaveLength(0);
    expect(tickets.size).toBe(0);
  });

  it("opens outside the category when it is full", async () => {
    for (let index = 0; index < 50; index += 1) {
      fake.addChannel(`voice-${index}`, ChannelType.GuildVoice, "tickets");
    }
    const channel = await openChannel();
    expect(channel.parentId).toBeNull();
  });

  it.each(["ticket:close", "ticket:archive"])(
    "rejects %s from a non-administrator",
    async (customId) => {
      const channel = await openChannel();
      const button = await interact({ channelId: channel.id, customId });
      const form = await interact({
        channelId: channel.id,
        customId: `${customId}-form`,
        kind: "modal",
      });

      expect(button.reply).toBe("ticket.errors.adminRequired");
      expect(button.showModal).not.toHaveBeenCalled();
      expect(form.reply).toBe("ticket.errors.adminRequired");
      expect(tickets.get(1)?.status).toBe("OPEN");
    }
  );

  it("makes a closed ticket read-only and lets the member open another", async () => {
    const channel = await openChannel();
    const close = async () =>
      await interact({
        admin: true,
        channelId: channel.id,
        customId: "ticket:close-form",
        kind: "modal",
      });
    const { reply } = await close();

    expect(reply).toBe("ticket.success.closed ticket.success.dmSent");
    expect(tickets.get(1)?.status).toBe("CLOSED");
    const user = overwriteFor(channel, "user");
    expect(user?.allow.has(PermissionFlagsBits.ViewChannel)).toBe(true);
    expect(user?.deny.has(PermissionFlagsBits.SendMessages)).toBe(true);

    const second = await close();
    expect(second.reply).toBe("ticket.errors.alreadyClosed");
    const reopened = await open();
    expect(reopened.reply).toBe("ticket.success.opened");
  });

  it.each([[[]], [["ticket:close-form"]]])(
    "archives a ticket for administrators only (after %p)",
    async (previousActions: string[]) => {
      const channel = await openChannel();
      const act = async (customId: string) =>
        await interact({
          admin: true,
          channelId: channel.id,
          customId,
          kind: "modal",
        });
      for (const customId of previousActions) {
        await act(customId);
      }
      const { reply } = await act("ticket:archive-form");

      expect(reply).toBe("ticket.success.archived ticket.success.dmSent");
      expect(tickets.get(1)?.status).toBe("ARCHIVED");
      expect(channel.parentId).toBe("archives");
      expect(overwriteFor(channel, "user")).toBeNull();

      const afterwards = await act("ticket:close-form");
      expect(afterwards.reply).toBe("ticket.errors.alreadyArchived");
    }
  );

  it("does nothing in a channel without a ticket", async () => {
    const { reply } = await interact({
      admin: true,
      customId: "ticket:close-form",
      kind: "modal",
    });
    expect(reply).toBe("ticket.errors.notTicketChannel");
  });

  it.each(["ticket:close", "ticket:archive"])(
    "asks an administrator for a reason on %s",
    async (customId) => {
      const { showModal } = await interact({ admin: true, customId });
      expect(showModal).toHaveBeenCalledTimes(1);
    }
  );

  it.each(["ticket:close-form", "ticket:archive-form"])(
    "sends the reason to the member and the channel on %s",
    async (customId) => {
      const channel = await openChannel();
      await interact({
        admin: true,
        channelId: channel.id,
        customId,
        kind: "modal",
      });

      const dm = fake.sendDm.mock.calls.at(0);
      expect(dm?.[0]).toBe("user");
      // The fake form returns each input's id as its value.
      expect(JSON.stringify(dm?.[1])).toContain("ticket:reason");
      expect(JSON.stringify(channel.send.mock.calls.at(-1))).toContain(
        "ticket:reason"
      );
    }
  );

  it("still closes the ticket when the member blocks DMs", async () => {
    const channel = await openChannel();
    fake.sendDm.mockRejectedValueOnce(new Error("Cannot send messages"));
    const { reply } = await interact({
      admin: true,
      channelId: channel.id,
      customId: "ticket:close-form",
      kind: "modal",
    });

    expect(reply).toBe("ticket.success.closed ticket.errors.dmFailed");
    expect(tickets.get(1)?.status).toBe("CLOSED");
  });

  it("tells the member once when an open ticket's channel is deleted", async () => {
    const channel = await openChannel();
    const event = {
      channelId: channel.id,
      guild: fake.guild as unknown as Guild,
    };
    await handleTicketChannelDelete(event);
    await handleTicketChannelDelete(event);

    expect(fake.sendDm).toHaveBeenCalledTimes(1);
    expect(tickets.get(1)?.status).toBe("CLOSED");
  });
});
