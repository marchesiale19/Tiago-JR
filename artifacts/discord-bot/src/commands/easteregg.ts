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

export interface EasterEggEntry {
  id: string;
  guildId: string;
  triggerPhrase: string; // Normalizada (trimmed + lowercase) para coincidencia exacta
  originalPhrase: string;
  cashAmount: number; // Siempre un monto válido > 0 para UnbelievaBoat
  createdBy: string;
  createdAt: number;
  claimedBy: string[];
}

type EasterEggsStore = Record<string, EasterEggEntry[]>;

let store: EasterEggsStore = {};
let loaded = false;
let writeQueue: Promise<void> = Promise.resolve();
let listenerAttached = false;

function normalizeExactPhrase(input: string): string {
  return input.trim().toLowerCase();
}

/**
 * Parsea la recompensa como cantidad válida de plata (> 0) para UnbelievaBoat.
 * Acepta formatos como: 50000, 50,000, 50.000, 50k, 1.5m.
 * Si no es un número positivo válido, devuelve null.
 */
function parseCashAmount(rawInput: string): number | null {
  const cleaned = rawInput.trim().replaceAll(",", "").replaceAll(".", "");
  const match = cleaned.match(/^(\d+)(k|m)?$/i);
  if (!match?.[1]) return null;

  const base = Number(match[1]);
  if (!Number.isSafeInteger(base) || base <= 0) return null;

  const suffix = match[2]?.toLowerCase();
  const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  const amount = base * multiplier;

  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  return amount;
}

function splitPrefixArgs(args: string[]): {
  palabraRaw: string;
  recompensaRaw: string;
} | null {
  if (args.length < 2) return null;

  const recompensaRaw = args[args.length - 1]!.trim();
  const palabraRaw = args.slice(0, -1).join(" ").trim();

  if (!palabraRaw || !recompensaRaw) return null;
  return { palabraRaw, recompensaRaw };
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

async function crearEasterEggEnGuild(
  guildId: string,
  creatorId: string,
  palabraRaw: string,
  recompensaRaw: string,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const originalPhrase = palabraRaw.trim();
  const triggerPhrase = normalizeExactPhrase(originalPhrase);

  if (!triggerPhrase) {
    return { ok: false, message: "❌ La palabra clave no puede estar vacía." };
  }

  if (triggerPhrase.length > 150) {
    return { ok: false, message: "❌ La palabra clave supera el límite de 150 caracteres." };
  }

  const cashAmount = parseCashAmount(recompensaRaw);
  if (!cashAmount) {
    return {
      ok: false,
      message:
        "❌ La recompensa tiene que ser una cantidad válida de plata para UnbelievaBoat mayor a 0 (ej: `50000`, `50k`, `1m`).",
    };
  }

  await loadEasterEggs();
  const guildEggs = store[guildId] ?? [];

  const existing = guildEggs.find((e) => e.triggerPhrase === triggerPhrase);
  if (existing) {
    return {
      ok: false,
      message: `❌ Ya existe un Easter Egg activo con la palabra exacta **\`${existing.originalPhrase}\`**.`,
    };
  }

  const newEgg: EasterEggEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    guildId,
    triggerPhrase,
    originalPhrase,
    cashAmount,
    createdBy: creatorId,
    createdAt: Date.now(),
    claimedBy: [],
  };

  guildEggs.push(newEgg);
  store[guildId] = guildEggs;
  await saveEasterEggs();

  return {
    ok: true,
    message:
      `✅ Easter Egg creado.\n` +
      `• **Palabra exacta:** \`${newEgg.originalPhrase}\`\n` +
      `• **Recompensa:** **${cashAmount.toLocaleString("es-AR")}** en efectivo (UnbelievaBoat)`,
  };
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

    // Coincidencia EXACTA (sin palabras extra ni substrings)
    const matchedEgg = guildEggs.find(
      (egg) => egg.triggerPhrase === normalizedContent,
    );
    if (!matchedEgg) return;

    if (matchedEgg.claimedBy.includes(message.author.id)) {
      return;
    }

    try {
      await unb.editUserBalance(
        message.guild.id,
        message.author.id,
        { cash: matchedEgg.cashAmount },
        `Easter Egg: "${matchedEgg.originalPhrase}"`,
      );

     if (!matchedEgg.claimedBy.includes(message.author.id)) {
      matchedEgg.claimedBy.push(message.author.id);
    }

    // Una vez adivinado, se elimina de los activos para liberar la palabra
    store[message.guild.id] = guildEggs.filter((egg) => egg.id !== matchedEgg.id);
    await saveEasterEggs();

      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle("🥚 ¡Easter Egg Encontrado!")
        .setDescription(
          `<@${message.author.id}> dijo la palabra exacta y recibió **${matchedEgg.cashAmount.toLocaleString("es-AR")}** en su balance de UnbelievaBoat.`,
        )
        .setTimestamp();

      await message.reply({ embeds: [embed] }).catch(() => {});
    } catch (err) {
      logger.error(
        { err, guildId: message.guild.id, userId: message.author.id, eggId: matchedEgg.id },
        "Error acreditando balance de UnbelievaBoat en Easter Egg.",
      );
    }
  });
}

/* ========================================================================== */
/*                             DEFINICIÓN DEL COMANDO                         */
/* ========================================================================== */

export const data = new SlashCommandBuilder()
  .setName("easteregg")
  .setDescription("Crea un easter egg que entrega plata en UnbelievaBoat al decir la palabra exacta.")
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
      .setDescription("Cantidad de plata para UnbelievaBoat (ej: 50000, 50k, 1m).")
      .setRequired(true)
      .setMaxLength(50),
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

  const res = await crearEasterEggEnGuild(
    interaction.guildId,
    interaction.user.id,
    palabraRaw,
    recompensaRaw,
  );

  await interaction.reply({
    content: res.message,
    flags: MessageFlags.Ephemeral,
  });
}

export async function run(message: Message, args: string[]): Promise<void> {
  if (!message.guildId || !message.guild) {
    await message.reply("❌ Este comando solo se puede usar dentro de un servidor.");
    return;
  }

  const member =
    message.member ??
    (await message.guild.members.fetch(message.author.id).catch(() => null));

  if (!tienePermisoEasterEgg(member)) {
    await message.reply("❌ No tenés un rol autorizado para usar `-easteregg`.");
    return;
  }

  const parsedArgs = splitPrefixArgs(args);
  if (!parsedArgs) {
    await message.reply("❌ Uso: `-easteregg <palabra> <recompensa>` (ej: `-easteregg hola 50000`).");
    return;
  }

  const res = await crearEasterEggEnGuild(
    message.guildId,
    message.author.id,
    parsedArgs.palabraRaw,
    parsedArgs.recompensaRaw,
  );

  await message.reply(res.message);
}
