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
import pkg from "unb-api";
const { Client: UnbClient } = pkg;
import { logger } from "../lib/logger";

const unb = new UnbClient(process.env.UNBELIEVABOAT_API_KEY as string);

const FREE_PLAY_GUILD_ID = "1563646003058446516";
const REQUIRED_BET_GUILD_ID = "1437644356977823884";

type Direction = "left" | "center" | "right";

interface PenalMatch {
  matchId: string;
  guildId: string;
  channelId: string;
  messageId: string;
  shooterId: string;
  keeperId: string;
  apuesta: number;
  shooterChoice?: Direction;
  keeperChoice?: Direction;
  expiresAt: number;
  timer: NodeJS.Timeout;
  resolved: boolean;
}

const activeMatches = new Map<string, PenalMatch>();

const DIRECTION_TEXT: Record<Direction, string> = {
  left: "la Izquierda",
  center: "el Centro",
  right: "la Derecha",
};

const DIRECTION_BUTTON_LABEL: Record<Direction, string> = {
  left: "⬅️ Izquierda",
  center: "⬆️ Centro",
  right: "➡️ Derecha",
};

const CHOICE_TIMEOUT_MS = 15 * 60 * 1000;
const CHOICE_TIMEOUT_LABEL = "15 minutos";

export const data = new SlashCommandBuilder()
  .setName("penal")
  .setDescription("Jugá un penal 1v1 a una sola ronda (15 mins).")
  .addUserOption((option) =>
    option
      .setName("usuario")
      .setDescription("Rival para el penal (será el Portero)")
      .setRequired(true),
  )
  .addIntegerOption((option) =>
    option
      .setName("apuesta")
      .setDescription("Frijoles a apostar (obligatoria en el server principal)")
      .setMinValue(0)
      .setRequired(false),
  );

function buildOpenPanelRow(matchId: string, disabled = false) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`penal_open_shooter_${matchId}`)
        .setLabel("⚽ Elegir (Tirador)")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`penal_open_keeper_${matchId}`)
        .setLabel("🧤 Elegir (Portero)")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
    ),
  ];
}

function buildDirectionRow(
  matchId: string,
  role: "shooter" | "keeper",
  disabled = false,
) {
  const dirs: Direction[] = ["left", "center", "right"];
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...dirs.map((dir) =>
        new ButtonBuilder()
          .setCustomId(`penal_pick_${role}_${matchId}_${dir}`)
          .setLabel(DIRECTION_BUTTON_LABEL[dir])
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(disabled),
      ),
    ),
  ];
}

function buildPublicEmbed(match: PenalMatch) {
  const shooterStatus = match.shooterChoice ? "✅ Eligió" : "⏳ Esperando...";
  const keeperStatus = match.keeperChoice ? "✅ Eligió" : "⏳ Esperando...";
  const deadlineUnix = Math.floor(match.expiresAt / 1000);
  const pozoTotal = match.apuesta * 2;

  const betLine =
    match.apuesta > 0
      ? `💰 **Apuesta:** \`${match.apuesta.toLocaleString()} Frijoles\` *(Pozo: \`${pozoTotal.toLocaleString()}\`)*\n`
      : "🎮 **Modalidad:** `Sin apuesta` *(Amistoso)*\n";

  return new EmbedBuilder()
    .setColor(0x1f2937)
    .setTitle("⚽ Duelo de Penal • Ronda Única")
    .setDescription(
      betLine +
`⏱️ **Tiempo límite:** <t:${deadlineUnix}:R> (15 minutos de inactividad)\n\n` +
      `> ⚽ **Tirador:** <@${match.shooterId}> — ${shooterStatus}\n` +
        `> 🧤 **Portero:** <@${match.keeperId}> — ${keeperStatus}`,
    )
    .setFooter({ text: "Abrí tu botón privado acá mismo y elegí antes de que venza el tiempo" });
}

