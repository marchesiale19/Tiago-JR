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

import {
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import pkg from "unb-api";
const { Client: UnbClient } = pkg;

import { logger } from "../lib/logger";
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

const BOMB_COIN_EMOJI =
  "<:MonedaServer:1524674026188967956>";

const BOMB_EMOJI =
  "<:Bomba:1580421216680804352>";

const WINTER_BOX_EMOJI =
  "<:WinterBox:1580421172636426262>";

const BOMB_DROP_ORANGE = 0xffa500;

/* ========================================================================== */
/*                         LOGS GLOBALES DE BOMB DROPS                        */
/* ========================================================================== */

const BOMB_LOG_SOURCE_GUILD_ID = "1437644356977823884";
const BOMB_LOG_DESTINATION_GUILD_ID = "1541513034139435081";
const BOMB_LOG_CHANNEL_ID = "1557861035677843576";

/* ========================================================================== */
/*                          ROLES AUTORIZADOS                                 */
/* ========================================================================== */

const BOMB_DROP_AUTHORIZED_ROLES: readonly string[] = [
  "1451383215603585140", // Owner
  "1508266687689003039", // Co-Owner
  "1512634750152478851", // Jefe Staff
  "1485101671875874997", // Administrador Elite
  "1522434536796061816", // Desarrollador
  "1453211902267228160", // Administrador
  "1509760475653472287", // Administrador [PB]
  "1522807097920720967", // Manager
];

/* ========================================================================== */
/*                   CONFIGURACIÓN BOMB REPARTIR (JEFE)                       */
/* ========================================================================== */

const BOMB_SAFE_ROLE_ID = "1461499864457412865";
const BOMB_BOSS_ROLE_ID = "1568863822016684074";
const BOMB_CASINO_ANNOUNCE_CHANNEL_ID = "1543114382689574932";
const BOMB_CASINO_PARTICIPANT_ROLE_ID = "1543094224403308639";
const BOMB_CASINO_ROLE_CHANNEL_ID = "1456429637524783237";
const BOMB_REPARTIR_BANNER_URL =
  "https://i.postimg.cc/hGSF8rgb/ba8120b2-c190-4be7-8d2b-a9921c33c616.webp";
const BOMB_REPARTIR_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const BOMB_REPARTIR_MAX_USOS = 3;
const BOMB_REPARTIR_STATE_FILE = path.join(
  process.cwd(),
  "data",
  "bomb-repartir-state.json",
);

interface BombRepartirUserState {
  timestamps: number[];
  lastTargets: string[];
}

type BombRepartirStateStore = Record<string, BombRepartirUserState>;
let bombRepartirStateStore: BombRepartirStateStore = {};
let bombRepartirStateLoaded = false;

async function loadBombRepartirState(): Promise<void> {
  if (bombRepartirStateLoaded) return;
  try {
    if (existsSync(BOMB_REPARTIR_STATE_FILE)) {
      const raw = readFileSync(BOMB_REPARTIR_STATE_FILE, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        bombRepartirStateStore = parsed as BombRepartirStateStore;
      }
    }
  } catch (err) {
    logger.error({ err }, "No se pudo cargar el estado de bomb repartir.");
    bombRepartirStateStore = {};
  } finally {
    bombRepartirStateLoaded = true;
  }
}

async function saveBombRepartirState(): Promise<void> {
  try {
    const directory = path.dirname(BOMB_REPARTIR_STATE_FILE);
    await mkdir(directory, { recursive: true });
    const tempFile = `${BOMB_REPARTIR_STATE_FILE}.tmp`;
    await writeFile(tempFile, JSON.stringify(bombRepartirStateStore, null, 2), "utf8");
    await rename(tempFile, BOMB_REPARTIR_STATE_FILE);
  } catch (err) {
    logger.error({ err }, "No se pudo guardar el estado de bomb repartir.");
  }
}

/* ========================================================================== */
/*                              TIPOS                                         */
/* ========================================================================== */

export type BombType =
  | "comun"
  | "raro"
  | "epico"
  | "admin";

interface BombReward {
  readonly amount: number;
  readonly chance: number;
}

interface BombConfig {
  readonly name: string;
  readonly color: number;
  readonly chance: number;
  readonly safeRoleRemoveChance: number;
  readonly minAmount: number;
  readonly maxAmount: number;
  readonly step: number;
  readonly biasExponent: number;
  readonly rewards: readonly BombReward[];
}

const BOMB_CONFIG: Record<BombType, BombConfig> = {
  comun: {
    name: "Petardo Común",
    color: 0x808080,
    chance: 65,
    safeRoleRemoveChance: 0.05,
    minAmount: 45_000,
    maxAmount: 100_000,
    step: 100,
    biasExponent: 2.0,
    rewards: [
      { amount: -45_000, chance: 100 },
      { amount: -100_000, chance: 0 },
    ],
  },
  raro: {
    name: "Petardo Raro",
    color: 0x3498db,
    chance: 25,
    safeRoleRemoveChance: 0.15,
    minAmount: 350_000,
    maxAmount: 550_000,
    step: 500,
    biasExponent: 2.1,
    rewards: [
      { amount: -350_000, chance: 92 },
      { amount: -550_000, chance: 8 },
    ],
  },
  epico: {
    name: "Petardo Épico",
    color: 0x9b59b6,
    chance: 9,
    safeRoleRemoveChance: 0.35,
    minAmount: 1_200_000,
    maxAmount: 2_500_000,
    step: 1_000,
    biasExponent: 2.3,
    rewards: [
      { amount: -1_200_000, chance: 99 },
      { amount: -2_500_000, chance: 1 },
    ],
  },
  admin: {
    name: "Explosión Legendaria",
    color: 0xff0000,
    chance: 1,
    safeRoleRemoveChance: 0.65,
    minAmount: 1_200_000,
    maxAmount: 3_000_000,
    step: 1_000,
    biasExponent: 2.4,
    rewards: [
      { amount: -1_200_000, chance: 90 },
      { amount: -3_000_000, chance: 10 },
    ],
  },
};

/* ========================================================================== */
/*                       LÍMITES DE BOMB DROPS                                */
/* ========================================================================== */

const BOMB_LIMITS: Record<BombType, number> = {
  comun: 6,
  raro: 3,
  epico: 2,
  admin: 2,
};

const BOMB_TIME_ZONE = "America/Sao_Paulo";

// Boosters especiales del sistema de Bomb Drops (sin Santiago; con Leva igual que luckybox.ts).
const SPECIAL_BOMB_USER_IDS = new Set([
  "1503876451315880016", // Sowi
  "1503447443700977756", // Leva
]);
const BOMB_BOOSTER_CHANNEL_ID = "1453079776951537835";
const BOMB_BOOSTER_ROLE_ID = "1453071091340808466";
const BOMB_EVENT_ORGANIZER_ROLE_ID = "1557150990166134836";
const BOMB_EVENT_ORGANIZER_MAX_DROPS = 3;
const BOMB_EVENT_ORGANIZER_CHANNEL_IDS = [
  "1579354748920930414",
  "1483361912904224799",
] as const;
const BOMB_EVENT_ORGANIZER_TYPES = [
  "comun",
  "raro",
  "epico",
] as const satisfies readonly BombType[];

const BOMB_ORGANIZER_DROPS_FILE = path.join(
  process.cwd(),
  "data",
  "bomb-organizer-drops.json",
);

interface BombOrganizerCycle {
  cycleKey: string;
  used: number;
}

let bombOrganizerDropStore: Record<string, BombOrganizerCycle> = {};
let bombOrganizerDropLoaded = false;
let bombOrganizerDropLoadPromise: Promise<void> | null = null;
let bombOrganizerDropWriteQueue: Promise<void> = Promise.resolve();

function getBrazilNoonCycleInfo(now = new Date()): {
  cycleKey: string;
  nextNoonUnix: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Cuiaba",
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

async function loadBombOrganizerDrops(): Promise<void> {
  if (bombOrganizerDropLoaded) return;

  if (bombOrganizerDropLoadPromise) {
    return bombOrganizerDropLoadPromise;
  }

  bombOrganizerDropLoadPromise = (async () => {
    try {
      if (existsSync(BOMB_ORGANIZER_DROPS_FILE)) {
        const raw = readFileSync(BOMB_ORGANIZER_DROPS_FILE, "utf8");
        const parsed = JSON.parse(raw);

        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          bombOrganizerDropStore = parsed as Record<string, BombOrganizerCycle>;
        } else {
          bombOrganizerDropStore = {};
        }
      } else {
        bombOrganizerDropStore = {};
      }
    } catch (error) {
      logger.error(
        { error, file: BOMB_ORGANIZER_DROPS_FILE },
        "No se pudieron cargar los drops de organizadores de bombas.",
      );
      bombOrganizerDropStore = {};
    } finally {
      bombOrganizerDropLoaded = true;
      bombOrganizerDropLoadPromise = null;
    }
  })();

  return bombOrganizerDropLoadPromise;
}

async function saveBombOrganizerDrops(): Promise<void> {
  bombOrganizerDropWriteQueue = bombOrganizerDropWriteQueue
    .then(async () => {
      const directory = path.dirname(BOMB_ORGANIZER_DROPS_FILE);
      await mkdir(directory, { recursive: true });
      const temporaryFile = `${BOMB_ORGANIZER_DROPS_FILE}.tmp`;

      await writeFile(
        temporaryFile,
        JSON.stringify(bombOrganizerDropStore, null, 2),
        "utf8",
      );

      await rename(temporaryFile, BOMB_ORGANIZER_DROPS_FILE);
    })
    .catch((error) => {
      logger.error(
        { error, file: BOMB_ORGANIZER_DROPS_FILE },
        "No se pudo guardar el uso de drops de organizadores de bombas.",
      );
    });

  return bombOrganizerDropWriteQueue;
}

async function getBombOrganizerQuota(
  guildId: string,
  userId: string,
): Promise<{
  remaining: number;
  nextNoonUnix: number;
}> {
  await loadBombOrganizerDrops();

  const key = `${guildId}:${userId}`;
  const { cycleKey, nextNoonUnix } = getBrazilNoonCycleInfo(new Date());
  const current = bombOrganizerDropStore[key];

  if (!current || current.cycleKey !== cycleKey) {
    bombOrganizerDropStore[key] = { cycleKey, used: 0 };
    await saveBombOrganizerDrops();
    return { remaining: BOMB_EVENT_ORGANIZER_MAX_DROPS, nextNoonUnix };
  }

  return {
    remaining: Math.max(0, BOMB_EVENT_ORGANIZER_MAX_DROPS - current.used),
    nextNoonUnix,
  };
}

async function consumeBombOrganizerDrop(
  guildId: string,
  userId: string,
): Promise<void> {
  await loadBombOrganizerDrops();

  const key = `${guildId}:${userId}`;
  const { cycleKey } = getBrazilNoonCycleInfo(new Date());
  const current = bombOrganizerDropStore[key];

  if (!current || current.cycleKey !== cycleKey) {
    bombOrganizerDropStore[key] = { cycleKey, used: 1 };
    await saveBombOrganizerDrops();
    return;
  }

  current.used += 1;
  await saveBombOrganizerDrops();
}

interface BombLimitStore {
  daily: Record<string, number>;
  weekends: Record<string, number>;
  weekly: Record<string, number>;
}

type BombLimitPeriod = "daily" | "weekends" | "weekly";

interface BombLimitReservation {
  key: string;
  type: BombType;
  period: BombLimitPeriod;
}

const BOMB_LIMITS_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "bomb-limits.json",
);

