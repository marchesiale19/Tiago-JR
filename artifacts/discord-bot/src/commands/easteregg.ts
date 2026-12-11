import {
  EmbedBuilder,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
} from "discord.js";
import pkg from "unb-api";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "../lib/logger";

const { Client: UnbClient } = pkg;

const UNBELIEVABOAT_API_KEY = process.env["UNBELIEVABOAT_API_KEY"];
if (!UNBELIEVABOAT_API_KEY) {
  throw new Error("❌ Falta la variable de entorno UNBELIEVABOAT_API_KEY.");
}

const unb = new UnbClient(UNBELIEVABOAT_API_KEY);

/* ========================================================================== */
/*                           ROLES AUTORIZADOS                                */
/* ========================================================================== */

const ROLES_EASTEREGG_AUTORIZADOS = new Set<string>([
  "1451383215603585140", // Owner
  "1577866157862682704", // Co-Owner
  "1512634750152478851", // Jefe Staff
  "1546495244000956446", // Co-Owner
  "1569589134962462790", // Administrador Élite
  "1455419124732657801", // Equipo Administrativo
  "1522434536796061816", // Desarrollador
  "1453211902267228160", // Administrador
  "1509760475653472287", // Administrador [PB]
  "1522807097920720967", // Manager
]);

function tienePermisoEasterEgg(member: GuildMember | null): boolean {
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  return member.roles.cache.some((role) => ROLES_EASTEREGG_AUTORIZADOS.has(role.id));
}

/* ========================================================================== */
/*                        PERSISTENCIA DE EASTER EGGS                         */
/* ========================================================================== */

const EASTEREGGS_FILE = path.join(
  process.cwd(),
  "data",
  "eastereggs.json",
);

export type RewardKind = "role" | "cash" | "text";

export interface EasterEggEntry {
  id: string;
  guildId: string;
  triggerPhrase: string; // Normalizada (trimmed + lowercase) para coincidencia exacta
  originalPhrase: string;
  rewardKind: RewardKind;
  rewardRaw: string;
  roleId?: string;
  cashAmount?: number;
  createdBy: string;
  createdAt: number;
  claimedBy: string[]; // User IDs que ya lo reclamaron
}

type EasterEggsStore = Record<string, EasterEggEntry[]>; // guildId -> lista de easter eggs

let store: EasterEggsStore = {};
let loaded = false;
let writeQueue: Promise<void> = Promise.resolve();
let listenerAttached = false;

function normalizeExactPhrase(input: string): string {
  return input.trim().toLowerCase();
}

function parseReward(rawInput: string): {
  rewardKind: RewardKind;
  rewardRaw: string;
  roleId?: string;
  cashAmount?: number;
} {
  const trimmed = rawInput.trim();

  // 1) Mención de rol <@&123456789> o ID directo de rol (17-20 dígitos)
  const mentionMatch = trimmed.match(/^<@&(\d{17,20})>$/);
  if (mentionMatch?.[1]) {
    return {
      rewardKind: "role",
      rewardRaw: trimmed,
      roleId: mentionMatch[1],
    };
  }

  // 2) Plata para UnbelievaBoat: soporta números enteros (ej. 50000), con separadores (50,000 / 50.000) o sufijos k/m
  const moneyMatch = trimmed
    .replaceAll(",", "")
    .match(/^(\d+(?:\.\d+)?)\s*(k|m)?$/i);

  if (moneyMatch?.[1]) {
    const base = Number(moneyMatch[1]);
    const suffix = moneyMatch[2]?.toLowerCase();
    const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
    const amount = Math.round(base * multiplier);

    if (Number.isFinite(amount) && amount > 0) {
      return {
        rewardKind: "cash",
        rewardRaw: trimmed,
        cashAmount: amount,
      };
    }
  }

  // 3) Cualquier otro texto como recompensa descriptiva
  return {
    rewardKind: "text",
    rewardRaw: trimmed,
  };
}

async function loadEasterEggs(): Promise<void> {
  if (loaded) return;
  try {
    const raw = await readFile(EASTEREGGS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      store = parsed as EasterEggsStore;
    }
  } catch (err: any) {
    if (err?.code !== "ENOENT") {
      logger.error({ err, file: EASTEREGGS_FILE }, "Error cargando eastereggs.json.");
    }
    store = {};
  } finally {
    loaded = true;
  }
}

async function saveEasterEggs(): Promise<void> {
  writeQueue = writeQueue
    .then(async () => {
      await mkdir(path.dirname(EASTEREGGS_FILE), { recursive: true });
      const tmpFile = `${EASTEREGGS_FILE}.tmp`;
      await writeFile(tmpFile, JSON.stringify(store, null, 2), "utf8");
      await rename(tmpFile, EASTEREGGS_FILE);
    })
    .catch((err) => {
      logger.error({ err, file: EASTEREGGS_FILE }, "Error guardando eastereggs.json.");
    });

  return writeQueue;
}

