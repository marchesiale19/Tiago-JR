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

const PLAY_LABELS: Record<string, string> = {
  rock: "⚽ Remate",
  paper: "👟 Regate",
  scissors: "🧤 Atajada",
};

const ROUND_TIME_MS = 30 * 1000;
const CHALLENGE_TIME_MS = 10 * 60 * 1000;

export const data = new SlashCommandBuilder()
  .setName("penal")
  .setDescription("Jugá un 1v1 de duelo de fútbol apostando frijoles.")
  .addUserOption((option) =>
    option
      .setName("usuario")
      .setDescription("Usuario al que querés retar")
      .setRequired(true),
  )
  .addIntegerOption((option) =>
    option
      .setName("apuesta")
      .setDescription("Cantidad a apostar (Sin límites)")
      .setMinValue(0)
      .setRequired(true),
  )
  .addIntegerOption((option) =>
    option
      .setName("rondas")
      .setDescription("Cantidad de rondas para ganar (ej: 1, 3, 5)")
      .setMinValue(1)
      .setRequired(true),
  );

function getRoundWinner(choice1: string, choice2: string): number {
  if (choice1 === choice2) return 0; // Empate
  if (
    (choice1 === "rock" && choice2 === "scissors") ||
    (choice1 === "paper" && choice2 === "rock") ||
    (choice1 === "scissors" && choice2 === "paper")
  ) {
    return 1; // Gana jugador 1
  }
  return 2; // Gana jugador 2
}

function buildMatchEmbed(params: {
  challengerId: string;
  opponentId: string;
  challengerScore: number;
  opponentScore: number;
  rondasObjetivo: number;
  apuesta: number;
  roundNumber: number;
  challengerPicked: boolean;
  opponentPicked: boolean;
  historyLines: string[];
  deadlineUnix: number;
}) {
  const {
    challengerId,
    opponentId,
    challengerScore,
    opponentScore,
    rondasObjetivo,
    apuesta,
    roundNumber,
    challengerPicked,
    opponentPicked,
    historyLines,
    deadlineUnix,
  } = params;

  const statusC = challengerPicked ? "🔒 Jugada lista" : "⏳ Eligiendo...";
  const statusO = opponentPicked ? "🔒 Jugada lista" : "⏳ Eligiendo...";

  const historyBlock =
    historyLines.length > 0
      ? `\n\n**📋 Historial del partido:**\n${historyLines.slice(-6).join("\n")}`
      : "";

  return new EmbedBuilder()
    .setColor(0x1f2937)
    .setTitle(`⚽ Duelo de Fútbol • Jugada #${roundNumber}`)
    .setDescription(
      `💰 **Pozo en juego:** \`${(apuesta * 2).toLocaleString()} Frijoles\` *(${apuesta.toLocaleString()} c/u)* • 🎯 **A ${rondasObjetivo}**\n` +
        `⏱️ **Cierra:** <t:${deadlineUnix}:R>\n\n` +
        `> **<@${challengerId}>:** \`${challengerScore}\` — ${statusC}\n` +
        `> **<@${opponentId}>:** \`${opponentScore}\` — ${statusO}` +
        historyBlock,
    )
    .setFooter({ text: "Elegí tu jugada en secreto desde los botones" });
}

function buildPlayButtons(roundNumber: number, disabled = false) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`penal_play_rock_${roundNumber}`)
        .setLabel("⚽ Remate")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`penal_play_paper_${roundNumber}`)
        .setLabel("👟 Regate")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`penal_play_scissors_${roundNumber}`)
        .setLabel("🧤 Atajada")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
    ),
  ];
}

