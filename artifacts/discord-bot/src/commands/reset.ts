import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  Routes,
  SlashCommandBuilder,
  type APIGuildMember,
  type ChatInputCommandInteraction,
  type Message,
  type PermissionsBitField,
    type Role,
  type Guild,
  type GuildMember,
} from "discord.js";

const BATCH_SIZE = 10;
const BATCH_DELAY_MS = 750;
const PAGE_SIZE = 1000;

const ALLOWED_RESET_ROLE_IDS = new Set([
  "1455419124732657801", // Equipo Administrativo
  "1451383215603585140", // Owner
  "1508266687689003039", // Co-Owner
  "1512634750152478851", // Jefe Staff
  "1569589134962462790", // Administrador Elite
  "1522434536796061816", // Desarrollador
  "1453211902267228160", // Administrador
  "1509760475653472287", // Administrador [PB]
  "1522807097920720967", // Manager
]);

type MemberEntry = {
  user: {
    id: string;
  };
  roles: string[];
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const data = new SlashCommandBuilder()
  .setName("reset")
  .setDescription("Limpia un rol de todos los miembros que lo tengan.")
  .addSubcommand((subcommand) =>
    subcommand
      .setName("rol")
      .setDescription("Quita un rol a todos los miembros que lo tengan.")
      .addRoleOption((option) =>
        option
          .setName("rol")
          .setDescription("Rol que querés limpiar.")
          .setRequired(true),
      ),
  );

function hasResetAccess(member: GuildMember | null): boolean {
  if (!member) return false;

  return member.roles.cache.some((role) =>
    ALLOWED_RESET_ROLE_IDS.has(role.id),
  );
}

function createProgressEmbed(
  scanned: number,
  total: number,
  cleaned: number,
  failed: number,
): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(0x3b82f6)
    .setTitle("🧹 Limpieza de rol en progreso")
    .setDescription(
      [
        `👥 **Miembros revisados:** ${scanned.toLocaleString()}`,
        `🎯 **Miembros con el rol:** ${total.toLocaleString()}`,
        `✅ **Roles quitados:** ${cleaned.toLocaleString()}`,
        `❌ **Fallos:** ${failed.toLocaleString()}`,
      ].join("\n"),
    )
    .setFooter({ text: "El proceso continúa automáticamente..." });
}

function createFinalEmbed(
  role: Role,
  total: number,
  cleaned: number,
  failed: number,
): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(failed > 0 ? 0xf59e0b : 0x16a34a)
    .setTitle("🧹 Limpieza de rol finalizada")
    .setDescription(
      [
        `**Rol:** ${role}`,
        `👥 **Miembros que tenían el rol:** ${total.toLocaleString()}`,
        `✅ **Roles quitados correctamente:** ${cleaned.toLocaleString()}`,
        `❌ **Fallos:** ${failed.toLocaleString()}`,
      ].join("\n"),
    )
    .setTimestamp();
}

