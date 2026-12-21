import { Client, GatewayIntentBits, Partials } from "discord.js";

export const createDiscordClient = () =>
  new Client({
    allowedMentions: {
      repliedUser: false,
    },
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.GuildMember, Partials.User],
  });