async function editMatchMessage(
  client: ChatInputCommandInteraction["client"],
  match: PenalMatch,
  payload: {
    content?: string | null;
    embeds: EmbedBuilder[];
    components: ActionRowBuilder<ButtonBuilder>[];
  },
): Promise<void> {
  try {
    const channel = await client.channels.fetch(match.channelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !("messages" in channel)) return;
    const msg = await channel.messages.fetch(match.messageId).catch(() => null);
    if (msg) {
      await msg.edit(payload);
    }
  } catch (err) {
    logger.warn({ err, matchId: match.matchId }, "No se pudo editar el mensaje de penal");
  }
}

async function settleFrijoles(params: {
  guildId: string;
  winnerId: string;
  loserId: string;
  apuesta: number;
}): Promise<{ ok: boolean; pozoTotal: number }> {
  const { guildId, winnerId, loserId, apuesta } = params;
  const pozoTotal = apuesta * 2;
  if (apuesta <= 0) {
    return { ok: true, pozoTotal: 0 };
  }

  try {
    await unb.editUserBalance(guildId, loserId, { cash: -apuesta });
    await unb.editUserBalance(guildId, winnerId, { cash: apuesta });
    return { ok: true, pozoTotal };
  } catch (err) {
    logger.error({ err, guildId, winnerId, loserId, apuesta }, "Error transfiriendo frijoles en penal");
    return { ok: false, pozoTotal };
  }
}

async function resolvePenal(
  interaction: ButtonInteraction,
  match: PenalMatch,
): Promise<void> {
  if (match.resolved) return;
  match.resolved = true;
  clearTimeout(match.timer);
  activeMatches.delete(match.matchId);

  const { shooterChoice, keeperChoice, shooterId, keeperId, guildId, apuesta } = match;
  if (!shooterChoice || !keeperChoice) return;

  const keeperGuessed = shooterChoice === keeperChoice;
  const winnerId = keeperGuessed ? keeperId : shooterId;
  const loserId = keeperGuessed ? shooterId : keeperId;

  const econ = await settleFrijoles({ guildId, winnerId, loserId, apuesta });

  const economyLine =
    apuesta > 0
      ? econ.ok
        ? `\n\n💰 **Pozo entregado:** \`${econ.pozoTotal.toLocaleString()} Frijoles\` a <@${winnerId}>.`
        : "\n\n⚠️ Hubo un error al transferir los frijoles con UnbelievableBoat."
      : "";

  const resultEmbed = new EmbedBuilder()
    .setColor(keeperGuessed ? 0x16a34a : 0xd97706)
    .setTitle(keeperGuessed ? "🧤 ¡ATAJADÓN! Gana el Portero" : "⚽ ¡GOOOOL! Gana el Tirador")
    .setDescription(
      `¡El tirador <@${shooterId}> la mandó a **${DIRECTION_TEXT[shooterChoice]}** ` +
        `y el portero <@${keeperId}> se tiró a **${DIRECTION_TEXT[keeperChoice]}**!\n` +
        (keeperGuessed
          ? `🧤 **¡Adivinó la dirección!** Ganó <@${keeperId}>.`
          : `🔥 **¡No la pudo atajar!** Ganó <@${shooterId}>.`) +
        economyLine,
    )
    .setTimestamp();

  await editMatchMessage(interaction.client, match, {
    content: `🏆 Ganador: <@${winnerId}>`,
    embeds: [resultEmbed],
    components: buildOpenPanelRow(match.matchId, true),
  });
}


