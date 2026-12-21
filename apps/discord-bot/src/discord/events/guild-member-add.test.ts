import { beforeEach, describe, expect, it, mock } from "bun:test";

import { ChannelType } from "discord.js";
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
  parentId: string | null;
  topic: string | null;
  type: ChannelType;
}

const createFakeGuild = () => {
  const channels = new Map<string, FakeChannel>();
  let nextId = 0;

  const addChannel = (topic: string | null, parentId: string | null) => {
    nextId += 1;
    const id = `channel-${nextId}`;
    const channel: FakeChannel = {
      deletable: true,
      delete: async () => {
        await channels.delete(id);
      },
      id,
      parentId,
      topic,
      type: ChannelType.GuildText,
    };
    channels.set(id, channel);
    return channel;
  };

  const guild = {
    channels: {
      cache: channels,
      create: async ({ parent, topic }: { parent?: string; topic: string }) => {
        const parentId = parent ?? null;
        const childCount = [...channels.values()].filter(
          (channel) => channel.parentId === parentId
        ).length;
        if (parentId && childCount >= DISCORD_CATEGORY_CHANNEL_LIMIT) {
          throw new Error(
            "Maximum number of channels in category reached (50)"
          );
        }
        return await addChannel(topic, parentId);
      },
      fetch: async () => await channels,
    },
    id: "guild-1",
    members: { me: { id: "bot" } },
    roles: { everyone: { id: "everyone" } },
  };

  return { addChannel, channels, guild };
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

describe("createVerificationChannel", () => {
  let fake: ReturnType<typeof createFakeGuild>;

  beforeEach(() => {
    fake = createFakeGuild();
  });

  it("creates the channel in the category when it has 49 channels", async () => {
    for (let index = 0; index < 49; index += 1) {
      fake.addChannel(null, CATEGORY_ID);
    }

    const channel = (await createVerificationChannel({
      debugEnabled: false,
      member: createMember(fake.guild),
      settings: settings as never,
      source: "guildMemberAdd",
    })) as unknown as FakeChannel;

    expect(channel.parentId).toBe(CATEGORY_ID);
  });

  it("frees orphaned channels and stays in the category when it is full", async () => {
    for (let index = 0; index < 50; index += 1) {
      fake.addChannel(`captcha-verification:gone-${index}`, CATEGORY_ID);
    }

    const channel = (await createVerificationChannel({
      debugEnabled: false,
      member: createMember(fake.guild),
      settings: settings as never,
      source: "guildMemberAdd",
    })) as unknown as FakeChannel;

    expect(channel.parentId).toBe(CATEGORY_ID);
  });

  it("never creates the channel at the root when the category stays full", async () => {
    for (let index = 0; index < 50; index += 1) {
      fake.addChannel(null, CATEGORY_ID);
    }

    await expect(
      createVerificationChannel({
        debugEnabled: false,
        member: createMember(fake.guild),
        settings: settings as never,
        source: "guildMemberAdd",
      })
    ).rejects.toThrow();

    const rootChannels = [...fake.channels.values()].filter(
      (channel) => channel.parentId === null
    );
    expect(rootChannels).toHaveLength(0);
  });
});

describe("cleanupOrphanedVerificationChannels", () => {
  it("deletes verification channels without an active session and keeps others", async () => {
    const fake = createFakeGuild();
    const orphan = fake.addChannel(
      "captcha-verification:left-member",
      CATEGORY_ID
    );
    const regular = fake.addChannel("general chat", null);
    const client = {
      guilds: { cache: new Map([[fake.guild.id, fake.guild]]) },
    } as unknown as Client<true>;

    await cleanupOrphanedVerificationChannels(client);

    expect(fake.channels.has(orphan.id)).toBe(false);
    expect(fake.channels.has(regular.id)).toBe(true);
  });
});
