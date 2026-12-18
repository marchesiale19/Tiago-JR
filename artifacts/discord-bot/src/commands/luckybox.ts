import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type Message,
  type User,
} from "discord.js";

import pkg from "unb-api";
const { Client: UnbClient } = pkg;

import { logger } from "../lib/logger";

import { db } from "@workspace/db";
import { cooldownsTable } from "@workspace/db/schema";
import { eq, and } from "drizzle-orm";

import {
  readFile,
  writeFile,
  mkdir,
  rename,
} from "node:fs/promises";

import {
  pickBombReward,
  type BombType,
} from "./bomb";

import path from "node:path";
import { isAdminAbuseActive } from "./adminabuse";

/* ========================================================================== */
/*                           CONFIGURACIÓN API                                */
/* ========================================================================== */

const UNBELIEVABOAT_API_KEY =
  process.env["UNBELIEVABOAT_API_KEY"];

if (!UNBELIEVABOAT_API_KEY) {
  throw new Error(
    "❌ Falta la variable de entorno UNBELIEVABOAT_API_KEY.",
  );
}

const unb = new UnbClient(UNBELIEVABOAT_API_KEY);

const LUCKYBOX_LOG_CHANNEL_ID =
  "1555430585403703396";

/* ========================================================================== */
/*                         LOGS DE LUCKYBOX DAR                               */
/* ========================================================================== */

async function sendLuckyboxLog(
  guild: Guild,
  moderatorUser: User,
  targetUser: User,
  cajaNombre: string,
): Promise<void> {
  try {
    const channel =
      await guild.client.channels.fetch(
        LUCKYBOX_LOG_CHANNEL_ID,
      );

    if (
      !channel ||
      !channel.isTextBased() ||
      !("send" in channel)
    ) {
      logger.warn(
        {
          channelId: LUCKYBOX_LOG_CHANNEL_ID,
          guildId: guild.id,
        },
        "No se encontró un canal válido para los logs de Luckybox.",
      );

      return;
    }

    const itemId =
      getLuckyboxItemId(cajaNombre);

    const logEmbed =
      new EmbedBuilder()
        .setColor(0x57F287)
        .setTitle("<:WinterBox:1580421172636426262> Registro de Luckybox entregada")
        .setDescription(
          `**${moderatorUser.username}** le entregó una **${cajaNombre}** a **${targetUser.username}**.`,
        )
        .addFields(
          {
            name: "👤 Responsable",
            value:
              `<@${moderatorUser.id}>\n` +
              `ID: \`${moderatorUser.id}\``,
            inline: true,
          },
          {
            name: "🎯 Destinatario",
            value:
              `<@${targetUser.id}>\n` +
              `ID: \`${targetUser.id}\``,
            inline: true,
          },
          {
            name: "📦 Luckybox",
            value:
              `**${cajaNombre}**\n` +
              `ID: \`${itemId ?? "Desconocido"}\``,
            inline: false,
          },
          {
            name: "🌐 Servidor",
            value:
              `**${guild.name}**\n` +
              `ID: \`${guild.id}\``,
            inline: false,
          },
        )
        .setFooter({
          text: "Sistema de Luckybox • Auditoría de entregas",
        })
        .setTimestamp();

    await channel.send({
      embeds: [logEmbed],
    });
  } catch (err) {
    logger.error(
      {
        err,
        guildId: guild.id,
        moderatorUserId: moderatorUser.id,
        targetUserId: targetUser.id,
        cajaNombre,
        logChannelId: LUCKYBOX_LOG_CHANNEL_ID,
      },
      "No se pudo enviar el log de Luckybox.",
    );
  }
}

const LUCKYBOX_DROP_LOG_SOURCE_GUILD_ID =
  "1437644356977823884";

const LUCKYBOX_DROP_LOG_TARGET_GUILD_ID =
  "1541513034139435081";

const LUCKYBOX_DROP_LOG_CHANNEL_ID =
  "1557861151428313150";

/* ========================================================================== */
/*                              IDS DE ROLES                                  */
/* ========================================================================== */

const ROL_SEGURO_ID =
  "1461499864457412865";

const ROL_QUEBRADO_ID =
  "1478210697199353976";

const ROL_ESCLAVO_SADY_ID =
  "1478210995066372337";

const ROL_ESCLAVO_RAYII_ID =
  "1478210926883639456";

const ROL_ESCLAVO_BAX_ID =
  "1461517408203313244";

const ROL_ESCLAVO_SANTIAGO_ID =
  "1461961845513519187";

const ROL_ESCLAVO_RAYI_ID =
  "1478210926883639456";

const ROL_OMG_BRO_ID =
  "1478217120465555630";

const ROL_TOP_CASINO_ID =
  "1546068235072442398";

const GUILD_TOP_CASINO_ID = "1437644356977823884";

const ROL_REQUERIDO_ABRIR_ID = "1543094224403308639";

const ROL_SUPER_BOOSTER_ID = "1529006891605295276";

/* ========================================================================== */
/*                                  TIPOS                                     */
/* ========================================================================== */

type RewardType =
  | "positivo"
  | "negativo"
  | "rol_seguro"
  | "rol_quebrado"
  | "rol_esclavo_sady"
  | "rol_esclavo_rayii"
  | "rol_esclavo_bax"
  | "rol_esclavo_santiago"
  | "rol_esclavo_rayi"
  | "rol_omg_bro";

interface LuckyboxReward {
  readonly texto: string;
  readonly valor: number;
  readonly tipo: RewardType;
  readonly probabilidad: string;
}

interface InventoryItem {
  item_id?: string;
  itemId?: string;
  id?: string;
  name?: string;
  item_name?: string;
  quantity?: number | string;
  quantiy?: number | string;
  count?: number | string;
}

interface SyncTopCasinoResult {
  success: boolean;
  added: number;
  removed: number;
  error?: string;
}

type ReplyFunction = (
  options: any,
) => Promise<any>;

/* ========================================================================== */
/*                         CONFIGURACIÓN ROBAR                                */
/* ========================================================================== */

const ROBAR_COOLDOWN_MS = 1 * 60 * 60 * 1000;

const ROBAR_COOLDOWN_FILE = path.join(
  process.cwd(),
  "data",
  "luckybox-rob-cooldowns.json",
);

type RobarCooldownStore = Record<string, number>;

let robarCooldownStore: RobarCooldownStore = {};

let robarCooldownLoaded = false;

let robarCooldownLoadPromise: Promise<void> | null = null;

let robarCooldownWriteQueue: Promise<void> = Promise.resolve();

const activeLuckyboxRobs = new Set<string>();

async function loadRobarCooldowns(): Promise<void> {
  if (robarCooldownLoaded) return;

  if (robarCooldownLoadPromise) {
    return robarCooldownLoadPromise;
  }

  robarCooldownLoadPromise = (async () => {
    try {
      const raw = await readFile(
        ROBAR_COOLDOWN_FILE,
        "utf8",
      );

      const parsed = JSON.parse(raw);

      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        robarCooldownStore = parsed as RobarCooldownStore;
      } else {
        robarCooldownStore = {};
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        logger.error(
          { err, file: ROBAR_COOLDOWN_FILE },
          "No se pudo cargar el cooldown de Luckybox Robar.",
        );
      }

      robarCooldownStore = {};
    } finally {
      robarCooldownLoaded = true;
      robarCooldownLoadPromise = null;
    }
  })();

  return robarCooldownLoadPromise;
}

function getRobarCooldownKey(
  guildId: string,
  userId: string,
): string {
  return `${guildId}:${userId}`;
}

async function saveRobarCooldowns(): Promise<void> {
  robarCooldownWriteQueue =
    robarCooldownWriteQueue.then(async () => {
      const directory = path.dirname(
        ROBAR_COOLDOWN_FILE,
      );

      await mkdir(directory, {
        recursive: true,
      });

      const temporaryFile =
        `${ROBAR_COOLDOWN_FILE}.tmp`;

      await writeFile(
        temporaryFile,
        JSON.stringify(robarCooldownStore, null, 2),
        "utf8",
      );

      await rename(
        temporaryFile,
        ROBAR_COOLDOWN_FILE,
      );
    }).catch((err) => {
      logger.error(
        { err, file: ROBAR_COOLDOWN_FILE },
        "No se pudo guardar el cooldown de Luckybox Robar.",
      );
    });

  return robarCooldownWriteQueue;
}

/* ========================================================================== */
/*                        CONFIGURACIÓN COLLECT                               */
/* ========================================================================== */

export const COLLECT_COOLDOWN_MS =
  6 * 24 * 60 * 60 * 1000;

const COLLECT_COOLDOWN_FILE =
  path.join(
    process.cwd(),
    "data",
    "luckybox-collect-cooldowns.json",
  );

type CollectCooldownStore =
  Record<string, number>;

let collectCooldownStore:
  CollectCooldownStore = {};

let collectCooldownStoreLoaded =
  false;

let collectCooldownStoreLoadPromise:
  Promise<void> | null = null;

let collectCooldownWriteQueue:
  Promise<void> = Promise.resolve();

/* ========================================================================== */
/*                        ROLES ESPECIALES COLLECT                            */
/* ========================================================================== */

export const COLLECT_ROLES = {
  JEFE: {
    roleId: "1568863822016684074",
    roleName: "👑 <span> </span>ヽJEFE",
    rewards: [],
  },

  EXITOSO: {
    roleId: "1525558889779822664",
    roleName: "👑ヽEXITOSO",
    rewards: [
      {
        cajaNombre: "Winter Box Común",
        quantity: 1,
      },
    ],
  },

  SUPER_BOOSTER: {
    roleId: "1529006891605295276",
    roleName: "⚡ Super Booster",
    rewards: [],
  },

  MEJOR_MIEMBRO: {
    roleId: "1525558946272772247",
    roleName: "⭐️ヽMEJOR MIEMBRO",
    rewards: [
      {
        cajaNombre: "Winter Box Raro",
        quantity: 1,
      },
    ],
  },

  MIEMBRO_DEL_MES: {
    roleId: "1545147355928600597",
    roleName: "🌟ヽMIEMBRO DEL MES",
    rewards: [
      {
        cajaNombre: "Winter Box Épico",
        quantity: 1,
      },
    ],
  },

  CAMPEON: {
    roleId: "1528916496213086310",
    roleName: "🏆 ヽCAMPEON",
    rewards: [
      {
        cajaNombre: "Winter Box Épico",
        quantity: 1,
      },
      {
        cajaNombre: "Winter Box Raro",
        quantity: 1,
      },
    ],
  },
} as const;

/* ========================================================================== */
/*                           IDS DE LUCKYBOX                                  */
/* ========================================================================== */

const LUCKYBOX_IDS: Record<string, string> = {
  "winter box común":
    "1545211721772305804",

  "winter box comun":
    "1545211721772305804",

  "winter box raro":
    "1548866970819101248",

  "winter box épico":
    "1461518959055602890",

  "winter box epico":
    "1461518959055602890",

  "winter box escarcha":
    "1461563297299040148",
};

/* ========================================================================== */
/*                          ROLES AUTORIZADOS                                 */
/* ========================================================================== */

export const AUTHORIZED_ROLES: readonly string[] = [
  "1522807097920720967", // Manager
  "1522434536796061816", // Desarrollador
];

/* ========================================================================== */
/*                   CONFIGURACIÓN LUCKYBOX REPARTIR (JEFE)                   */
/* ========================================================================== */

const ROL_REPARTIR_LUCKYBOX_ID = "1568863822016684074";
const CANAL_ANUNCIOS_CASINO_ID = "1543114382689574932";
const ROL_CASINO_PARTICIPANTE_ID = "1543094224403308639";
const REPARTIR_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const REPARTIR_MAX_USOS = 3;
const IMAGEN_JEFE_DECIDIDO = "https://i.postimg.cc/G2WLQkCm/Gemini-Generated-Image-dk7pskdk7pskdk7p.jpg";
const REPARTIR_STATE_FILE = path.join(
  process.cwd(),
  "data",
  "luckybox-repartir-state.json",
);

interface RepartirUserState {
  timestamps: number[];
  lastWinners: string[];
}

type RepartirStateStore = Record<string, RepartirUserState>;
let repartirStateStore: RepartirStateStore = {};
let repartirStateLoaded = false;

async function loadRepartirState(): Promise<void> {
  if (repartirStateLoaded) return;
  try {
    const raw = await readFile(REPARTIR_STATE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      repartirStateStore = parsed as RepartirStateStore;
    }
  } catch (err: any) {
    if (err?.code !== "ENOENT") {
      logger.error({ err }, "No se pudo cargar el estado de luckybox repartir.");
    }
    repartirStateStore = {};
  } finally {
    repartirStateLoaded = true;
  }
}

async function saveRepartirState(): Promise<void> {
  try {
    const directory = path.dirname(REPARTIR_STATE_FILE);
    await mkdir(directory, { recursive: true });
    const tempFile = `${REPARTIR_STATE_FILE}.tmp`;
    await writeFile(tempFile, JSON.stringify(repartirStateStore, null, 2), "utf8");
    await rename(tempFile, REPARTIR_STATE_FILE);
  } catch (err) {
    logger.error({ err }, "No se pudo guardar el estado de luckybox repartir.");
  }
}

/* ========================================================================== */
/*                         ROLES AUTORIZADOS PARA DROP                        */
/* ========================================================================== */

const LUCKYBOX_DROP_AUTHORIZED_ROLES: readonly string[] = [
  "1451383215603585140", // Owner
  "1508266687689003039", // Co-Owner
  "1512634750152478851", // Jefe Staff
  "1569589134962462790", // Administrador Elite
  "1522434536796061816", // Desarrollador
  "1453211902267228160", // Administrador
  "1509760475653472287", // Administrador [PB]
  "1522807097920720967", // Manager
];

// IDs exclusivos de usuarios con comportamiento de booster y canal restringido
const LUCKYBOX_BOOSTER_USER_IDS: readonly string[] = [
  "1503876451315880016", // Sowi
  "1513030929206087752", // Héctor
  "1553792130261057565", // Isidora
];

const EVENT_ORGANIZER_ROLE_ID = "1557150990166134836";
const EVENT_ORGANIZER_MAX_DROPS = 3;
const EVENT_ORGANIZER_BOXES = [
  "Winter Box Común",
  "Winter Box Raro",
  "Winter Box Épico",
] as const;

const BRAZIL_TIME_ZONE = "America/Cuiaba";

