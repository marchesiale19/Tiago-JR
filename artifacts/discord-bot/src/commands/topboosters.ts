import {
  EmbedBuilder,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type Message,
  type PartialGuildMember,
} from "discord.js";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "../lib/logger";

export type BoosterPeriod = "diario" | "semanal" | "mensual" | "total";

interface BoosterUserRecord {
  userId: string;
  username: string;
  /** Timestamps (ms) de cada boost registrado para filtrar por período */
  boostTimestamps: number[];
  /** Contador acumulado que nunca se reinicia */
  totalPoints: number;
}

type BoosterStore = Record<string, Record<string, BoosterUserRecord>>;

const BOOSTER_POINTS_FILE = path.join(
  process.cwd(),
  "data",
  "booster-points.json",
);

const PERIOD_MS: Record<Exclude<BoosterPeriod, "total">, number> = {
  diario: 24 * 60 * 60 * 1000,
  semanal: 7 * 24 * 60 * 60 * 1000,
  mensual: 30 * 24 * 60 * 60 * 1000,
};

const PERIOD_LABELS: Record<BoosterPeriod, string> = {
  diario: "Diario (últimas 24h)",
  semanal: "Semanal (últimos 7 días)",
  mensual: "Mensual (últimos 30 días)",
  total: "Histórico Total (nunca se reinicia)",
};

let boosterStore: BoosterStore = {};
let boosterLoaded = false;
let boosterLoadPromise: Promise<void> | null = null;
let boosterWriteQueue: Promise<void> = Promise.resolve();

async function loadBoosterStore(): Promise<void> {
  if (boosterLoaded) return;
  if (boosterLoadPromise) return boosterLoadPromise;

  boosterLoadPromise = (async () => {
    try {
      if (existsSync(BOOSTER_POINTS_FILE)) {
        const raw = readFileSync(BOOSTER_POINTS_FILE, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          boosterStore = parsed as BoosterStore;
        } else {
          boosterStore = {};
        }
      } else {
        boosterStore = {};
      }
    } catch (error) {
      logger.error(
        { error, file: BOOSTER_POINTS_FILE },
        "No se pudo cargar el registro de puntos de boosters.",
      );
      boosterStore = {};
    } finally {
      boosterLoaded = true;
      boosterLoadPromise = null;
    }
  })();

  return boosterLoadPromise;
}

async function saveBoosterStore(): Promise<void> {
  boosterWriteQueue = boosterWriteQueue
    .then(async () => {
      const dir = path.dirname(BOOSTER_POINTS_FILE);
      await mkdir(dir, { recursive: true });
      const tempFile = `${BOOSTER_POINTS_FILE}.tmp`;

      await writeFile(tempFile, JSON.stringify(boosterStore, null, 2), "utf8");
      await rename(tempFile, BOOSTER_POINTS_FILE);
    })
    .catch((error) => {
      logger.error(
        { error, file: BOOSTER_POINTS_FILE },
        "No se pudo guardar el registro de puntos de boosters.",
      );
    });

  return boosterWriteQueue;
}

function getGuildRecords(guildId: string): Record<string, BoosterUserRecord> {
  if (!boosterStore[guildId]) {
    boosterStore[guildId] = {};
  }
  return boosterStore[guildId];
}

/**
 * Llamá esta función desde tu evento `guildMemberUpdate`.
 * Suma +1 punto cuando el usuario empieza a boostear o actualiza su `premiumSince`.
 */
export async function handleBoosterMemberUpdate(
  oldMember: GuildMember | PartialGuildMember,
  newMember: GuildMember,
): Promise<void> {
  const oldTime = oldMember.premiumSinceTimestamp ?? 0;
  const newTime = newMember.premiumSinceTimestamp ?? 0;

  // Solo si se añadió / renovó el boost
  if (!newTime || newTime <= oldTime) {
    return;
  }

  await loadBoosterStore();

  const guildRecords = getGuildRecords(newMember.guild.id);
  const existing = guildRecords[newMember.id];
  const now = Date.now();

  if (!existing) {
    guildRecords[newMember.id] = {
      userId: newMember.id,
      username: newMember.user.username,
      boostTimestamps: [now],
      totalPoints: 1,
    };
  } else {
    existing.username = newMember.user.username;
    existing.boostTimestamps.push(now);
    existing.totalPoints += 1;
  }

  await saveBoosterStore();

  logger.info(
    {
      guildId: newMember.guild.id,
      userId: newMember.id,
      totalPoints: guildRecords[newMember.id].totalPoints,
    },
    "Se sumó +1 punto de booster.",
  );
}

