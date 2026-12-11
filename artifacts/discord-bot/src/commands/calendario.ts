import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type Message,
  type User,
} from "discord.js";
import pkg from "unb-api";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "../lib/logger";
import { getLuckyboxItemId, type BombType, pickBombReward } from "./luckybox";
import { pickBombReward as pickBombRewardFromBomb } from "./bomb";

const { Client: UnbClient } = pkg;

const UNBELIEVABOAT_API_KEY = process.env["UNBELIEVABOAT_API_KEY"];
if (!UNBELIEVABOAT_API_KEY) {
  throw new Error("❌ Falta la variable de entorno UNBELIEVABOAT_API_KEY.");
}

const unb = new UnbClient(UNBELIEVABOAT_API_KEY);

/* ========================================================================== */
/*                           CONFIGURACIÓN GENERAL                            */
/* ========================================================================== */

const MONEDA_EMOJI = "<:Baston:1579990989068837069>";
const EMOJI_TADA = "<:tada:1580777374880899255>";
const EMOJI_RICO = "<:rico:1580778404708614264>";
const EMOJI_TICKET = "<:ticket:1580779285952729098>";
const EMOJI_WINTER_BOX = "<:WinterBox:1580421172636426262>";
const EMOJI_PETARDO = "<:Bomba:1580421216680804352>";
const EMOJI_CARBON = "<:carbon:1580780555367227548>";
const EMOJI_ETIQUETA = "<:etiqueta:1580787993017458848>";

const TIME_ZONE = "America/Sao_Paulo"; // Ajusta a tu zona horaria si hace falta

const ROLES_RECOMPENSA = {
  LOTERIA: "1543094546483781684", // @✵﹙LOTERIA ﹚ ✵
  LUDOPATA: "1461480649012678686", // @Ludópata
  SEGURO: "1461499864457412865",   // @✵﹙SEGURO ﹚ ✵
} as const;

const ROL_SILENCIADO_ID = "1523409082164314142"; // @Silenciado (carbón)
const APODO_CARBON = "Recibí carbon";
const SILENCIADO_DURATION_MS = 30_000; // 30 segundos
const activeSilenciadoTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

type WinterBoxName =
  | "Winter Box Común"
  | "Winter Box Rara"
  | "Winter Box Épico"
  | "Winter Box Escarcha";

const WINTER_BOX_POOL: readonly WinterBoxName[] = [
  "Winter Box Común",
  "Winter Box Rara",
  "Winter Box Épico",
  "Winter Box Escarcha",
];

// Mapea el nombre mostrado en el embed al nombre de item que usa getLuckyboxItemId
const WINTER_BOX_TO_LUCKYBOX_LOOKUP: Record<WinterBoxName, string> = {
  "Winter Box Común": "Mr Lucky Común",
  "Winter Box Rara": "Mr Lucky Raro",
  "Winter Box Épico": "Mr Lucky Épico",
  "Winter Box Escarcha": "Mr Lucky Admin",
};

type PetardoType = Exclude<BombType, "admin">;

const PETARDO_POOL: readonly PetardoType[] = ["comun", "raro", "epico"];

const PETARDO_NAMES: Record<PetardoType, string> = {
  comun: "Petardo Común",
  raro: "Petardo Raro",
  epico: "Petardo Épico",
};

/* ========================================================================== */
/*                        PERSISTENCIA DIARIA (1 POR DÍA)                     */
/* ========================================================================== */

const CALENDARIO_CLAIMS_FILE = path.join(
  process.cwd(),
  "data",
  "calendario-claims.json",
);

// guildId:userId -> "YYYY-MM-DD"
type ClaimsStore = Record<string, string>;

let claimsStore: ClaimsStore = {};
let claimsLoaded = false;
let claimsWriteQueue: Promise<void> = Promise.resolve();

function getDateKeyInZone(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const map = Object.fromEntries(
    parts.filter((p) => p.type !== "literal").map((p) => [p.type, p.value]),
  );

  return `${map.year}-${map.month}-${map.day}`;
}

function getCalendarWindowStatus(date = new Date()): {
  isOpen: boolean;
  dayOfDecember: number;
  dateKey: string;
  reason?: string;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const map = Object.fromEntries(
    parts.filter((p) => p.type !== "literal").map((p) => [p.type, p.value]),
  );

  const month = Number(map.month);
  const day = Number(map.day);
  const dateKey = `${map.year}-${map.month}-${map.day}`;

  if (month < 12) {
    return {
      isOpen: false,
      dayOfDecember: day,
      dateKey,
      reason: "🎄 El calendario navideño abre en **diciembre** hasta el **25 de diciembre**.",
    };
  }

  if (month > 12 || day > 25) {
    return {
      isOpen: false,
      dayOfDecember: day,
      dateKey,
      reason: "🎅 El calendario de diciembre terminó el **25 de diciembre**. ¡Hasta el año que viene!",
    };
  }

  return {
    isOpen: true,
    dayOfDecember: day,
    dateKey,
  };
}