async function entregarRecompensa(
  guild: Guild,
  member: GuildMember,
  egg: EasterEggEntry,
): Promise<string> {
  if (egg.rewardKind === "role" && egg.roleId) {
    const role = await guild.roles.fetch(egg.roleId).catch(() => null);
    if (!role) {
      throw new Error(`El rol <@&${egg.roleId}> ya no existe en este servidor.`);
    }
    await member.roles.add(role, `Easter Egg activado: "${egg.originalPhrase}"`);
    return `el rol <@&${egg.roleId}>`;
  }

  if (egg.rewardKind === "cash" && typeof egg.cashAmount === "number") {
    await unb.editUserBalance(
      guild.id,
      member.id,
      { cash: egg.cashAmount },
      `Easter Egg: "${egg.originalPhrase}"`,
    );
    return `**${egg.cashAmount.toLocaleString("es-AR")}** en efectivo (UnbelievaBoat)`;
  }

  return `**${egg.rewardRaw}**`;
}

/* ========================================================================== */
/*                         LISTENER DE MENSAJES EXACTOS                        */
/* ========================================================================== */

export function setupEasterEggListener(client: Client): void {
  if (listenerAttached) return;
  listenerAttached = true;

  client.on(Events.MessageCreate, async (message: Message) => {
    if (message.author.bot || !message.guild || !message.content) return;

    const normalizedContent = normalizeExactPhrase(message.content);
    if (!normalizedContent) return;

    await loadEasterEggs();
    const guildEggs = store[message.guild.id];
    if (!guildEggs || guildEggs.length === 0) return;

    // Coincidencia EXACTA (sin substring ni palabras extra)
    const matchedEgg = guildEggs.find(
      (egg) => egg.triggerPhrase === normalizedContent,
    );
    if (!matchedEgg) return;

    if (matchedEgg.claimedBy.includes(message.author.id)) {
      return;
    }

    const member =
      message.member ??
      (await message.guild.members.fetch(message.author.id).catch(() => null));
    if (!member) return;

    try {
      const rewardSummary = await entregarRecompensa(message.guild, member, matchedEgg);

      if (!matchedEgg.claimedBy.includes(message.author.id)) {
        matchedEgg.claimedBy.push(message.author.id);
        await saveEasterEggs();
      }

      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle("🥚 ¡Easter Egg Encontrado!")
        .setDescription(
          `<@${message.author.id}> dijo la palabra exacta y recibió ${rewardSummary}.`,
        )
        .setTimestamp();

      await message.reply({ embeds: [embed] }).catch(() => {});
    } catch (err) {
      logger.error(
        { err, guildId: message.guild.id, userId: message.author.id, eggId: matchedEgg.id },
        "Error entregando recompensa de Easter Egg.",
      );
    }
  });
}

/* ========================================================================== */
/*                             DEFINICIÓN DEL COMANDO                         */
/* ========================================================================== */

export const data = new SlashCommandBuilder()
  .setName("easteregg")
  .setDescription("Crea un easter egg que entrega una recompensa al decir la palabra exacta.")
  .addStringOption((option) =>
    option
      .setName("palabra")
      .setDescription("Palabra o frase exacta que activa el easter egg (sin palabras extra).")
      .setRequired(true)
      .setMaxLength(150),
  )
  .addStringOption((option) =>
    option
      .setName("recompensa")
      .setDescription("Rol (@Rol), plata para UnbelievaBoat (ej: 100000 o 100k) o texto.")
      .setRequired(true)
      .setMaxLength(200),
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: "❌ Este comando solo se puede usar dentro de un servidor.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member =
    (interaction.member as GuildMember | null) ??
    (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));

  if (!tienePermisoEasterEgg(member)) {
    await interaction.reply({
      content: "❌ No tenés un rol autorizado para usar `/easteregg`.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const palabraRaw = interaction.options.getString("palabra", true);
  const recompensaRaw = interaction.options.getString("recompensa", true);
  const triggerPhrase = normalizeExactPhrase(palabraRaw);

  if (!triggerPhrase) {
    await interaction.reply({
      content: "❌ La palabra clave no puede estar vacía.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await loadEasterEggs();
  const guildEggs = store[interaction.guildId] ?? [];

  const existing = guildEggs.find((e) => e.triggerPhrase === triggerPhrase);
  if (existing) {
    await interaction.reply({
      content: `❌ Ya existe un Easter Egg activo con la palabra exacta **\`${existing.originalPhrase}\`**.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const parsed = parseReward(recompensaRaw);
  const newEgg: EasterEggEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    guildId: interaction.guildId,
    triggerPhrase,
    originalPhrase: palabraRaw.trim(),
    rewardKind: parsed.rewardKind,
    rewardRaw: parsed.rewardRaw,
    roleId: parsed.roleId,
    cashAmount: parsed.cashAmount,
    createdBy: interaction.user.id,
    createdAt: Date.now(),
    claimedBy: [],
  };

  guildEggs.push(newEgg);
  store[interaction.guildId] = guildEggs;
  await saveEasterEggs();

  const tipoTexto =
    parsed.rewardKind === "role"
      ? `Rol (<@&${parsed.roleId}>)`
      : parsed.rewardKind === "cash"
        ? `Efectivo UnbelievaBoat (**${parsed.cashAmount?.toLocaleString("es-AR")}**)`
        : `Recompensa (**${parsed.rewardRaw}**)`;

  await interaction.reply({
    content: `✅ Easter Egg creado.\n• **Palabra exacta:** \`${newEgg.originalPhrase}\`\n• **Recompensa:** ${tipoTexto}`,
    flags: MessageFlags.Ephemeral,
  });
}
