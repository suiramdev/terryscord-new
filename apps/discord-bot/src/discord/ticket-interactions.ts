/* eslint-disable max-statements */

import { MessageFlags, PermissionFlagsBits } from "discord.js";
import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Interaction,
  ModalSubmitInteraction,
} from "discord.js";
import { log } from "evlog";

import { createMinimalEmbed } from "@/discord/embeds";
import type { BotEmbedTone } from "@/discord/embeds";
import { t } from "@/i18n";
import type { TranslationKey } from "@/i18n/fr";
import type { TicketTargetStatus } from "@/integrations/ticket-persistence";
import { openTicket, transitionTicket } from "@/integrations/ticket-service";
import type { TransitionTicketResult } from "@/integrations/ticket-service";

import {
  createTicketForm,
  createTicketReasonForm,
  TICKET_CUSTOM_IDS,
} from "./ticket-ui";

export type TicketInteraction =
  | ButtonInteraction
  | ChatInputCommandInteraction
  | ModalSubmitInteraction;

const TRANSITION_ERROR_KEYS: Record<
  Exclude<TransitionTicketResult, "done" | "doneWithoutDm">,
  TranslationKey
> = {
  alreadyArchived: "ticket.errors.alreadyArchived",
  alreadyClosed: "ticket.errors.alreadyClosed",
  busy: "ticket.errors.busy",
  notTicket: "ticket.errors.notTicketChannel",
};

export const replyToTicketInteraction = async ({
  interaction,
  message,
  tone,
}: {
  interaction: TicketInteraction;
  message: string;
  tone: BotEmbedTone;
}): Promise<void> => {
  const embeds = [createMinimalEmbed({ message, tone })];
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ embeds });
    return;
  }

  await interaction.reply({ embeds, flags: MessageFlags.Ephemeral });
};

const replyWithError = async (
  interaction: TicketInteraction,
  key: TranslationKey
): Promise<void> => {
  await replyToTicketInteraction({
    interaction,
    message: t(key, undefined, interaction.locale),
    tone: "error",
  });
};

export const requireTicketAdmin = async (
  interaction: TicketInteraction
): Promise<boolean> => {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    return true;
  }

  await replyWithError(interaction, "ticket.errors.adminRequired");
  return false;
};

/** Discord only accepts a form as the first response, so nothing is awaited before it. */
export const showTicketForm = async (
  interaction: ButtonInteraction | ChatInputCommandInteraction
): Promise<void> => {
  await interaction.showModal(createTicketForm());
};

export const showTicketReasonForm = async ({
  interaction,
  target,
}: {
  interaction: ButtonInteraction | ChatInputCommandInteraction;
  target: TicketTargetStatus;
}): Promise<void> => {
  if (await requireTicketAdmin(interaction)) {
    await interaction.showModal(createTicketReasonForm(target));
  }
};

const submitTicketReasonForm = async ({
  interaction,
  target,
}: {
  interaction: ModalSubmitInteraction;
  target: TicketTargetStatus;
}): Promise<void> => {
  if (!interaction.inCachedGuild()) {
    await replyWithError(interaction, "ticket.errors.serverOnly");
    return;
  }
  if (!interaction.channelId || !(await requireTicketAdmin(interaction))) {
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await transitionTicket({
    actorId: interaction.user.id,
    channelId: interaction.channelId,
    guild: interaction.guild,
    reason: interaction.fields.getTextInputValue(TICKET_CUSTOM_IDS.reasonInput),
    target,
  });
  if (result !== "done" && result !== "doneWithoutDm") {
    await replyWithError(interaction, TRANSITION_ERROR_KEYS[result]);
    return;
  }

  const messageKeys: TranslationKey[] = [
    target === "CLOSED" ? "ticket.success.closed" : "ticket.success.archived",
    result === "done" ? "ticket.success.dmSent" : "ticket.errors.dmFailed",
  ];
  await replyToTicketInteraction({
    interaction,
    message: messageKeys
      .map((key) => t(key, undefined, interaction.locale))
      .join(" "),
    tone: result === "done" ? "success" : "important",
  });
};

const submitTicketForm = async (
  interaction: ModalSubmitInteraction
): Promise<void> => {
  if (!interaction.inCachedGuild()) {
    await replyWithError(interaction, "ticket.errors.serverOnly");
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await openTicket({
    description: interaction.fields.getTextInputValue(
      TICKET_CUSTOM_IDS.descriptionInput
    ),
    member: interaction.member,
    subject: interaction.fields.getTextInputValue(
      TICKET_CUSTOM_IDS.subjectInput
    ),
  });

  if (result.type === "notConfigured") {
    await replyWithError(interaction, "ticket.errors.notConfigured");
    return;
  }
  if (!result.channelId) {
    await replyWithError(interaction, "ticket.errors.creationPending");
    return;
  }

  const opened = result.type === "opened";
  await replyToTicketInteraction({
    interaction,
    message: t(
      opened ? "ticket.success.opened" : "ticket.errors.alreadyOpen",
      { channelId: result.channelId },
      interaction.locale
    ),
    tone: opened ? "success" : "error",
  });
};

const resolveTicketFormHandler = (
  interaction: ModalSubmitInteraction
): (() => Promise<void>) | null => {
  switch (interaction.customId) {
    case TICKET_CUSTOM_IDS.form: {
      return () => submitTicketForm(interaction);
    }
    case TICKET_CUSTOM_IDS.closeForm: {
      return () => submitTicketReasonForm({ interaction, target: "CLOSED" });
    }
    case TICKET_CUSTOM_IDS.archiveForm: {
      return () => submitTicketReasonForm({ interaction, target: "ARCHIVED" });
    }
    default: {
      return null;
    }
  }
};

const resolveTicketHandler = (
  interaction: Interaction
): (() => Promise<void>) | null => {
  if (interaction.isModalSubmit()) {
    return resolveTicketFormHandler(interaction);
  }
  if (!interaction.isButton()) {
    return null;
  }

  switch (interaction.customId) {
    case TICKET_CUSTOM_IDS.open: {
      return () => showTicketForm(interaction);
    }
    case TICKET_CUSTOM_IDS.close: {
      return () => showTicketReasonForm({ interaction, target: "CLOSED" });
    }
    case TICKET_CUSTOM_IDS.archive: {
      return () => showTicketReasonForm({ interaction, target: "ARCHIVED" });
    }
    default: {
      return null;
    }
  }
};

/** Handles ticket buttons and forms. Returns false for anything else. */
export const handleTicketInteraction = async (
  interaction: Interaction
): Promise<boolean> => {
  const handler = resolveTicketHandler(interaction);
  if (!handler) {
    return false;
  }

  try {
    await handler();
  } catch (error: unknown) {
    log.error({
      channelId: interaction.channelId,
      err: error,
      guildId: interaction.guildId,
      interactionId: interaction.id,
      message: "Ticket interaction failed",
      userId: interaction.user.id,
    });

    try {
      await replyWithError(
        interaction as ButtonInteraction | ModalSubmitInteraction,
        "ticket.errors.unexpected"
      );
    } catch (replyError: unknown) {
      log.error({
        err: replyError,
        message: "Failed to send ticket error response",
      });
    }
  }
  return true;
};
