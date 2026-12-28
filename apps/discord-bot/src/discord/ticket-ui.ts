import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { MessageCreateOptions } from "discord.js";

import { createMinimalEmbed } from "@/discord/embeds";
import { t } from "@/i18n";
import type { TicketTargetStatus } from "@/integrations/ticket-persistence";

export const TICKET_CUSTOM_IDS = {
  archive: "ticket:archive",
  archiveForm: "ticket:archive-form",
  close: "ticket:close",
  closeForm: "ticket:close-form",
  descriptionInput: "ticket:description",
  form: "ticket:form",
  open: "ticket:open",
  reasonInput: "ticket:reason",
  subjectInput: "ticket:subject",
} as const;

const SUBJECT_MAX_LENGTH = 100;
const DESCRIPTION_MAX_LENGTH = 1000;
const REASON_MAX_LENGTH = 1000;

const createCloseButton = (): ButtonBuilder =>
  new ButtonBuilder()
    .setCustomId(TICKET_CUSTOM_IDS.close)
    .setLabel(t("ticket.button.close"))
    .setStyle(ButtonStyle.Danger);

const createArchiveButton = (): ButtonBuilder =>
  new ButtonBuilder()
    .setCustomId(TICKET_CUSTOM_IDS.archive)
    .setLabel(t("ticket.button.archive"))
    .setStyle(ButtonStyle.Secondary);

const createButtonRow = (
  ...buttons: ButtonBuilder[]
): ActionRowBuilder<ButtonBuilder> =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

export const createTicketPanelMessage = (): MessageCreateOptions => ({
  components: [
    createButtonRow(
      new ButtonBuilder()
        .setCustomId(TICKET_CUSTOM_IDS.open)
        .setLabel(t("ticket.button.open"))
        .setStyle(ButtonStyle.Primary)
    ),
  ],
  embeds: [
    createMinimalEmbed({
      message: t("ticket.panel.description"),
      tone: "info",
    }).setTitle(t("ticket.panel.title")),
  ],
});

export const createTicketForm = (): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(TICKET_CUSTOM_IDS.form)
    .setTitle(t("ticket.form.title"))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(t("ticket.form.subject"))
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(TICKET_CUSTOM_IDS.subjectInput)
            .setStyle(TextInputStyle.Short)
            .setMaxLength(SUBJECT_MAX_LENGTH)
            .setRequired(true)
        ),
      new LabelBuilder()
        .setLabel(t("ticket.form.description"))
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(TICKET_CUSTOM_IDS.descriptionInput)
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(DESCRIPTION_MAX_LENGTH)
            .setRequired(true)
        )
    );

export const createTicketReasonForm = (
  target: TicketTargetStatus
): ModalBuilder => {
  const closing = target === "CLOSED";
  return new ModalBuilder()
    .setCustomId(
      closing ? TICKET_CUSTOM_IDS.closeForm : TICKET_CUSTOM_IDS.archiveForm
    )
    .setTitle(
      t(closing ? "ticket.form.closeTitle" : "ticket.form.archiveTitle")
    )
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(t("ticket.form.reason"))
        .setDescription(t("ticket.form.reasonHelp"))
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(TICKET_CUSTOM_IDS.reasonInput)
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(REASON_MAX_LENGTH)
            .setRequired(true)
        )
    );
};

export const createTicketWelcomeMessage = ({
  description,
  subject,
  ticketId,
  userId,
}: {
  description: string;
  subject: string;
  ticketId: number;
  userId: string;
}): MessageCreateOptions => ({
  allowedMentions: { users: [userId] },
  components: [createButtonRow(createCloseButton(), createArchiveButton())],
  content: t("ticket.message.welcome", { userId }),
  embeds: [
    createMinimalEmbed({ message: description, tone: "info" })
      .setTitle(subject)
      .setFooter({ text: t("ticket.message.footer", { ticketId }) }),
  ],
});

export const createTicketClosedMessage = ({
  actorId,
  reason,
}: {
  actorId: string;
  reason: string;
}): MessageCreateOptions => ({
  components: [createButtonRow(createArchiveButton())],
  embeds: [
    createMinimalEmbed({
      message: t("ticket.message.closed", { actorId }),
      tone: "important",
    }).addFields({ name: t("ticket.field.reason"), value: reason }),
  ],
});

export const createTicketArchivedMessage = ({
  actorId,
  reason,
}: {
  actorId: string;
  reason: string;
}): MessageCreateOptions => ({
  embeds: [
    createMinimalEmbed({
      message: t("ticket.message.archived", { actorId }),
      tone: "important",
    }).addFields({ name: t("ticket.field.reason"), value: reason }),
  ],
});

const DIRECT_MESSAGE_KEYS = {
  ARCHIVED: "ticket.dm.archived",
  CLOSED: "ticket.dm.closed",
  DELETED: "ticket.dm.deleted",
} as const;

/** The reason is null when the channel was deleted by hand, outside the bot. */
export const createTicketDirectMessage = ({
  channelId,
  event,
  guildName,
  reason,
  subject,
  ticketId,
}: {
  channelId: string;
  event: TicketTargetStatus | "DELETED";
  guildName: string;
  reason: string | null;
  subject: string;
  ticketId: number;
}): MessageCreateOptions => {
  const embed = createMinimalEmbed({
    message: t(DIRECT_MESSAGE_KEYS[event], { channelId, guildName }),
    tone: "important",
  })
    .setTitle(subject)
    .setFooter({ text: t("ticket.message.footer", { ticketId }) });

  return {
    embeds: [
      reason
        ? embed.addFields({ name: t("ticket.field.reason"), value: reason })
        : embed,
    ],
  };
};
