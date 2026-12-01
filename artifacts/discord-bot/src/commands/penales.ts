import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Message,
} from "discord.js";
import { logger } from "../lib/logger";

type Direction = "left" | "center" | "right";

interface PenalesMatch {
  matchId: string;
  channelId: string;
  messageId: string;
  shooterId: string;
  keeperId: string;
  shooterChoice?: Direction;
  keeperChoice?: Direction;
  expiresAt: number;
  timer: NodeJS.Timeout;
  resolved: boolean;
}

const activeMatches = new Map<string, PenalesMatch>();

const DIRECTION_LABEL: Record<Direction, string> = {
  left: "⬅️ Izquierda",
  center: "⬆️ Centro",
  right: "➡️ Derecha",
};

const CHOICE_TIMEOUT_MS = 15_000;

export const data = new SlashCommandBuilder()
  .setName("penales")
  .setDescription("Jugá un 1v1 de penales a una sola ronda (15s para elegir).")
  .addUserOption((option) =>
    option
      .setName("usuario")
      .setDescription("Rival para el 1v1")
      .setRequired(true),
  );

function buildOpenPanelComponents(matchId: string, disabled = false) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`penales_open_shooter_${matchId}`)
        .setLabel("⚽ Elegir (Tirador)")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`penales_open_keeper_${matchId}`)
        .setLabel("🧤 Elegir (Portero)")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
    ),
  ];
}

function buildDirectionComponents(
  matchId: string,
  role: "shooter" | "keeper",
  disabled = false,
) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`penales_pick_${role}_${matchId}_left`)
        .setLabel("⬅️ Izquierda")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`penales_pick_${role}_${matchId}_center`)
        .setLabel("⬆️ Centro")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`penales_pick_${role}_${matchId}_right`)
        .setLabel("➡️ Derecha")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
    ),
  ];
}

function buildPublicMatchEmbed(match: PenalesMatch) {
  const shooterStatus = match.shooterChoice ? "✅ Listo" : "⏳ Esperando...";
  const keeperStatus = match.keeperChoice ? "✅ Listo" : "⏳ Esperando...";
  const unixDeadline = Math.floor(match.expiresAt / 1000);

  return new EmbedBuilder()
    .setColor("Blurple")
    .setTitle("⚽ Duelo de Penales (1 Ronda)")
    .setDescription(
      `• **Tirador:** <@${match.shooterId}> — ${shooterStatus}\n` +
        `• **Portero:** <@${match.keeperId}> — ${keeperStatus}\n\n` +
        `⏱️ **Tiempo límite:** <t:${unixDeadline}:R> (15 segundos)\n` +
        `Cada jugador abre su panel privado acá mismo y elige hacia dónde patear o lanzarse.`,
    )
    .setFooter({ text: "Casino Tiago JR • Prueba 1v1 (sin apuesta)" });
}

async function editPublicMatchMessage(
  interaction: ButtonInteraction,
  match: PenalesMatch,
  payload: {
    content?: string | null;
    embeds: EmbedBuilder[];
    components: ActionRowBuilder<ButtonBuilder>[];
  },
): Promise<void> {
  try {
    const channel = await interaction.client.channels
      .fetch(match.channelId)
      .catch(() => null);
    if (channel && channel.isTextBased() && "messages" in channel) {
      const msg = await channel.messages.fetch(match.messageId).catch(() => null);
      if (msg) {
        await msg.edit(payload);
      }
    }
  } catch (err) {
    logger.warn(
      { err, matchId: match.matchId },
      "No se pudo editar el mensaje público de penales",
    );
  }
}

async function resolveMatch(
  interaction: ButtonInteraction,
  match: PenalesMatch,
): Promise<void> {
  if (match.resolved) return;
  match.resolved = true;
  clearTimeout(match.timer);
  activeMatches.delete(match.matchId);

  const { shooterChoice, keeperChoice, shooterId, keeperId } = match;
  if (!shooterChoice || !keeperChoice) return;

  const keeperGuessed = shooterChoice === keeperChoice;

  const resultEmbed = new EmbedBuilder()
    .setColor(keeperGuessed ? "Green" : "Gold")
    .setTitle(
      keeperGuessed
        ? "🧤 ¡ATAJADÓN! Gana el Portero"
        : "⚽ ¡GOOOOL! Gana el Tirador",
    )
    .setDescription(
      `¡El tirador <@${shooterId}> la mandó a **${DIRECTION_LABEL[shooterChoice]}** ` +
        `y el portero <@${keeperId}> se tiró a **${DIRECTION_LABEL[keeperChoice]}**!\n\n` +
        (keeperGuessed
          ? `🧤 **¡Adivinó la dirección!** Ganó <@${keeperId}>.`
          : `🔥 **¡No la pudo atajar!** Ganó <@${shooterId}>.`),
    )
    .setFooter({ text: "Ronda terminada • Casino Tiago JR" })
    .setTimestamp();

  await editPublicMatchMessage(interaction, match, {
    content: null,
    embeds: [resultEmbed],
    components: buildOpenPanelComponents(match.matchId, true),
  });
}

