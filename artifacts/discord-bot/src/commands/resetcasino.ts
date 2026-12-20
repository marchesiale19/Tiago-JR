
import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  Message,
  MessageFlags,
  SlashCommandBuilder,
  Guild,
} from "discord.js";

import { logger } from "../lib/logger";
import {
  collectGuildUserIds,
  resetCasino,
} from "../lib/resetUtils";

const ROLES_ADMIN_AUTORIZADOS = [
  "1451383215603585140", // Owner
  "1508266687689003039", // Co-Owner
  "1512634750152478851", // Jefe Staff
  "1485101671875874997", // Administrador Elite
  "1522434536796061816", // Desarrollador
  "1503876451315880016", // Administrador
  "1509760475653472287", // Administrador [PB]
  "1522807097920720967", // Manager
];

function tienePermiso(member: {
  roles: { cache: { some: (callback: (role: { id: string }) => boolean) => boolean } };
}): boolean {
  return member.roles.cache.some((role) =>
    ROLES_ADMIN_AUTORIZADOS.includes(role.id),
  );
}

async function ejecutar(
  guild: Guild,
  actorId: string,
) {
  const userIds = await collectGuildUserIds(guild);

  logger.info(
    {
      guildId: guild.id,
      actorId,
      usersFound: userIds.length,
    },
    "Starting complete casino reset.",
  );

  return resetCasino(guild, userIds);
}

function crearEmbed(
  resultado: Awaited<ReturnType<typeof ejecutar>>,
  actorId: string,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(resultado.success ? 0x2ecc71 : 0xe74c3c)
    .setTitle(
      resultado.success
        ? "💰 Reset del casino completado"
        : "⚠️ Reset del casino incompleto",
    )
    .setDescription(
      resultado.success
        ? `El saldo de todas las cuentas encontradas fue establecido en cero por <@${actorId}>.`
        : `El proceso terminó, pero hubo ${resultado.failed} cuenta(s) que no pudieron verificarse correctamente. No se considera un reset completo.`,
    )
    .addFields(
      {
        name: "🔎 Usuarios escaneados",
        value: `\`${resultado.scanned}\``,
        inline: true,
      },
      {
        name: "✅ Cuentas reiniciadas",
        value: `\`${resultado.reset}\``,
        inline: true,
      },
      {
        name: "💸 Usuarios con saldo anterior",
        value: `\`${resultado.affected}\``,
        inline: true,
      },
      {
        name: "❌ Errores",
        value: `\`${resultado.failed}\``,
        inline: true,
      },
    )
    .setFooter({
      text: "Tiago-JR • Gestión de economía",
    })
    .setTimestamp();

  if (resultado.errors.length > 0) {
    embed.addFields({
      name: "⚠️ Detalles de los errores",
      value: resultado.errors
        .map((error) => `• ${error}`)
        .join("\n")
        .slice(0, 1024),
    });
  }

  return embed;
}

export const data = new SlashCommandBuilder()
  .setName("resetcasino")
  .setDescription(
    "⚠️ [ADMIN] Reinicia el efectivo y banco de todas las cuentas.",
  );

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guild) {
    await interaction.reply({
      content: "❌ Este comando solo se puede usar en servidores.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = await interaction.guild.members
    .fetch(interaction.user.id)
    .catch(() => null);

  if (!member || !tienePermiso(member)) {
    await interaction.reply({
      content: "❌ No tenés permisos para usar este comando destructivo.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({
    flags: MessageFlags.Ephemeral,
  });

  try {
    const resultado = await ejecutar(
      interaction.guild,
      interaction.user.id,
    );

    await interaction.editReply({
      embeds: [
        crearEmbed(resultado, interaction.user.id),
      ],
    });
  } catch (error) {
    logger.error(
      { error, guildId: interaction.guild.id },
      "Critical casino reset error.",
    );

    await interaction.editReply({
      content:
        "❌ No se pudo completar el escaneo del servidor. El reset fue cancelado para evitar informar resultados incompletos.",
      embeds: [],
    });
  }
}

export async function run(
  message: Message,
  _args: string[],
): Promise<void> {
  if (!message.guild) {
    await message.reply(
      "❌ Este comando solo se puede usar en servidores.",
    );
    return;
  }

  const member = await message.guild.members
    .fetch(message.author.id)
    .catch(() => null);

  if (!member || !tienePermiso(member)) {
    await message.reply(
      "❌ No tenés permisos para usar este comando destructivo.",
    );
    return;
  }

  const processing = await message.reply(
    "⏳ **Reset del casino iniciado.**\n" +
    "Estoy recopilando las cuentas del servidor, recorriendo el leaderboard y verificando los balances. No interrumpas el proceso.",
  );

  try {
    const resultado = await ejecutar(
      message.guild,
      message.author.id,
    );

    await processing.edit({
      content: null,
      embeds: [
        crearEmbed(resultado, message.author.id),
      ],
    });
  } catch (error) {
    logger.error(
      { error, guildId: message.guild.id },
      "Critical casino reset error.",
    );

    await processing.edit({
      content:
        "❌ No se pudo completar el escaneo del servidor. El reset fue cancelado para evitar informar resultados incompletos.",
      embeds: [],
    });
  }
}