async function expireMatch(
  client: ChatInputCommandInteraction["client"],
  matchId: string,
): Promise<void> {
  const current = activeMatches.get(matchId);
  if (!current || current.resolved) return;

  current.resolved = true;
  activeMatches.delete(matchId);

  let title = "⌛ Tiempo cumplido — Sin ganador";
  let description =
    `Pasaron los **${CHOICE_TIMEOUT_LABEL}** sin interacciones. Ninguno eligió y no se movieron frijoles.`;

  if (current.shooterChoice && !current.keeperChoice) {
    const econ = await settleFrijoles({
      guildId: current.guildId,
      winnerId: current.shooterId,
      loserId: current.keeperId,
      apuesta: current.apuesta,
    });

    title = "⚽ ¡GOOOOL! El portero no llegó a tiempo";
    description =
      `El tirador <@${current.shooterId}> eligió **${DIRECTION_TEXT[current.shooterChoice]}**, ` +
      `pero <@${current.keeperId}> no interactuó durante ${CHOICE_TIMEOUT_LABEL}.\n🔥 **Gana <@${current.shooterId}>.**` +
      (current.apuesta > 0 && econ.ok
        ? `\n💰 **Pozo:** \`${econ.pozoTotal.toLocaleString()} Frijoles\``
        : "");
  } else if (!current.shooterChoice && current.keeperChoice) {
    const econ = await settleFrijoles({
      guildId: current.guildId,
      winnerId: current.keeperId,
      loserId: current.shooterId,
      apuesta: current.apuesta,
    });

    title = "🧤 ¡Atajada! El tirador no pateó a tiempo";
    description =
      `El portero <@${current.keeperId}> eligió **${DIRECTION_TEXT[current.keeperChoice]}**, ` +
      `pero <@${current.shooterId}> no interactuó durante ${CHOICE_TIMEOUT_LABEL}.\n🧤 **Gana <@${current.keeperId}>.**` +
      (current.apuesta > 0 && econ.ok
        ? `\n💰 **Pozo:** \`${econ.pozoTotal.toLocaleString()} Frijoles\``
        : "");
  }

  const timeoutEmbed = new EmbedBuilder()
    .setColor(0x4b5563)
    .setTitle(title)
    .setDescription(description)
    .setTimestamp();

  await editMatchMessage(client, current, {
    content: null,
    embeds: [timeoutEmbed],
    components: buildOpenPanelRow(current.matchId, true),
  });
}

function resetMatchTimer(
  client: ChatInputCommandInteraction["client"],
  match: PenalMatch,
): void {
  clearTimeout(match.timer);

  match.expiresAt = Date.now() + CHOICE_TIMEOUT_MS;

  match.timer = setTimeout(() => {
    void expireMatch(client, match.matchId);
  }, CHOICE_TIMEOUT_MS);
}

async function createMatch(params: {
  client: ChatInputCommandInteraction["client"];
  guildId: string;
  channelId: string;
  messageId: string;
  shooterId: string;
  keeperId: string;
  apuesta: number;
}): Promise<PenalMatch> {
  const { client, guildId, channelId, messageId, shooterId, keeperId, apuesta } = params;
  const matchId = `${channelId}_${messageId}`;

  const match: PenalMatch = {
    matchId,
    guildId,
    channelId,
    messageId,
    shooterId,
    keeperId,
    apuesta,
    expiresAt: Date.now() + CHOICE_TIMEOUT_MS,
    resolved: false,
    timer: null as unknown as NodeJS.Timeout,
  };

  activeMatches.set(matchId, match);
  resetMatchTimer(client, match);

  return match;
}

