import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type Message,
  type User,
} from "discord.js";

import pkg from "unb-api";
const { Client: UnbClient } = pkg;

import { logger } from "../lib/logger";
import { pickBombReward, type BombType } from "./bomb";

/* ========================================================================== */
/*                           CONFIGURACIÓN API                                */
/* ========================================================================== */

const UNBELIEVABOAT_API_KEY = process.env["UNBELIEVABOAT_API_KEY"];

if (!UNBELIEVABOAT_API_KEY) {
  throw new Error("❌ Falta la variable de entorno UNBELIEVABOAT_API_KEY.");
}

const unb = new UnbClient(UNBELIEVABOAT_API_KEY);

/* ========================================================================== */
/*                         CONSTANTES DE BOMBAS                               */
/* ========================================================================== */

type ShopBombType = Exclude<BombType, "admin">;

interface ShopBombMeta {
  readonly type: ShopBombType;
  readonly name: string;
  readonly itemId: string;
  readonly color: number;
  readonly safeRoleRemoveChance: number;
}

const SHOP_BOMBS: Record<ShopBombType, ShopBombMeta> = {
  comun: {
    type: "comun",
    name: "Petardo Común",
    itemId: "1580438298168527367",
    color: 0x808080,
    safeRoleRemoveChance: 0.05,
  },
  raro: {
    type: "raro",
    name: "Petardo Raro",
    itemId: "1580438434118502923",
    color: 0x3498db,
    safeRoleRemoveChance: 0.15,
  },
  epico: {
    type: "epico",
    name: "Petardo Épico",
    itemId: "1580438565328914963",
    color: 0x9b59b6,
    safeRoleRemoveChance: 0.35,
  },
};

const BACKFIRE_CHANCE = 0.2;
const BOMB_SAFE_ROLE_ID = "1461499864457412865";
const BOMB_COIN_EMOJI = "<:MonedaServer:1524674026188967956>";
const BOMB_EMOJI = "<:Bomba:1580421216680804352>";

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

const activeDetonations = new Set<string>();

/* ========================================================================== */
/*                               HELPERS                                      */
/* ========================================================================== */

