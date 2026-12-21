import { beforeEach, describe, expect, it, mock } from "bun:test";

import { ChannelType, Collection } from "discord.js";
import type { Client, GuildMember } from "discord.js";

// oxlint-disable-next-line jest/require-hook
mock.module("@/i18n", () => ({
  t: (key: string) => key,
}));
// oxlint-disable-next-line jest/require-hook
mock.module("@/integrations/captcha-image", () => ({
  generateCaptchaImage: async () => await Buffer.alloc(0),
}));
// oxlint-disable-next-line jest/require-hook
mock.module("@/integrations/captcha-session-state", () => ({
  deletePersistedCaptchaSessionState: mock(),
  getPersistedCaptchaSessionState: mock(),
  upsertPersistedCaptchaSessionState: mock(),
}));
// oxlint-disable-next-line jest/require-hook
mock.module("@/integrations/captcha-settings", () => ({
  getGuildCaptchaSettings: async () => await {},
}));

const { cleanupOrphanedVerificationChannels, createVerificationChannel } =
  await import("./guild-member-add");

const CATEGORY_ID = "1475617553740206282";
const DISCORD_CATEGORY_CHANNEL_LIMIT = 50;

interface FakeChannel {
  deletable: boolean;
  delete: () => Promise<void>;
  id: string;
  name: string;
  parentId: string | null;
  permissionOverwrites: { cache: Collection<string, unknown> };
  position: number;
  topic: string | null;
  type: ChannelType;
}

interface FakeChannelInput {
  name?: string;
  parentId?: string | null;
  topic?: string | null;
  type?: ChannelType;
}

const createFakeGuild = ({ canCreateCategory = true } = {}) => {
  const channels = new Collection<string, FakeChannel>();
  let nextId = 0;

  const addChannel = ({
    name = "channel",
    parentId = null,
    topic = null,
    type = ChannelType.GuildText,
  }: FakeChannelInput) => {
    nextId += 1;
    const id =
      type === ChannelType.GuildCategory && nextId === 1
        ? CATEGORY_ID
        : `channel-${nextId}`;
    const channel: FakeChannel = {
      deletable: true,
      delete: async () => {
        await channels.delete(id);
      },
      id,
      name,
      parentId,
      permissionOverwrites: { cache: new Collection() },
      position: 0,
      topic,
      type,
    };
    channels.set(id, channel);
    return channel;
  };

  const create = async ({
    name,
    parent,
    topic,
    type,
  }: {
    name: string;
    parent?: string;
    topic?: string;
    type: ChannelType;
  }) => {
    if (type === ChannelType.GuildCategory && !canCreateCategory) {
      throw new Error("Missing Permissions");
    }
    const parentId = parent ?? null;
    const childCount = channels.filter(
      (channel) => channel.parentId === parentId
    ).size;
    if (parentId && childCount >= DISCORD_CATEGORY_CHANNEL_LIMIT) {
      throw new Error("Maximum number of channels in category reached (50)");
    }
    return await addChannel({ name, parentId, topic, type });
  };

  addChannel({ name: "Vérification", type: ChannelType.GuildCategory });

  const guild = {
    channels: { cache: channels, create, fetch: async () => await channels },
    id: "guild-1",
    members: { me: { id: "bot" } },
    roles: { everyone: { id: "everyone" } },
  };

  const fillCategory = (parentId: string, topicPrefix?: string) => {
    for (let index = 0; index < DISCORD_CATEGORY_CHANNEL_LIMIT; index += 1) {
      addChannel({
        parentId,
        topic: topicPrefix ? `${topicPrefix}-${index}` : null,
      });
    }
  };

  return { addChannel, channels, fillCategory, guild };
};

const settings = {
  allowAdminAccess: false,
  captchaCategoryId: CATEGORY_ID,
  channelNameFormat: "verif-{username}",
};

const createMember = (guild: unknown) =>
  ({
    guild,
    id: "member-1",
    user: { tag: "member#0001", username: "member" },
  }) as unknown as GuildMember;

const createChannelFor = async (guild: unknown) =>
  (await createVerificationChannel({
    debugEnabled: false,
    member: createMember(guild),
    settings: settings as never,
    source: "guildMemberAdd",
  })) as unknown as FakeChannel;

describe("createVerificationChannel", () => {
  let fake: ReturnType<typeof createFakeGuild>;

  beforeEach(() => {
    fake = createFakeGuild();
  });

  it("creates the channel in the category when it has 49 channels", async () => {
    for (let index = 0; index < 49; index += 1) {
      fake.addChannel({ parentId: CATEGORY_ID });
    }

    const channel = await createChannelFor(fake.guild);

    expect(channel.parentId).toBe(CATEGORY_ID);
  });

  it("frees orphaned channels and stays in the category when it is full", async () => {
    fake.fillCategory(CATEGORY_ID, "captcha-verification:gone");

    const channel = await createChannelFor(fake.guild);

    expect(channel.parentId).toBe(CATEGORY_ID);
  });

  it("creates an overflow category when the category stays full", async () => {
    fake.fillCategory(CATEGORY_ID);

    const channel = await createChannelFor(fake.guild);
    const overflow = fake.channels.get(String(channel.parentId));

    expect(channel.parentId).not.toBe(CATEGORY_ID);
    expect(overflow?.type).toBe(ChannelType.GuildCategory);
    expect(overflow?.name).toBe("Vérification");
  });

  it("reuses an overflow category that still has room", async () => {
    fake.fillCategory(CATEGORY_ID);
    const overflow = fake.addChannel({
      name: "Vérification",
      type: ChannelType.GuildCategory,
    });

    const channel = await createChannelFor(fake.guild);

    expect(channel.parentId).toBe(overflow.id);
  });

  it("still creates the channel without category as a last resort", async () => {
    fake = createFakeGuild({ canCreateCategory: false });
    fake.fillCategory(CATEGORY_ID);

    const channel = await createChannelFor(fake.guild);

    expect(channel.parentId).toBeNull();
  });
});

describe("cleanupOrphanedVerificationChannels", () => {
  it("deletes verification channels without an active session and keeps others", async () => {
    const fake = createFakeGuild();
    const orphan = fake.addChannel({
      parentId: CATEGORY_ID,
      topic: "captcha-verification:left-member",
    });
    const regular = fake.addChannel({ topic: "general chat" });
    const client = {
      guilds: { cache: new Map([[fake.guild.id, fake.guild]]) },
    } as unknown as Client<true>;

    await cleanupOrphanedVerificationChannels(client);

    expect(fake.channels.has(orphan.id)).toBe(false);
    expect(fake.channels.has(regular.id)).toBe(true);
  });
});