async function startPenal(params: {
  guildId: string;
  challenger: { id: string; toString(): string };
  opponent: { id: string; bot: boolean; toString(): string };
  apuesta: number;
  channel: any;
  isSlash: boolean;
  interaction?: ChatInputCommandInteraction;
}) {
  const { guildId, challenger, opponent, apuesta, channel, isSlash, interaction } = params;

  if (opponent.bot || opponent.id === challenger.id) {
    const content = "❌ No podés retar a un bot ni a vos mismo, crack.";
    if (isSlash && interaction) {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } else if (channel?.send) {
      await channel.send({ content });
    }
    return;
  }

  if (isSlash && interaction) {
    await interaction.deferReply();
  }

  try {
    if (apuesta > 0) {
      const [balC, balO] = await Promise.all([
        unb.getUserBalance(guildId, challenger.id),
        unb.getUserBalance(guildId, opponent.id),
      ]);

      const cashC = balC.cash || 0;
      const cashO = balO.cash || 0;

      const errMsg =
        cashC < apuesta
          ? "❌ No tenés suficientes frijoles para esta apuesta."
          : cashO < apuesta
            ? `❌ ${opponent.toString()} no tiene suficientes frijoles para igualar tu apuesta de **${apuesta.toLocaleString()}**.`
            : null;

      if (errMsg) {
        if (isSlash && interaction) {
          await interaction.editReply({ content: errMsg });
        } else if (channel?.send) {
          await channel.send({ content: errMsg });
        }
        return;
      }
    }

    const baseMatch: PenalMatch = {
      matchId: "pending",
      guildId,
      channelId: channel.id,
      messageId: "pending",
      shooterId: challenger.id,
      keeperId: opponent.id,
      apuesta,
      expiresAt: Date.now() + CHOICE_TIMEOUT_MS,
      resolved: false,
      timer: null as unknown as NodeJS.Timeout,
    };

    const initialPayload = {
      content: `<@${challenger.id}> y <@${opponent.id}> — ¡Tienen **15 minutos** para elegir!`,
      embeds: [buildPublicEmbed(baseMatch)],
      components: buildOpenPanelRow("pending", false),
    };

    const sentMessage = (
      isSlash && interaction
        ? await interaction.editReply(initialPayload)
        : await channel.send(initialPayload)
    ) as Message;

    const match = await createMatch({
      client: sentMessage.client,
      guildId,
      channelId: sentMessage.channelId,
      messageId: sentMessage.id,
      shooterId: challenger.id,
      keeperId: opponent.id,
      apuesta,
    });

    await sentMessage.edit({
      content: `<@${challenger.id}> y <@${opponent.id}> — ¡Tienen **15 minutos** para elegir!`,
      embeds: [buildPublicEmbed(match)],
      components: buildOpenPanelRow(match.matchId, false),
    });
  } catch (err: any) {
    logger.error({ err }, "Error al iniciar duelo de penal");
    const errMsg = `❌ Ocurrió un error: ${err?.message}`;
    if (isSlash && interaction) {
      await interaction.editReply({ content: errMsg }).catch(() => {});
    } else if (channel?.send) {
      await channel.send({ content: errMsg }).catch(() => {});
    }
  }
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId || !interaction.channel) return;
  const challenger = interaction.user;
  const opponent = interaction.options.getUser("usuario", true);
  const rawApuesta = interaction.options.getInteger("apuesta", false);

  if (interaction.guildId === REQUIRED_BET_GUILD_ID && (!rawApuesta || rawApuesta <= 0)) {
    await interaction.reply({
      content: "❌ En este servidor es obligatorio indicar una cantidad de frijoles mayor a **0** para apostar.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const apuesta = rawApuesta ?? 0;

  await startPenal({
    guildId: interaction.guildId,
    challenger,
    opponent,
    apuesta,
    channel: interaction.channel,
    isSlash: true,
    interaction,
  });
}

export async function run(message: Message, args: string[]): Promise<void> {
  if (!message.guildId || !message.channel) return;

  const opponent = message.mentions.users.first();
  const cleanArgs = args.filter((arg) => !arg.includes(opponent?.id ?? ""));
  const hasBetArg = cleanArgs.length > 0 && cleanArgs[0] !== "";
  const parsedBet = hasBetArg ? parseInt(cleanArgs[0], 10) : NaN;

  if (!opponent) {
    await message.reply(
      message.guildId === REQUIRED_BET_GUILD_ID
        ? "❌ Uso correcto: `-penal @usuario <apuesta>`"
        : "❌ Uso correcto: `-penal @usuario [apuesta]`",
    );
    return;
  }

  if (message.guildId === REQUIRED_BET_GUILD_ID) {
    if (!hasBetArg || isNaN(parsedBet) || parsedBet <= 0) {
      await message.reply("❌ En este servidor es obligatorio poner una apuesta mayor a **0** (`-penal @usuario <apuesta>`).");
      return;
    }
  } else if (hasBetArg && (isNaN(parsedBet) || parsedBet < 0)) {
    await message.reply("❌ La apuesta tiene que ser un número válido mayor o igual a `0`.");
    return;
  }

  const apuesta =
    message.guildId === FREE_PLAY_GUILD_ID && !hasBetArg
      ? 0
      : hasBetArg
        ? parsedBet
        : 0;

  await startPenal({
    guildId: message.guildId,
    challenger: message.author,
    opponent,
    apuesta,
    channel: message.channel,
    isSlash: false,
  });
}

export async function handleButton(interaction: ButtonInteraction): Promise<void> {
  const id = interaction.customId;

  if (id.startsWith("penal_open_shooter_") || id.startsWith("penal_open_keeper_")) {
    const isShooterBtn = id.startsWith("penal_open_shooter_");
    const matchId = id.replace(
      isShooterBtn ? "penal_open_shooter_" : "penal_open_keeper_",
      "",
    );

    const match = activeMatches.get(matchId);
    if (!match || match.resolved) {
      await interaction.reply({
        content: "❌ Este penal ya terminó o se vencieron los 15 minutos.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const expectedUserId = isShooterBtn ? match.shooterId : match.keeperId;
    if (interaction.user.id !== expectedUserId) {
      await interaction.reply({
        content: isShooterBtn
          ? "❌ Solo el **Tirador** puede abrir este botón."
          : "❌ Solo el **Portero** puede abrir este botón.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    resetMatchTimer(interaction.client, match);

await editMatchMessage(interaction.client, match, {
  content: `<@${match.shooterId}> y <@${match.keeperId}> — ¡Tienen **15 minutos de inactividad** para elegir!`,
  embeds: [buildPublicEmbed(match)],
  components: buildOpenPanelRow(match.matchId, false),
});

    const existing = isShooterBtn ? match.shooterChoice : match.keeperChoice;
    if (existing) {
      await interaction.reply({
        content: `✅ Ya elegiste **${DIRECTION_BUTTON_LABEL[existing]}**. Esperando el resultado...`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      content: isShooterBtn
        ? "⚽ **Elegí hacia dónde patear:**"
        : "🧤 **Elegí hacia dónde lanzarte:**",
      components: buildDirectionRow(matchId, isShooterBtn ? "shooter" : "keeper", false),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (id.startsWith("penal_pick_")) {
    const rest = id.slice("penal_pick_".length);
    const role: "shooter" | "keeper" = rest.startsWith("shooter_") ? "shooter" : "keeper";
    const afterRole = rest.slice(role.length + 1);
    const lastUnderscore = afterRole.lastIndexOf("_");
    if (lastUnderscore === -1) return;

    const matchId = afterRole.slice(0, lastUnderscore);
    const direction = afterRole.slice(lastUnderscore + 1) as Direction;
    if (!["left", "center", "right"].includes(direction)) return;

    const match = activeMatches.get(matchId);
    if (!match || match.resolved) {
      await interaction.update({
        content: "❌ Este penal ya terminó o se vencieron los 15 minutos.",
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

    resetMatchTimer(interaction.client, match);

    const already = role === "shooter" ? match.shooterChoice : match.keeperChoice;
    if (already) {
      await interaction.update({
        content: `🔒 Ya elegiste **${DIRECTION_BUTTON_LABEL[already]}** y no se puede cambiar.`,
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
      content: `✅ Elegiste **${DIRECTION_BUTTON_LABEL[direction]}**.`,
      components: [],
    });

    if (match.shooterChoice && match.keeperChoice) {
      await resolvePenal(interaction, match);
    } else {
      await editMatchMessage(interaction.client, match, {
        content: `<@${match.shooterId}> y <@${match.keeperId}> — ¡Tienen **15 minutos** para elegir!`,
        embeds: [buildPublicEmbed(match)],
        components: buildOpenPanelRow(match.matchId, false),
      });
    }
  }
}