function loadBombLimits(): BombLimitStore {
  try {
    if (existsSync(BOMB_LIMITS_FILE)) {
      const content = readFileSync(
        BOMB_LIMITS_FILE,
        "utf8",
      );

      const parsed = JSON.parse(
        content,
      ) as Partial<BombLimitStore>;

      return {
        daily: parsed.daily ?? {},
        weekends: parsed.weekends ?? {},
        weekly: parsed.weekly ?? {},
      };
    }
  } catch (error) {
    logger.error(
      { error },
      "No se pudieron cargar los límites de Bomb Drops.",
    );
  }

  return {
    daily: {},
    weekends: {},
    weekly: {},
  };
}

let bombLimitStore = loadBombLimits();

function saveBombLimits(): void {
  writeFileSync(
    BOMB_LIMITS_FILE,
    JSON.stringify(bombLimitStore, null, 2),
    "utf8",
  );
}

function getBrazilDateInfo(): {
  dateKey: string;
  weekday: number;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BOMB_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(new Date());

  const getPart = (type: string): string =>
    parts.find((part) => part.type === type)?.value ?? "";

  const year = getPart("year");
  const month = getPart("month");
  const day = getPart("day");
  const weekdayName = getPart("weekday");

  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  return {
    dateKey: `${year}-${month}-${day}`,
    weekday: weekdayMap[weekdayName] ?? -1,
  };
}

/**
 * Devuelve la fecha del sábado correspondiente al fin de semana.
 * Sábado y domingo comparten el mismo cupo de Explosiones Legendarias.
 */
function getWeekendKey(dateKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);

  const date = new Date(
    Date.UTC(year!, month! - 1, day!),
  );

  if (date.getUTCDay() === 0) {
    date.setUTCDate(date.getUTCDate() - 1);
  }

  return date.toISOString().slice(0, 10);
}

function getWeekKey(dateKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - daysSinceMonday);
  return date.toISOString().slice(0, 10);
}

function reserveBombDrop(
  guildId: string,
  bombType: BombType,
  userId: string,
): {
  allowed: boolean;
  reason?: string;
  reservation?: BombLimitReservation;
} {
  const { dateKey, weekday } = getBrazilDateInfo();
  const isSpecialUser = SPECIAL_BOMB_USER_IDS.has(userId);
  if (isAdminAbuseActive(guildId)) {
    return { allowed: true };
  }

  // Sowi y Leva tienen comunes, raros y épicos ilimitados.
  if (isSpecialUser && bombType !== "admin") {
    return { allowed: true };
  }

  if (
    bombType === "admin" &&
    weekday !== 0 &&
    weekday !== 6
  ) {
    return {
      allowed: false,
      reason:
        "🔒 Las **Explosiones Legendarias** solamente se pueden lanzar los sábados y domingos.",
    };
  }

  const period: BombLimitPeriod =
    isSpecialUser && bombType === "admin"
      ? "weekly"
      : bombType === "admin"
        ? "weekends"
        : "daily";

  const periodKey =
    period === "weekly"
      ? getWeekKey(dateKey)
      : period === "weekends"
        ? getWeekendKey(dateKey)
        : dateKey;

  const key =
    period === "weekly"
      ? `${guildId}:${userId}:admin:${periodKey}`
      : period === "weekends"
        ? `${guildId}:admin:${periodKey}`
        : `${guildId}:${bombType}:${periodKey}`;

  const store = bombLimitStore[period];
  const currentCount = store[key] ?? 0;
  const limit = period === "weekly" ? 1 : BOMB_LIMITS[bombType];

  if (currentCount >= limit) {
    return {
      allowed: false,
      reason:
        period === "weekly"
          ? "⛔ Ya utilizaste tu única **Explosión Legendaria de esta semana**. El cupo se renueva el lunes."
          : period === "weekends"
            ? `⛔ Ya se alcanzó el límite de **${limit} Explosiones Legendarias por fin de semana**. El cupo se renueva el próximo sábado.`
            : `⛔ Se agotó el cupo de **${limit} ${BOMB_CONFIG[bombType].name} por día**. Probá nuevamente mañana.`,
    };
  }

  store[key] = currentCount + 1;
  saveBombLimits();

  return {
    allowed: true,
    reservation: {
      key,
      type: bombType,
      period,
    },
  };
}