async function startPenalChallenge(
  guildId: string,
  challenger: { id: string; toString(): string },
  opponent: { id: string; bot: boolean; toString(): string },
  apuesta: number,
  rondasObjetivo: number,
  channel: any,
  isSlash: boolean,
  interaction?: ChatInputCommandInteraction,
) {
  if (opponent.bot || opponent.id === challenger.id) {
    const content = "❌ No podés retar a un bot ni a vos mismo, crack.";
    if (isSlash && interaction) {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } else {
      await channel.send({ content });
    }
    return;
  }

  if (isSlash && interaction) {
    await interaction.deferReply();
  }

  try {
    const [balChallenger, balOpponent] = await Promise.all([
      unb.getUserBalance(guildId, challenger.id),
      unb.getUserBalance(guildId, opponent.id),
    ]);

    const cashChallenger = balChallenger.cash || 0;
    const cashOpponent = balOpponent.cash || 0;

    const errorMsg =
      cashChallenger < apuesta
        ? "❌ No tenés suficientes frijoles para esta apuesta."
        : cashOpponent < apuesta
          ? `❌ ${opponent.toString()} no tiene suficientes frijoles para igualar tu apuesta de **${apuesta.toLocaleString()}**.`
          : null;

    if (errorMsg) {
      if (isSlash && interaction) {
        await interaction.editReply({ content: errorMsg });
      } else {
        await channel.send({ content: errorMsg });
      }
      return;
    }

    const inviteEmbed = new EmbedBuilder()
      .setColor(0x1f2937)
      .setTitle("⚽ Reto 1v1 en la Cancha")
      .setDescription(
        `${opponent.toString()}, te desafió ${challenger.toString()}.\n\n` +
          `💰 **Apuesta:** \`${apuesta.toLocaleString()} Frijoles\` *(Pozo: \`${(apuesta * 2).toLocaleString()}\`)*\n` +
          `🎯 **Rondas para ganar:** \`${rondasObjetivo}\`\n` +
          `⏳ **Expira:** 10 minutos`,
      )
      .setFooter({ text: "Todo ocurre en este mismo mensaje" });

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`penal_accept_${challenger.id}_${opponent.id}_${apuesta}_${rondasObjetivo}`)
        .setLabel("Aceptar Reto")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`penal_reject_${challenger.id}_${opponent.id}`)
        .setLabel("Rechazar")
        .setStyle(ButtonStyle.Danger),
    );

    const payload = { content: opponent.toString(), embeds: [inviteEmbed], components: [row] };

    const sentMessage = (
      isSlash && interaction
        ? await interaction.editReply(payload)
        : await channel.send(payload)
    ) as Message;

    const collector = sentMessage.createMessageComponentCollector({
      time: CHALLENGE_TIME_MS,
    });

    collector.on("collect", async (i: ButtonInteraction) => {
      const parts = i.customId.split("_");
      const action = parts[1];
      const targetChallengerId = parts[2];
      const targetOpponentId = parts[3];

      if (action === "reject") {
        if (i.user.id !== targetOpponentId && i.user.id !== targetChallengerId) {
          await i.reply({
            content: "❌ No podés rechazar este duelo.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await i.update({
          content: `❌ Duelo rechazado por ${i.user.toString()}.`,
          embeds: [],
          components: [],
        });
        collector.stop("rejected");
        return;
      }

      if (action === "accept") {
        if (i.user.id !== targetOpponentId) {
          await i.reply({
            content: "❌ Solo el jugador retado puede aceptar el duelo.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        collector.stop("accepted");

        const [checkC, checkO] = await Promise.all([
          unb.getUserBalance(guildId, targetChallengerId),
          unb.getUserBalance(guildId, targetOpponentId),
        ]);

        if ((checkC.cash || 0) < apuesta || (checkO.cash || 0) < apuesta) {
          await i.update({
            content: "❌ A alguno de los dos ya no le alcanzan los frijoles para cubrir la apuesta.",
            embeds: [],
            components: [],
          });
          return;
        }

        await runGameSession(
          i,
          guildId,
          targetChallengerId,
          targetOpponentId,
          apuesta,
          rondasObjetivo,
          sentMessage,
        );
      }
    });

    collector.on("end", async (_, reason) => {
      if (reason === "time") {
        try {
          const expiredEmbed = EmbedBuilder.from(inviteEmbed)
            .setColor(0x4b5563)
            .setDescription("⏱️ **Duelo expirado.** Nadie aceptó en los 10 minutos.");

          await sentMessage.edit({
            content: null,
            embeds: [expiredEmbed],
            components: [],
          });
        } catch (err) {
          logger.error({ err }, "Error al expirar el mensaje de penal");
        }
      }
    });
  } catch (err: any) {
    logger.error({ err }, "Error al iniciar duelo de penal");
    const errMsg = `❌ Ocurrió un error: ${err?.message}`;
    if (isSlash && interaction) {
      await interaction.editReply({ content: errMsg });
    } else {
      await channel.send({ content: errMsg });
    }
  }
}

async function runGameSession(
  initialInteraction: ButtonInteraction,
  guildId: string,
  challengerId: string,
  opponentId: string,
  apuesta: number,
  rondasObjetivo: number,
  matchMessage: Message,
) {
  let challengerScore = 0;
  let opponentScore = 0;
  let roundNumber = 1;
  const historyLines: string[] = [];

  await initialInteraction.deferUpdate();

  while (challengerScore < rondasObjetivo && opponentScore < rondasObjetivo) {
    let challengerChoice: string | null = null;
    let opponentChoice: string | null = null;
    const deadlineUnix = Math.floor((Date.now() + ROUND_TIME_MS) / 1000);

    await matchMessage.edit({
      content: `<@${challengerId}> y <@${opponentId}> — **Jugada #${roundNumber}**`,
      embeds: [
        buildMatchEmbed({
          challengerId,
          opponentId,
          challengerScore,
          opponentScore,
          rondasObjetivo,
          apuesta,
          roundNumber,
          challengerPicked: false,
          opponentPicked: false,
          historyLines,
          deadlineUnix,
        }),
      ],
      components: buildPlayButtons(roundNumber, false),
    });

    const roundCollector = matchMessage.createMessageComponentCollector({
      time: ROUND_TIME_MS,
    });

    roundCollector.on("collect", async (i: ButtonInteraction) => {
      if (i.user.id !== challengerId && i.user.id !== opponentId) {
        await i.reply({
          content: "❌ No estás jugando este duelo.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const choice = i.customId.split("_")[2];
      const choiceLabel = PLAY_LABELS[choice] ?? choice.toUpperCase();

      if (i.user.id === challengerId) {
        if (challengerChoice) {
          await i.reply({
            content: "❌ Ya elegiste tu jugada para esta ronda y no podés cambiarla.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        challengerChoice = choice;
        await i.reply({
          content: `✅ Elegiste **${choiceLabel}**. Esperando al rival...`,
          flags: MessageFlags.Ephemeral,
        });
      } else {
        if (opponentChoice) {
          await i.reply({
            content: "❌ Ya elegiste tu jugada para esta ronda y no podés cambiarla.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        opponentChoice = choice;
        await i.reply({
          content: `✅ Elegiste **${choiceLabel}**. Esperando al retador...`,
          flags: MessageFlags.Ephemeral,
        });
      }

      await matchMessage
        .edit({
          embeds: [
            buildMatchEmbed({
              challengerId,
              opponentId,
              challengerScore,
              opponentScore,
              rondasObjetivo,
              apuesta,
              roundNumber,
              challengerPicked: Boolean(challengerChoice),
              opponentPicked: Boolean(opponentChoice),
              historyLines,
              deadlineUnix,
            }),
          ],
          components: buildPlayButtons(roundNumber, false),
        })
        .catch(() => {});

      if (challengerChoice && opponentChoice) {
        roundCollector.stop("finished");
      }
    });

    await new Promise((resolve) => {
      roundCollector.on("end", resolve);
    });

    if (!challengerChoice || !opponentChoice) {
      const timeoutEmbed = new EmbedBuilder()
        .setColor(0x4b5563)
        .setTitle("⏱️ Duelo Suspendido por Tiempo")
        .setDescription(
          `Se terminó el tiempo de la **Jugada #${roundNumber}** porque alguno se colgó.\n` +
            `Marcador al suspenderse: <@${challengerId}> **${challengerScore}** - **${opponentScore}** <@${opponentId}>`,
        );

      await matchMessage
        .edit({
          content: null,
          embeds: [timeoutEmbed],
          components: buildPlayButtons(roundNumber, true),
        })
        .catch(() => {});
      return;
    }

    const winner = getRoundWinner(challengerChoice, opponentChoice);
    const labelC = PLAY_LABELS[challengerChoice] ?? challengerChoice;
    const labelO = PLAY_LABELS[opponentChoice] ?? opponentChoice;

    if (winner === 1) {
      challengerScore++;
      historyLines.push(`• **#${roundNumber}:** ${labelC} vs ${labelO} → Punto <@${challengerId}>`);
      roundNumber++;
    } else if (winner === 2) {
      opponentScore++;
      historyLines.push(`• **#${roundNumber}:** ${labelC} vs ${labelO} → Punto <@${opponentId}>`);
      roundNumber++;
    } else {
      historyLines.push(`• **#${roundNumber}:** ${labelC} vs ${labelO} → Empate (se repite)`);
    }
  }

  const totalWinnerId = challengerScore > opponentScore ? challengerId : opponentId;
  const totalLoserId = challengerScore > opponentScore ? opponentId : challengerId;
  const pozoTotal = apuesta * 2;

  try {
    await unb.editUserBalance(guildId, totalLoserId, { cash: -apuesta });
    await unb.editUserBalance(guildId, totalWinnerId, { cash: apuesta });

    const finalEmbed = new EmbedBuilder()
      .setColor(0x16a34a)
      .setTitle("🏆 ¡Final del Partido!")
      .setDescription(
        `¡Ganó <@${totalWinnerId}>!\n\n` +
          `💰 **Pozo entregado:** \`${pozoTotal.toLocaleString()} Frijoles\`\n` +
          `📊 **Marcador final:** <@${challengerId}> **${challengerScore}** — **${opponentScore}** <@${opponentId}>` +
          (historyLines.length > 0
            ? `\n\n**📋 Resumen de jugadas:**\n${historyLines.slice(-8).join("\n")}`
            : ""),
      )
      .setTimestamp();

    await matchMessage.edit({
      content: `🎉 ¡Victoria de <@${totalWinnerId}>!`,
      embeds: [finalEmbed],
      components: buildPlayButtons(Math.max(1, roundNumber - 1), true),
    });
  } catch (err) {
    logger.error({ err }, "Error al transferir los frijoles en el duelo de penal");
    await matchMessage.edit({
      content: "⚠️ El partido terminó, pero hubo un error al transferir los frijoles con UnbelievableBoat.",
      components: buildPlayButtons(Math.max(1, roundNumber - 1), true),
    });
  }
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) return;
  const challenger = interaction.user;
  const opponent = interaction.options.getUser("usuario", true);
  const apuesta = interaction.options.getInteger("apuesta", true);
  const rondas = interaction.options.getInteger("rondas", true);

  await startPenalChallenge(
    interaction.guildId,
    challenger,
    opponent,
    apuesta,
    rondas,
    interaction.channel,
    true,
    interaction,
  );
}

export async function run(message: Message, args: string[]): Promise<void> {
  if (!message.guildId) return;

  const opponent = message.mentions.users.first();
  const cleanArgs = args.filter((arg) => !arg.includes(opponent?.id ?? ""));
  const apuesta = parseInt(cleanArgs[0], 10);
  const rondas = parseInt(cleanArgs[1], 10);

  if (!opponent || isNaN(apuesta) || isNaN(rondas)) {
    await message.reply("❌ Uso correcto: `-penal @usuario <apuesta> <rondas>`");
    return;
  }

  await startPenalChallenge(
    message.guildId,
    message.author,
    opponent,
    apuesta,
    rondas,
    message.channel,
    false,
  );
}

export async function handleButton(_interaction: ButtonInteraction): Promise<void> {}
