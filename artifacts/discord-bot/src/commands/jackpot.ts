
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  ComponentType,
  Message,
  SlashCommandBuilder,
} from "discord.js";
import { randomInt } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { unb } from "../lib/unbelievaboat";
import { logger } from "../lib/logger";

// ============================================
// CONFIGURACIÓN
// ============================================

const REQUIRED_ROLE_ID = "1461480649012678686";
const REWARD_ITEM_ID = "1461563297299040148";

const COOLDOWN_MS = 60 * 60 * 1000;
const MEMORIZATION_TIME_MS = 4_000;
const ANSWER_TIME_MS = 30_000;
const SEQUENCE_LENGTH = 5;

const SYMBOLS = ["💣", "☠️", "🔥", "🎁", "🍎", "🎰"] as const;

const DATA_DIR = path.resolve(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "jackpot-cooldowns.json");
const TEMP_FILE = `${DATA_FILE}.tmp`;

// ============================================
// TIPOS
// ============================================

interface PendingReward {
  itemId: string;
  createdAt: number;
}

interface UserGameData {
  cooldownUntil: number;
  pendingReward?: PendingReward;
}

interface JackpotData {
  users: Record<string, UserGameData>;
}

type GameSender = (
  content: string,
  components?: ActionRowBuilder<ButtonBuilder>[],
) => Promise<Message<boolean>>;

// ============================================
// ESTADO Y PERSISTENCIA
// ============================================

let database: JackpotData | null = null;
let writeQueue: Promise<void> = Promise.resolve();

const activeGames = new Set<string>();

function getUserKey(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

async function loadDatabase(): Promise<JackpotData> {
  if (database) return database;

  try {
    const content = await readFile(DATA_FILE, "utf8");
    database = JSON.parse(content) as JackpotData;

    if (!database.users || typeof database.users !== "object") {
      throw new Error("La estructura del archivo de datos no es válida.");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }

    database = { users: {} };
  }

  return database;
}

async function saveDatabase(): Promise<void> {
  const currentDatabase = await loadDatabase();

  writeQueue = writeQueue
    .catch(() => undefined)
    .then(async () => {
      await mkdir(DATA_DIR, { recursive: true });

      await writeFile(
        TEMP_FILE,
        JSON.stringify(currentDatabase, null, 2),
        "utf8",
      );

      await rename(TEMP_FILE, DATA_FILE);
    });

  return writeQueue;
}

function getUserData(
  data: JackpotData,
  guildId: string,
  userId: string,
): UserGameData {
  const key = getUserKey(guildId, userId);

  if (!data.users[key]) {
    data.users[key] = { cooldownUntil: 0 };
  }

  return data.users[key];
}

// ============================================
// COMPONENTES
// ============================================

function createSymbolButtons(
  userId: string,
): ActionRowBuilder<ButtonBuilder>[] {
  const buttons = SYMBOLS.map((symbol, index) =>
    new ButtonBuilder()
      .setCustomId(`jackpot:${userId}:${index}`)
      .setEmoji(symbol)
      .setStyle(ButtonStyle.Secondary),
  );

  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...buttons.slice(0, 3),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...buttons.slice(3, 6),
    ),
  ];
}