function getBrazilNoonCycleInfo(now = new Date()): {
  cycleKey: string;
  nextNoonUnix: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BRAZIL_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const map = Object.fromEntries(
    parts.filter((p) => p.type !== "literal").map((p) => [p.type, p.value]),
  );

  const hour = Number(map.hour ?? "0");
  const [year, month, day] = `${map.year}-${map.month}-${map.day}`
    .split("-")
    .map(Number);

  const cycleStartUtc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (hour < 12) {
    cycleStartUtc.setUTCDate(cycleStartUtc.getUTCDate() - 1);
  }

  const nextNoonUtc = new Date(cycleStartUtc.getTime());
  nextNoonUtc.setUTCDate(nextNoonUtc.getUTCDate() + 1);

  return {
    cycleKey: cycleStartUtc.toISOString().slice(0, 10),
    nextNoonUnix: Math.floor(nextNoonUtc.getTime() / 1000),
  };
}

interface OrganizerDropCycle {
  cycleKey: string;
  used: number;
}

const ORGANIZER_DROP_USAGE_FILE = path.join(
  process.cwd(),
  "data",
  "luckybox-organizer-drops.json",
);

let organizerDropUsageStore: Record<string, OrganizerDropCycle> = {};
let organizerDropUsageLoaded = false;
let organizerDropUsageLoadPromise: Promise<void> | null = null;
let organizerDropUsageWriteQueue: Promise<void> = Promise.resolve();

async function loadOrganizerDropUsage(): Promise<void> {
  if (organizerDropUsageLoaded) return;

  if (organizerDropUsageLoadPromise) {
    return organizerDropUsageLoadPromise;
  }

  organizerDropUsageLoadPromise = (async () => {
    try {
      const raw = await readFile(ORGANIZER_DROP_USAGE_FILE, "utf8");
      const parsed = JSON.parse(raw);

      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        organizerDropUsageStore = parsed as Record<string, OrganizerDropCycle>;
      } else {
        organizerDropUsageStore = {};
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        logger.warn(
          { err, file: ORGANIZER_DROP_USAGE_FILE },
          "No se pudo leer el archivo de drops de organizadores. Se iniciará uno nuevo.",
        );
      }

      organizerDropUsageStore = {};
    } finally {
      organizerDropUsageLoaded = true;
      organizerDropUsageLoadPromise = null;
    }
  })();

  return organizerDropUsageLoadPromise;
}

async function saveOrganizerDropUsage(): Promise<void> {
  organizerDropUsageWriteQueue = organizerDropUsageWriteQueue
    .then(async () => {
      const directory = path.dirname(ORGANIZER_DROP_USAGE_FILE);
      await mkdir(directory, { recursive: true });
      const temporaryFile = `${ORGANIZER_DROP_USAGE_FILE}.tmp`;

      await writeFile(
        temporaryFile,
        JSON.stringify(organizerDropUsageStore, null, 2),
        "utf8",
      );

      await rename(temporaryFile, ORGANIZER_DROP_USAGE_FILE);
    })
    .catch((err) => {
      logger.error(
        { err, file: ORGANIZER_DROP_USAGE_FILE },
        "No se pudo guardar el uso de drops de organizadores.",
      );
    });

  return organizerDropUsageWriteQueue;
}

async function getOrganizerRemainingDrops(
  guildId: string,
  userId: string,
): Promise<{
  remaining: number;
  nextNoonUnix: number;
}> {
  await loadOrganizerDropUsage();

  const key = `${guildId}:${userId}`;
  const { cycleKey, nextNoonUnix } = getBrazilNoonCycleInfo(new Date());
  const current = organizerDropUsageStore[key];

  if (!current || current.cycleKey !== cycleKey) {
    organizerDropUsageStore[key] = { cycleKey, used: 0 };
    await saveOrganizerDropUsage();
    return { remaining: EVENT_ORGANIZER_MAX_DROPS, nextNoonUnix };
  }

  return {
    remaining: Math.max(0, EVENT_ORGANIZER_MAX_DROPS - current.used),
    nextNoonUnix,
  };
}

async function consumeOrganizerDrop(guildId: string, userId: string): Promise<void> {
  await loadOrganizerDropUsage();

  const key = `${guildId}:${userId}`;
  const { cycleKey } = getBrazilNoonCycleInfo(new Date());
  const current = organizerDropUsageStore[key];

  if (!current || current.cycleKey !== cycleKey) {
    organizerDropUsageStore[key] = { cycleKey, used: 1 };
    await saveOrganizerDropUsage();
    return;
  }

  current.used += 1;
  await saveOrganizerDropUsage();
}

/* ========================================================================== */
/*                     LÍMITES DE LUCKYBOX DROP                              */
/* ========================================================================== */

const LUCKYBOX_DROP_LIMITS = {
  "Winter Box Común": {
    max: 6,
    period: "day",
  },
  "Winter Box Raro": {
    max: 3,
    period: "day",
  },
  "Winter Box Épico": {
    max: 2,
    period: "day",
  },
  "Winter Box Escarcha": {
    max: 2,
    period: "weekend",
  },
} as const;

interface LuckyboxDropUsage {
  common: number;
  rare: number;
  epic: number;
  admin: number;
  date: string;
  weekendKey: string;
}

const LUCKYBOX_DROP_LIMIT_FILE =
  path.join(
    process.cwd(),
    "data",
    "luckybox-drop-usage.json",
  );

let luckyboxDropUsage:
  Record<string, LuckyboxDropUsage> = {};

let luckyboxDropUsageLoaded = false;

let luckyboxDropUsageLoadPromise:
  Promise<void> | null = null;

let luckyboxDropUsageWriteQueue:
  Promise<void> = Promise.resolve();

/* ========================================================================== */
/*                  PERSISTENCIA DE LÍMITES DE DROP                           */
/* ========================================================================== */

async function loadLuckyboxDropUsage(): Promise<void> {
  if (luckyboxDropUsageLoaded) {
    return;
  }

  if (luckyboxDropUsageLoadPromise) {
    return luckyboxDropUsageLoadPromise;
  }

  luckyboxDropUsageLoadPromise =
    (async () => {
      try {
        const raw =
          await readFile(
            LUCKYBOX_DROP_LIMIT_FILE,
            "utf8",
          );

        const parsed = JSON.parse(raw);

        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed)
        ) {
          luckyboxDropUsage =
            parsed as Record<
              string,
              LuckyboxDropUsage
            >;
        } else {
          luckyboxDropUsage = {};
        }
      } catch (err: any) {
        if (err?.code !== "ENOENT") {
          logger.warn(
            {
              err,
              file:
                LUCKYBOX_DROP_LIMIT_FILE,
            },
            "No se pudo leer el archivo de límites de Luckybox Drop. Se iniciará uno nuevo.",
          );
        }

        luckyboxDropUsage = {};
      } finally {
        luckyboxDropUsageLoaded = true;
        luckyboxDropUsageLoadPromise = null;
      }
    })();

  return luckyboxDropUsageLoadPromise;
}

async function saveLuckyboxDropUsage(): Promise<void> {
  luckyboxDropUsageWriteQueue =
    luckyboxDropUsageWriteQueue.then(
      async () => {
        const directory =
          path.dirname(
            LUCKYBOX_DROP_LIMIT_FILE,
          );

        await mkdir(directory, {
          recursive: true,
        });

        const temporaryFile =
          `${LUCKYBOX_DROP_LIMIT_FILE}.tmp`;

        await writeFile(
          temporaryFile,
          JSON.stringify(
            luckyboxDropUsage,
            null,
            2,
          ),
          "utf8",
        );

        await rename(
          temporaryFile,
          LUCKYBOX_DROP_LIMIT_FILE,
        );
      },
    ).catch((err) => {
      logger.error(
        {
          err,
          file:
            LUCKYBOX_DROP_LIMIT_FILE,
        },
        "No se pudo guardar el uso de Luckybox Drop.",
      );
    });

  return luckyboxDropUsageWriteQueue;
}

/* ========================================================================== */
/*                         FECHAS DE DROP                                     */
/* ========================================================================== */

function getDateKey(
  date = new Date(),
): string {
  return [
    date.getFullYear(),
    String(
      date.getMonth() + 1,
    ).padStart(2, "0"),
    String(
      date.getDate(),
    ).padStart(2, "0"),
  ].join("-");
}

function getWeekendKey(
  date = new Date(),
): string {
  const day =
    date.getDay();

  const weekendDate =
    new Date(date);

  if (day === 0) {
    weekendDate.setDate(
      weekendDate.getDate() - 1,
    );
  }

  return getDateKey(
    weekendDate,
  );
}

function isWeekend(
  date = new Date(),
): boolean {
  const day =
    date.getDay();

  return (
    day === 0 ||
    day === 6
  );
}

function getDropUsage(
  guildId: string,
  now = new Date(),
): LuckyboxDropUsage {
  const dateKey =
    getDateKey(now);

  const weekendKey =
    getWeekendKey(now);

  const existing =
    luckyboxDropUsage[guildId];

  if (!existing) {
    const usage: LuckyboxDropUsage = {
      common: 0,
      rare: 0,
      epic: 0,
      admin: 0,
      date: dateKey,
      weekendKey,
    };

    luckyboxDropUsage[guildId] =
      usage;

    return usage;
  }

  if (
    existing.date !== dateKey
  ) {
    existing.common = 0;
    existing.rare = 0;
    existing.epic = 0;
    existing.date = dateKey;
  }

  if (
    existing.weekendKey !==
    weekendKey
  ) {
    existing.admin = 0;
    existing.weekendKey =
      weekendKey;
  }

  return existing;
}

function getDropUsageKey(
  cajaNombre: string,
): "common" | "rare" | "epic" | "admin" {
  const normalized =
    normalizeName(cajaNombre);

  if (
    normalized.includes("comun")
  ) {
    return "common";
  }

  if (
    normalized.includes("raro")
  ) {
    return "rare";
  }

  if (
    normalized.includes("epico")
  ) {
    return "epic";
  }

  return "admin";
}

async function checkLuckyboxDropLimit(
  guildId: string,
  cajaNombre: string,
  userId: string,
): Promise<{
  allowed: boolean;
  remaining: number;
  limit: number;
  reason?: string;
}> {
  const isBoosterUser = LUCKYBOX_BOOSTER_USER_IDS.includes(userId);
  const usageKey = getDropUsageKey(cajaNombre);
  if (isAdminAbuseActive(guildId)) {
    return { allowed: true, remaining: 999, limit: 999 };
  }

  if (isBoosterUser && usageKey !== "admin") {
    return {
      allowed: true,
      remaining: 999,
      limit: 999,
    };
  }

  await loadLuckyboxDropUsage();

  const now = new Date();
  const usage = getDropUsage(guildId, now);

  if (usageKey === "admin") {
    if (isBoosterUser) {
      const weeklyAdminCount = usage.admin;
      if (weeklyAdminCount >= 1) {
        return {
          allowed: false,
          remaining: 0,
          limit: 1,
          reason: "Ya alcanzaste el límite de **1 Winter Box Escarcha** semanal en el chat de boosters.",
        };
      }
      return { allowed: true, remaining: 1 - weeklyAdminCount, limit: 1 };
    }

    if (!isWeekend(now)) {
      return {
        allowed: false,
        remaining: 0,
        limit: 2,
        reason:
          "Las **Winter Box Escarcha** solamente pueden soltarse los sábados y domingos.",
      };
    }

    const remaining = Math.max(0, 2 - usage.admin);
    if (remaining <= 0) {
      return {
        allowed: false,
        remaining: 0,
        limit: 2,
        reason:
          "Ya se alcanzó el límite de **2 Winter Box Escarcha** para este fin de semana.",
      };
    }

    return { allowed: true, remaining, limit: 2 };
  }

  if (usageKey === "common") {
    const remaining = Math.max(0, 6 - usage.common);
    if (remaining <= 0) {
      return {
        allowed: false,
        remaining: 0,
        limit: 6,
        reason: "Ya se alcanzó el límite de **6 Winter Box Común** para hoy.",
      };
    }
    return { allowed: true, remaining, limit: 6 };
  }

  if (usageKey === "rare") {
    const remaining = Math.max(0, 3 - usage.rare);
    if (remaining <= 0) {
      return {
        allowed: false,
        remaining: 0,
        limit: 3,
        reason: "Ya se alcanzó el límite de **3 Winter Box Raro** para hoy.",
      };
    }
    return { allowed: true, remaining, limit: 3 };
  }

  const remaining = Math.max(0, 2 - usage.epic);
  if (remaining <= 0) {
    return {
      allowed: false,
      remaining: 0,
      limit: 2,
      reason: "Ya se alcanzó el límite de **2 Winter Box Épico** para hoy.",
    };
  }

  return { allowed: true, remaining, limit: 2 };
}

async function registerLuckyboxDrop(
  guildId: string,
  cajaNombre: string,
): Promise<void> {
  await loadLuckyboxDropUsage();

  const usage =
    getDropUsage(
      guildId,
      new Date(),
    );

  const usageKey =
    getDropUsageKey(
      cajaNombre,
    );

  usage[usageKey]++;

  await saveLuckyboxDropUsage();
}

const LUCKYBOX_DROP_BUTTON_PREFIX =
  "luckybox_drop_claim";

const LUCKYBOX_DROP_ORANGE =
  0xFFA500;

const LUCKYBOX_DROP_GREEN =
  0x57F287;

export interface ActiveLuckyboxDrop {
  readonly dropId: string;
  readonly guildId: string;
  readonly channelId: string;
  readonly messageId: string;
  readonly cajaNombre: string;
  readonly itemId: string;

  claimed: boolean;
  claimedBy?: string;
}

export const activeLuckyboxDrops =
  new Map<
    string,
    ActiveLuckyboxDrop
  >();

const LUCKYBOX_BOOSTER_CHANNEL_ID =
  "1453079776951537835";

const LUCKYBOX_BOOSTER_ROLE_ID =
  "1453071091340808466";

const ROLE_MAP: Record<string, string> = {
  rol_seguro: ROL_SEGURO_ID,
  rol_quebrado: ROL_QUEBRADO_ID,
  rol_esclavo_sady: ROL_ESCLAVO_SADY_ID,
  rol_esclavo_rayii: ROL_ESCLAVO_RAYII_ID,
  rol_esclavo_bax: ROL_ESCLAVO_BAX_ID,
  rol_esclavo_santiago: ROL_ESCLAVO_SANTIAGO_ID,
  rol_esclavo_rayi: ROL_ESCLAVO_RAYI_ID,
  rol_omg_bro: ROL_OMG_BRO_ID,
};