async function setupPenalesMatch(params: {
  client: ChatInputCommandInteraction["client"];
  guildId: string;
  channelId: string;
  messageId: string;
  shooterId: string;
  keeperId: string;
}): Promise<PenalesMatch> {
  const { client, channelId, messageId, shooterId, keeperId } = params;
  const matchId = `${channelId}_${messageId}`;
  const expiresAt = Date.now() + CHOICE_TIMEOUT_MS;

  const match: PenalesMatch = {
    matchId,
    channelId,
    messageId,
    shooterId,
    keeperId,
    expiresAt,
    resolved: false,
    timer: null as unknown as NodeJS.Timeout,
  };

  match.timer = setTimeout(() => {
    void (async () => {
      const current = activeMatches.get(matchId);
      if (!current || current.resolved) return;
      current.resolved = true;
      activeMatches.delete(matchId);

      try {
        const channel = await client.channels.fetch(current.channelId).catch(() => null);
        if (!channel || !channel.isTextBased() || !("messages" in channel)) return;
        const msg = await channel.messages.fetch(current.messageId).catch(() => null);
        if (!msg) return;

        let title = "⌛ Se acabó el tiempo — Ronda anulada";
        let description =
          "Pasaron los **15 segundos** y ninguno de los dos eligió. La ronda quedó sin ganador.";

        if (current.shooterChoice && !current.keeperChoice) {
          title = "⚽ ¡GOOOOL por colgarse el portero!";
          description =
            `El tirador <@${current.shooterId}> eligió **${DIRECTION_LABEL[current.shooterChoice]}**, ` +
            `pero el portero <@${current.keeperId}> no se tiró a tiempo (15s).\n\n` +
            `🔥 **Gana <@${current.shooterId}>.**`;
        } else if (!current.shooterChoice && current.keeperChoice) {
          title = "🧤 ¡Atajada por colgarse el tirador!";
          description =
            `El portero <@${current.keeperId}> eligió **${DIRECTION_LABEL[current.keeperChoice]}**, ` +
            `pero el tirador <@${current.shooterId}> no pateó a tiempo (15s).\n\n` +
            `🧤 **Gana <@${current.keeperId}>.**`;
        }

        const embed = new EmbedBuilder()
          .setColor("Grey")
          .setTitle(title)
          .setDescription(description)
          .setFooter({ text: "Tiempo límite de 15s cumplido • Casino Tiago JR" })
          .setTimestamp();

        await msg.edit({
          content: null,
          embeds: [embed],
          components: buildOpenPanelComponents(current.matchId, true),
        });
      } catch (err) {
        logger.warn({ err, matchId }, "Error al cerrar partida de penales por timeout");
      }
    })();
  }, CHOICE_TIMEOUT_MS);

  activeMatches.set(matchId, match);
  return match;
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId || !interaction.channelId) {
    await interaction.reply({
      content: "❌ Este comando solo funciona dentro de un canal de servidor.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const challenger = interaction.user;
  const opponent = interaction.options.getUser("usuario", true);

  if (opponent.bot || opponent.id === challenger.id) {
    await interaction.reply({
      content: "❌ No podés retar a un bot ni a vos mismo, crack.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const sentMessage = (await interaction
    .reply({
      content: `<@${opponent.id}> — ¡Tienen **15 segundos** para elegir!`,
      embeds: [],
      components: [],
      withResponse: true,
    })
    .then((res) => res.resource?.message)) as Message | undefined;

  const messageId = sentMessage?.id ?? interaction.id;
  const match = await setupPenalesMatch({
    client: interaction.client,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    messageId,
    shooterId: challenger.id,
    keeperId: opponent.id,
  });

  await interaction.editReply({
    content: `<@${opponent.id}> — ¡Arrancó el penal!`,
    embeds: [buildPublicMatchEmbed(match)],
    components: buildOpenPanelComponents(match.matchId, false),
  });
}

export async function run(message: Message, args: string[]): Promise<void> {
  if (!message.guildId || !message.channelId) {
    await message.reply("❌ Este comando solo funciona dentro de un canal de servidor.");
    return;
  }

  const opponent = message.mentions.users.first();
  if (!opponent) {
    await message.reply("❌ Usá: `-penales @usuario`");
    return;
  }

  if (opponent.bot || opponent.id === message.author.id) {
    await message.reply("❌ No podés retar a un bot ni a vos mismo, crack.");
    return;
  }

  const publicMsg = await message.reply({
    content: `<@${opponent.id}> — ¡Arrancó el penal! Tienen **15 segundos**.`,
  });

  const match = await setupPenalesMatch({
    client: message.client,
    guildId: message.guildId,
    channelId: message.channelId,
    messageId: publicMsg.id,
    shooterId: message.author.id,
    keeperId: opponent.id,
  });

  await publicMsg.edit({
    content: `<@${opponent.id}> — ¡Arrancó el penal!`,
    embeds: [buildPublicMatchEmbed(match)],
    components: buildOpenPanelComponents(match.matchId, false),
  });
}

export async function handleButton(interaction: ButtonInteraction): Promise<void> {
  const id = interaction.customId;

  if (id.startsWith("penales_open_shooter_") || id.startsWith("penales_open_keeper_")) {
    const isShooterBtn = id.startsWith("penales_open_shooter_");
    const matchId = id.replace(
      isShooterBtn ? "penales_open_shooter_" : "penales_open_keeper_",
      "",
    );

    const match = activeMatches.get(matchId);
    if (!match || match.resolved) {
      await interaction.reply({
        content: "❌ Esta ronda de penales ya terminó o se venció el tiempo.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const expectedUserId = isShooterBtn ? match.shooterId : match.keeperId;
    if (interaction.user.id !== expectedUserId) {
      await interaction.reply({
        content: isShooterBtn
          ? "❌ Solo el **Tirador** puede abrir este panel."
          : "❌ Solo el **Portero** puede abrir este panel.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const existingChoice = isShooterBtn ? match.shooterChoice : match.keeperChoice;
    if (existingChoice) {
      await interaction.reply({
        content: `✅ Ya elegiste **${DIRECTION_LABEL[existingChoice]}**. Esperando el resultado...`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      content: isShooterBtn
        ? "⚽ **Elegí hacia dónde patear** (tenés 15s desde que arrancó la ronda):"
        : "🧤 **Elegí hacia dónde lanzarte** (tenés 15s desde que arrancó la ronda):",
      components: buildDirectionComponents(matchId, isShooterBtn ? "shooter" : "keeper", false),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (id.startsWith("penales_pick_")) {
    const withoutPrefix = id.slice("penales_pick_".length);
    const role = withoutPrefix.startsWith("shooter_") ? "shooter" : "keeper";
    const rest = withoutPrefix.slice(role.length + 1);
    const lastUnderscore = rest.lastIndexOf("_");
    if (lastUnderscore === -1) return;

    const matchId = rest.slice(0, lastUnderscore);
    const direction = rest.slice(lastUnderscore + 1) as Direction;
    if (!["left", "center", "right"].includes(direction)) return;

    const match = activeMatches.get(matchId);
    if (!match || match.resolved) {
      await interaction.update({
        content: "❌ Esta ronda ya terminó o se venció el tiempo.",
        components: [],
      });
      return;
    }

    const expectedUserId = role === "shooter" ? match.shooterId : match.keeperId;
    if (interaction.user.id !== expectedUserId) {
      await interaction.reply({
        content: "❌ Este panel no es tuyo.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const alreadyPicked = role === "shooter" ? match.shooterChoice : match.keeperChoice;
    if (alreadyPicked) {
      await interaction.update({
        content: `🔒 Tu elección (**${DIRECTION_LABEL[alreadyPicked]}**) ya quedó bloqueada.`,
        components: [],
      });
      return;
    }

    if (role === "shooter") {
      match.shooterChoice = direction;
    } else {
      match.keeperChoice = direction;
    }

    await interaction.update({
      content: `✅ Elegiste **${DIRECTION_LABEL[direction]}**. Tu jugada ya quedó bloqueada.`,
      components: [],
    });

    if (match.shooterChoice && match.keeperChoice) {
      await resolveMatch(interaction, match);
    } else {
      await editPublicMatchMessage(interaction, match, {
        content: `<@${match.keeperId}>`,
        embeds: [buildPublicMatchEmbed(match)],
        components: buildOpenPanelComponents(match.matchId, false),
      });
    }
  }
}