function releaseBombDropReservation(
  reservation: BombLimitReservation,
): void {
  const store = bombLimitStore[reservation.period];

  const currentCount = store[reservation.key] ?? 0;

  if (currentCount <= 1) {
    delete store[reservation.key];
  } else {
    store[reservation.key] = currentCount - 1;
  }

  saveBombLimits();
}

/* ========================================================================== */
/*                          BOTÓN / DROP                                      */
/* ========================================================================== */

const BOMB_DROP_BUTTON_PREFIX = "bomb_drop_claim";

/* ========================================================================== */
/*                     DROPS ACTIVOS EN MEMORIA                               */
/* ========================================================================== */

interface ActiveBombDrop {
  readonly dropId: string;
  readonly guildId: string;
  readonly channelId: string;
  readonly messageId: string;
  readonly droppedBy: string;
  readonly bombType: BombType;

  claimed: boolean;
  claimedBy?: string;
}

export const activeBombDrops = new Map<string, ActiveBombDrop>();

/* ========================================================================== */
/*                              BURLAS                                        */
/* ========================================================================== */

const BOMB_TAUNTS: readonly string[] = [
  "@usuario, sigue tratando de reclamar recompensas sin saber lo que es. Vas a llegar cerca.",
  "@usuario, entraste a un link de dudosa procedencia y te mandó a una pagina árabe.",
  "@usuario se comió la bomba JAKAJJAJAJA.",
  "JAJAJA @usuario, te regalaste",
  "@usuario reclamó sin mirar, qué manera de regalarse",
  "Y bueno @usuario, había que leer",
  "@usuario vio el botón y apagó el cerebro",
  "Te pudo la desesperación, @usuario",
  '@usuario: "drop gratis"',
  "@usuario, hermano... ni miraste?",
  "Qué rápido reclamaste para comerte una bomba, @usuario",
  "Gracias por prestarte voluntariamente a la prueba, @usuario",
  "Bueno, @usuario, disfrutá tu premio",
  "@usuario acaba de aprender que no todo drop tiene premio, aplaudanle",
  "La ansiedad pudo más que el sentido común de @usuario",
  "@usuario reclamó a velocidad récord, la dignidad quedó atrás",
  "@usuario fue demasiado rápido para su propio bien",
  "@usuario no duró ni un segundo antes de mandarse",
  "No podés ser tan desesperado, @usuario",
  "@usuario asi de facil es estafarte?",
  "@usuario leer es gratis sabias?",
  "@usuario, máquina, LEE ANTES DE TOCAR",
  "Te ganó la manija, @usuario",
  '@usuario vio un botón y dijo "es mío", ahi tenes',
  "@usuario eres mas rapido que la velocidad de la luz, pero que pena que no sepas leer",
  "@usuario, ni las instrucciones miraste, hermano",
  "@usuario Te comiste la bomba por apurado, maestro",
  "@usuario estaba esperando un premio y recibió algo mejor",
  "@usuario, no es navidad para que te andes regalando así",
  "@usuario, te faltó leer nomás, máquina",
  "@usuario, quién te apuraba?",
  "@usuario, hermano, era cuestión de LEER",
  "Felicitaciones @usuario, fuiste el primero en descubrir qué había adentro",
  "Excelente velocidad, @usuario. Lástima que era la de hiroshima",
  "Gran tiempo de reacción, @usuario. Cero tiempo de lectura",
  "Felicitaciones @usuario, ganaste mielda",
  "Impresionante velocidad de @usuario. La inteligencia quedó en segundo plano",
  "Bien hecho @usuario ahora que?",
  "@usuario demostró que leer es opcional",
  "@usuario logró exactamente lo que le pedía el instinto: apretar el botón",
  "@usuario, la velocidad fue de profesional. La decisión fue cuestionable",
  "@usuario mañana a la misma hora?",
  '@usuario acaba de descubrir el concepto de "leer antes de hacer"',
  "@usuario ya sabia que ibas a hacer eso",
  "@usuario, hermano, era literalmente leer 2 palabras",
  "Bueno @usuario, qué aprendimos hoy?",
  "@usuario, mañana probamos de vuelta",
  "Excelente decisión @usuario, terrible resultado",
  "@usuario, te faltó una cosita: pensar",
  "@usuario, un botón te papió",
  "@usuario 2 o 3 años en dagestan y aprendes",
  "@usuario vs botón: botón 7 - 0 @usuario",
  "Los superiores ya fueron informados de tu falta de lectura",
  "@usuario, te agradecemos por aportar cagues de risa en el servidor",
  "@usuario, querés saber lo que había en el drop? Yo tampoco",
  "@usuario mira el lado bueno, las risas no faltaron",
  "@usuario, sabes qué pasó? Vos apretaste",
  "@usuario arriba las manos dame todo lo que tienes",
  "@usuario, te iba a explicar qué pasó pero supongo que ya sabes",
  "@usuario, sabes cuál era el prémio? Yo tampoco",
  "@usuario, perdon, me equivoque de persona",
  "@usuario no me la vas a creer, mira tu balance",
  "@usuario, tengo buenas notícias, no son para vos",
  "@usuario no te importaria si agarro un poco de dinero prestado verdad?",
  "@usuario, tu pedido fue rechazado por falta de neuronas",
  "@usuario, tu sentido común está completamente afuera de servicio",
  "@usuario, aceptaste los términos y condiciones de tu cagada",
  "@usuario, la próxima consulta con un adulto responsable antes de tocar",
  "@usuario, skill issue",
  "@usuario, lo duplicas y se lo pasas a la siguiente persona?",
  "@usuario te gustan las sorpresas? Checa tu balance",
];

function getRandomTaunt(user: User): string {
  const index = Math.floor(Math.random() * BOMB_TAUNTS.length);

  return (
    BOMB_TAUNTS[index] ??
    "@usuario, qué manera de regalarse."
  ).replaceAll("@usuario", `<@${user.id}>`);
}

/* ========================================================================== */
/*                         SORTEAR CASTIGO (BUFF LUCKYBOX)                    */
/* ========================================================================== */

function pickWeightedPenalty(
  min: number,
  max: number,
  step: number,
  biasExponent: number,
): number {
  const safeMin = Math.min(min, max);
  const safeMax = Math.max(min, max);
  const u = Math.random();
  const skewed = Math.pow(u, biasExponent);
  const raw = safeMin + skewed * (safeMax - safeMin);
  const stepped = Math.round(raw / step) * step;
  return Math.max(safeMin, Math.min(safeMax, stepped));
}

export function pickBombReward(bombType: BombType): number {
  const config = BOMB_CONFIG[bombType];
  const penalty = pickWeightedPenalty(
    config.minAmount,
    config.maxAmount,
    config.step,
    config.biasExponent,
  );
  return -penalty;
}