function normalizeBombArg(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function resolveShopBomb(raw: string): ShopBombMeta | null {
  const normalized = normalizeBombArg(raw);

  switch (normalized) {
    case "comun":
    case "petardo comun":
    case "bomba comun":
    case "1580438298168527367":
      return SHOP_BOMBS.comun;

    case "raro":
    case "rara":
    case "petardo raro":
    case "bomba rara":
    case "1580438434118502923":
      return SHOP_BOMBS.raro;

    case "epico":
    case "epica":
    case "petardo epico":
    case "bomba epica":
    case "1580438565328914963":
      return SHOP_BOMBS.epico;

    default:
      return null;
  }
}

async function getUserInventory(
  guildId: string,
  userId: string,
): Promise<InventoryItem[]> {
  const result = await unb.getInventoryItems(guildId, userId);
  const items = (result as any)?.items;
  return Array.isArray(items) ? items : [];
}

function findBombInInventory(
  items: InventoryItem[],
  bomb: ShopBombMeta,
): InventoryItem | undefined {
  return items.find((item) => {
    const itemId = String(item.item_id ?? item.itemId ?? item.id ?? "");
    const quantity = Number(item.quantity ?? item.quantiy ?? item.count ?? 0);
    return itemId === bomb.itemId && quantity > 0;
  });
}

async function tryRemoveSafeRole(
  guild: Guild,
  targetUser: User,
  bomb: ShopBombMeta,
): Promise<{ removed: boolean; chancePercent: number }> {
  const chancePercent = Math.round(bomb.safeRoleRemoveChance * 100);

  if (bomb.safeRoleRemoveChance <= 0 || Math.random() >= bomb.safeRoleRemoveChance) {
    return { removed: false, chancePercent };
  }

  const member = await guild.members.fetch(targetUser.id).catch(() => null);
  if (!member || !member.roles.cache.has(BOMB_SAFE_ROLE_ID)) {
    return { removed: false, chancePercent };
  }

  try {
    await member.roles.remove(
      BOMB_SAFE_ROLE_ID,
      `Detonación de ${bomb.name} (${chancePercent}% de probabilidad)`,
    );
    return { removed: true, chancePercent };
  } catch (err) {
    logger.warn(
      { err, guildId: guild.id, userId: targetUser.id, bombType: bomb.type },
      "No se pudo quitar el rol seguro tras detonar una bomba.",
    );
    return { removed: false, chancePercent };
  }
}

/* ========================================================================== */
/*                           LÓGICA PRINCIPAL                                 */
/* ========================================================================== */

async function handleDetonar(
  sendReply: (options: any) => Promise<any>,
  guild: Guild,
  attacker: User,
  targetUser: User,
  bomb: ShopBombMeta,
): Promise<void> {
  if (attacker.id === targetUser.id) {
    await sendReply({
      content: "❌ No podés detonarte una bomba a vos mismo.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
  if (!targetMember) {
    await sendReply({
      content: "❌ No pude encontrar a ese usuario en el servidor.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const lockKey = `${guild.id}:${attacker.id}`;
  if (activeDetonations.has(lockKey)) {
    await sendReply({
      content: "⏳ Ya tenés una detonación en curso. Esperá un segundo.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  activeDetonations.add(lockKey);

  try {
    const inventory = await getUserInventory(guild.id, attacker.id);
    const ownedBomb = findBombInInventory(inventory, bomb);

    if (!ownedBomb) {
      await sendReply({
        content:
          `❌ No tenés ningún **${bomb.name}** en tu inventario de UnbelievaBoat.\n` +
          `Compralo en la tienda o usá otra bomba que tengas disponible.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

const backfired = Math.random() < BACKFIRE_CHANCE;
    const victim = backfired ? attacker : targetUser;

    // 1. Consumir 1 bomba del inventario del atacante
    await unb.removeInventoryItem(guild.id, attacker.id, bomb.itemId, 1);
    
    // 2. Calcular castigo con la misma lógica de bomb.ts
    const penalty = pickBombReward(bomb.type);

    try {
      await unb.editUserBalance(
        guild.id,
        targetUser.id,
        { cash: penalty },
        `Detonar ${bomb.name} por ${attacker.id}`,
      );
    } catch (balanceErr) {
      // Rollback: devolver la bomba si falla el descuento
      try {
        await unb.addInventoryItem(guild.id, attacker.id, bomb.itemId, 1);
      } catch (rollbackErr) {
        logger.error(
          { rollbackErr, guildId: guild.id, attackerId: attacker.id, itemId: bomb.itemId },
          "No se pudo revertir la bomba tras fallar editUserBalance.",
        );
      }
      throw balanceErr;
    }

try {
      await unb.editUserBalance(
        guild.id,
        victim.id,
        { cash: penalty },
        backfired
          ? `Backfire ${bomb.name} de ${attacker.id}`
          : `Detonar ${bomb.name} por ${attacker.id}`,
      );
    } catch (balanceErr) {
      try {
        await unb.addInventoryItem(guild.id, attacker.id, bomb.itemId, 1);
      } catch (rollbackErr) {
        logger.error(
          { rollbackErr, guildId: guild.id, attackerId: attacker.id, itemId: bomb.itemId },
          "No se pudo revertir la bomba tras fallar editUserBalance.",
        );
      }
      throw balanceErr;
    }
    
    // 3. Tirada de destrucción del rol seguro (misma lógica de bomb.ts)
const safeRoleResult = await tryRemoveSafeRole(guild, victim, bomb);

    const embed = new EmbedBuilder()
      .setColor(backfired ? 0xffa500 : 0xff0000)
      .setTitle(
        backfired
          ? `${BOMB_EMOJI} ¡Te salió el tiro por la culata!`
          : `${BOMB_EMOJI} ¡Bomba detonada!`,
      )
      .setDescription(
        backfired
          ? `<@${attacker.id}> intentó lanzarle un **${bomb.name}** a <@${targetUser.id}>, pero se le detonó en la cara.`
          : `<@${attacker.id}> le lanzó un **${bomb.name}** a <@${targetUser.id}>.`,
      )
      .addFields(
        {
          name: "💣 Bomba usada",
          value: `**${bomb.name}**`,
          inline: true,
        },
        {
          name: backfired ? "💥 Víctima (Backfire)" : "🎯 Objetivo",
          value: `<@${victim.id}>`,
          inline: true,
        },
        {
          name: "💸 Daño causado",
          value: `**-${Math.abs(penalty).toLocaleString("es-AR")} ${BOMB_COIN_EMOJI}**`,
          inline: true,
        },
        ...(safeRoleResult.removed
          ? [
              {
                name: "🛡️ Rol seguro destruido",
                value: `Se le quitó <@&${BOMB_SAFE_ROLE_ID}> a <@${victim.id}> (${safeRoleResult.chancePercent}%).`,
                inline: false,
              },
            ]
          : []),
      )
      .setFooter({
        text: `Sistema de Bombas • ${backfired ? "Backfire (20%)" : "Impacto (80%)"}`,
      })
      .setTimestamp();

    await sendReply({ embeds: [embed] });

    logger.info(
      {
        guildId: guild.id,
        attackerId: attacker.id,
        targetId: targetUser.id,
        backfired,
        victimId: victim.id,
        bombType: bomb.type,
        itemId: bomb.itemId,
        penalty,
        safeRoleRemoved: safeRoleResult.removed,
      },
      "Bomba detonada correctamente.",
    );
  } catch (err: any) {
    logger.error(
      { err, guildId: guild.id, attackerId: attacker.id, targetId: targetUser.id, bombType: bomb.type },
      "Error al detonar bomba.",
    );

    await sendReply({
      content: `❌ No se pudo detonar la bomba:\n\`${err?.message ?? "Error desconocido"}\``,
      flags: MessageFlags.Ephemeral,
    });
  } finally {
    activeDetonations.delete(lockKey);
  }
}

/* ========================================================================== */
/*                          SLASH & PREFIX                                    */
/* ========================================================================== */

export const data = new SlashCommandBuilder()
  .setName("detonar")
  .setDescription("Lanzale una bomba de tu inventario a otro usuario.")
  .addUserOption((option) =>
    option
      .setName("usuario")
      .setDescription("Usuario al que le querés lanzar la bomba.")
      .setRequired(true),
  )
  .addStringOption((option) =>
    option
      .setName("bomba")
      .setDescription("Tipo de bomba que tenés en tu inventario.")
      .setRequired(true)
      .addChoices(
        { name: `${BOMB_EMOJI} Petardo Común`, value: "comun" },
        { name: `${BOMB_EMOJI} Petardo Raro`, value: "raro" },
        { name: `${BOMB_EMOJI} Petardo Épico`, value: "epico" },
      ),
  );

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: "❌ Este comando solamente se puede usar en servidores.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const targetUser = interaction.options.getUser("usuario", true);
  const bombValue = interaction.options.getString("bomba", true);
  const bomb = resolveShopBomb(bombValue);

  if (!bomb) {
    await interaction.reply({
      content: "❌ Bomba inválida. Opciones: `comun`, `raro`, `epico`.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  await handleDetonar(
    (options) => interaction.editReply(options),
    interaction.guild,
    interaction.user,
    targetUser,
    bomb,
  );
}

export async function run(message: Message, args: string[]): Promise<void> {
  if (!message.guildId || !message.guild) {
    await message.reply("❌ Este comando solamente se puede usar en servidores.");
    return;
  }

  const targetUser = message.mentions.users.first();
  if (!targetUser) {
    await message.reply(
      "❌ Uso correcto: `-detonar @usuario <comun|raro|epico>`.",
    );
    return;
  }

  const bombArg = args
    .filter((arg) => !/^<@!?\d+>$/.test(arg))
    .join(" ")
    .trim();

  if (!bombArg) {
    await message.reply(
      "❌ Indicá qué bomba querés detonar: `comun`, `raro` o `epico`.",
    );
    return;
  }

  const bomb = resolveShopBomb(bombArg);
  if (!bomb) {
    await message.reply(
      "❌ Bomba no válida. Solo existen en tienda: `comun`, `raro` y `epico`.",
    );
    return;
  }

  await handleDetonar(
    (options) => message.reply(options),
    message.guild,
    message.author,
    targetUser,
    bomb,
  );
}