export const COMMON_LUCKYBOX_REWARDS = [
  {
    texto: "45,000 Frijoles",
    valor: 45000,
    tipo: "positivo",
    probabilidad: "25.0%",
  },
  {
    texto: "60,000 Frijoles",
    valor: 60000,
    tipo: "positivo",
    probabilidad: "20.0%",
  },
  {
    texto: "65,000 Frijoles",
    valor: 65000,
    tipo: "positivo",
    probabilidad: "15.0%",
  },
  {
    texto: "80,000 Frijoles",
    valor: 80000,
    tipo: "positivo",
    probabilidad: "8.0%",
  },
  {
    texto: "100,000 Frijoles",
    valor: 100000,
    tipo: "positivo",
    probabilidad: "3.0%",
  },
  {
    texto: "-20,000 Frijoles",
    valor: -20000,
    tipo: "negativo",
    probabilidad: "20.0%",
  },
  {
    texto: "-25,000 Frijoles",
    valor: -25000,
    tipo: "negativo",
    probabilidad: "9.0%",
  },
] as const satisfies readonly LuckyboxReward[];

export const RARE_LUCKYBOX_REWARDS = [
  {
    texto: "350,000 Frijoles",
    valor: 350000,
    tipo: "positivo",
    probabilidad: "25.0%",
  },
  {
    texto: "550,000 Frijoles",
    valor: 550000,
    tipo: "positivo",
    probabilidad: "12.0%",
  },
  {
    texto: `Rol <@&${ROL_SEGURO_ID}>`,
    valor: 0,
    tipo: "rol_seguro",
    probabilidad: "8.0%",
  },
  {
    texto: "-150,000 Frijoles",
    valor: -150000,
    tipo: "negativo",
    probabilidad: "34.0%",
  },
  {
    texto: "-250,000 Frijoles",
    valor: -250000,
    tipo: "negativo",
    probabilidad: "20.0%",
  },
] as const satisfies readonly LuckyboxReward[];

export const EPIC_LUCKYBOX_REWARDS = [
  {
    texto: "1,200,000 Frijoles",
    valor: 1200000,
    tipo: "positivo",
    probabilidad: "22.0%",
  },
  {
    texto: "1,800,000 Frijoles",
    valor: 1800000,
    tipo: "positivo",
    probabilidad: "12.0%",
  },
  {
    texto: "2,500,000 Frijoles",
    valor: 2500000,
    tipo: "positivo",
    probabilidad: "5.0%",
  },
  {
    texto: `Rol <@&${ROL_ESCLAVO_SADY_ID}>`,
    valor: 0,
    tipo: "rol_esclavo_sady",
    probabilidad: "0.8%",
  },
  {
    texto: `Rol <@&${ROL_ESCLAVO_RAYII_ID}>`,
    valor: 0,
    tipo: "rol_esclavo_rayii",
    probabilidad: "0.2%",
  },
  {
    texto: "-600,000 Frijoles",
    valor: -600000,
    tipo: "negativo",
    probabilidad: "35.0%",
  },
  {
    texto: "-1,000,000 Frijoles",
    valor: -1000000,
    tipo: "negativo",
    probabilidad: "25.0%",
  },
] as const satisfies readonly LuckyboxReward[];

export const ADMIN_LUCKYBOX_REWARDS = [
  {
    texto: "67,000 Frijoles",
    valor: 67000,
    tipo: "positivo",
    probabilidad: "25.0%",
  },
  {
    texto: "75,000 Frijoles",
    valor: 75000,
    tipo: "positivo",
    probabilidad: "20.0%",
  },
  {
    texto: "100,000 Frijoles",
    valor: 100000,
    tipo: "positivo",
    probabilidad: "15.0%",
  },
  {
    texto: "235,000 Frijoles",
    valor: 235000,
    tipo: "positivo",
    probabilidad: "10.0%",
  },
  {
    texto: "500,000 Frijoles",
    valor: 500000,
    tipo: "positivo",
    probabilidad: "5.0%",
  },
  {
    texto: "750,000 Frijoles",
    valor: 750000,
    tipo: "positivo",
    probabilidad: "3.0%",
  },
  {
    texto: "1,000,000 Frijoles",
    valor: 1000000,
    tipo: "positivo",
    probabilidad: "1.8%",
  },
  {
    texto: "2,000,000 Frijoles",
    valor: 2000000,
    tipo: "positivo",
    probabilidad: "0.2%",
  },
  {
    texto: `Rol <@&${ROL_ESCLAVO_SADY_ID}>`,
    valor: 0,
    tipo: "rol_esclavo_sady",
    probabilidad: "4.0%",
  },
  {
    texto: `Rol <@&${ROL_ESCLAVO_RAYI_ID}>`,
    valor: 0,
    tipo: "rol_esclavo_rayi",
    probabilidad: "3.0%",
  },
  {
    texto: `Rol <@&${ROL_ESCLAVO_SANTIAGO_ID}>`,
    valor: 0,
    tipo: "rol_esclavo_santiago",
    probabilidad: "2.0%",
  },
  {
    texto: `Rol <@&${ROL_ESCLAVO_BAX_ID}>`,
    valor: 0,
    tipo: "rol_esclavo_bax",
    probabilidad: "1.0%",
  },
  {
    texto: "-100,000 Frijoles",
    valor: -100000,
    tipo: "negativo",
    probabilidad: "5.0%",
  },
] as const satisfies readonly LuckyboxReward[];

function pickWeightedAmount(
  min: number,
  max: number,
  step = 100,
  biasExponent = 2.2,
): number {
  const safeMin = Math.min(min, max);
  const safeMax = Math.max(min, max);
  // u in [0, 1): u^biasExponent sesga fuerte hacia valores bajos
  const u = Math.random();
  const skewed = Math.pow(u, biasExponent);
  const raw = safeMin + skewed * (safeMax - safeMin);
  const stepped = Math.round(raw / step) * step;
  return Math.max(safeMin, Math.min(safeMax, stepped));
}

function formatMoney(amount: number): string {
  return `${amount.toLocaleString("en-US")} Frijoles`;
}

export function pickReward(
  cajaNombre: string,
): LuckyboxReward {
  const nombreLower = normalizeName(cajaNombre);
  const roll = Math.random() * 100;

  if (nombreLower.includes("escarcha") || nombreLower.includes("admin")) {
    // Roles Escarcha/Admin: 4% Sady, 3% Rayi, 2% Santiago, 1% Bax (total 10%) -> 90% plata
    if (roll < 4.0) {
      return {
        texto: `Rol <@&${ROL_ESCLAVO_SADY_ID}>`,
        valor: 0,
        tipo: "rol_esclavo_sady",
        probabilidad: "4.0%",
      };
    }
    if (roll < 7.0) {
      return {
        texto: `Rol <@&${ROL_ESCLAVO_RAYI_ID}>`,
        valor: 0,
        tipo: "rol_esclavo_rayi",
        probabilidad: "3.0%",
      };
    }
    if (roll < 9.0) {
      return {
        texto: `Rol <@&${ROL_ESCLAVO_SANTIAGO_ID}>`,
        valor: 0,
        tipo: "rol_esclavo_santiago",
        probabilidad: "2.0%",
      };
    }
    if (roll < 10.0) {
      return {
        texto: `Rol <@&${ROL_ESCLAVO_BAX_ID}>`,
        valor: 0,
        tipo: "rol_esclavo_bax",
        probabilidad: "1.0%",
      };
    }

    const amount = pickWeightedAmount(1_200_000, 3_000_000, 1_000, 2.4);
    return {
      texto: formatMoney(amount),
      valor: amount,
      tipo: "positivo",
      probabilidad: "90.0% (ponderada)",
    };
  }

  if (nombreLower.includes("epico")) {
    // Roles Épico: 0.8% Sady, 0.2% Rayi (total 1%) -> 99% plata
    if (roll < 0.8) {
      return {
        texto: `Rol <@&${ROL_ESCLAVO_SADY_ID}>`,
        valor: 0,
        tipo: "rol_esclavo_sady",
        probabilidad: "0.8%",
      };
    }
    if (roll < 1.0) {
      return {
        texto: `Rol <@&${ROL_ESCLAVO_RAYII_ID}>`,
        valor: 0,
        tipo: "rol_esclavo_rayii",
        probabilidad: "0.2%",
      };
    }

    const amount = pickWeightedAmount(1_200_000, 2_500_000, 1_000, 2.3);
    return {
      texto: formatMoney(amount),
      valor: amount,
      tipo: "positivo",
      probabilidad: "99.0% (ponderada)",
    };
  }

  if (nombreLower.includes("raro")) {
    // Rol Raro: 8% Seguro -> 92% plata
    if (roll < 8.0) {
      return {
        texto: `Rol <@&${ROL_SEGURO_ID}>`,
        valor: 0,
        tipo: "rol_seguro",
        probabilidad: "8.0%",
      };
    }

    const amount = pickWeightedAmount(350_000, 550_000, 500, 2.1);
    return {
      texto: formatMoney(amount),
      valor: amount,
      tipo: "positivo",
      probabilidad: "92.0% (ponderada)",
    };
  }

  // Común: 100% plata
  const amount = pickWeightedAmount(45_000, 100_000, 100, 2.0);
  return {
    texto: formatMoney(amount),
    valor: amount,
    tipo: "positivo",
    probabilidad: "100.0% (ponderada)",
  };
}

function normalizeName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function getLuckyboxItemId(
  cajaNombre: string,
): string | undefined {
  const normalized = normalizeName(cajaNombre);

  switch (normalized) {
    case "winter box comun":
      return LUCKYBOX_IDS["winter box comun"];

    case "winter box raro":
      return LUCKYBOX_IDS["winter box raro"];

    case "winter box epico":
      return LUCKYBOX_IDS["winter box epico"];

    case "winter box escarcha":
      return LUCKYBOX_IDS["winter box escarcha"];

    default:
      return undefined;
  }
}

function getRewardsArray(
  cajaNombre: string,
): readonly LuckyboxReward[] {
  const lower = normalizeName(cajaNombre);

  if (lower.includes("escarcha") || lower.includes("admin")) {
    return ADMIN_LUCKYBOX_REWARDS;
  }

  if (lower.includes("epico")) {
    return EPIC_LUCKYBOX_REWARDS;
  }

  if (lower.includes("raro")) {
    return RARE_LUCKYBOX_REWARDS;
  }

  return COMMON_LUCKYBOX_REWARDS;
}

async function getUserInventory(
  guildId: string,
  userId: string,
): Promise<InventoryItem[]> {
  const result = await unb.getInventoryItems(
    guildId,
    userId,
  );

  const items = (result as any)?.items;

  return Array.isArray(items) ? items : [];
}

async function addInventoryItem(
  guildId: string,
  userId: string,
  itemId: string,
  quantity = 1,
): Promise<void> {
  logger.info(
    {
      guildId,
      userId,
      itemId,
      quantity,
    },
    "Añadiendo Luckybox al inventario mediante UnbelievaBoat.",
  );

  await unb.addInventoryItem(
    guildId,
    userId,
    itemId,
    quantity,
  );
}

async function removeInventoryItem(
  guildId: string,
  userId: string,
  itemId: string,
  quantity = 1,
): Promise<void> {
  logger.info(
    {
      guildId,
      userId,
      itemId,
      quantity,
    },
    "Eliminando Luckybox del inventario.",
  );

  await unb.removeInventoryItem(
    guildId,
    userId,
    itemId,
    quantity,
  );
}

function findLuckyboxInInventory(
  items: InventoryItem[],
  cajaNombre: string,
): InventoryItem | undefined {
  const expectedId =
    getLuckyboxItemId(cajaNombre);

  const targetName =
    normalizeName(cajaNombre);

  return items.find((item) => {
    const itemId = String(
      item.item_id ??
        item.itemId ??
        item.id ??
        "",
    );

    const itemName = normalizeName(
      String(
        item.name ??
          item.item_name ??
          "",
      ),
    );

    const quantity = Number(
      item.quantity ??
        item.quantiy ??
        item.count ??
        0,
    );

    if (quantity <= 0) {
      return false;
    }

    const matchesId =
      Boolean(expectedId) &&
      itemId === expectedId;

    const matchesName =
      itemName.length > 0 &&
      (
        itemName === targetName ||
        itemName.includes(targetName) ||
        targetName.includes(itemName)
      );

    return matchesId || matchesName;
  });
}

async function sendLuckyboxDropLog(
  guild: Guild,
  moderatorUser: User,
  cajaNombre: string,
  dropMessage: Message,
): Promise<void> {
  if (
    guild.id !==
    LUCKYBOX_DROP_LOG_SOURCE_GUILD_ID
  ) {
    return;
  }

  try {
    const channel =
      await guild.client.channels.fetch(
        LUCKYBOX_DROP_LOG_CHANNEL_ID,
      );

    if (
      !channel ||
      !channel.isTextBased() ||
      !("send" in channel) ||
      !("guildId" in channel) ||
      channel.guildId !==
        LUCKYBOX_DROP_LOG_TARGET_GUILD_ID
    ) {
      logger.warn(
        {
          channelId:
            LUCKYBOX_DROP_LOG_CHANNEL_ID,
          targetGuildId:
            LUCKYBOX_DROP_LOG_TARGET_GUILD_ID,
        },
        "No se encontró un canal válido para los logs de Luckybox Drop.",
      );

      return;
    }

    const logEmbed = new EmbedBuilder()
      .setColor(0xFFA500)
      .setTitle("<:WinterBox:1580421172636426262> Registro de Luckybox Drop")
      .setDescription(
        `**${moderatorUser.username}** soltó una **${cajaNombre}**.`,
      )
      .addFields(
        {
          name: "👤 Responsable",
          value:
            `<@${moderatorUser.id}>\n` +
            `ID: \`${moderatorUser.id}\``,
          inline: true,
        },
        {
          name: "📦 Luckybox",
          value: `**${cajaNombre}**`,
          inline: true,
        },
        {
          name: "🌐 Servidor de origen",
          value:
            `**${guild.name}**\n` +
            `ID: \`${guild.id}\``,
          inline: false,
        },
        {
          name: "📍 Canal del drop",
          value:
            `<#${dropMessage.channelId}>\n` +
            `ID: \`${dropMessage.channelId}\``,
          inline: true,
        },
        {
          name: "🔗 Mensaje del drop",
          value:
            `[Ver Luckybox soltada](${dropMessage.url})`,
          inline: true,
        },
      )
      .setFooter({
        text: "Sistema de Luckybox • Auditoría de drops",
      })
      .setTimestamp();

    await channel.send({
      embeds: [logEmbed],
    });
  } catch (err) {
    logger.error(
      {
        err,
        sourceGuildId: guild.id,
        moderatorUserId: moderatorUser.id,
        cajaNombre,
        dropMessageId: dropMessage.id,
        dropChannelId: dropMessage.channelId,
        logChannelId:
          LUCKYBOX_DROP_LOG_CHANNEL_ID,
      },
      "No se pudo enviar el log de Luckybox Drop.",
    );
  }
}