async function loadClaims(): Promise<void> {
  if (claimsLoaded) return;
  try {
    const raw = await readFile(CALENDARIO_CLAIMS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      claimsStore = parsed as ClaimsStore;
    }
  } catch (err: any) {
    if (err?.code !== "ENOENT") {
      logger.error({ err, file: CALENDARIO_CLAIMS_FILE }, "Error cargando reclamos de -calendario.");
    }
    claimsStore = {};
  } finally {
    claimsLoaded = true;
  }
}

async function saveClaim(key: string, dateKey: string): Promise<void> {
  claimsStore[key] = dateKey;
  claimsWriteQueue = claimsWriteQueue
    .then(async () => {
      await mkdir(path.dirname(CALENDARIO_CLAIMS_FILE), { recursive: true });
      const tmpFile = `${CALENDARIO_CLAIMS_FILE}.tmp`;
      await writeFile(tmpFile, JSON.stringify(claimsStore, null, 2), "utf8");
      await rename(tmpFile, CALENDARIO_CLAIMS_FILE);
    })
    .catch((err) => {
      logger.error({ err, file: CALENDARIO_CLAIMS_FILE }, "Error guardando reclamo de -calendario.");
    });

  return claimsWriteQueue;
}

/* ========================================================================== */
/*                        POOL 100% ALEATORIO (EQUITATIVO)                  */
/* ========================================================================== */

type OutcomeId =
  | "cash_100k"
  | "cash_250k"
  | "cash_500k"
  | "cash_1m"
  | "role_loteria"
  | "role_ludopata"
  | "role_seguro"
  | "winter_box_random"
  | "petardo_random"
  | "role_silenciado"
  | "nick_carbon";

const OUTCOMES: readonly OutcomeId[] = [
  "cash_100k",
  "cash_250k",
  "cash_500k",
  "cash_1m",
  "role_loteria",
  "role_ludopata",
  "role_seguro",
  "winter_box_random",
  "petardo_random",
  "role_silenciado",
  "nick_carbon",
];

function pickRandomOutcome(): OutcomeId {
  const idx = Math.floor(Math.random() * OUTCOMES.length);
  return OUTCOMES[idx] ?? "cash_100k";
}

function pickRandomElement<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

async function tryAddRole(
  guild: Guild,
  member: GuildMember | null,
  roleId: string,
  label: string,
): Promise<string> {
  if (!member) {
    return `${label} *(no pude verificar tu miembro en el servidor)*`;
  }
  const role = await guild.roles.fetch(roleId).catch(() => null);
  if (!role) {
    return `${label} *(el rol no existe en este servidor)*`;
  }
  try {
    await member.roles.add(role, "Evento -calendario de diciembre");
    return `${label} (<@&${roleId}>)`;
  } catch (err) {
    logger.warn({ err, roleId, userId: member.id }, "No se pudo asignar rol en -calendario.");
    return `${label} *(no pude asignarlo por jerarquía o permisos)*`;
  }
}

async function tryAddTemporarySilenciadoRole(
  guild: Guild,
  member: GuildMember | null,
  durationMs = SILENCIADO_DURATION_MS,
): Promise<string> {
  const label = `Carbón (Rol Silenciado por 30s)`;

  if (!member) {
    return `${label} *(no pude verificar tu miembro en el servidor)*`;
  }

  const role = await guild.roles.fetch(ROL_SILENCIADO_ID).catch(() => null);
  if (!role) {
    return `${label} *(el rol no existe en este servidor)*`;
  }

  const timerKey = `${guild.id}:${member.id}`;
  const existingTimer = activeSilenciadoTimeouts.get(timerKey);
  if (existingTimer) {
    clearTimeout(existingTimer);
    activeSilenciadoTimeouts.delete(timerKey);
  }

  try {
    await member.roles.add(role, "Castigo temporal (30s) del evento -calendario");
  } catch (err) {
    logger.warn({ err, roleId: ROL_SILENCIADO_ID, userId: member.id }, "No se pudo asignar rol temporal en -calendario.");
    return `${label} *(no pude asignarlo por jerarquía o permisos)*`;
  }

  const timeout = setTimeout(async () => {
    activeSilenciadoTimeouts.delete(timerKey);
    try {
      const freshGuild = await member.client.guilds.fetch(guild.id).catch(() => guild);
      const freshMember = await freshGuild.members.fetch(member.id).catch(() => null);
      if (freshMember && freshMember.roles.cache.has(ROL_SILENCIADO_ID)) {
        await freshMember.roles.remove(ROL_SILENCIADO_ID, "Fin del castigo temporal de 30s (-calendario)");
      }
    } catch (err) {
      logger.warn({ err, roleId: ROL_SILENCIADO_ID, userId: member.id }, "No se pudo quitar rol temporal tras 30s.");
    }
  }, durationMs);

  timeout.unref?.();
  activeSilenciadoTimeouts.set(timerKey, timeout);

  return `${label} (<@&${ROL_SILENCIADO_ID}>)`;
}