function getPointsForPeriod(
  record: BoosterUserRecord,
  period: BoosterPeriod,
  now = Date.now(),
): number {
  if (period === "total") {
    return record.totalPoints;
  }

  const cutoff = now - PERIOD_MS[period];
  return record.boostTimestamps.filter((ts) => ts >= cutoff).length;
}

async function buildTopBoostersEmbed(
  guild: Guild,
  period: BoosterPeriod,
): Promise<EmbedBuilder> {
  await loadBoosterStore();

  const guildRecords = getGuildRecords(guild.id);
  const now = Date.now();

  const ranked = Object.values(guildRecords)
    .map((record) => ({
      userId: record.userId,
      username: record.username,
      points: getPointsForPeriod(record, period, now),
      totalPoints: record.totalPoints,
    }))
    .filter((entry) => entry.points > 0)
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      return b.totalPoints - a.totalPoints;
    })
    .slice(0, 10);

  const medals = ["🥇", "🥈", "🥉"];

  const description =
    ranked.length > 0
      ? ranked
          .map((entry, idx) => {
            const prefix = medals[idx] ?? `**#${idx + 1}**`;
            const extra =
              period !== "total"
                ? ` *(Total histórico: **${entry.totalPoints}**)*`
                : "";
            return `${prefix} <@${entry.userId}> — **${entry.points}** ${
              entry.points === 1 ? "punto" : "puntos"
            }${extra}`;
          })
          .join("\n")
      : "Todavía no hay boosts registrados en este período.";

  return new EmbedBuilder()
    .setColor(0xf47fff)
    .setTitle("💎 Top 10 Boosters")
    .setDescription(
      `Quienes más le meten al server (**1 boost = 1 punto**).\n` +
        `📅 **Filtro:** ${PERIOD_LABELS[period]}\n\n` +
        description,
    )
    .setFooter({
      text: `${guild.name} • El contador nunca se reinicia`,
    })
    .setTimestamp();
}

export const data = new SlashCommandBuilder()
  .setName("topboosters")
  .setDescription("Mirá el top 10 de boosters del servidor.")
  .addStringOption((option) =>
    option
      .setName("periodo")
      .setDescription("Elegí el rango de tiempo a consultar.")
      .setRequired(false)
      .addChoices(
        { name: "Diario", value: "diario" },
        { name: "Semanal", value: "semanal" },
        { name: "Mensual", value: "mensual" },
        { name: "Total", value: "total" },
      ),
  );

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guild) {
    await interaction.reply({
      content: "❌ Este comando solo se puede usar dentro de un servidor.",
      ephemeral: true,
    });
    return;
  }

  const rawPeriod = interaction.options.getString("periodo") as BoosterPeriod | null;
  const period: BoosterPeriod = rawPeriod ?? "total";

  const embed = await buildTopBoostersEmbed(interaction.guild, period);
  await interaction.reply({ embeds: [embed] });
}

function parsePrefixPeriod(args: string[]): BoosterPeriod {
  const arg = (args[0] ?? "").toLowerCase().trim();
  if (arg === "diario" || arg === "semanal" || arg === "mensual" || arg === "total") {
    return arg;
  }
  return "total";
}

export async function run(message: Message, args: string[]): Promise<void> {
  if (!message.guild) {
    await message.reply("❌ Este comando solo se puede usar dentro de un servidor.");
    return;
  }

  const period = parsePrefixPeriod(args);
  const embed = await buildTopBoostersEmbed(message.guild, period);
  await message.reply({ embeds: [embed] });
}
