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
const SPIN_WAIT_MS = 30_000;
const REEL_COUNT = 3;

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
// COMPONENTES Y UTILIDADES
// ============================================

function createSpinButton(
  userId: string,
  disabled = false,
): ActionRowBuilder<ButtonBuilder>[] {
  const spinButton = new ButtonBuilder()
    .setCustomId(`jackpot:spin:${userId}`)
    .setLabel("Girar")
    .setEmoji("🎰")
    .setStyle(ButtonStyle.Primary)
    .setDisabled(disabled);

  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(spinButton),
  ];
}

function formatRemainingTime(milliseconds: number): string {
  const totalSeconds = Math.ceil(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes} min ${seconds} s`;
}

function spinReels(): string[] {
  return Array.from(
    { length: REEL_COUNT },
    () => SYMBOLS[randomInt(SYMBOLS.length)],
  );
}

// ============================================
// ENTREGA DEL PREMIO
// ============================================

async function deliverReward(
  guildId: string,
  userId: string,
  userData: UserGameData,
): Promise<boolean> {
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

    delete userData.pendingReward;
    await saveDatabase();

    return true;
  } catch (error) {
    logger.error(
      { err: error, guildId, userId, itemId: REWARD_ITEM_ID },
      "No se pudo confirmar la entrega del premio de Jackpot.",
    );

    return false;
  }
}

// ============================================
// MOTOR DE LA TRAGAMONEDAS
// ============================================

async function startSlotMachine(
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
    await send("Ya tenés una tirada en curso.");
    return;
  }

  activeGames.add(key);

  try {
    const data = await loadDatabase();
    const userData = getUserData(data, guildId, userId);

    if (userData.pendingReward) {
      await send(
        "Tenés una recompensa pendiente de revisión por el equipo de administración. No se iniciará otra tirada para evitar duplicaciones.",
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

    const gameMessage = await send(
      "🎰 **JACKPOT** — Tocá **Girar** para probar suerte.\n\n`[ ❓ | ❓ | ❓ ]`",
      createSpinButton(userId, false),
    );

    let spun = false;

    const collector = gameMessage.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: SPIN_WAIT_MS,
    });

    collector.on("collect", async (buttonInteraction) => {
      if (buttonInteraction.user.id !== userId) {
        await buttonInteraction.reply({
          content: "Esta tirada no te pertenece.",
          ephemeral: true,
        });
        return;
      }

      if (buttonInteraction.customId !== `jackpot:spin:${userId}` || spun) {
        await buttonInteraction.deferUpdate();
        return;
      }

      spun = true;
      await buttonInteraction.deferUpdate();

      // Activamos el cooldown de 1 hora al girar
      const freshData = await loadDatabase();
      const freshUserData = getUserData(freshData, guildId, userId);
      freshUserData.cooldownUntil = Date.now() + COOLDOWN_MS;
      await saveDatabase();

      // Breve animación de giro para que no sea instantáneo ni memorizable
      await gameMessage.edit({
        content: "🎰 **Girando...**\n\n`[ 🎰 | 🎰 | 🎰 ]`",
        components: [],
      });

      await new Promise((resolve) => setTimeout(resolve, 900));

      const result = spinReels();
      const resultText = result.join(" ");
      const won = result.every((symbol) => symbol === result[0]);

      if (!won) {
        await gameMessage.edit({
          content: `${resultText}\nPerdiste! Intentalo mas tarde`,
          components: [],
        });
        collector.stop("finished");
        return;
      }

      const delivered = await deliverReward(
        guildId,
        userId,
        freshUserData,
      );

      if (delivered) {
        await gameMessage.edit({
          content: `${resultText}\nFelicidades! Te llevas una lucky admin`,
          components: [],
        });
      } else {
        await gameMessage.edit({
          content: `${resultText}\nFelicidades! Ganaste una lucky admin, pero hubo un problema al entregarla. Quedó pendiente para revisión del staff.`,
          components: [],
        });
      }

      collector.stop("finished");
    });

    collector.on("end", async (_collected, reason) => {
      try {
        if (!spun && reason !== "finished") {
          await gameMessage.edit({
            content: "Se acabó el tiempo para girar. No se gastó tu cooldown.",
            components: [],
          });
        }
      } catch (error) {
        logger.error(
          { err: error, guildId, userId },
          "Error al cerrar el colector de Jackpot.",
        );
      } finally {
        activeGames.delete(key);
      }
    });
  } catch (error) {
    activeGames.delete(key);

    logger.error(
      { err: error, guildId, userId },
      "Error al iniciar la tragamonedas de Jackpot.",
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
  .setDescription("Probá suerte en la maquinita y ganá 1 Mr Lucky Admin si sacás 3 iguales.");

export async function run(
  message: Message,
  _args: string[],
): Promise<void> {
  if (!message.guild || !message.guildId || !message.member) return;

  await startSlotMachine(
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

    await startSlotMachine(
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