async function executeOutcome(
  guild: Guild,
  user: User,
  member: GuildMember | null,
): Promise<{
  title: string;
  description: string;
  color: number;
  isPunishment: boolean;
}> {
  const outcome = pickRandomOutcome();

  switch (outcome) {
    case "cash_100k": {
      await unb.editUserBalance(guild.id, user.id, { cash: 100_000 }, "Calendario - 100k");
      return {
        title: `${EMOJI_TADA} ¡Recompensa del Calendario!`,
        color: 0x57f287,
        isPunishment: false,
        description: `<@${user.id}> ganó **100,000 ${MONEDA_EMOJI}** en efectivo.`,
      };
    }

    case "cash_250k": {
      await unb.editUserBalance(guild.id, user.id, { cash: 250_000 }, "Calendario - 250k");
      return {
        title: `${EMOJI_TADA} ¡Recompensa del Calendario!`,
        color: 0x57f287,
        isPunishment: false,
        description: `<@${user.id}> ganó **250,000 ${MONEDA_EMOJI}** en efectivo.`,
      };
    }

    case "cash_500k": {
      await unb.editUserBalance(guild.id, user.id, { cash: 500_000 }, "Calendario - 500k");
      return {
        title: `${EMOJI_TADA} ¡Recompensa del Calendario!`,
        color: 0x57f287,
        isPunishment: false,
        description: `<@${user.id}> ganó **500,000 ${MONEDA_EMOJI}** en efectivo.`,
      };
    }

    case "cash_1m": {
      await unb.editUserBalance(guild.id, user.id, { cash: 1_000_000 }, "Calendario - 1M");
      return {
        title: `${EMOJI_RICO} ¡PREMIAZO DEL CALENDARIO!`,
        color: 0xffd700,
        isPunishment: false,
        description: `<@${user.id}> se llevó **1,000,000 ${MONEDA_EMOJI}** en efectivo.`,
      };
    }

    case "role_loteria": {
      const res = await tryAddRole(guild, member, ROLES_RECOMPENSA.LOTERIA, "Rol de Lotería");
      return {
        title: `${EMOJI_TICKET} ¡Rol desbloqueado en el Calendario!`,
        color: 0x57f287,
        isPunishment: false,
        description: `<@${user.id}> recibió **${res}**.`,
      };
    }

    case "role_ludopata": {
      const res = await tryAddRole(guild, member, ROLES_RECOMPENSA.LUDOPATA, "Rol Ludópata");
      return {
        title: `${EMOJI_TICKET} ¡Rol desbloqueado en el Calendario!`,
        color: 0x57f287,
        isPunishment: false,
        description: `<@${user.id}> recibió **${res}**.`,
      };
    }

    case "role_seguro": {
      const res = await tryAddRole(guild, member, ROLES_RECOMPENSA.SEGURO, "Rol Seguro");
      return {
        title: `${EMOJI_TICKET} ¡Rol desbloqueado en el Calendario!`,
        color: 0x57f287,
        isPunishment: false,
        description: `<@${user.id}> recibió **${res}**.`,
      };
    }

    case "winter_box_random": {
      const boxNombre = pickRandomElement(WINTER_BOX_POOL);
      const lookupName = WINTER_BOX_TO_LUCKYBOX_LOOKUP[boxNombre];
      const itemId = getLuckyboxItemId(lookupName);
      if (!itemId) {
        throw new Error(`No se encontró ID para la Winter Box "${boxNombre}" (${lookupName}).`);
      }
      await unb.addInventoryItem(guild.id, user.id, itemId, 1);
      return {
        title: `${EMOJI_WINTER_BOX} ¡Winter Box del Calendario!`,
        color: 0xffa500,
        isPunishment: false,
        description: `<@${user.id}> obtuvo **1× ${boxNombre}** directo en su inventario.`,
      };
    }

    case "petardo_random": {
      const petardoType = pickRandomElement(PETARDO_POOL);
      const pickFn = typeof pickBombReward === "function" ? pickBombReward : pickBombRewardFromBomb;
      const amount = pickFn(petardoType);
      await unb.editUserBalance(
        guild.id,
        user.id,
        { cash: amount },
        `Calendario - ${PETARDO_NAMES[petardoType]}`,
      );
      return {
        title: `${EMOJI_PETARDO} ¡Te explotó un ${PETARDO_NAMES[petardoType]}!`,
        color: 0xed4245,
        isPunishment: true,
        description:
          `<@${user.id}> activó un **${PETARDO_NAMES[petardoType]}** y perdió **${Math.abs(amount).toLocaleString("es-AR")} ${MONEDA_EMOJI}**.`,
      };
    }

    case "role_silenciado": {
      const res = await tryAddTemporarySilenciadoRole(guild, member);
      return {
        title: `${EMOJI_CARBON} ¡CARBÓN DEL CALENDARIO!`,
        color: 0x2f3136,
        isPunishment: true,
        description: `<@${user.id}> recibió **${res}** y se le quitará automáticamente en **30 segundos**.`,
      };
    }

    case "nick_carbon": {
      let nickResult = `Apodo cambiado a **\`${APODO_CARBON}\`**`;
      if (!member) {
        nickResult = `*(No pude encontrar tu perfil de miembro para cambiarte el apodo a \`${APODO_CARBON}\`)*`;
      } else {
        try {
          await member.setNickname(APODO_CARBON, "Castigo del comando -calendario");
        } catch (err) {
          logger.warn({ err, userId: user.id }, "No se pudo cambiar el apodo en -calendario.");
          nickResult = `Te tocó el apodo **\`${APODO_CARBON}\`**, pero no pude cambiarlo (revisá permisos o jerarquía de roles).`;
        }
      }
      return {
        title: `${EMOJI_ETIQUETA} ¡Cambio de nombre por carbón!`,
        color: 0xed4245,
        isPunishment: true,
        description: `<@${user.id}>: ${nickResult}.`,
      };
    }
  }
}