async function tryRemoveSafeRole(
  guild: Guild,
  user: User,
  bombType: BombType,
  reasonLabel: string,
): Promise<{ removed: boolean; chancePercent: number }> {
  const config = BOMB_CONFIG[bombType];
  const chancePercent = Math.round(config.safeRoleRemoveChance * 100);

  if (config.safeRoleRemoveChance <= 0 || Math.random() >= config.safeRoleRemoveChance) {
    return { removed: false, chancePercent };
  }

  const member = await guild.members.fetch(user.id).catch(() => null);
  if (!member || !member.roles.cache.has(BOMB_SAFE_ROLE_ID)) {
    return { removed: false, chancePercent };
  }

  try {
    await member.roles.remove(
      BOMB_SAFE_ROLE_ID,
      `${reasonLabel} (${chancePercent}% de probabilidad)`,
    );
    return { removed: true, chancePercent };
  } catch (err) {
    logger.warn(
      { err, guildId: guild.id, userId: user.id, bombType, roleId: BOMB_SAFE_ROLE_ID },
      "No se pudo quitar el rol seguro por bomba.",
    );
    return { removed: false, chancePercent };
  }
}

/* ========================================================================== */
/*                         PERMISOS                                           */
/* ========================================================================== */

function hasBombDropPermission(
  member: {
    id: string;
    roles: {
      cache: {
        has: (roleId: string) => boolean;
      };
    };
  },
): boolean {
  if (SPECIAL_BOMB_USER_IDS.has(member.id)) {
    return true;
  }

  if (member.roles.cache.has(BOMB_EVENT_ORGANIZER_ROLE_ID)) {
    return true;
  }

  return BOMB_DROP_AUTHORIZED_ROLES.some((roleId) =>
    member.roles.cache.has(roleId),
  );
}

/* ========================================================================== */
/*                         FORMATEAR DINERO                                   */
/* ========================================================================== */

function formatMoney(amount: number): string {
  return amount.toLocaleString("es-AR");
}

/* ========================================================================== */
/*                         EMBED INFO DE BOMBA                                */
/* ========================================================================== */

function createBombInfoEmbed(
  bombType: BombType,
): EmbedBuilder {
  const config = BOMB_CONFIG[bombType];

  const limitDescription =
    bombType === "admin"
      ? "📅 **Límite:** 2 por fin de semana\n🔓 **Disponibilidad:** sábados y domingos"
      : `📅 **Límite:** ${BOMB_LIMITS[bombType]} por día`;

  return new EmbedBuilder()
    .setColor("Orange")
    .setTitle(`📊 Información de Recompensas: ${config.name}`)
    .setDescription(
      [
        `Información sobre los castigos de la **${config.name}** (mismo rango que su Luckybox equivalente; a mayor monto, menor probabilidad).`,
        "",
        `🎲 **Probabilidad de aparición:** ${config.chance}%`,
        limitDescription,
      ].join("\n"),
    )
    .addFields(
      {
        name: "⚠️ Rango de castigo",
        value: `💸 **-${formatMoney(config.minAmount)} – -${formatMoney(config.maxAmount)} ${BOMB_COIN_EMOJI}** (ponderada)`,
      },
      {
        name: "🛡️ Rol seguro",
        value: `Probabilidad de quitar <@&${BOMB_SAFE_ROLE_ID}>: **${Math.round(config.safeRoleRemoveChance * 100)}%**`,
      },
    )
    .setFooter({
      text: "Sistema de Bombas • Informaciones Oficiales",
    })
    .setTimestamp();
}

/* ========================================================================== */
/*                         EMBED DROP                                         */
/* ========================================================================== */

export function createBombDropEmbed(
  bombType: BombType,
): EmbedBuilder {
  const config = BOMB_CONFIG[bombType];

  return new EmbedBuilder()
    .setColor(BOMB_DROP_ORANGE)
    .setTitle(`${WINTER_BOX_EMOJI} ¡Bomba soltada!`)
    .setDescription(
      `¡Se ha soltado una **${config.name}**!\n\n` +
        `El primero en presionar **Reclamar** activa la bomba.`,
    )
    .addFields({
      name: "📦 Bomba",
      value: `**${config.name}**`,
      inline: true,
    })
    .setFooter({
      text: "Sistema de Bomba • Drop disponible",
    })
    .setTimestamp();
}

/* ========================================================================== */
/*                         LOGS DE BOMB DROPS                                 */
/* ========================================================================== */

async function sendBombDropLog(
  guild: Guild,
  moderatorUser: User,
  bombType: BombType,
  dropMessage: Message,
): Promise<void> {
  // Solo registrar los drops del servidor de origen.
  if (guild.id !== BOMB_LOG_SOURCE_GUILD_ID) {
    return;
  }

  try {
    const logChannel = await guild.client.channels
      .fetch(BOMB_LOG_CHANNEL_ID);

    if (
      !logChannel ||
      !logChannel.isTextBased() ||
      !("send" in logChannel) ||
      !("guild" in logChannel) ||
      logChannel.guild.id !== BOMB_LOG_DESTINATION_GUILD_ID
    ) {
      logger.error(
        {
          sourceGuildId: guild.id,
          destinationGuildId: BOMB_LOG_DESTINATION_GUILD_ID,
          channelId: BOMB_LOG_CHANNEL_ID,
        },
        "El canal de logs de Bomb Drops no es válido.",
      );

      return;
    }

    const config = BOMB_CONFIG[bombType];

    const embed = new EmbedBuilder()
      .setColor(config.color)
      .setTitle(`${BOMB_EMOJI} Registro de Bomb Drop`)
      .setDescription(
        "Se ha creado un nuevo Bomb Drop en el servidor de origen.",
      )
      .addFields(
        {
          name: "👤 Responsable",
          value:
            `<@${moderatorUser.id}>\n` +
            `\`${moderatorUser.id}\``,
          inline: true,
        },
        {
          name: "💣 Tipo de bomba",
          value: `**${config.name}**`,
          inline: true,
        },
        {
          name: "🏠 Servidor de origen",
          value:
            `${guild.name}\n` +
            `\`${guild.id}\``,
          inline: false,
        },
        {
          name: "📍 Canal del drop",
          value:
            `<#${dropMessage.channelId}>\n` +
            `\`${dropMessage.channelId}\``,
          inline: true,
        },
        {
          name: "🔗 Mensaje del drop",
          value: `[Abrir Bomb Drop](${dropMessage.url})`,
          inline: true,
        },
      )
      .setFooter({
        text: "Sistema de Bomb Drops • Registro de actividad",
      })
      .setTimestamp(dropMessage.createdAt);

    await logChannel.send({
      embeds: [embed],
      allowedMentions: {
        parse: [],
      },
    });

    logger.info(
      {
        sourceGuildId: guild.id,
        moderatorUserId: moderatorUser.id,
        bombType,
        dropChannelId: dropMessage.channelId,
        dropMessageId: dropMessage.id,
        logChannelId: BOMB_LOG_CHANNEL_ID,
      },
      "Log de Bomb Drop enviado correctamente.",
    );
  } catch (error) {
    logger.error(
      {
        error,
        sourceGuildId: guild.id,
        moderatorUserId: moderatorUser.id,
        bombType,
        logChannelId: BOMB_LOG_CHANNEL_ID,
      },
      "No se pudo enviar el log de Bomb Drop.",
    );
  }
}

/* ========================================================================== */
/*                       BOTÓN DROP                                           */
/* ========================================================================== */

export function createBombDropButton(
  dropId: string,
  disabled = false,
): ActionRowBuilder<ButtonBuilder> {
  const button = new ButtonBuilder()
    .setCustomId(`${BOMB_DROP_BUTTON_PREFIX}:${dropId}`)
    .setLabel("Reclamar")
    .setEmoji("1580421172636426262")
    .setStyle(ButtonStyle.Primary)
    .setDisabled(disabled);

  return new ActionRowBuilder<ButtonBuilder>()
    .addComponents(button);
}

