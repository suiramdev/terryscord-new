/* eslint-disable max-statements */

import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import type {
  ChatInputCommandInteraction,
  GuildBasedChannel,
  GuildMember,
} from "discord.js";

import {
  replyToTicketInteraction,
  requireTicketAdmin,
  showTicketReasonForm,
  showTicketForm,
} from "@/discord/ticket-interactions";
import { createTicketPanelMessage } from "@/discord/ticket-ui";
import { t } from "@/i18n";
import { saveTicketSettings } from "@/integrations/ticket-persistence";
import { TICKET_BOT_PERMISSIONS } from "@/integrations/ticket-service";

import type { SlashCommand } from "./types";

const PANEL_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
] as const;

// Ticket channels replace the category overwrites, so the bot needs its
// permissions from its roles as well as inside each category.
const findMissingPermissions = ({
  botMember,
  categories,
  panelChannel,
}: {
  botMember: GuildMember;
  categories: GuildBasedChannel[];
  panelChannel: GuildBasedChannel;
}): string[] => [
  ...new Set([
    ...botMember.permissions.missing(TICKET_BOT_PERMISSIONS),
    ...categories.flatMap((category) =>
      category.permissionsFor(botMember).missing(TICKET_BOT_PERMISSIONS)
    ),
    ...panelChannel.permissionsFor(botMember).missing(PANEL_PERMISSIONS),
  ]),
];

const setupTickets = async (
  interaction: ChatInputCommandInteraction
): Promise<void> => {
  if (!interaction.inCachedGuild()) {
    await replyToTicketInteraction({
      interaction,
      message: t("ticket.errors.serverOnly", undefined, interaction.locale),
      tone: "error",
    });
    return;
  }
  if (!(await requireTicketAdmin(interaction))) {
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { guild, options } = interaction;
  const panelChannel = options.getChannel("channel", true, [
    ChannelType.GuildText,
  ]);
  const category = options.getChannel("category", true, [
    ChannelType.GuildCategory,
  ]);
  const archiveCategory = options.getChannel("archive-category", false, [
    ChannelType.GuildCategory,
  ]);

  const missingPermissions = findMissingPermissions({
    botMember: guild.members.me ?? (await guild.members.fetchMe()),
    categories: archiveCategory ? [category, archiveCategory] : [category],
    panelChannel,
  });
  if (missingPermissions.length > 0) {
    await replyToTicketInteraction({
      interaction,
      message: t(
        "ticket.errors.botPermissions",
        { permissions: missingPermissions.join(", ") },
        interaction.locale
      ),
      tone: "error",
    });
    return;
  }

  await saveTicketSettings({
    archiveCategoryId: archiveCategory?.id ?? null,
    categoryId: category.id,
    guildId: guild.id,
  });
  await panelChannel.send(createTicketPanelMessage());
  await replyToTicketInteraction({
    interaction,
    message: t(
      "ticket.success.setup",
      { channelId: panelChannel.id },
      interaction.locale
    ),
    tone: "success",
  });
};

const subcommandHandlers: Record<
  string,
  (interaction: ChatInputCommandInteraction) => Promise<void>
> = {
  archive: (interaction) =>
    showTicketReasonForm({ interaction, target: "ARCHIVED" }),
  close: (interaction) =>
    showTicketReasonForm({ interaction, target: "CLOSED" }),
  open: showTicketForm,
  setup: setupTickets,
};

// No default member permissions: everyone can run `open`, and the other
// subcommands check for administrators themselves.
export const ticketCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("ticket")
    .setDescription(t("commands.ticket.description"))
    .setDMPermission(false)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("open")
        .setDescription(t("commands.ticket.sub.open.description"))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("close")
        .setDescription(t("commands.ticket.sub.close.description"))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("archive")
        .setDescription(t("commands.ticket.sub.archive.description"))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("setup")
        .setDescription(t("commands.ticket.sub.setup.description"))
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription(t("commands.ticket.option.channel.description"))
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
        .addChannelOption((option) =>
          option
            .setName("category")
            .setDescription(t("commands.ticket.option.category.description"))
            .addChannelTypes(ChannelType.GuildCategory)
            .setRequired(true)
        )
        .addChannelOption((option) =>
          option
            .setName("archive-category")
            .setDescription(
              t("commands.ticket.option.archiveCategory.description")
            )
            .addChannelTypes(ChannelType.GuildCategory)
        )
    ),
  async execute(interaction): Promise<void> {
    await subcommandHandlers[interaction.options.getSubcommand(true)]?.(
      interaction
    );
  },
};