async function resetRole(
  guild: Guild,
  roleId: string,
  progressMessage: Message,
): Promise<void> {
  let total = 0;
  let cleaned = 0;
  let failed = 0;
  let scanned = 0;

  try {
    const role = await guild.roles.fetch(roleId);

    if (!role) {
      await progressMessage.edit({
        content: "❌ No encontré ese rol en este servidor.",
        embeds: [],
      });
      return;
    }

    if (role.id === guild.id) {
      await progressMessage.edit({
        content: "❌ No se puede limpiar el rol @everyone.",
        embeds: [],
      });
      return;
    }

    if (role.managed) {
      await progressMessage.edit({
        content: "❌ No se pueden limpiar roles administrados por integraciones o bots.",
        embeds: [],
      });
      return;
    }

    const botMember = guild.members.me ?? (await guild.members.fetchMe());

    if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
      await progressMessage.edit({
        content: "❌ No tengo el permiso **Gestionar roles**.",
        embeds: [],
      });
      return;
    }

    if (botMember.roles.highest.position <= role.position) {
      await progressMessage.edit({
        content: "❌ Mi rol más alto debe estar por encima del rol que querés limpiar.",
        embeds: [],
      });
      return;
    }

    await progressMessage.edit({
      content: null,
      embeds: [createProgressEmbed(0, 0, 0, 0).setDescription(
        `🔎 Buscando miembros que tengan ${role}...`,
      )],
    });

    let after: string | undefined;

    while (true) {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE) });

      if (after) {
        query.set("after", after);
      }

      const page = (await guild.client.rest.get(
        Routes.guildMembers(guild.id),
        { query },
      )) as MemberEntry[];

      if (page.length === 0) break;

      scanned += page.length;

      const candidates = page.filter((member) =>
        member.roles.includes(role.id),
      );

      total += candidates.length;

      for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
        const batch = candidates.slice(i, i + BATCH_SIZE);

        const results = await Promise.allSettled(
          batch.map((member) =>
            guild.client.rest.delete(
              Routes.guildMemberRole(guild.id, member.user.id, role.id),
              { reason: "Limpieza masiva de rol mediante el comando reset." },
            ),
          ),
        );

        for (const result of results) {
          if (result.status === "fulfilled") {
            cleaned++;
          } else {
            failed++;
            logger.warn(
              { err: result.reason, guildId: guild.id, roleId: role.id },
              "No se pudo quitar un rol durante reset",
            );
          }
        }

        await progressMessage.edit({
          embeds: [createProgressEmbed(scanned, total, cleaned, failed)],
        });

        if (i + BATCH_SIZE < candidates.length) {
          await sleep(BATCH_DELAY_MS);
        }
      }

      // Si la página vino incompleta, ya no quedan más miembros.
      if (page.length < PAGE_SIZE) break;

      // La siguiente consulta comienza después del último miembro recibido.
      after = page[page.length - 1].user.id;

      // Actualiza el progreso incluso si esta página no tenía el rol.
      if (candidates.length === 0) {
        await progressMessage.edit({
          embeds: [createProgressEmbed(scanned, total, cleaned, failed)],
        });
      }
    }

    await progressMessage.edit({
      content: null,
      embeds: [createFinalEmbed(role, total, cleaned, failed)],
    });
  } catch (err) {
    logger.error(
      { err, guildId: guild.id, roleId },
      "Error durante la limpieza masiva de un rol",
    );

    await progressMessage.edit({
      content: "⚠️ El proceso se interrumpió por un error. Estos son los resultados parciales:",
      embeds: [
        new EmbedBuilder()
          .setColor(0xdc2626)
          .setTitle("🧹 Limpieza interrumpida")
          .setDescription(
            [
              `👥 **Miembros revisados:** ${scanned.toLocaleString()}`,
              `🎯 **Miembros que tenían el rol:** ${total.toLocaleString()}`,
              `✅ **Roles quitados:** ${cleaned.toLocaleString()}`,
              `❌ **Fallos:** ${failed.toLocaleString()}`,
            ].join("\n"),
          )
          .setTimestamp(),
      ],
    }).catch(() => {});
  }
}

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guild) {
    await interaction.reply({
      content: "❌ Este comando solo se puede usar dentro de un servidor.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id);

if (!hasResetAccess(member)) {
  await interaction.reply({
    content: "❌ No tenés los roles necesarios para utilizar este comando.",
    flags: MessageFlags.Ephemeral,
  });
  return;
}

  const role = interaction.options.getRole("rol", true);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const progressMessage = await interaction.fetchReply();

  await resetRole(interaction.guild, role.id, progressMessage);
}

export async function run(message: Message, args: string[]): Promise<void> {
  if (!message.guild) {
    await message.reply("❌ Este comando solo se puede usar dentro de un servidor.");
    return;
  }

  if (!hasResetAccess(message.member)) {
  await message.reply(
    "❌ No tenés los roles necesarios para utilizar este comando.",
  );
  return;
}

  if (args[0]?.toLowerCase() !== "rol" || !args[1]) {
    await message.reply("❌ Uso correcto: `-reset rol @rol` o `-reset rol ID_DEL_ROL`.");
    return;
  }

  const roleInput = args[1];
  const mentionMatch = roleInput.match(/^<@&(\d+)>$/);
  const roleId = mentionMatch?.[1] ?? roleInput;

  if (!/^\d{17,20}$/.test(roleId)) {
    await message.reply("❌ Tenés que mencionar un rol o proporcionar un ID de rol válido.");
    return;
  }

  const progressMessage = await message.reply({
    content: "🔎 Preparando la limpieza del rol...",
  });

  await resetRole(message.guild, roleId, progressMessage);
}