/* ========================================================================== */
/*                        EMBED ACTIVADA                                      */
/* ========================================================================== */

function createBombActivatedEmbed(
  bombType: BombType,
  user: User,
  amount: number,
  safeRoleRemoved: boolean,
): EmbedBuilder {
  const config = BOMB_CONFIG[bombType];

  const embed = new EmbedBuilder()
    .setColor(0xff0000)
    .setTitle(`💥 ${BOMB_EMOJI} ¡Bomba activada!`)
    .setDescription(
      `La **${config.name}** fue activada correctamente.`,
    )
    .addFields(
      {
        name: "📦 Bomba",
        value: `**${config.name}**`,
        inline: true,
      },
      {
        name: "👤 Activada por",
        value: `<@${user.id}>`,
        inline: true,
      },
      {
        name: "💸 Dinero perdido",
        value: `**-${formatMoney(Math.abs(amount))} ${BOMB_COIN_EMOJI}**`,
        inline: true,
      },
      {
        name: "✅ Estado",
        value: "`ACTIVADA`",
        inline: false,
      },
    )
    .setFooter({
      text: "Sistema de Bomba • Drop finalizado",
    })
    .setTimestamp();

  if (safeRoleRemoved) {
    embed.addFields({
      name: "🛡️ Rol seguro destruido",
      value: `Se le quitó <@&${BOMB_SAFE_ROLE_ID}> a <@${user.id}>.`,
      inline: false,
    });
  }

  return embed;
}

/* ========================================================================== */
/*                        REPARTIR BOMBAS (JEFE)                              */
/* ========================================================================== */