async function handleCalendario(
  guild: Guild,
  user: User,
  member: GuildMember | null,
  sendReply: (options: any) => Promise<any>,
): Promise<void> {
  const windowStatus = getCalendarWindowStatus(new Date());

  if (!windowStatus.isOpen) {
    await sendReply({
      content: `❌ ${windowStatus.reason}`,
    });
    return;
  }

  await loadClaims();
  const claimKey = `${guild.id}:${user.id}`;
  const lastClaimDate = claimsStore[claimKey];

  if (lastClaimDate === windowStatus.dateKey) {
    await sendReply({
      content:
        `⏳ <@${user.id}>, ya abriste tu casilla de hoy (**${windowStatus.dateKey}**). Solo se puede usar **una vez por día** hasta el **25 de diciembre**.`,
    });
    return;
  }

  try {
    const result = await executeOutcome(guild, user, member);
    await saveClaim(claimKey, windowStatus.dateKey);

    const embed = new EmbedBuilder()
      .setColor(result.color)
      .setTitle(`${result.title} • Día ${windowStatus.dayOfDecember} de Dic`)
      .setDescription(result.description)
      .setFooter({
        text: "Calendario de Adviento • 1 tiro por día hasta el 25 de diciembre",
      })
      .setTimestamp();

    await sendReply({ embeds: [embed] });
  } catch (err: any) {
    logger.error({ err, guildId: guild.id, userId: user.id }, "Error ejecutando -calendario.");
    await sendReply({
      content: `❌ Hubo un error al procesar tu tirada del calendario: \`${err?.message ?? "Error desconocido"}\``,
    });
  }
}

export const data = new SlashCommandBuilder()
  .setName("calendario")
  .setDescription("Abrí tu casilla aleatoria diaria hasta el 25 de diciembre.");

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: "❌ Este comando solamente se puede usar en servidores.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member =
    (interaction.member as GuildMember | null) ??
    (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));

  await interaction.deferReply();
  await handleCalendario(
    interaction.guild,
    interaction.user,
    member,
    (options) => interaction.editReply(options),
  );
}

export async function run(message: Message, _args: string[]): Promise<void> {
  if (!message.guildId || !message.guild) {
    await message.reply("❌ Este comando solamente se puede usar en servidores.");
    return;
  }

  const member =
    message.member ??
    (await message.guild.members.fetch(message.author.id).catch(() => null));

  await handleCalendario(
    message.guild,
    message.author,
    member,
    (options) => message.reply(options),
  );
}