export async function syncTopCasinoRole(
  guild: Guild,
): Promise<SyncTopCasinoResult> {
  try {
    if (guild.id !== GUILD_TOP_CASINO_ID) {
      return {
        success: false,
        added: 0,
        removed: 0,
        error:
          "Este servidor no tiene configurado el leaderboard de UnbelievaBoat.",
      };
    }

    const leaderboardData =
      await unb.getGuildLeaderboard(
        guild.id,
        {
          limit: 10,
        },
      );

    const topUsers = Array.isArray(
      leaderboardData,
    )
      ? leaderboardData
      : (leaderboardData as any)?.users ?? [];

    if (!topUsers || topUsers.length === 0) {
      return {
        success: false,
        added: 0,
        removed: 0,
        error:
          "El leaderboard está vacío o no está disponible.",
      };
    }

    const topUserIds = new Set<string>();

    for (const userData of topUsers) {
      const userId =
        userData?.user_id ??
        userData?.id;

      if (userId) {
        topUserIds.add(String(userId));
      }
    }

    const role =
      await guild.roles.fetch(
        ROL_TOP_CASINO_ID,
      );

    if (!role) {
      return {
        success: false,
        added: 0,
        removed: 0,
        error:
          "El rol Top Casino no existe en este servidor.",
      };
    }

    // Aseguramos la carga de todos los miembros del servidor en caché
    await guild.members.fetch();

    let addedCount = 0;
    let removedCount = 0;

    // Recorremos la caché global de miembros del servidor para quitar el rol a quienes ya no están en el Top 10
    for (const [, member] of guild.members.cache) {
      if (!member.roles.cache.has(ROL_TOP_CASINO_ID)) {
        continue;
      }

      if (!topUserIds.has(member.id)) {
        try {
          await member.roles.remove(
            role,
            "Ya no forma parte del Top 10 del Casino.",
          );

          removedCount++;
        } catch (err) {
          logger.warn(
            {
              err,
              userId: member.id,
            },
            "No se pudo remover el rol Top Casino.",
          );
        }
      }
    }

    // Asignamos el rol a los nuevos usuarios que ingresaron al Top 10
    for (const userData of topUsers) {
      const userId =
        userData?.user_id ??
        userData?.id;

      if (!userId) {
        continue;
      }

      try {
        const member =
          await guild.members.fetch(
            String(userId),
          );

        if (
          member &&
          !member.roles.cache.has(
            ROL_TOP_CASINO_ID,
          )
        ) {
          await member.roles.add(
            role,
            "¡Entró al Top 10 del Casino!",
          );

          addedCount++;
        }
      } catch (err) {
        logger.warn(
          {
            userId,
            err,
          },
          "No se pudo actualizar el rol de casino para un usuario del top.",
        );
      }
    }

    return {
      success: true,
      added: addedCount,
      removed: removedCount,
    };
  } catch (err: any) {
    logger.error(
      {
        err,
        guildId: guild.id,
      },
      "Error al sincronizar el rol del Top Casino",
    );

    return {
      success: false,
      added: 0,
      removed: 0,
      error:
        err?.message ??
        "Error desconocido",
    };
  }
}

let isIntervalStarted = false;

function startAutoSync(
  clientInstance: any,
): void {
  if (
    isIntervalStarted ||
    !clientInstance
  ) {
    return;
  }

  isIntervalStarted = true;

  setInterval(
    async () => {
      try {
        const guild = clientInstance.guilds.cache.get(
          GUILD_TOP_CASINO_ID,
        );

        if (!guild) {
          logger.warn(
            "No se encontró el servidor configurado para el Top Casino.",
          );
          return;
        }

        await syncTopCasinoRole(guild);
      } catch (err) {
        logger.error(
          { err },
          "Error en el intervalo automático de syncTopCasinoRole",
        );
      }
    },
    1000 * 60 * 60,
  );
}

function hasLuckyboxDropPermission(
  member: {
    id: string;
    roles: {
      cache: {
        has: (
          roleId: string,
        ) => boolean;
      };
    };
  },
): boolean {
  // Si es uno de los usuarios especiales de boosters, se les otorga permiso automático
  if (LUCKYBOX_BOOSTER_USER_IDS.includes(member.id)) {
    return true;
  }

  if (member.roles.cache.has(EVENT_ORGANIZER_ROLE_ID)) {
    return true;
  }

  return LUCKYBOX_DROP_AUTHORIZED_ROLES.some(
    (roleId) =>
      member.roles.cache.has(
        roleId,
      ),
  );
}

export function createLuckyboxDropEmbed(
  cajaNombre: string,
): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(
      LUCKYBOX_DROP_ORANGE,
    )
    .setTitle(
      "<:WinterBox:1580421172636426262> ¡Luckybox soltada!",
    )
    .setDescription(
      `¡Se ha soltado una **${cajaNombre}**!\n\n` +
      `El primero en presionar **Reclamar** se queda con la caja.`,
    )
    .addFields({
      name: "📦 Caja",
      value:
        `**${cajaNombre}**`,
      inline: true,
    })
    .setFooter({
      text:
        "Sistema de Luckybox • Drop disponible",
    })
    .setTimestamp();
}

export function createLuckyboxDropButton(
  dropId: string,
  disabled = false,
): ActionRowBuilder<ButtonBuilder> {
  const button =
    new ButtonBuilder()
      .setCustomId(
        `${LUCKYBOX_DROP_BUTTON_PREFIX}:${dropId}`,
      )
      .setLabel("Reclamar")
      .setEmoji("🎁")
      .setStyle(
        ButtonStyle.Primary,
      )
      .setDisabled(disabled);

  return new ActionRowBuilder<ButtonBuilder>()
    .addComponents(button);
}

function createLuckyboxClaimedEmbed(
  cajaNombre: string,
  user: User,
): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(
      LUCKYBOX_DROP_GREEN,
    )
    .setTitle(
      "<:WinterBox:1580421172636426262> ¡Luckybox reclamada!",
    )
    .setDescription(
      `La **${cajaNombre}** fue reclamada correctamente.`,
    )
    .addFields(
      {
        name: "📦 Caja",
        value:
          `**${cajaNombre}**`,
        inline: true,
      },
      {
        name: "👤 Reclamada por",
        value:
          `<@${user.id}>`,
        inline: true,
      },
      {
        name: "✅ Estado",
        value:
          "`RECLAMADA`",
        inline: false,
      },
    )
    .setFooter({
      text:
        "Sistema de Luckybox • Drop finalizado",
    })
    .setTimestamp();
}

