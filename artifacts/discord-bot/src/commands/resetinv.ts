
import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  Message,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";

import { logger } from "../lib/logger";
import {
  collectGuildUserIds,
  resetInventory,
} from "../lib/resetUtils";

/* ============================================================
 * CONFIGURACIÓN
 * ============================================================ */

const ROLES_ADMIN_AUTORIZADOS = [
  "1451383215603585140", // Owner
  "1508266687689003039", // Co-Owner
  "1512634750152478851", // Jefe Staff
  "1485101671875874997", // Administrador Elite
  "1522434536796061816", // Desarrollador
  "1503876451315880016", // Administrador
  "1509760475653472287", // Administrador [PB]
  "1522807097920720967", // Manager
] as const;

/* ============================================================
 * PERMISOS
 * ============================================================ */

function tienePermiso(
  member: {
    roles: {
      cache: {
        some: (
          callback: (role: { id: string }) => boolean,
        ) => boolean;
      };
    };
  },
): boolean {
  return member.roles.cache.some((role) =>
    ROLES_ADMIN_AUTORIZADOS.includes(
      role.id as (typeof ROLES_ADMIN_AUTORIZADOS)[number],
    ),
  );
}

/* ============================================================
 * EJECUCIÓN DEL RESET
 * ============================================================ */

async function ejecutarResetInventario(
  guild: NonNullable<Message["guild"]>,
  actorId: string,
) {
  const userIds = await collectGuildUserIds(guild);

  logger.info(
    {
      guildId: guild.id,
      actorId,
      usersFound: userIds.length,
    },
    "Starting complete Luckybox inventory reset.",
  );

  return resetInventory(guild, userIds);
}

/* ============================================================
 * EMBED DE RESULTADOS
 * ============================================================ */

function crearEmbed(
  resultado: Awaited<
    ReturnType<typeof ejecutarResetInventario>
  >,
  actorId: string,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(
      resultado.success ? 0x2ecc71 : 0xe74c3c,
    )
    .setTitle(
      resultado.success
        ? "📦 Inventarios de Mr Lucky reiniciados"
        : "⚠️ Reset de inventarios incompleto",
    )
    .setDescription(
      resultado.success
        ? `Todas las Mr Lucky encontradas fueron retiradas y verificadas correctamente.\n\n**Responsable:** <@${actorId}>`
        : `El proceso terminó con **${resultado.failed} errores**. No se puede garantizar que todos los inventarios hayan quedado limpios.`,
    )
    .addFields(
      {
        name: "🔎 Usuarios escaneados",
        value: `\`${resultado.scanned.toLocaleString("es-ES")}\``,
        inline: true,
      },
      {
        name: "👤 Usuarios afectados",
        value: `\`${resultado.affected.toLocaleString("es-ES")}\``,
        inline: true,
      },
      {
        name: "📦 Cajas eliminadas",
        value: `\`${resultado.totalRemoved.toLocaleString("es-ES")}\``,
        inline: true,
      },
      {
        name: "❌ Errores",
        value: `\`${resultado.failed.toLocaleString("es-ES")}\``,
        inline: true,
      },
    )
    .setFooter({
      text: "Tiago-JR • Gestión de inventarios",
    })
    .setTimestamp();

  if (resultado.errors.length > 0) {
    const errorList = resultado.errors
      .map((error) => `• ${error}`)
      .join("\n")
      .slice(0, 1024);

    embed.addFields({
      name: "⚠️ Detalles de los errores",
      value: errorList,
    });
  }

  return embed;
}

/* ============================================================
 * COMANDO SLASH
 * ============================================================ */

export const data = new SlashCommandBuilder()
  .setName("resetinv")
  .setDescription(
    "⚠️ [ADMIN] Elimina todas las cajas Mr Lucky de los inventarios del servidor.",
  );

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guild) {
    await interaction.reply({
      content:
        "❌ Este comando solo se puede utilizar dentro de un servidor.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = await interaction.guild.members
    .fetch(interaction.user.id)
    .catch(() => null);

  if (!member || !tienePermiso(member)) {
    await interaction.reply({
      content:
        "❌ No tenés permisos para utilizar este comando destructivo.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({
    flags: MessageFlags.Ephemeral,
  });

  try {
    const resultado = await ejecutarResetInventario(
      interaction.guild,
      interaction.user.id,
    );

    logger.info(
      {
        guildId: interaction.guild.id,
        actorId: interaction.user.id,
        scanned: resultado.scanned,
        affected: resultado.affected,
        removed: resultado.totalRemoved,
        failed: resultado.failed,
        success: resultado.success,
      },
      "Luckybox inventory reset finished.",
    );

    await interaction.editReply({
      embeds: [
        crearEmbed(resultado, interaction.user.id),
      ],
    });
  } catch (error) {
    logger.error(
      {
        error,
        guildId: interaction.guild.id,
        actorId: interaction.user.id,
      },
      "Critical Luckybox inventory reset error.",
    );

    await interaction.editReply({
      content:
        "❌ Ocurrió un error crítico durante el escaneo. No se puede confirmar que el reset se haya completado.",
      embeds: [],
    });
  }
}

/* ============================================================
 * COMANDO DE PREFIJO
 * ============================================================ */

export async function run(
  message: Message,
  _args: string[],
): Promise<void> {
  if (!message.guild) {
    await message.reply(
      "❌ Este comando solo se puede utilizar dentro de un servidor.",
    );
    return;
  }

  const member = await message.guild.members
    .fetch(message.author.id)
    .catch(() => null);

  if (!member || !tienePermiso(member)) {
    await message.reply(
      "❌ No tenés permisos para utilizar este comando destructivo.",
    );
    return;
  }

  const processing = await message.reply({
    content:
      "⏳ **Iniciando reset masivo de inventarios...**\n\n" +
      "🔎 Recopilando usuarios del servidor.\n" +
      "📦 Escaneando inventarios y sus páginas.\n" +
      "🧹 Retirando todas las Mr Lucky encontradas.\n" +
      "🔐 Verificando los resultados.",
  });

  try {
    const resultado = await ejecutarResetInventario(
      message.guild,
      message.author.id,
    );

    logger.info(
      {
        guildId: message.guild.id,
        actorId: message.author.id,
        scanned: resultado.scanned,
        affected: resultado.affected,
        removed: resultado.totalRemoved,
        failed: resultado.failed,
        success: resultado.success,
      },
      "Luckybox inventory reset finished.",
    );

    await processing.edit({
      content: null,
      embeds: [
        crearEmbed(resultado, message.author.id),
      ],
    });
  } catch (error) {
    logger.error(
      {
        error,
        guildId: message.guild.id,
        actorId: message.author.id,
      },
      "Critical Luckybox inventory reset error.",
    );

    await processing.edit({
      content:
        "❌ Error crítico durante el escaneo. No se puede confirmar que el reset se haya completado.",
      embeds: [],
    });
  }
}