async function handleBombRepartir(
  sendReply: (options: any) => Promise<any>,
  guild: Guild,
  moderatorUser: User,
  targetUser1: User,
  targetUser2: User,
  targetUser3: User,
): Promise<void> {
  try {
    const member = await guild.members.fetch(moderatorUser.id).catch(() => null);
    if (!member || !member.roles.cache.has(BOMB_BOSS_ROLE_ID)) {
      await sendReply({
        content: "❌ No tenés el rol autorizado para ejecutar este comando.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const targetUsers = [targetUser1, targetUser2, targetUser3];
    const uniqueIds = new Set(targetUsers.map((u) => u.id));
    if (uniqueIds.size !== 3) {
      await sendReply({
        content: "❌ Tenés que seleccionar a **3 usuarios distintos** para realizar el bombardeo.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await loadBombRepartirState();
    const now = Date.now();

    if (!bombRepartirStateStore[moderatorUser.id]) {
      bombRepartirStateStore[moderatorUser.id] = { timestamps: [], lastTargets: [] };
    }

    const userState = bombRepartirStateStore[moderatorUser.id]!;
    userState.timestamps = userState.timestamps.filter(
      (t) => now - t < BOMB_REPARTIR_COOLDOWN_MS,
    );

    if (userState.timestamps.length >= BOMB_REPARTIR_MAX_USOS) {
      const oldestUse = Math.min(...userState.timestamps);
      const resetTime = Math.ceil((oldestUse + BOMB_REPARTIR_COOLDOWN_MS) / 1000);
      await sendReply({
        content: `⏳ Ya utilizaste este comando las **${BOMB_REPARTIR_MAX_USOS} veces** permitidas en las últimas 24 horas. Podrás volver a usarlo <t:${resetTime}:R>.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const sinRol: string[] = [];
    for (const user of targetUsers) {
      const m = await guild.members.fetch(user.id).catch(() => null);
      if (!m || !m.roles.cache.has(BOMB_CASINO_PARTICIPANT_ROLE_ID)) {
        sinRol.push(`<@${user.id}>`);
      }
    }

    if (sinRol.length > 0) {
      await sendReply({
        content:
          `❌ Los siguientes usuarios no tienen el rol **Casino**:\n${sinRol.join(", ")}\n\n` +
          `Para poder participar, necesitan reaccionar al último mensaje del canal <#${BOMB_CASINO_ROLE_CHANNEL_ID}>.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const bombPool: readonly BombType[] = ["comun", "raro", "epico"];
    let adminAvailable = true;
    const assignedBombs: BombType[] = [];

    for (let i = 0; i < targetUsers.length; i++) {
      if (adminAvailable && Math.random() < 0.25) {
        assignedBombs.push("admin");
        adminAvailable = false;
      } else {
        const randomBomb = bombPool[Math.floor(Math.random() * bombPool.length)]!;
        assignedBombs.push(randomBomb);
      }
    }

    const appliedResults: Array<{
      user: User;
      bombType: BombType;
      penalty: number;
      safeRoleRemoved: boolean;
    }> = [];

    for (let i = 0; i < targetUsers.length; i++) {
      const victim = targetUsers[i]!;
      const bombType = assignedBombs[i]!;
      const penalty = pickBombReward(bombType);

      await unb.editUserBalance(
        guild.id,
        victim.id,
        {
          cash: penalty,
        },
        `Bomb Repartir - ${BOMB_CONFIG[bombType].name}`,
      );

      const safeRoleResult = await tryRemoveSafeRole(
        guild,
        victim,
        bombType,
        `Bomb Repartir - ${BOMB_CONFIG[bombType].name}`,
      );

      appliedResults.push({
        user: victim,
        bombType,
        penalty,
        safeRoleRemoved: safeRoleResult.removed,
      });
    }

    userState.lastTargets = targetUsers.map((u) => u.id);
    userState.timestamps.push(now);
    await saveBombRepartirState();

    const anuncioChannel = await guild.client.channels
      .fetch(BOMB_CASINO_ANNOUNCE_CHANNEL_ID)
      .catch(() => null);

    if (!anuncioChannel || !anuncioChannel.isTextBased() || !("send" in anuncioChannel)) {
      await sendReply({
        content: "❌ Se aplicaron las bombas, pero no se encontró el canal de anuncios configurado.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

   const embed = new EmbedBuilder()
      .setColor(0xff0000)
      .setTitle(`${BOMB_EMOJI} ¡EL JEFE HA BOMBARDEADO!`)
      .setDescription(
        `Una figura de alta jerarquía abrió el arsenal del casino y seleccionó a tres miembros para comerse un bombardeo.\n\n<@&${BOMB_CASINO_PARTICIPANT_ROLE_ID}>`,
      )
      .setImage(BOMB_REPARTIR_BANNER_URL)
      .addFields(
        appliedResults.map((res, idx) => ({
          name: `${idx === 0 ? "1️⃣" : idx === 1 ? "2️⃣" : "3️⃣"} Objetivo #${idx + 1}`,
          value:
            `<@${res.user.id}>\n` +
            `💣 **Bomba:** \`${BOMB_CONFIG[res.bombType].name}\`\n` +
`💸 **Descuento:** **-${formatMoney(Math.abs(res.penalty))} ${BOMB_COIN_EMOJI}**` +
            (res.safeRoleRemoved
              ? `\n🛡️ **Rol quitado:** <@&${BOMB_SAFE_ROLE_ID}>`
              : ""),
          inline: false,
        })),
      )
      .setFooter({ text: "Sistema de Bombas • Tiagojr Casino" })
      .setTimestamp();

    await anuncioChannel.send({
      content: `<@&${BOMB_CASINO_PARTICIPANT_ROLE_ID}>`,
      embeds: [embed],
      allowedMentions: { roles: [BOMB_CASINO_PARTICIPANT_ROLE_ID] },
    });

    const usosRestantes = BOMB_REPARTIR_MAX_USOS - userState.timestamps.length;
    await sendReply({
      content: `✅ ¡Bombardeo completado! Se descontaron los montos y se publicó el anuncio en <#${BOMB_CASINO_ANNOUNCE_CHANNEL_ID}>. Te quedan **${usosRestantes} usos** en las próximas 24 horas.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (err: any) {
    logger.error({ err, guildId: guild.id }, "Error al ejecutar bomb repartir.");
    await sendReply({
      content: `❌ Ocurrió un error al procesar el bombardeo:\n\`${err?.message ?? "Error desconocido"}\``,
      flags: MessageFlags.Ephemeral,
    });
  }
}

/* ========================================================================== */
/*                           CREAR DROP                                       */
/* ========================================================================== */

async function handleBombDrop(
  sendReply: (options: any) => Promise<any>,
  guild: Guild,
  moderatorUser: User,
  bombType: BombType,
  targetChannel: {
    send: (options: any) => Promise<any>;
  },
  options?: {
    skipQuotaReservation?: boolean;
    notifyBoosters?: boolean;
  },
): Promise<void> {
  let reservation: BombLimitReservation | undefined;
  let dropCreated = false;

  try {
    const member = await guild.members
      .fetch(moderatorUser.id)
      .catch(() => null);

    if (!member) {
      await sendReply({
        content:
          "❌ No pude verificar tus roles en este servidor.",
        flags: MessageFlags.Ephemeral,
      });

      return;
    }

    if (!hasBombDropPermission(member)) {
      await sendReply({
        content:
          "❌ No tenés un rango autorizado para gestionar los Bomb Drops.",
        flags: MessageFlags.Ephemeral,
      });

      return;
    }

    if (!options?.skipQuotaReservation) {
      const limitResult = reserveBombDrop(
        guild.id,
        bombType,
        moderatorUser.id,
      );

      if (!limitResult.allowed) {
        await sendReply({
          content: limitResult.reason,
          flags: MessageFlags.Ephemeral,
        });

        return;
      }

      reservation = limitResult.reservation;
    }

    const dropId =
      `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    const embed = createBombDropEmbed(bombType);
    const row = createBombDropButton(dropId);
    const shouldNotifyBoosters =
      options?.notifyBoosters ?? SPECIAL_BOMB_USER_IDS.has(moderatorUser.id);

    if (shouldNotifyBoosters) {
      embed.addFields({
        name: "🔔 Aviso para boosters",
        value: `<@&${BOMB_BOOSTER_ROLE_ID}>`,
      });
    }

    // Las menciones dentro de embeds no generan notificaciones por sí solas.
    // Por eso también se envía el rol en el contenido del mensaje.
    const dropMessage = await targetChannel.send({
      content: shouldNotifyBoosters
        ? `<@&${BOMB_BOOSTER_ROLE_ID}>`
        : undefined,
      embeds: [embed],
      components: [row],
      allowedMentions: shouldNotifyBoosters
        ? { roles: [BOMB_BOOSTER_ROLE_ID] }
        : { parse: [] },
    });

    dropCreated = true;

    activeBombDrops.set(dropId, {
      dropId,
      guildId: guild.id,
      channelId: dropMessage.channelId,
      messageId: dropMessage.id,
      droppedBy: moderatorUser.id,
      bombType,
      claimed: false,
    });
    await sendBombDropLog(
      guild,
      moderatorUser,
      bombType,
      dropMessage,
    );

    await sendReply({
      content:
        `${BOMB_EMOJI} La **${BOMB_CONFIG[bombType].name}** fue soltada correctamente en <#${dropMessage.channelId}>.`,
      flags: MessageFlags.Ephemeral,
    });

    logger.info(
      {
        guildId: guild.id,
        moderatorUserId: moderatorUser.id,
        bombType,
        dropId,
        messageId: dropMessage.id,
        channelId: dropMessage.channelId,
      },
      "Bomb Drop creado correctamente.",
    );
  } catch (err) {
    if (reservation && !dropCreated) {
      try {
        releaseBombDropReservation(reservation);
      } catch (releaseError) {
        logger.error(
          { releaseError, reservation },
          "No se pudo liberar el cupo reservado de Bomb Drop.",
        );
      }
    }

    logger.error(
      {
        err,
        guildId: guild.id,
        moderatorUserId: moderatorUser.id,
        bombType,
      },
      "Error creando Bomb Drop.",
    );

    await sendReply({
      content: "❌ No se pudo crear el Bomb Drop.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

/* ========================================================================== */
/*                     PROCESAR BOMBA DESPUÉS DEL ACK                         */
/* ========================================================================== */

async function processBombClaim(
  interaction: ButtonInteraction,
  drop: ActiveBombDrop,
): Promise<void> {
  try {
    const amount = pickBombReward(drop.bombType);

    await unb.editUserBalance(
      interaction.guildId!,
      interaction.user.id,
      {
        cash: amount,
      },
      `Bomb Drop - ${BOMB_CONFIG[drop.bombType].name}`,
    );

const safeRoleResult = interaction.guild
      ? await tryRemoveSafeRole(
          interaction.guild,
          interaction.user,
          drop.bombType,
          `Bomb Drop - ${BOMB_CONFIG[drop.bombType].name}`,
        )
      : { removed: false, chancePercent: 0 };
    
    logger.info(
      {
        guildId: interaction.guildId,
        userId: interaction.user.id,
        bombType: drop.bombType,
        amount,
        dropId: drop.dropId,
      },
      "Bomb Drop reclamado correctamente.",
    );

    activeBombDrops.delete(drop.dropId);

    const activatedEmbed = createBombActivatedEmbed(
      drop.bombType,
      interaction.user,
      amount,
      safeRoleResult.removed,
    );

    const disabledRow = createBombDropButton(
      drop.dropId,
      true,
    );

    await interaction.editReply({
      embeds: [activatedEmbed],
      components: [disabledRow],
    });

    if (
      interaction.channel &&
      "send" in interaction.channel
    ) {
      const taunt = getRandomTaunt(interaction.user);
      const roleLine = safeRoleResult.removed
        ? `\n🛡️ Encima perdió el rol <@&${BOMB_SAFE_ROLE_ID}>.`
        : "";
      await interaction.channel.send(`${taunt}${roleLine}`);
    }
  } catch (err) {
    drop.claimed = false;
    drop.claimedBy = undefined;

    logger.error(
      {
        err,
        guildId: interaction.guildId,
        userId: interaction.user.id,
        bombType: drop.bombType,
        dropId: drop.dropId,
      },
      "Falló la aplicación del castigo del Bomb Drop.",
    );

    try {
      await interaction.followUp({
        content:
          "❌ No se pudo procesar la bomba mediante UnbelievaBoat. No se te descontó dinero.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (followUpErr) {
      logger.error(
        { followUpErr },
        "No se pudo enviar el error del Bomb Drop.",
      );
    }
  }
}

/* ========================================================================== */
/*                        HANDLE BOTÓN                                        */
/* ========================================================================== */

export async function handleBombDropButton(
  interaction: ButtonInteraction,
): Promise<void> {
  try {
    await interaction.deferUpdate();
  } catch (err) {
    logger.error(
      {
        err,
        customId: interaction.customId,
        userId: interaction.user.id,
      },
      "No se pudo hacer deferUpdate() del Bomb Drop.",
    );

    return;
  }

  const prefix = `${BOMB_DROP_BUTTON_PREFIX}:`;

  if (!interaction.customId.startsWith(prefix)) {
    try {
      await interaction.followUp({
        content: "❌ Este botón de bomba no es válido.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      logger.error(
        { err },
        "No se pudo informar sobre un botón de bomba inválido.",
      );
    }

    return;
  }

  const dropId = interaction.customId.slice(prefix.length);

  if (!dropId) {
    try {
      await interaction.followUp({
        content: "❌ Este botón de bomba no es válido.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      logger.error(
        { err },
        "No se pudo informar sobre un dropId inválido.",
      );
    }

    return;
  }

  if (!interaction.guildId || !interaction.guild) {
    try {
      await interaction.followUp({
        content:
          "❌ Este botón solamente puede utilizarse dentro de un servidor.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      logger.error(
        { err },
        "No se pudo informar sobre interacción fuera de servidor.",
      );
    }

    return;
  }

  const drop = activeBombDrops.get(dropId);

  if (!drop) {
    try {
      await interaction.followUp({
        content:
          "❌ Esta bomba ya no está disponible. Es posible que el bot haya sido reiniciado.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      logger.error(
        { err, dropId },
        "No se pudo informar que el Bomb Drop no existe.",
      );
    }

    return;
  }

  if (drop.droppedBy === interaction.user.id) {
    try {
      await interaction.followUp({
        content:
          "❌ No podés reclamar una bomba que vos mismo soltaste.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      logger.error(
        { err, dropId },
        "No se pudo informar que el dropper intentó reclamar su propia bomba.",
      );
    }

    return;
  }

  if (drop.guildId !== interaction.guildId) {
    try {
      await interaction.followUp({
        content: "❌ Esta bomba pertenece a otro servidor.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      logger.error(
        { err, dropId },
        "No se pudo informar sobre un Bomb Drop de otro servidor.",
      );
    }

    return;
  }

  if (drop.claimed) {
    try {
      await interaction.followUp({
        content:
          "❌ Esta bomba ya fue activada por otro usuario.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      logger.error(
        { err, dropId },
        "No se pudo informar que el Bomb Drop ya fue reclamado.",
      );
    }

    return;
  }

  drop.claimed = true;
  drop.claimedBy = interaction.user.id;

  await processBombClaim(interaction, drop);
}

/* ========================================================================== */
/*                         NORMALIZAR BOMBA                                   */
/* ========================================================================== */

function normalizeBombName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function getBombType(value: string): BombType | null {
  switch (normalizeBombName(value)) {
    case "comun":
    case "petardo comun":
    case "bomba comun":
      return "comun";

    case "raro":
    case "rara":
    case "petardo raro":
    case "bomba rara":
      return "raro";

    case "epico":
    case "petardo epico":
    case "bomba epica":
      return "epico";

    case "admin":
    case "legendaria":
    case "explosion legendaria":
    case "bomba admin":
      return "admin";

    default:
      return null;
  }
}

/* ========================================================================== */
/*                          SLASH COMMAND                                     */
/* ========================================================================== */

export const data = new SlashCommandBuilder()
  .setName("bomb")
  .setDescription("Gestioná los Bomb Drops.")
  .addSubcommand((subcommand) =>
    subcommand
      .setName("drop")
      .setDescription(
        "Soltá una bomba para que alguien la reclame.",
      )
      .addStringOption((option) =>
        option
          .setName("bomba")
          .setDescription(
            "Elegí el tipo de bomba. Si sos Sowi o Leva y la omitís, se lanzará un Petardo Común.",
          )
          .setRequired(false)
          .addChoices(
            { name: `${BOMB_EMOJI} Petardo Común`, value: "comun" },
            { name: `${BOMB_EMOJI} Petardo Raro`, value: "raro" },
            { name: `${BOMB_EMOJI} Petardo Épico`, value: "epico" },
            { name: `${BOMB_EMOJI} Explosión Legendaria`, value: "admin" },
          ),
      )
      .addChannelOption((option) =>
        option
          .setName("canal")
          .setDescription("Canal donde se soltará la bomba.")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("repartir")
      .setDescription(
        "El jefe bombardea a 3 usuarios específicos del casino.",
      )
      .addUserOption((option) =>
        option
          .setName("usuario1")
          .setDescription("Primer objetivo.")
          .setRequired(true),
      )
      .addUserOption((option) =>
        option
          .setName("usuario2")
          .setDescription("Segundo objetivo.")
          .setRequired(true),
      )
      .addUserOption((option) =>
        option
          .setName("usuario3")
          .setDescription("Tercer objetivo.")
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("info")
      .setDescription(
        "Consultá los castigos y probabilidades de una bomba.",
      )
      .addStringOption((option) =>
        option
          .setName("rareza")
          .setDescription(
            "Rareza de la bomba que querés consultar.",
          )
          .setRequired(true)
          .addChoices(
            { name: `${BOMB_EMOJI} Petardo Común`, value: "comun" },
            { name: `${BOMB_EMOJI} Petardo Raro`, value: "raro" },
            { name: `${BOMB_EMOJI} Petardo Épico`, value: "epico" },
            { name: `${BOMB_EMOJI} Explosión Legendaria`, value: "admin" },
          ),
      ),
  );

/* ========================================================================== */
/*                           EXECUTE                                          */
/* ========================================================================== */

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content:
        "❌ Este comando solamente se puede usar en servidores.",
      flags: MessageFlags.Ephemeral,
    });

    return;
  }

  const subcommand = interaction.options.getSubcommand();

  if (subcommand === "repartir") {
    const targetUser1 = interaction.options.getUser("usuario1", true);
    const targetUser2 = interaction.options.getUser("usuario2", true);
    const targetUser3 = interaction.options.getUser("usuario3", true);

    await interaction.deferReply({
      flags: MessageFlags.Ephemeral,
    });

    await handleBombRepartir(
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
    const bombValue = interaction.options.getString(
      "rareza",
      true,
    );

    const bombType = getBombType(bombValue);

    if (!bombType) {
      await interaction.reply({
        content: "❌ Tipo de bomba inválido.",
        flags: MessageFlags.Ephemeral,
      });

      return;
    }

    await interaction.reply({
      embeds: [createBombInfoEmbed(bombType)],
      flags: MessageFlags.Ephemeral,
    });

    return;
  }

  if (subcommand !== "drop") {
    return;
  }

  const member = await interaction.guild.members
    .fetch(interaction.user.id)
    .catch(() => null);

  const isBoosterUser = SPECIAL_BOMB_USER_IDS.has(interaction.user.id);
  const isEventOrganizer = Boolean(
    member?.roles.cache.has(BOMB_EVENT_ORGANIZER_ROLE_ID),
  );
  const isAuthorizedStaff = Boolean(
    member &&
      BOMB_DROP_AUTHORIZED_ROLES.some((roleId) => member.roles.cache.has(roleId)),
  );

  // Prioridad igual que en luckybox.ts: boosters especiales y organizadores de eventos
  if (!isAuthorizedStaff && isEventOrganizer) {
    const quota = await getBombOrganizerQuota(
      interaction.guild.id,
      interaction.user.id,
    );

    if (quota.remaining <= 0) {
      await interaction.reply({
        content: `⏳ Ya usaste tus **${BOMB_EVENT_ORGANIZER_MAX_DROPS} drops** de bomba disponibles. Podés volver a usarlos <t:${quota.nextNoonUnix}:R> (a las **12:00** hora de Brasil).`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const selectedChannelId =
      BOMB_EVENT_ORGANIZER_CHANNEL_IDS[
        Math.floor(Math.random() * BOMB_EVENT_ORGANIZER_CHANNEL_IDS.length)
      ]!;

    const fetchedChannel = await interaction.guild.channels
      .fetch(selectedChannelId)
      .catch(() => null);

    if (
      !fetchedChannel ||
      !fetchedChannel.isTextBased() ||
      !("send" in fetchedChannel)
    ) {
      await interaction.reply({
        content:
          "❌ No se pudo obtener un canal de texto válido para el drop de bombas de eventos.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const randomBombType =
      BOMB_EVENT_ORGANIZER_TYPES[
        Math.floor(Math.random() * BOMB_EVENT_ORGANIZER_TYPES.length)
      ]!;

    await consumeBombOrganizerDrop(interaction.guild.id, interaction.user.id);

    await interaction.deferReply({
      flags: MessageFlags.Ephemeral,
    });

    await handleBombDrop(
      (options) => interaction.editReply(options),
      interaction.guild,
      interaction.user,
      randomBombType,
      fetchedChannel,
      {
        skipQuotaReservation: true,
        notifyBoosters: false,
      },
    );
    return;
  }

  const bombValue = interaction.options.getString("bomba");
  const effectiveBombValue =
    bombValue ?? (isBoosterUser ? "comun" : "");

  const bombType = getBombType(effectiveBombValue);

  if (!bombType) {
    await interaction.reply({
      content: "❌ Tipo de bomba inválido.",
      flags: MessageFlags.Ephemeral,
    });

    return;
  }

  const selectedChannel = interaction.options.getChannel("canal");
  const targetChannel =
    !isAuthorizedStaff && isBoosterUser
      ? await interaction.guild.channels.fetch(BOMB_BOOSTER_CHANNEL_ID)
      : selectedChannel ?? interaction.channel;

  if (
    !targetChannel ||
    !targetChannel.isTextBased() ||
    !("send" in targetChannel)
  ) {
    await interaction.reply({
      content:
        "❌ No se pudo obtener un canal de texto válido.",
      flags: MessageFlags.Ephemeral,
    });

    return;
  }

  await interaction.deferReply({
    flags: MessageFlags.Ephemeral,
  });

  await handleBombDrop(
    (options) => interaction.editReply(options),
    interaction.guild,
    interaction.user,
    bombType,
    targetChannel,
    {
      notifyBoosters: isBoosterUser,
    },
  );
}

/* ========================================================================== */
/*                          PREFIX COMMAND                                    */
/* ========================================================================== */

export async function run(
  message: Message,
  args: string[],
): Promise<void> {
  if (!message.guildId || !message.guild) {
    await message.reply(
      "❌ Este comando solamente se puede usar en servidores.",
    );

    return;
  }

  const subcommand = (args[0] ?? "").toLowerCase();

  if (subcommand === "repartir") {
    const mentionedUsers = Array.from(message.mentions.users.values());

    if (mentionedUsers.length !== 3) {
      await message.reply(
        "❌ Uso correcto: `-bomb repartir @usuario1 @usuario2 @usuario3` (tenés que mencionar exactamente a **3 usuarios**).",
      );
      return;
    }

    await handleBombRepartir(
      (options) => message.reply(options),
      message.guild,
      message.author,
      mentionedUsers[0]!,
      mentionedUsers[1]!,
      mentionedUsers[2]!,
    );

    return;
  }

  if (subcommand === "info") {
    const bombValue = args.slice(1).join(" ").trim();
    const bombType = getBombType(bombValue);

    if (!bombType) {
      await message.reply(
        "❌ Uso correcto: `-bomb info <común|raro|épico|legendaria>`.",
      );

      return;
    }

    await message.reply({
      embeds: [createBombInfoEmbed(bombType)],
    });

    return;
  }

  if (subcommand !== "drop") {
    await message.reply(
      "❌ Usos disponibles: `-bomb drop <rareza> [#canal]`, `-bomb repartir @u1 @u2 @u3` o `-bomb info <rareza>`.",
    );

    return;
  }

  const member =
    message.member ??
    (await message.guild.members.fetch(message.author.id).catch(() => null));

  const isBoosterUser = SPECIAL_BOMB_USER_IDS.has(message.author.id);
  const isEventOrganizer = Boolean(
    member?.roles.cache.has(BOMB_EVENT_ORGANIZER_ROLE_ID),
  );
  const isAuthorizedStaff = Boolean(
    member &&
      BOMB_DROP_AUTHORIZED_ROLES.some((roleId) => member.roles.cache.has(roleId)),
  );

  // Prioridad igual que en luckybox.ts: boosters especiales y organizadores de eventos
  if (!isAuthorizedStaff && isEventOrganizer) {
    if (args.slice(1).length > 0) {
      await message.reply(
        "❌ Como Organizador de Eventos solo podés usar `-bomb drop` sin especificar canal ni bomba.",
      );
      return;
    }

    const quota = await getBombOrganizerQuota(
      message.guild.id,
      message.author.id,
    );

    if (quota.remaining <= 0) {
      await message.reply(
        `⏳ Ya usaste tus **${BOMB_EVENT_ORGANIZER_MAX_DROPS} drops** de bomba disponibles. Podés volver a usarlos <t:${quota.nextNoonUnix}:R> (a las **12:00** hora de Brasil).`,
      );
      return;
    }

    const selectedChannelId =
      BOMB_EVENT_ORGANIZER_CHANNEL_IDS[
        Math.floor(Math.random() * BOMB_EVENT_ORGANIZER_CHANNEL_IDS.length)
      ]!;

    const fetchedChannel = await message.guild.channels
      .fetch(selectedChannelId)
      .catch(() => null);

    if (
      !fetchedChannel ||
      !fetchedChannel.isTextBased() ||
      !("send" in fetchedChannel)
    ) {
      await message.reply(
        "❌ No se pudo obtener un canal de texto válido para el drop de bombas de eventos.",
      );
      return;
    }

    const randomBombType =
      BOMB_EVENT_ORGANIZER_TYPES[
        Math.floor(Math.random() * BOMB_EVENT_ORGANIZER_TYPES.length)
      ]!;

    await consumeBombOrganizerDrop(message.guild.id, message.author.id);

    await handleBombDrop(
      async (options) => {
        return message.reply({
          content: options.content,
        });
      },
      message.guild,
      message.author,
      randomBombType,
      fetchedChannel,
      {
        skipQuotaReservation: true,
        notifyBoosters: false,
      },
    );

    return;
  }

  const mentionedChannel = message.mentions.channels.first();

  const bombArguments = args
    .slice(1)
    .filter((arg) => !/^<#\d+>$/.test(arg))
    .join(" ")
    .trim();

  const effectiveBombArguments =
    bombArguments || (isBoosterUser ? "comun" : "");

  if (!effectiveBombArguments) {
    await message.reply(
      "❌ Uso correcto: `-bomb drop [común|raro|épico|legendaria] [#canal opcional]`.",
    );

    return;
  }

  const bombType = getBombType(effectiveBombArguments);

  if (!bombType) {
    await message.reply(
      "❌ Esa bomba no existe. Las opciones son: `común`, `raro`, `épico` y `legendaria`.",
    );

    return;
  }

  const targetChannel =
    !isAuthorizedStaff && isBoosterUser
      ? await message.guild.channels.fetch(BOMB_BOOSTER_CHANNEL_ID)
      : mentionedChannel ?? message.channel;

  if (
    !targetChannel ||
    !targetChannel.isTextBased() ||
    !("send" in targetChannel)
  ) {
    await message.reply(
      "❌ No se pudo obtener un canal de texto válido.",
    );

    return;
  }

  await handleBombDrop(
    async (options) => {
      return message.reply({
        content: options.content,
      });
    },
    message.guild,
    message.author,
    bombType,
    targetChannel,
    {
      notifyBoosters: isBoosterUser,
    },
  );
}