async function handleLuckyboxDrop(
  sendReply: ReplyFunction,
  guild: Guild,
  moderatorUser: User,
  cajaNombre: string,
  targetChannel: {
    send: (options: any) => Promise<any>;
  },
): Promise<void> {
  try {
    const member =
      await guild.members
        .fetch(moderatorUser.id)
        .catch(() => null);

    if (!member) {
      await sendReply({
        content:
          "❌ No pude verificar tus roles en este servidor.",
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    if (
      !hasLuckyboxDropPermission(
        member,
      )
    ) {
      await sendReply({
        content:
          "❌ No tenés un rol autorizado para gestionar las luckyboxes",
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    const dropLimit =
      await checkLuckyboxDropLimit(
        guild.id,
        cajaNombre,
        moderatorUser.id,
      );

    if (!dropLimit.allowed) {
      await sendReply({
        content:
          `❌ **No podés soltar esta caja ahora.**\n\n${dropLimit.reason}`,
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    const itemId =
      getLuckyboxItemId(
        cajaNombre,
      );

    if (!itemId) {
      await sendReply({
        content:
          "❌ La caja que especificaste no tiene configurado un ID válido de UnbelievaBoat.",
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    const dropId =
      `${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;

    const embed =
      createLuckyboxDropEmbed(
        cajaNombre,
      );

    const row =
      createLuckyboxDropButton(
        dropId,
      );

    const isBoosterDrop = LUCKYBOX_BOOSTER_USER_IDS.includes(moderatorUser.id);

    const dropMessage =
      await targetChannel.send({
        content: isBoosterDrop
          ? `<@&${LUCKYBOX_BOOSTER_ROLE_ID}>`
          : undefined,
        embeds: [embed],
        components: [row],
        allowedMentions: isBoosterDrop
          ? {
              parse: [],
              roles: [LUCKYBOX_BOOSTER_ROLE_ID],
            }
          : {
              parse: [],
            },
      });

    activeLuckyboxDrops.set(dropId, {
      dropId,
      guildId: guild.id,
      channelId: dropMessage.channelId,
      messageId: dropMessage.id,
      cajaNombre,
      itemId,
      claimed: false,
    });

    await registerLuckyboxDrop(
      guild.id,
      cajaNombre,
    );

    await sendLuckyboxDropLog(
      guild,
      moderatorUser,
      cajaNombre,
      dropMessage,
    );

    await sendReply({
      content:
        `✅ La **${cajaNombre}** fue soltada correctamente en <#${dropMessage.channelId}>.`,
      flags:
        MessageFlags.Ephemeral,
    });

    logger.info(
      {
        guildId: guild.id,
        moderatorUserId:
          moderatorUser.id,
        cajaNombre,
        itemId,
        dropId,
        messageId:
          dropMessage.id,
        channelId:
          dropMessage.channelId,
      },
      "Luckybox drop creado correctamente.",
    );
  } catch (err) {
    logger.error(
      {
        err,
        guildId: guild.id,
        moderatorUserId:
          moderatorUser.id,
        cajaNombre,
      },
      "Error creando Luckybox drop.",
    );

    await sendReply({
      content:
        "❌ No se pudo crear la Luckybox.",
      flags:
        MessageFlags.Ephemeral,
    });
  }
}

export async function handleLuckyboxDropButton(
  interaction: ButtonInteraction,
): Promise<void> {
  const dropId =
    interaction.customId.slice(
      `${LUCKYBOX_DROP_BUTTON_PREFIX}:`
        .length,
    );

  if (!dropId) {
    await interaction.reply({
      content:
        "❌ Este botón de Luckybox no es válido.",
      flags:
        MessageFlags.Ephemeral,
    });
    return;
  }

  if (
    !interaction.guildId ||
    !interaction.guild
  ) {
    await interaction.reply({
      content:
        "❌ Este botón solamente puede utilizarse en un servidor.",
      flags:
        MessageFlags.Ephemeral,
    });
    return;
  }

  const member = await interaction.guild.members
    .fetch(interaction.user.id)
    .catch(() => null);

  if (
    !member ||
    !member.roles.cache.has(ROL_REQUERIDO_ABRIR_ID)
  ) {
    await interaction.reply({
      content: "❌ Necesitás tener el rol de Casino para poder reclamar esta luckybox.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const drop =
    activeLuckyboxDrops.get(
      dropId,
    );

  if (!drop) {
    await interaction.reply({
      content:
        "❌ Esta Luckybox ya no está disponible. Es posible que el bot haya sido reiniciado.",
      flags:
        MessageFlags.Ephemeral,
    });
    return;
  }

  if (
    drop.guildId !==
    interaction.guildId
  ) {
    await interaction.reply({
      content:
        "❌ Esta Luckybox pertenece a otro servidor.",
      flags:
        MessageFlags.Ephemeral,
    });
    return;
  }

  if (drop.claimed) {
    await interaction.reply({
      content:
        "❌ Esta Luckybox ya fue reclamada por otro usuario.",
      flags:
        MessageFlags.Ephemeral,
    });
    return;
  }

  drop.claimed = true;
  drop.claimedBy =
    interaction.user.id;

  await interaction.deferUpdate();

  try {
    await addInventoryItem(
      interaction.guildId,
      interaction.user.id,
      drop.itemId,
      1,
    );

    logger.info(
      {
        guildId: interaction.guildId,
        userId: interaction.user.id,
        cajaNombre: drop.cajaNombre,
        itemId: drop.itemId,
        dropId: drop.dropId,
      },
      "Luckybox drop reclamada y entregada correctamente.",
    );

    activeLuckyboxDrops.delete(drop.dropId);

    const claimedEmbed =
      createLuckyboxClaimedEmbed(
        drop.cajaNombre,
        interaction.user,
      );

    const disabledRow =
      createLuckyboxDropButton(
        drop.dropId,
        true,
      );

    await interaction.editReply({
      embeds: [
        claimedEmbed,
      ],
      components: [
        disabledRow,
      ],
    });

    await interaction.followUp({
      content: `🎉 ¡Felicidades <@${interaction.user.id}>! Reclamaste exitosamente un/a **${drop.cajaNombre}** y se añadió a tu inventario de UnbelievaBoat.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (err) {
    drop.claimed = false;
    drop.claimedBy = undefined;

    logger.error(
      {
        err,
        guildId: interaction.guildId,
        userId: interaction.user.id,
        cajaNombre: drop.cajaNombre,
        itemId: drop.itemId,
        dropId: drop.dropId,
      },
      "Falló la entrega de la Luckybox reclamada mediante el drop.",
    );

    try {
      await interaction.followUp({
        content: "❌ Hubo un error al añadir la caja a tu inventario mediante UnbelievaBoat. Inténtalo de nuevo.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (followUpErr) {
      logger.error({ followUpErr }, "No se pudo enviar el mensaje de error por followUp.");
    }
  }
}

async function loadCollectCooldowns(): Promise<void> {
  if (collectCooldownStoreLoaded) {
    return;
  }

  if (collectCooldownStoreLoadPromise) {
    return collectCooldownStoreLoadPromise;
  }

  collectCooldownStoreLoadPromise =
    (async () => {
      try {
        const raw =
          await readFile(
            COLLECT_COOLDOWN_FILE,
            "utf8",
          );

        const parsed = JSON.parse(raw);

        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed)
        ) {
          collectCooldownStore =
            parsed as CollectCooldownStore;
        } else {
          collectCooldownStore = {};
        }
      } catch (err: any) {
        if (err?.code !== "ENOENT") {
          logger.warn(
            {
              err,
              file:
                COLLECT_COOLDOWN_FILE,
            },
            "No se pudo leer el archivo de cooldown de -collect. Se iniciará uno nuevo.",
          );
        }

        collectCooldownStore = {};
      } finally {
        collectCooldownStoreLoaded = true;
        collectCooldownStoreLoadPromise = null;
      }
    })();

  return collectCooldownStoreLoadPromise;
}

function getCollectCooldownKey(
  guildId: string,
  userId: string,
): string {
  return `${guildId}:${userId}`;
}

async function saveCollectCooldowns(): Promise<void> {
  collectCooldownWriteQueue =
    collectCooldownWriteQueue.then(
      async () => {
        const directory =
          path.dirname(
            COLLECT_COOLDOWN_FILE,
          );

        await mkdir(directory, {
          recursive: true,
        });

        const temporaryFile =
          `${COLLECT_COOLDOWN_FILE}.tmp`;

        await writeFile(
          temporaryFile,
          JSON.stringify(
            collectCooldownStore,
            null,
            2,
          ),
          "utf8",
        );

        await rename(
          temporaryFile,
          COLLECT_COOLDOWN_FILE,
        );
      },
    ).catch((err) => {
      logger.error(
        {
          err,
          file:
            COLLECT_COOLDOWN_FILE,
        },
        "No se pudo guardar el cooldown de -collect.",
      );
    });

  return collectCooldownWriteQueue;
}

function formatCollectRemaining(
  milliseconds: number,
): string {
  const totalSeconds =
    Math.ceil(
      milliseconds / 1000,
    );

  const days =
    Math.floor(
      totalSeconds / 86400,
    );

  const hours =
    Math.floor(
      (totalSeconds % 86400) /
        3600,
    );

  const minutes =
    Math.floor(
      (totalSeconds % 3600) /
        60,
    );

  const seconds =
    totalSeconds % 60;

  const parts: string[] = [];

  if (days > 0) {
    parts.push(
      `${days} día${
        days === 1 ? "" : "s"
      }`,
    );
  }

  if (
    hours > 0 ||
    days > 0
  ) {
    parts.push(
      `${hours} hora${
        hours === 1 ? "" : "s"
      }`,
    );
  }

  if (
    minutes > 0 ||
    hours > 0 ||
    days > 0
  ) {
    parts.push(
      `${minutes} minuto${
        minutes === 1 ? "" : "s"
      }`,
    );
  }

  if (
    seconds > 0 ||
    parts.length === 0
  ) {
    parts.push(
      `${seconds} segundo${
        seconds === 1 ? "" : "s"
      }`,
    );
  }

  return parts.join(", ");
}

function getCollectRolesForMember(
  member: {
    roles: {
      cache: {
        has: (
          roleId: string,
        ) => boolean;
      };
    };
  },
) {
  return Object.values(
    COLLECT_ROLES,
  ).filter(
    (collectRole) =>
      member.roles.cache.has(
        collectRole.roleId,
      ),
  );
}

function getCollectRewards(
  collectRoles: readonly {
    roleId: string;
    roleName: string;
    rewards: readonly {
      cajaNombre: string;
      quantity: number;
    }[];
  }[],
) {
  const rewards: Array<{
    itemId: string;
    quantity: number;
    cajaNombre: string;
    roleId: string;
    roleName: string;
  }> = [];

  for (const collectRole of collectRoles) {
    for (const reward of collectRole.rewards) {
      const itemId =
        getLuckyboxItemId(
          reward.cajaNombre,
        );

      if (!itemId) {
        throw new Error(
          `La caja "${reward.cajaNombre}" no tiene un ID válido configurado.`,
        );
      }

      rewards.push({
        itemId,
        quantity: reward.quantity,
        cajaNombre: reward.cajaNombre,
        roleId: collectRole.roleId,
        roleName: collectRole.roleName,
      });
    }
  }

  return rewards;
}

function pickSuperBoosterReward(): { tipo: "caja" | "bomba"; nombre: string; costo?: number } {
  const rand = Math.random() * 100;
  let acumulado = 0;

  // Probabilidades de cajas (Mayor chance, bajando a medida que es más rara)
  const cajas = [
    { nombre: "Winter Box Común", prob: 40.0 },
    { nombre: "Winter Box Raro", prob: 22.0 },
    { nombre: "Winter Box Épico", prob: 8.0 },
    { nombre: "Winter Box Escarcha", prob: 3.0 },
  ];

  for (const caja of cajas) {
    acumulado += caja.prob;
    if (rand <= acumulado) {
      return { tipo: "caja", nombre: caja.nombre };
    }
  }

  // Probabilidades de bombas (Menor chance general, bajando si es más cara/rara)
  const bombas = [
    { nombre: "Bomba Común", costo: 30000, prob: 15.0 },
    { nombre: "Bomba Rara", costo: 100000, prob: 8.0 },
    { nombre: "Bomba Épica", costo: 400000, prob: 3.0 },
    { nombre: "Bomba Admin", costo: 1000000, prob: 1.0 },
  ];

  for (const bomba of bombas) {
    acumulado += bomba.prob;
    if (rand <= acumulado) {
      return { tipo: "bomba", nombre: bomba.nombre, costo: bomba.costo };
    }
  }

  return { tipo: "caja", nombre: "Winter Box Común" };
}

async function handleCollect(
  guild: Guild,
  user: User,
  sendReply: ReplyFunction,
): Promise<void> {
  try {
    const member = await guild.members
      .fetch(user.id)
      .catch(() => null);

    if (!member) {
      await sendReply({
        content: "❌ No pude verificar tus roles en este servidor.",
      });
      return;
    }

    const collectRoles = getCollectRolesForMember(member);

    if (collectRoles.length === 0) {
      const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setTitle("🚫 Collect no disponible")
        .setDescription(
          `<@${user.id}>, no tenés ningún rol con **Collect Income**.`,
        )
        .addFields({
          name: "🎟️ Roles con Collect",
          value: [
            `<@&${COLLECT_ROLES.CAMPEON.roleId}>`,
            `<@&${COLLECT_ROLES.MIEMBRO_DEL_MES.roleId}>`,
            `<@&${COLLECT_ROLES.MEJOR_MIEMBRO.roleId}>`,
            `<@&${COLLECT_ROLES.EXITOSO.roleId}>`,
            `<@&${ROL_SUPER_BOOSTER_ID}>`,
            `<@&${ROL_REPARTIR_LUCKYBOX_ID}>`,
          ].join("\n"),
          inline: false,
        })
        .setFooter({
          text: "Sistema de Collect • Luckybox",
        })
        .setTimestamp();

      await sendReply({ embeds: [embed] });
      return;
    }

    const isSuperBooster = member.roles.cache.has(ROL_SUPER_BOOSTER_ID);
    const isJefeRole = member.roles.cache.has(ROL_REPARTIR_LUCKYBOX_ID);

    const hasSpecialCollect = isSuperBooster || isJefeRole;
    const activeCooldownMs = hasSpecialCollect ? 2 * 24 * 60 * 60 * 1000 : COLLECT_COOLDOWN_MS;

    const existingCooldown = await db.query.cooldownsTable.findFirst({
      where: and(
        eq(cooldownsTable.guildId, guild.id),
        eq(cooldownsTable.userId, user.id),
      ),
    });

    const now = Date.now();

    if (existingCooldown) {
      const lastCollectTime = new Date(existingCooldown.lastCollect).getTime();
      const elapsed = now - lastCollectTime;
      const remaining = activeCooldownMs - elapsed;

      if (remaining > 0) {
        const nextCollectTimestamp = Math.ceil(
          (lastCollectTime + activeCooldownMs) / 1000,
        );

        const roleText = collectRoles
          .map((role) => `<@&${role.roleId}>`)
          .join("\n");

        const cooldownEmbed = new EmbedBuilder()
          .setColor(0xed4245)
          .setTitle("⏳ Todavía no podés hacer otro collect")
          .setDescription(
            `<@${user.id}>, ya hiciste tu **collect** recientemente.`,
          )
          .addFields(
            {
              name: "🕐 Tiempo restante",
              value: `\`\`\`\n${formatCollectRemaining(remaining)}\n\`\`\``,
              inline: true,
            },
            {
              name: "📅 Próximo collect",
              value: `<t:${nextCollectTimestamp}:R>\n<t:${nextCollectTimestamp}:F>`,
              inline: true,
            },
            {
              name: "🎖️ Roles detectados",
              value: roleText,
              inline: false,
            },
          )
          .setFooter({
            text: hasSpecialCollect ? "El cooldown especial es de 2 días." : "El cooldown es de 6 días por servidor y usuario.",
          })
          .setTimestamp();

        await sendReply({ embeds: [cooldownEmbed] });
        return;
      }
    }

    const collectDate = new Date();

    // LÓGICA EXCLUSIVA PARA SUPER BOOSTER Y JEFE
    if (hasSpecialCollect) {
      const reward = pickSuperBoosterReward();

      if (reward.tipo === "caja") {
        const itemId = getLuckyboxItemId(reward.nombre);
        if (!itemId) {
          throw new Error(`La caja "${reward.nombre}" no tiene un ID válido configurado.`);
        }

        await addInventoryItem(guild.id, user.id, itemId, 1);

        if (existingCooldown) {
          await db.update(cooldownsTable).set({ lastCollect: collectDate }).where(and(eq(cooldownsTable.guildId, guild.id), eq(cooldownsTable.userId, user.id)));
        } else {
          await db.insert(cooldownsTable).values({ guildId: guild.id, userId: user.id, lastCollect: collectDate });
        }

        const nextCollectTimestamp = Math.ceil((collectDate.getTime() + activeCooldownMs) / 1000);

        const successEmbed = new EmbedBuilder()
          .setColor(0x57F287)
          .setTitle("⚡ ¡Collect Especial Exitoso!")
          .setDescription(`<@${user.id}>, reclamaste tu collect especial y obtuviste una caja: **${reward.nombre}** añadida a tu inventario.`)
          .addFields(
            { name: "📦 Recompensa", value: `• **${reward.nombre}** × \`1\``, inline: false },
            { name: "⏳ Próximo collect", value: `<t:${nextCollectTimestamp}:R>\n<t:${nextCollectTimestamp}:F>`, inline: false }
          )
          .setFooter({ text: "Sistema de Collect Especial • Cooldown de 2 días" })
          .setTimestamp();

        await sendReply({ embeds: [successEmbed] });
        return;
      } else {
        // Es una bomba: se le descuenta plata del efectivo (cash)
        const costo = reward.costo ?? 0;
        await unb.editUserBalance(guild.id, user.id, { cash: -costo });

        if (existingCooldown) {
          await db.update(cooldownsTable).set({ lastCollect: collectDate }).where(and(eq(cooldownsTable.guildId, guild.id), eq(cooldownsTable.userId, user.id)));
        } else {
          await db.insert(cooldownsTable).values({ guildId: guild.id, userId: user.id, lastCollect: collectDate });
        }

        const nextCollectTimestamp = Math.ceil((collectDate.getTime() + activeCooldownMs) / 1000);

        const bombEmbed = new EmbedBuilder()
          .setColor(0xed4245)
          .setTitle("💣 ¡Te explotó una bomba en el Collect!")
          .setDescription(`<@${user.id}>, tuviste mala suerte y te cayó una **${reward.nombre}**. Se te descontaron \`${costo.toLocaleString()} Frijoles\` de tu balance.`)
          .addFields(
            { name: "💥 Castigo aplicado", value: `• **${reward.nombre}** (-${costo.toLocaleString()} Frijoles)`, inline: false },
            { name: "⏳ Próximo collect", value: `<t:${nextCollectTimestamp}:R>\n<t:${nextCollectTimestamp}:F>`, inline: false }
          )
          .setFooter({ text: "Sistema de Super Booster • Cooldown de 2 días" })
          .setTimestamp();

        await sendReply({ embeds: [bombEmbed] });
        return;
      }
    }

    // LÓGICA NORMAL PARA LOS DEMÁS ROLES DE COLLECT
    const rewards = getCollectRewards(collectRoles);

    if (rewards.length === 0) {
      await sendReply({
        content: "❌ Tus roles de Collect no tienen recompensas configuradas.",
      });
      return;
    }

    const deliveredRewards: Array<{
      itemId: string;
      quantity: number;
      cajaNombre: string;
      roleId: string;
      roleName: string;
    }> = [];

    try {
      for (const reward of rewards) {
        await addInventoryItem(
          guild.id,
          user.id,
          reward.itemId,
          reward.quantity,
        );

        deliveredRewards.push({
          ...reward,
        });
      }
    } catch (err) {
      logger.error(
        {
          err,
          guildId: guild.id,
          userId: user.id,
          collectRoles: collectRoles.map((role) => ({
            roleId: role.roleId,
            roleName: role.roleName,
          })),
          deliveredRewards,
        },
        "Falló una entrega de -collect. Intentando revertir las recompensas ya entregadas.",
      );

      for (const delivered of deliveredRewards) {
        try {
          await removeInventoryItem(
            guild.id,
            user.id,
            delivered.itemId,
            delivered.quantity,
          );
        } catch (rollbackError) {
          logger.error(
            {
              rollbackError,
              guildId: guild.id,
              userId: user.id,
              itemId: delivered.itemId,
              quantity: delivered.quantity,
            },
            "No se pudo revertir una recompensa parcial de -collect.",
          );
        }
      }

      throw err;
    }

    if (existingCooldown) {
      await db
        .update(cooldownsTable)
        .set({ lastCollect: collectDate })
        .where(
          and(
            eq(cooldownsTable.guildId, guild.id),
            eq(cooldownsTable.userId, user.id),
          ),
        );
    } else {
      await db.insert(cooldownsTable).values({
        guildId: guild.id,
        userId: user.id,
        lastCollect: collectDate,
      });
    }

    logger.info(
      {
        guildId: guild.id,
        userId: user.id,
        collectRoles: collectRoles.map((role) => ({
          roleId: role.roleId,
          roleName: role.roleName,
        })),
        rewards: deliveredRewards,
      },
      "Collect acumulativo ejecutado correctamente.",
    );

    const rewardCounts = new Map<string, number>();

    for (const reward of deliveredRewards) {
      rewardCounts.set(
        reward.cajaNombre,
        (rewardCounts.get(reward.cajaNombre) ?? 0) + reward.quantity,
      );
    }

    const rewardOrder = [
      "Winter Box Común",
      "Winter Box Raro",
      "Winter Box Épico",
      "Winter Box Escarcha",
    ];

    const rewardText = rewardOrder
      .filter((caja) => rewardCounts.has(caja))
      .map((caja) => `• **${caja}** × \`${rewardCounts.get(caja)}\``)
      .join("\n");

    const rolesText = collectRoles
      .map((role) => `• <@&${role.roleId}>`)
      .join("\n");

    const nextCollectTimestamp = Math.ceil(
      (collectDate.getTime() + COLLECT_COOLDOWN_MS) / 1000,
    );

    const successEmbed = new EmbedBuilder()
      .setColor("Orange")
      .setTitle("<:WinterBox:1580421172636426262> ¡Collect realizado con éxito!")
      .setDescription(
        `<@${user.id}>, reclamaste correctamente tu Collect.`,
      )
      .addFields(
        {
          name: "🎖️ Roles detectados",
          value: rolesText,
          inline: false,
        },
        {
          name: "📦 Estado",
          value: "`ENTREGADO`",
          inline: true,
        },
        {
          name: "<:WinterBox:1580421172636426262> Recompensas obtenidas",
          value:
            rewardText || "No se pudieron determinar las recompensas.",
          inline: false,
        },
        {
          name: "⏳ Próximo collect",
          value: `<t:${nextCollectTimestamp}:R>\n<t:${nextCollectTimestamp}:F>`,
          inline: false,
        },
      )
      .setFooter({
        text: "Sistema de Collect • Cooldown de 6 días",
      })
      .setTimestamp();

    await sendReply({ embeds: [successEmbed] });
  } catch (err: any) {
    logger.error(
      {
        err,
        guildId: guild.id,
        userId: user.id,
      },
      "Error ejecutando collect.",
    );

    await sendReply({
      embeds: [
        new EmbedBuilder()
          .setColor(0xed4245)
          .setTitle("❌ No se pudo completar tu collect")
          .setDescription(
            `<@${user.id}>, ocurrió un problema mientras intentaba entregarte las recompensas.`,
          )
          .addFields({
            name: "📋 Estado",
            value: "`NO COMPLETADO`",
            inline: false,
          })
          .setFooter({
            text: "No se consumió el cooldown porque el collect no terminó correctamente.",
          })
          .setTimestamp(),
      ],
    });
  }
}

async function handleInfo(
  sendReply: ReplyFunction,
  cajaNombre: string,
): Promise<void> {
  const MONEDA_EMOJI = "<:Baston:1579990989068837069>";
  const lower = normalizeName(cajaNombre);

  let rangoTexto = "";
  let rolesTexto = "Ninguno";

  if (lower.includes("escarcha") || lower.includes("admin")) {
    rangoTexto = `• **1,200,000 – 3,000,000 ${MONEDA_EMOJI}** — \`90.0% (ponderada)\``;
    rolesTexto = [
      `• Rol <@&${ROL_ESCLAVO_SADY_ID}> — \`4.0%\``,
      `• Rol <@&${ROL_ESCLAVO_RAYI_ID}> — \`3.0%\``,
      `• Rol <@&${ROL_ESCLAVO_SANTIAGO_ID}> — \`2.0%\``,
      `• Rol <@&${ROL_ESCLAVO_BAX_ID}> — \`1.0%\``,
    ].join("\n");
  } else if (lower.includes("epico")) {
    rangoTexto = `• **1,200,000 – 2,500,000 ${MONEDA_EMOJI}** — \`99.0% (ponderada)\``;
    rolesTexto = [
      `• Rol <@&${ROL_ESCLAVO_SADY_ID}> — \`0.8%\``,
      `• Rol <@&${ROL_ESCLAVO_RAYII_ID}> — \`0.2%\``,
    ].join("\n");
  } else if (lower.includes("raro")) {
    rangoTexto = `• **350,000 – 550,000 ${MONEDA_EMOJI}** — \`92.0% (ponderada)\``;
    rolesTexto = `• Rol <@&${ROL_SEGURO_ID}> — \`8.0%\``;
  } else {
    rangoTexto = `• **45,000 – 100,000 ${MONEDA_EMOJI}** — \`100.0% (ponderada)\``;
  }

  const infoEmbed = new EmbedBuilder()
    .setColor("Orange")
    .setTitle(`📊 Información de recompensas: ${cajaNombre}`)
    .setDescription(
      `Premios actuales de **${cajaNombre}** (sin castigos; a mayor monto, menor probabilidad).`,
    )
    .addFields(
      {
        name: "💰 Rango de moneda",
        value: rangoTexto,
        inline: false,
      },
      {
        name: "🎭 Roles posibles",
        value: rolesTexto,
        inline: false,
      },
    )
    .setFooter({
      text: "Sistema de Luckybox • Información oficial",
    })
    .setTimestamp();

  await sendReply({
    embeds: [infoEmbed],
  });
}

async function handleLuckyboxRepartir(
  sendReply: ReplyFunction,
  guild: Guild,
  moderatorUser: User,
  targetUser1: User,
  targetUser2: User,
  targetUser3: User,
): Promise<void> {
  try {
    // 1. Validar rol del jefe (1568863822016684074)
    const member = await guild.members.fetch(moderatorUser.id).catch(() => null);
    if (!member || !member.roles.cache.has(ROL_REPARTIR_LUCKYBOX_ID)) {
      await sendReply({
        content: "❌ No tenés el rol autorizado para ejecutar este comando.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Validar que no se repitan usuarios
    const targetUsers = [targetUser1, targetUser2, targetUser3];
    const uniqueIds = new Set(targetUsers.map((u) => u.id));
    if (uniqueIds.size !== 3) {
      await sendReply({
        content: "❌ Tenés que seleccionar a **3 usuarios distintos** para realizar el reparto.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await loadRepartirState();
    const now = Date.now();

    if (!repartirStateStore[moderatorUser.id]) {
      repartirStateStore[moderatorUser.id] = { timestamps: [], lastWinners: [] };
    }

    const userState = repartirStateStore[moderatorUser.id];
    userState.timestamps = userState.timestamps.filter((t) => now - t < REPARTIR_COOLDOWN_MS);

    if (userState.timestamps.length >= REPARTIR_MAX_USOS) {
      const oldestUse = Math.min(...userState.timestamps);
      const resetTime = Math.ceil((oldestUse + REPARTIR_COOLDOWN_MS) / 1000);
      await sendReply({
        content: `⏳ Ya utilizaste este comando las **${REPARTIR_MAX_USOS} veces** permitidas en las últimas 24 horas. Podrás volver a usarlo <t:${resetTime}:R>.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // 2. Comprobar obligatoriamente que los 3 tengan el rol de casino (1543094224403308639)
    const sinRol: string[] = [];
    const fetchedMembers: any[] = [];

    for (const user of targetUsers) {
      const m = await guild.members.fetch(user.id).catch(() => null);
      if (!m || !m.roles.cache.has(ROL_CASINO_PARTICIPANTE_ID)) {
        sinRol.push(`<@${user.id}>`);
      } else {
        fetchedMembers.push(m);
      }
    }

    if (sinRol.length > 0) {
      await sendReply({
        content:
          `❌ Los siguientes usuarios no tienen el rol **Casino**:\n${sinRol.join(", ")}\n\n` +
          `Para poder reclamarlo y recibir cajas, necesitan reaccionar al último mensaje del canal de <#1456429637524783237>.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Actualizar ganadores recientes y timestamps
    userState.lastWinners = targetUsers.map((w) => w.id);
    userState.timestamps.push(now);
    await saveRepartirState();

    // 3. Asignar cajas (25% probabilidad de Escarcha/Admin, las demás Raro/Épico)
    const cajasDisponibles = ["Winter Box Épico", "Winter Box Raro"];
    let adminAvailable = true;
    const assignedBoxes: string[] = [];

    for (let i = 0; i < targetUsers.length; i++) {
      if (adminAvailable && Math.random() < 0.25) {
        assignedBoxes.push("Winter Box Escarcha");
        adminAvailable = false;
      } else {
        const randomBox = cajasDisponibles[Math.floor(Math.random() * cajasDisponibles.length)];
        assignedBoxes.push(randomBox);
      }
    }

    // 4. Añadir al inventario de UnbelievaBoat
    for (let i = 0; i < targetUsers.length; i++) {
      const winner = targetUsers[i];
      const cajaNombre = assignedBoxes[i];
      const itemId = getLuckyboxItemId(cajaNombre);
      if (itemId) {
        await addInventoryItem(guild.id, winner.id, itemId, 1);
      }
    }

    // 5. Enviar anuncio público al canal de casino
    const anuncioChannel = await guild.client.channels.fetch(CANAL_ANUNCIOS_CASINO_ID).catch(() => null);
    if (!anuncioChannel || !anuncioChannel.isTextBased() || !("send" in anuncioChannel)) {
      await sendReply({
        content: "❌ Se entregaron las cajas, pero no se encontró el canal de anuncios configurado.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(0xFFD700)
      .setTitle("👑 ¡EL JEFE HA DECIDIDO! 👑")
      .setDescription(
        `Una figura de alta jerarquía ha abierto la bóveda secreta del casino y ha seleccionado manualmente a tres miembros de la élite para recibir cajas sorpresa. ¡Revisen sus inventarios!\n\n<@&${ROL_CASINO_PARTICIPANTE_ID}>`
      )
      .addFields(
        {
          name: "👤 Primer Seleccionado",
          value: `<@${targetUsers[0].id}>\n📦 **Caja:** \`${assignedBoxes[0]}\``,
          inline: false,
        },
        {
          name: "👤 Segundo Seleccionado",
          value: `<@${targetUsers[1].id}>\n📦 **Caja:** \`${assignedBoxes[1]}\``,
          inline: false,
        },
        {
          name: "👤 Tercer Seleccionado",
          value: `<@${targetUsers[2].id}>\n📦 **Caja:** \`${assignedBoxes[2]}\``,
          inline: false,
        }
      )
      .setImage(IMAGEN_JEFE_DECIDIDO)
      .setFooter({ text: "Sistema de Cajas Sorpresa • Tiagojr Casino" })
      .setTimestamp();

    await anuncioChannel.send({
      content: `<@&${ROL_CASINO_PARTICIPANTE_ID}>`,
      embeds: [embed],
      allowedMentions: { roles: [ROL_CASINO_PARTICIPANTE_ID] },
    });

    const usosRestantes = REPARTIR_MAX_USOS - userState.timestamps.length;
    await sendReply({
      content: `✅ ¡Proceso completado con éxito! Se entregaron las cajas y se publicó el anuncio en <#${CANAL_ANUNCIOS_CASINO_ID}>. Te quedan **${usosRestantes} usos** disponibles en las próximas 24 horas.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (err: any) {
    logger.error({ err, guildId: guild.id }, "Error al ejecutar luckybox repartir.");
    await sendReply({
      content: `❌ Ocurrió un error al procesar el comando:\n\`${err?.message ?? "Error desconocido"}\``,
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleDar(
  sendReply: ReplyFunction,
  guild: Guild,
  moderatorUser: User,
  targetUser: User,
  cajaNombre: string,
): Promise<void> {
  try {
    const member =
      await guild.members
        .fetch(moderatorUser.id)
        .catch(() => null);

    const hasAuthorizedRole =
      Boolean(member) &&
      member!.roles.cache.some(
        (role) =>
          AUTHORIZED_ROLES.includes(
            role.id,
          ),
      );

    if (!hasAuthorizedRole) {
      await sendReply({
        content:
          "❌ No tenés ninguno de los roles autorizados para usar este comando.",
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    if (
      moderatorUser.id ===
      targetUser.id
    ) {
      await sendReply({
        content:
          "❌ No te podés regalar una caja a vos mismo, tramposo de mierda.",
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    const itemId =
      getLuckyboxItemId(
        cajaNombre,
      );

    if (!itemId) {
      await sendReply({
        content:
          "❌ La caja que especificaste no tiene configurado un ID válido de UnbelievaBoat.",
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    await addInventoryItem(
      guild.id,
      targetUser.id,
      itemId,
      1,
    );

    void sendLuckyboxLog(
      guild,
      moderatorUser,
      targetUser,
      cajaNombre,
    );

    const embed =
      new EmbedBuilder()
        .setColor("Green")
        .setTitle(
          "<:WinterBox:1580421172636426262> ¡Caja entregada!",
        )
        .setDescription(
          `El usuario <@${moderatorUser.id}> le entregó un **${cajaNombre}** a <@${targetUser.id}>.`,
        )
        .addFields({
          name:
            "📦 Item entregado",
          value:
            `**${cajaNombre}**\nID: \`${itemId}\``,
          inline: false,
        })
        .setTimestamp();

    await sendReply({
      embeds: [embed],
    });
  } catch (err: any) {
    logger.error(
      {
        err,
        guildId:
          guild.id,
        targetUserId:
          targetUser.id,
        cajaNombre,
      },
      "Error al dar item de winter box.",
    );

    await sendReply({
      content:
        `⚠️ No se pudo añadir el item mediante UnbelievaBoat.\n\n\`${err?.message ?? "Error desconocido"}\``,
      flags:
        MessageFlags.Ephemeral,
    });
  }
}

async function handleRobar(
  sendReply: ReplyFunction,
  guild: Guild,
  thiefUser: User,
  targetUser: User,
  cajaNombre: string,
): Promise<void> {
  const guildId = guild.id;

  const cooldownKey = getRobarCooldownKey(
    guildId,
    thiefUser.id,
  );

  try {
    // --------------------------------------------------
    // 1. VALIDACIONES INICIALES
    // --------------------------------------------------

    if (thiefUser.id === targetUser.id) {
      await sendReply({
        content: "❌ No podés robarte a vos mismo.",
      });

      return;
    }

    const targetMember = await guild.members
      .fetch(targetUser.id)
      .catch(() => null);

    if (!targetMember) {
      await sendReply({
        content: "❌ No pude verificar los roles del usuario objetivo.",
      });

      return;
    }

    // --------------------------------------------------
    // 2. VALIDAR ROL SEGURO
    // --------------------------------------------------

    if (targetMember.roles.cache.has(ROL_SEGURO_ID)) {
      await sendReply({
        content:
          "❌ Este usuario cuenta con un rol seguro y está protegido contra robos.",
      });

      return;
    }

    // --------------------------------------------------
    // 3. VERIFICAR INVENTARIO DE LA VÍCTIMA
    // --------------------------------------------------

    const items = await getUserInventory(
      guildId,
      targetUser.id,
    );

    const targetBox = findLuckyboxInInventory(
      items,
      cajaNombre,
    );

    if (!targetBox) {
      await sendReply({
        content:
          `❌ <@${targetUser.id}> no tiene ninguna **${cajaNombre}** en su inventario.`,
      });

      return;
    }

    const itemId = String(
      targetBox.item_id ??
        targetBox.itemId ??
        targetBox.id ??
        "",
    );

    if (!itemId) {
      throw new Error(
        "La Luckybox encontrada no tiene un ID de item válido.",
      );
    }

    // --------------------------------------------------
    // 4. VALIDAR COOLDOWN
    // --------------------------------------------------

    await loadRobarCooldowns();

    const now = Date.now();

    const lastRob = robarCooldownStore[cooldownKey] ?? 0;

    const elapsed = now - lastRob;

    if (elapsed < ROBAR_COOLDOWN_MS) {
      const remaining = ROBAR_COOLDOWN_MS - elapsed;

      await sendReply({
        content:
          `⏳ Ya intentaste robar una Luckybox recientemente. Podrás volver a intentarlo en **${formatCollectRemaining(remaining)}**.`,
      });

      return;
    }

    // Evita que dos comandos simultáneos del mismo usuario
    // puedan superar la comprobación del cooldown.
    if (activeLuckyboxRobs.has(cooldownKey)) {
      await sendReply({
        content:
          "⏳ Ya tenés un intento de robo en proceso. Esperá a que termine.",
      });

      return;
    }

    activeLuckyboxRobs.add(cooldownKey);

    try {
      // --------------------------------------------------
      // 5. PROBABILIDAD 50/50
      // --------------------------------------------------

      const robberySucceeded = Math.random() < 0.5;

      if (robberySucceeded) {
        // ----------------------------------------------
        // ESCENARIO A: ROBO EXITOSO
        // ----------------------------------------------

        await removeInventoryItem(
          guildId,
          targetUser.id,
          itemId,
          1,
        );

        try {
          await addInventoryItem(
            guildId,
            thiefUser.id,
            itemId,
            1,
          );
        } catch (deliveryError) {
          // Si no se pudo entregar al ladrón,
          // intentamos devolver la caja a su dueño.
          try {
            await addInventoryItem(
              guildId,
              targetUser.id,
              itemId,
              1,
            );
          } catch (rollbackError) {
            logger.error(
              {
                rollbackError,
                guildId,
                targetUserId: targetUser.id,
                thiefUserId: thiefUser.id,
                itemId,
              },
              "No se pudo revertir la transferencia fallida de Luckybox.",
            );
          }

          throw deliveryError;
        }

        logger.info(
          {
            guildId,
            thiefUserId: thiefUser.id,
            targetUserId: targetUser.id,
            cajaNombre,
            itemId,
          },
          "Luckybox robada y transferida correctamente.",
        );

        robarCooldownStore[cooldownKey] = Date.now();

        await saveRobarCooldowns();

        await sendReply({
          content:
            `🎉 **¡Robo exitoso!**\n<@${thiefUser.id}> logró robarle una **${cajaNombre}** a <@${targetUser.id}>.\n\n📦 La caja fue transferida correctamente a tu inventario.`,
        });

        return;
      }

      // ----------------------------------------------
      // ESCENARIO B: BOMBA TRAMPA
      // ----------------------------------------------

      const normalizedCaja = normalizeName(cajaNombre);

      const bombType: BombType =
        normalizedCaja.includes("escarcha") || normalizedCaja.includes("admin")
          ? "admin"
          : normalizedCaja.includes("epico")
            ? "epico"
            : normalizedCaja.includes("raro")
              ? "raro"
              : "comun";

      const penalty = pickBombReward(bombType);

      await unb.editUserBalance(
        guildId,
        thiefUser.id,
        {
          cash: penalty,
        },
        `Luckybox Robar - Bomba ${bombType}`,
      );

      logger.info(
        {
          guildId,
          thiefUserId: thiefUser.id,
          targetUserId: targetUser.id,
          cajaNombre,
          bombType,
          penalty,
        },
        "El intento de robo activó una bomba trampa.",
      );

      robarCooldownStore[cooldownKey] = Date.now();

      await saveRobarCooldowns();

      await sendReply({
        content:
          `💣 **¡La Luckybox era una trampa!**\n\nPerdiste **${Math.abs(penalty).toLocaleString("es-AR")} Frijoles** de tu balance.`,
      });
    } finally {
      activeLuckyboxRobs.delete(cooldownKey);
    }
  } catch (err: any) {
    logger.error(
      {
        err,
        guildId,
        thiefUserId: thiefUser.id,
        targetUserId: targetUser.id,
        cajaNombre,
      },
      "Error procesando un intento de robo de Luckybox.",
    );

    await sendReply({
      content:
        `❌ No se pudo procesar el intento de robo.\n\`${err?.message ?? "Error desconocido"}\``,
    });
  }
}

async function handleAbrir(
  sendReply: ReplyFunction,
  sendChannelMessage: ReplyFunction,
  guild: Guild,
  targetUser: User,
  cajaNombre: string,
): Promise<void> {
  try {
    const guildId = guild.id;
    const userId = targetUser.id;

    const member =
      await guild.members
        .fetch(userId)
        .catch(() => null);

    if (
      !member ||
      !member.roles.cache.has(ROL_REQUERIDO_ABRIR_ID)
    ) {
      await sendReply({
        content: "❌ Necesitás tener el rol de Casino para poder abrir una luckybox.",
      });
      return;
    }

    const items =
      await getUserInventory(
        guildId,
        userId,
      );

    const userBox =
      findLuckyboxInInventory(
        items,
        cajaNombre,
      );

    if (!userBox) {
      await sendReply({
        content:
          `❌ No tenés ningún **${cajaNombre}** en tu inventario.`,
      });

      return;
    }

    const itemId =
      String(
        userBox.item_id ??
          userBox.itemId ??
          userBox.id ??
          "",
      );

    if (!itemId) {
      throw new Error(
        "La Luckybox encontrada no tiene un ID de item válido.",
      );
    }

    await removeInventoryItem(
      guildId,
      userId,
      itemId,
      1,
    );

    const reward =
      pickReward(cajaNombre);

    let rewardDescription =
      reward.texto;

    const rewardRoleId =
      ROLE_MAP[reward.tipo];

    if (
      rewardRoleId &&
      member
    ) {
      const role =
        await guild.roles
          .fetch(rewardRoleId)
          .catch(() => null);

      if (!role) {
        rewardDescription =
          `${reward.texto}\n⚠️ El rol no existe en el servidor.`;
      } else {
        try {
          await member.roles.add(
            role,
            "Premio de caja Luckybox.",
          );

          rewardDescription =
            `Rol <@&${rewardRoleId}>`;
        } catch (err) {
          logger.error(
            {
              err,
              roleId:
                rewardRoleId,
              userId,
            },
            "No se pudo entregar el rol de recompensa.",
          );

          rewardDescription =
            `${reward.texto}\n⚠️ No se pudo asignar automáticamente el rol.`;
        }
      }
    } else if (
      reward.valor !== 0
    ) {
      await unb.editUserBalance(
        guildId,
        userId,
        {
          cash: reward.valor,
        },
      );
    }

    const embed =
      new EmbedBuilder()
        .setColor("Orange")
        .setTitle(
          `<:WinterBox:1580421172636426262> ${cajaNombre} abierta`,
        )
        .setDescription(
          `¡<@${userId}> abrió su **${cajaNombre}**!`,
        )
        .addFields(
          {
            name:
              "📦 Tipo de item",
            value:
              `\`${cajaNombre}\``,
            inline: true,
          },
          {
            name:
              "🎉 Premio/castigo obtenido",
            value:
              rewardDescription,
            inline: false,
          },
          {
            name:
              "💸 Estado",
            value:
              "El item fue validado en tu inventario y el resultado se aplicó a tu cuenta.",
            inline: false,
          },
        )
        .setFooter({
          text:
            "Sistema de Luckybox • Inventario verificado",
        })
        .setTimestamp();

    await sendReply({
      content:
        "✅ ¡Luckybox abierta con éxito!",
    });

    await sendChannelMessage({
      embeds: [embed],
    });
  } catch (err: any) {
    logger.error(
      {
        err,
        guildId:
          guild.id,
        targetUserId:
          targetUser.id,
        cajaNombre,
      },
      "Error validando inventario para Winter Box.",
    );

    await sendReply({
      content:
        `❌ **No se pudo verificar tu inventario:**\n\`${err?.message ?? "Error desconocido"}\``,
    });
  }
}

export const data =
  new SlashCommandBuilder()
    .setName("luckybox")
    .setDescription(
      "Gestioná y abrí tus cajas Winter Box.",
    )
    .addSubcommand(
      (subcommand) =>
        subcommand
          .setName("collect")
          .setDescription(
            "Reclamá las Luckybox correspondientes a tus roles.",
          ),
    )
    .addSubcommand(
      (subcommand) =>
        subcommand
          .setName("drop")
          .setDescription(
            "Soltá una Luckybox para que alguien pueda reclamarla.",
          )
          .addStringOption(
            (option) =>
              option
                .setName("caja")
                .setDescription(
                  "Elegí el tipo de Luckybox que querés soltar.",
                )
                .setRequired(true)
                .addChoices(
                  {
                    name: "Winter Box Común",
                    value: "Winter Box Común",
                  },
                  {
                    name: "Winter Box Raro",
                    value: "Winter Box Raro",
                  },
                  {
                    name: "Winter Box Épico",
                    value: "Winter Box Épico",
                  },
                  {
                    name: "Winter Box Escarcha",
                    value: "Winter Box Escarcha",
                  },
                ),
          )
          .addChannelOption(
            (option) =>
              option
                .setName("canal")
                .setDescription(
                  "Canal donde se soltará la Luckybox. Si no lo indicás, usa el canal actual.",
                )
                .addChannelTypes(
                  ChannelType.GuildText,
                )
                .setRequired(false),
          ),
    )
    .addSubcommand(
      (subcommand) =>
        subcommand
          .setName("abrir")
          .setDescription(
            "Abrí una Winter Box si la tenés en tu inventario.",
          )
          .addStringOption(
            (option) =>
              option
                .setName("caja")
                .setDescription(
                  "Elegí el tipo de Winter Box que querés abrir.",
                )
                .setRequired(true)
                .addChoices(
                  {
                    name: "Winter Box Común",
                    value: "Winter Box Común",
                  },
                  {
                    name: "Winter Box Raro",
                    value: "Winter Box Raro",
                  },
                  {
                    name: "Winter Box Épico",
                    value: "Winter Box Épico",
                  },
                  {
                    name: "Winter Box Escarcha",
                    value: "Winter Box Escarcha",
                  },
                ),
          ),
    )
    .addSubcommand(
      (subcommand) =>
        subcommand
          .setName("info")
          .setDescription(
            "Mirá la información y las recompensas posibles de las Winter Box.",
          )
          .addStringOption(
            (option) =>
              option
                .setName("caja")
                .setDescription(
                  "Elegí el tipo de caja del que querés ver la información.",
                )
                .setRequired(true)
                .addChoices(
                  {
                    name: "Winter Box Común",
                    value: "Winter Box Común",
                  },
                  {
                    name: "Winter Box Raro",
                    value: "Winter Box Raro",
                  },
                  {
                    name: "Winter Box Épico",
                    value: "Winter Box Épico",
                  },
                  {
                    name: "Winter Box Escarcha",
                    value: "Winter Box Escarcha",
                  },
                ),
          ),
    )
    .addSubcommand(
      (subcommand) =>
        subcommand
          .setName("robar")
          .setDescription(
            "Intentá robar una Luckybox del inventario de otro usuario.",
          )
          .addUserOption(
            (option) =>
              option
                .setName("usuario")
                .setDescription(
                  "Usuario al que intentás robarle.",
                )
                .setRequired(true),
          )
          .addStringOption(
            (option) =>
              option
                .setName("caja")
                .setDescription(
                  "Tipo de Luckybox que querés robar.",
                )
                .setRequired(true)
                .addChoices(
                  {
                    name: "Winter Box Común",
                    value: "Winter Box Común",
                  },
                  {
                    name: "Winter Box Raro",
                    value: "Winter Box Raro",
                  },
                  {
                    name: "Winter Box Épico",
                    value: "Winter Box Épico",
                  },
                  {
                    name: "Winter Box Escarcha",
                    value: "Winter Box Escarcha",
                  },
                ),
          ),
    )
    .addSubcommand(
      (subcommand) =>
        subcommand
          .setName("repartir")
          .setDescription(
            "El jefe elige y reparte 3 cajas sorpresa a 3 usuarios específicos del casino.",
          )
          .addUserOption(
            (option) =>
              option
                .setName("usuario1")
                .setDescription("Primer usuario seleccionado.")
                .setRequired(true),
          )
          .addUserOption(
            (option) =>
              option
                .setName("usuario2")
                .setDescription("Segundo usuario seleccionado.")
                .setRequired(true),
          )
          .addUserOption(
            (option) =>
              option
                .setName("usuario3")
                .setDescription("Tercer usuario seleccionado.")
                .setRequired(true),
          ),
    )
    .addSubcommand(
      (subcommand) =>
        subcommand
          .setName("dar")
          .setDescription(
            "Dale una caja Winter Box a un usuario autorizado.",
          )
          .addUserOption(
            (option) =>
              option
                .setName("usuario")
                .setDescription(
                  "Elegí al usuario al que le vas a dar la caja.",
                )
                .setRequired(true),
          )
          .addStringOption(
            (option) =>
              option
                .setName("caja")
                .setDescription(
                  "Elegí el tipo de Winter Box que querés regalar.",
                )
                .setRequired(true)
                .addChoices(
                  {
                    name: "Winter Box Común",
                    value: "Winter Box Común",
                  },
                  {
                    name: "Winter Box Raro",
                    value: "Winter Box Raro",
                  },
                  {
                    name: "Winter Box Épico",
                    value: "Winter Box Épico",
                  },
                  {
                    name: "Winter Box Escarcha",
                    value: "Winter Box Escarcha",
                  },
                ),
          ),
    );

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (interaction.client) {
    startAutoSync(interaction.client);
  }

  if (
    !interaction.guildId ||
    !interaction.guild
  ) {
    await interaction.reply({
      content:
        "❌ Este comando solamente se puede usar en servidores.",
      flags:
        MessageFlags.Ephemeral,
    });

    return;
  }

  const subcommand =
    interaction.options.getSubcommand();

  if (subcommand === "collect") {
    await interaction.deferReply({
      flags:
        MessageFlags.Ephemeral,
    });

    await handleCollect(
      interaction.guild,
      interaction.user,
      (options) =>
        interaction.editReply(
          options,
        ),
    );

    return;
  }

  if (subcommand === "drop") {
    const cajaNombre =
      interaction.options.getString(
        "caja",
        true,
      );

    const selectedChannel =
      interaction.options.getChannel(
        "canal",
      );

    const targetChannel =
      selectedChannel ??
      interaction.channel;

    if (
      !targetChannel ||
      !targetChannel.isTextBased() ||
      !("send" in targetChannel)
    ) {
      await interaction.reply({
        content:
          "❌ No se pudo obtener un canal de texto válido.",
        flags:
          MessageFlags.Ephemeral,
      });

      return;
    }

    await interaction.deferReply({
      flags:
        MessageFlags.Ephemeral,
    });

    await handleLuckyboxDrop(
      (options) =>
        interaction.editReply(
          options,
        ),
      interaction.guild,
      interaction.user,
      cajaNombre,
      targetChannel,
    );

    return;
  }

  if (subcommand === "robar") {
    const targetUser = interaction.options.getUser(
      "usuario",
      true,
    );

    const cajaNombre = interaction.options.getString(
      "caja",
      true,
    );

    await interaction.deferReply({
      flags: MessageFlags.Ephemeral,
    });

    await handleRobar(
      (options) =>
        interaction.editReply(options),
      interaction.guild,
      interaction.user,
      targetUser,
      cajaNombre,
    );

    return;
  }

  if (subcommand === "repartir") {
    const targetUser1 = interaction.options.getUser("usuario1", true);
    const targetUser2 = interaction.options.getUser("usuario2", true);
    const targetUser3 = interaction.options.getUser("usuario3", true);

    await interaction.deferReply({
      flags: MessageFlags.Ephemeral,
    });

    await handleLuckyboxRepartir(
      (options) => interaction.editReply(options),
      interaction.guild,
      interaction.user,
      targetUser1,
      targetUser2,
      targetUser3,
    );

    return;
  }

  if (subcommand === "info") {
    const cajaNombre =
      interaction.options.getString(
        "caja",
        true,
      );

    await interaction.deferReply({
      flags:
        MessageFlags.Ephemeral,
    });

    await handleInfo(
      (options) =>
        interaction.editReply(
          options,
        ),
      cajaNombre,
    );

    return;
  }

  if (subcommand === "dar") {
    const targetUser =
      interaction.options.getUser(
        "usuario",
        true,
      );

    const cajaNombre =
      interaction.options.getString(
        "caja",
        true,
      );

    await interaction.deferReply({
      flags:
        MessageFlags.Ephemeral,
    });

    await handleDar(
      (options) =>
        interaction.editReply(
          options,
        ),
      interaction.guild,
      interaction.user,
      targetUser,
      cajaNombre,
    );

    return;
  }

  const cajaNombre =
    interaction.options.getString(
      "caja",
      true,
    );

  await interaction.deferReply({
    flags:
      MessageFlags.Ephemeral,
  });

  const channel =
    interaction.channel;

  if (
    !channel ||
    !("send" in channel)
  ) {
    await interaction.editReply({
      content:
        "❌ No se pudo obtener un canal válido para mostrar el resultado.",
    });

    return;
  }

  await handleAbrir(
    (options) =>
      interaction.editReply(
        options,
      ),
    (options) =>
      channel.send(options),
    interaction.guild,
    interaction.user,
    cajaNombre,
  );
}

export async function run(
  message: Message,
  args: string[],
): Promise<void> {
  if (
    !message.guildId ||
    !message.guild
  ) {
    await message.reply(
      "❌ Este comando solamente se puede usar en servidores.",
    );

    return;
  }

  if (message.client) {
    startAutoSync(message.client);
  }

  const mainArg =
    (args[0] ?? "").toLowerCase();

  if (mainArg === "collect") {
    await handleCollect(
      message.guild,
      message.author,
      (options) =>
        message.reply(options),
    );

    return;
  }

  const validSubcommands =
    [
      "abrir",
      "info",
      "dar",
      "drop",
      "robar",
      "repartir",
    ] as const;

  const isSubcommand =
    validSubcommands.includes(
      mainArg as
        | "abrir"
        | "info"
        | "dar"
        | "drop"
        | "robar"
        | "repartir",
    );

  if (
    args.length === 0 ||
    !isSubcommand
  ) {
    await message.reply(
      "❌ Uso incorrecto. Tenés que usar `-luckybox abrir`, `-luckybox info`, `-luckybox dar`, `-luckybox drop`, `-luckybox robar` o `-luckybox repartir`.",
    );

    return;
  }

  const sub =
    mainArg as
      | "abrir"
      | "info"
      | "dar"
      | "drop"
      | "robar"
      | "repartir";

  const offset = 1;

  const normalizeCaja =
    (value: string): string =>
      value
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(
          /[\u0300-\u036f]/g,
          "",
        );

  const validCajas: Record<
    string,
    string
  > = {
    comun: "Winter Box Común",
    "winter box comun": "Winter Box Común",
    raro: "Winter Box Raro",
    "winter box raro": "Winter Box Raro",
    epico: "Winter Box Épico",
    "winter box epico": "Winter Box Épico",
    escarcha: "Winter Box Escarcha",
    admin: "Winter Box Escarcha",
    "winter box escarcha": "Winter Box Escarcha",
  };

  const getCajaNombre =
    (
      rawCaja: string,
    ): string | null => {
      const normalized =
        normalizeCaja(rawCaja);

      return (
        validCajas[normalized] ??
        null
      );
    };

  const opcionesValidas =
    "común, raro, épico y escarcha";

  if (sub === "robar") {
    const mentionedUser =
      message.mentions.users.first();

    if (!mentionedUser) {
      await message.reply(
        "❌ Uso correcto: `-luckybox robar @usuario [común|raro|épico|escarcha]`.",
      );

      return;
    }

    const cajaArguments = args
      .slice(offset)
      .filter(
        (arg) =>
          !/^<@!?\d+>$/.test(arg),
      )
      .join(" ")
      .trim();

    if (!cajaArguments) {
      await message.reply(
        "❌ Tenés que indicar qué Winter Box querés robar.",
      );

      return;
    }

    const cajaNombre = getCajaNombre(cajaArguments);

    if (!cajaNombre) {
      await message.reply(
        `❌ Esa caja no existe. Las opciones válidas son: ${opcionesValidas}.`,
      );

      return;
    }

    await handleRobar(
      (options) =>
        message.reply(options),
      message.guild,
      message.author,
      mentionedUser,
      cajaNombre,
    );

    return;
  }

  if (sub === "drop") {
    const isBoosterUser = LUCKYBOX_BOOSTER_USER_IDS.includes(message.author.id);
    const member =
      message.member ??
      (await message.guild.members.fetch(message.author.id).catch(() => null));

    const isEventOrganizer = Boolean(
      member?.roles.cache.has(EVENT_ORGANIZER_ROLE_ID),
    );

    if (isEventOrganizer) {
      if (args.slice(offset).length > 0) {
        await message.reply(
          "❌ Como Organizador de Eventos solo podés usar `-luckybox drop` sin especificar canal ni caja.",
        );
        return;
      }

      const quota = await getOrganizerRemainingDrops(
        message.guild.id,
        message.author.id,
      );

      if (quota.remaining <= 0) {
        await message.reply(
          `⏳ Ya usaste tus **${EVENT_ORGANIZER_MAX_DROPS} drops** disponibles. Podés volver a usarlos <t:${quota.nextNoonUnix}:R> (a las **12:00** hora de Brasil).`,
        );
        return;
      }

      if (
        !message.channel ||
        !message.channel.isTextBased() ||
        !("send" in message.channel)
      ) {
        await message.reply(
          "❌ No se pudo obtener un canal de texto válido.",
        );
        return;
      }

      const organizerChannelIds = [
        "1572011359170863306",
        "1483361912904224799",
      ] as const;

      const selectedChannelId =
        organizerChannelIds[
          Math.floor(Math.random() * organizerChannelIds.length)
        ];

      const fetchedChannel = await message.guild.channels
        .fetch(selectedChannelId)
        .catch(() => null);

      if (
        !fetchedChannel ||
        !fetchedChannel.isTextBased() ||
        !("send" in fetchedChannel)
      ) {
        await message.reply(
          "❌ No se pudo obtener un canal de texto válido para el drop de eventos.",
        );
        return;
      }

      const randomCaja =
        EVENT_ORGANIZER_BOXES[
          Math.floor(Math.random() * EVENT_ORGANIZER_BOXES.length)
        ];

      await consumeOrganizerDrop(message.guild.id, message.author.id);

      await handleLuckyboxDrop(
        (options) => message.reply(options),
        message.guild,
        message.author,
        randomCaja,
        fetchedChannel,
      );

      return;
    }

    // Si es Booster, mantiene su canal exclusivo
    if (isBoosterUser) {
      const cajaArguments = args.slice(offset).join(" ").trim();

      if (!cajaArguments) {
        await message.reply(
          "❌ Uso correcto: `-luckybox drop [rareza]` (Ejemplo: `-luckybox drop comun`).",
        );
        return;
      }

      const cajaNombre = getCajaNombre(cajaArguments);
      if (!cajaNombre) {
        await message.reply(
          `❌ Esa caja no existe. Las opciones válidas son: ${opcionesValidas}.`,
        );
        return;
      }

      const targetChannel = await message.guild.channels
        .fetch(LUCKYBOX_BOOSTER_CHANNEL_ID)
        .catch(() => null);

      if (!targetChannel || !targetChannel.isTextBased() || !("send" in targetChannel)) {
        await message.reply("❌ No se encontró el canal de boosters.");
        return;
      }

      await handleLuckyboxDrop(
        (options) => message.reply(options),
        message.guild,
        message.author,
        cajaNombre,
        targetChannel,
      );

      return;
    }

    // Para Bang, Dev y Managers: el canal se extrae si se menciona, o usa el canal actual por defecto
    const mentionedChannel = message.mentions.channels.first();
    const targetChannel = mentionedChannel ?? message.channel;

    const cajaArguments = args
      .slice(offset)
      .filter((arg) => !/^<#\d+>$/.test(arg))
      .join(" ")
      .trim();

    if (!cajaArguments) {
      await message.reply(
        "❌ Uso correcto: `-luckybox drop [caja]` o `-luckybox drop [caja] [#canal]`.",
      );
      return;
    }

    const cajaNombre = getCajaNombre(cajaArguments);

    if (!cajaNombre) {
      await message.reply(
        `❌ Esa caja no existe. Las opciones válidas son: ${opcionesValidas}.`,
      );
      return;
    }

    if (!targetChannel || !targetChannel.isTextBased() || !("send" in targetChannel)) {
      await message.reply("❌ No se pudo obtener un canal de texto válido.");
      return;
    }

    await handleLuckyboxDrop(
      (options) => message.reply(options),
      message.guild,
      message.author,
      cajaNombre,
      targetChannel,
    );

    return;
  }

  if (sub === "repartir") {
    const mentionedUsers = Array.from(message.mentions.users.values());

    if (mentionedUsers.length !== 3) {
      await message.reply(
        "❌ Uso correcto: `-luckybox repartir @usuario1 @usuario2 @usuario3` (tenés que mencionar exactamente a **3 usuarios**).",
      );
      return;
    }

    await handleLuckyboxRepartir(
      (options) => message.reply(options),
      message.guild,
      message.author,
      mentionedUsers[0],
      mentionedUsers[1],
      mentionedUsers[2],
    );

    return;
  }

  if (sub === "dar") {
    const mentionedUser =
      message.mentions.users.first();

    if (!mentionedUser) {
      await message.reply(
        "❌ Uso correcto: `-luckybox dar [caja] @usuario`.",
      );

      return;
    }

    const cajaNombreRestante =
      args
        .slice(offset)
        .filter(
          (arg) =>
            !/^<@!?\d+>$/.test(
              arg,
            ),
        )
        .join(" ")
        .trim();

    if (!cajaNombreRestante) {
      await message.reply(
        "❌ Uso correcto: `-luckybox dar [caja] @usuario`.",
      );

      return;
    }

    const cajaNombre =
      getCajaNombre(
        cajaNombreRestante,
      );

    if (!cajaNombre) {
      await message.reply(
        `❌ Esa caja no existe. Las opciones válidas son: ${opcionesValidas}.`,
      );

      return;
    }

    await handleDar(
      (options) =>
        message.reply(options),
      message.guild,
      message.author,
      mentionedUser,
      cajaNombre,
    );

    return;
  }

  const cajaNombreRestante =
    args
      .slice(offset)
      .join(" ")
      .trim();

  if (!cajaNombreRestante) {
    await message.reply(
      `❌ Uso correcto: \`-luckybox ${sub} [caja]\`.\nLas cajas disponibles son: ${opcionesValidas}.`,
    );

    return;
  }

  const cajaNombre =
    getCajaNombre(
      cajaNombreRestante,
    );

  if (!cajaNombre) {
    await message.reply(
      `❌ Esa caja no existe. Las opciones válidas son: ${opcionesValidas}.`,
    );

    return;
  }

  if (sub === "info") {
    await handleInfo(
      (options) =>
        message.reply(options),
      cajaNombre,
    );

    return;
  }

  const channel =
    message.channel;

  if (
    !channel ||
    !("send" in channel)
  ) {
    await message.reply(
      "❌ No se pudo obtener un canal válido para mostrar el resultado.",
    );

    return;
  }

  await handleAbrir(
    (options) =>
      message.reply(options),
    (options) =>
      channel.send(options),
    message.guild,
    message.author,
    cajaNombre,
  );
}