function formatRemainingTime(milliseconds: number): string {
  const totalSeconds = Math.ceil(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes} min ${seconds} s`;
}

// ============================================
// ENTREGA DEL PREMIO
// ============================================

async function deliverReward(
  guildId: string,
  userId: string,
  userData: UserGameData,
): Promise<boolean> {
  // Guardamos la recompensa antes de llamar a la API.
  userData.pendingReward = {
    itemId: REWARD_ITEM_ID,
    createdAt: Date.now(),
  };

  await saveDatabase();

  try {
    await unb.addInventoryItem(
      guildId,
      userId,
      REWARD_ITEM_ID,
      1,
    );

    // Solo marcamos la recompensa como entregada
    // después de recibir una respuesta satisfactoria.
    delete userData.pendingReward;

    await saveDatabase();

    return true;
  } catch (error) {
    logger.error(
      { err: error, guildId, userId, itemId: REWARD_ITEM_ID },
      "No se pudo confirmar la entrega del premio de Jackpot.",
    );

    // La recompensa pendiente permanece guardada.
    // No se reintenta automáticamente para evitar duplicados.
    return false;
  }
}

// ============================================
// MOTOR DEL MINIJUEGO
// ============================================

async function startMemoryGame(
  guildId: string,
  userId: string,
  hasRequiredRole: boolean,
  send: GameSender,
): Promise<void> {
  const key = getUserKey(guildId, userId);

  if (!hasRequiredRole) {
    await send("No tenés el rol necesario para utilizar este comando.");
    return;
  }

  if (activeGames.has(key)) {
    await send("Ya tenés una partida en curso.");
    return;
  }

  activeGames.add(key);

  try {
    const data = await loadDatabase();
    const userData = getUserData(data, guildId, userId);

    if (userData.pendingReward) {
      await send(
        "Tenés una recompensa pendiente de revisión por el equipo de administración. No se iniciará otra partida para evitar duplicaciones.",
      );
      return;
    }

    const remaining = userData.cooldownUntil - Date.now();

    if (remaining > 0) {
      await send(
        `Todavía no podés jugar. Volvé dentro de **${formatRemainingTime(remaining)}**.`,
      );
      return;
    }

    // El enfriamiento comienza al iniciar el intento.
    userData.cooldownUntil = Date.now() + COOLDOWN_MS;
    await saveDatabase();

    // Secuencia aleatoria que el jugador deberá memorizar.
    const sequence = Array.from(
      { length: SEQUENCE_LENGTH },
      () => randomInt(SYMBOLS.length),
    );

    const sequenceText = sequence
      .map((index) => SYMBOLS[index])
      .join(" ");

    const gameMessage = await send(
      `**MEMORIZÁ LA SECUENCIA**\n\n${sequenceText}\n\nTenés 4 segundos.`,
    );

    await new Promise((resolve) =>
      setTimeout(resolve, MEMORIZATION_TIME_MS),
    );

    await gameMessage.edit({
      content:
        "**¡Ahora repetí la secuencia!**\n\nSeleccioná los símbolos en el orden correcto.\n\nProgreso: 0/5",
      components: createSymbolButtons(userId),
    });

    const selected: number[] = [];

    const collector = gameMessage.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: ANSWER_TIME_MS,
    });

    collector.on("collect", async (buttonInteraction) => {
      if (buttonInteraction.user.id !== userId) {
        await buttonInteraction.reply({
          content: "Esta partida no te pertenece.",
          ephemeral: true,
        });
        return;
      }

      if (selected.length >= SEQUENCE_LENGTH) return;

      const parts = buttonInteraction.customId.split(":");
      const symbolIndex = Number(parts[2]);

      if (
        !Number.isInteger(symbolIndex) ||
        symbolIndex < 0 ||
        symbolIndex >= SYMBOLS.length
      ) {
        await buttonInteraction.deferUpdate();
        return;
      }

      selected.push(symbolIndex);

      await buttonInteraction.deferUpdate();

      await gameMessage.edit({
        content:
          `**Repetí la secuencia**\n\n` +
          `Progreso: ${selected.length}/${SEQUENCE_LENGTH}`,
        components: createSymbolButtons(userId),
      });

      if (selected.length === SEQUENCE_LENGTH) {
        collector.stop("completed");
      }
    });

    collector.on("end", async (_collected, reason) => {
      try {
        await gameMessage.edit({ components: [] });

        if (reason !== "completed") {
          await gameMessage.edit({
            content: "Se terminó el tiempo. No completaste la secuencia.",
            components: [],
          });
          return;
        }

        const correct = sequence.every(
          (symbol, index) => symbol === selected[index],
        );

        if (!correct) {
          await gameMessage.edit({
            content:
              "La secuencia no era correcta. Podés volver a intentarlo cuando termine el enfriamiento.",
            components: [],
          });
          return;
        }

        const currentData = await loadDatabase();
        const currentUserData = getUserData(
          currentData,
          guildId,
          userId,
        );

        const delivered = await deliverReward(
          guildId,
          userId,
          currentUserData,
        );

        if (delivered) {
          await gameMessage.edit({
            content:
              "¡Excelente memoria! Completaste la secuencia correctamente y recibiste **1 Mr Lucky Admin**.",
            components: [],
          });
        } else {
          await gameMessage.edit({
            content:
              "¡Completaste la secuencia! Sin embargo, hubo un problema al confirmar la entrega del premio. Tu recompensa quedó registrada como pendiente para revisión administrativa.",
            components: [],
          });
        }
      } catch (error) {
        logger.error(
          { err: error, guildId, userId },
          "Error al finalizar una partida de Jackpot.",
        );
      } finally {
        activeGames.delete(key);
      }
    });
  } catch (error) {
    activeGames.delete(key);

    logger.error(
      { err: error, guildId, userId },
      "Error al iniciar una partida de Jackpot.",
    );

    await send(
      "Ocurrió un error al iniciar el minijuego. Revisá los registros del bot.",
    );
  }
}

// ============================================
// COMANDO CON PREFIJO Y SLASH
// ============================================

export const data = new SlashCommandBuilder()
  .setName("jackpot")
  .setDescription("Jugá al desafío de memoria y ganá un Mr Lucky Admin.");

export async function run(
  message: Message,
  _args: string[],
): Promise<void> {
  if (!message.guild || !message.guildId || !message.member) return;

  await startMemoryGame(
    message.guildId,
    message.author.id,
    message.member.roles.cache.has(REQUIRED_ROLE_ID),
    async (content, components = []) =>
      message.reply({ content, components }),
  );
}

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.inGuild() || !interaction.guildId) return;

  try {
    const member = await interaction.guild!.members.fetch(
      interaction.user.id,
    );

    await startMemoryGame(
      interaction.guildId,
      interaction.user.id,
      member.roles.cache.has(REQUIRED_ROLE_ID),
      async (content, components = []) => {
        await interaction.reply({
          content,
          components,
          ephemeral: true,
        });

        return interaction.fetchReply();
      },
    );
  } catch (error) {
    logger.error(
      { err: error, userId: interaction.user.id },
      "Error al ejecutar el comando slash Jackpot.",
    );

    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: "No pude iniciar el minijuego. Intentá nuevamente.",
        ephemeral: true,
      });
    }
  }
}
