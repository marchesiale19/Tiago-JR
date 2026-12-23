import {
  EmbedBuilder,
  AuditLogEvent,
  Events,
  type Client,
  type Guild,
  type GuildMember,
  type GuildTextBasedChannel,
  type Message,
  type PartialGuildMember,
  type PartialMessage,
  type Role,
  type VoiceState,
  type GuildBasedChannel,
  type Collection,
  type Snowflake,
} from "discord.js";

import { logger } from "../lib/logger";

/* ========================================================================== */
/*                          CONFIGURACIÓN DE IDs                              */
/* ========================================================================== */

const SERVER_ORIGIN_ID = "1437644356977823884"; // Servidor A (Origen)
const SERVER_TARGET_ID = "1563646003058446516"; // Servidor B (Destino)
const LOG_CHANNEL_ID = "1585372839496777818";   // Canal único en Servidor B

const KOYA_STYLE_COLORS = {
  create: 0x57f287,
  update: 0xffa500,
  delete: 0xed4245,
  moderation: 0x5865f2,
  voice: 0x3ba55c,
} as const;

let caseCounter = 0;
function nextCaseNumber(): number {
  caseCounter += 1;
  return caseCounter;
}

/* ========================================================================== */
/*                        FUNCIÓN AUXILIAR DE ENVÍO                           */
/* ========================================================================== */

async function sendLog(client: Client, embed: EmbedBuilder): Promise<void> {
  try {
    const targetGuild = await client.guilds.fetch(SERVER_TARGET_ID).catch(() => null);
    if (!targetGuild) {
      logger.warn({ targetGuildId: SERVER_TARGET_ID }, "No se encontró el servidor destino de logs.");
      return;
    }

    const channel = await targetGuild.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      logger.warn({ channelId: LOG_CHANNEL_ID }, "No se encontró el canal de logs en el servidor destino.");
      return;
    }

    await (channel as GuildTextBasedChannel).send({ embeds: [embed] });
  } catch (err) {
    logger.error({ err, channelId: LOG_CHANNEL_ID }, "Error al enviar log al servidor B.");
  }
}

function truncateText(value: string | null | undefined, max = 1024): string {
  if (!value) return "*[Vacío]*";
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function formatUser(id?: string | null, tag?: string | null): string {
  if (!id) return "Desconocido (`N/A`)";
  return `${tag ?? "Usuario"} (\`${id}\`)`;
}

function createKoyaBaseEmbed(title: string, color: number, guild: Guild): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setFooter({ text: `Koya-style Logs • ${guild.name} (${guild.id})` })
    .setTimestamp();
}

/* ========================================================================== */
/*                     REGISTRO DE LISTENERS DE EVENTOS                       */
/* ========================================================================== */

export function setupServerLogs(client: Client): void {
  // 1. MENSAJES: EDITADO
  client.on(Events.MessageUpdate, async (oldMessage: Message | PartialMessage, newMessage: Message | PartialMessage) => {
    if (newMessage.guild?.id !== SERVER_ORIGIN_ID) return;
    if (newMessage.author?.bot) return;
    if (oldMessage.content === newMessage.content) return;

    const guild = newMessage.guild;
    const embed = createKoyaBaseEmbed("✏️ Mensaje editado", KOYA_STYLE_COLORS.update, guild)
      .setDescription(`Mensaje editado en <#${newMessage.channelId}>${newMessage.url ? ` · [Ir al mensaje](${newMessage.url})` : ""}`)
      .addFields(
        { name: "Autor", value: formatUser(newMessage.author?.id, newMessage.author?.tag), inline: true },
        { name: "Canal", value: `<#${newMessage.channelId}> (\`${newMessage.channelId}\`)`, inline: true },
        { name: "Antes", value: truncateText(oldMessage.content), inline: false },
        { name: "Después", value: truncateText(newMessage.content), inline: false },
      );

    await sendLog(client, embed);
  });

  // 2. MENSAJES: ELIMINADO
  client.on(Events.MessageDelete, async (message: Message | PartialMessage) => {
    if (message.guild?.id !== SERVER_ORIGIN_ID) return;
    if (message.author?.bot) return;

    const guild = message.guild;
    const attachments = message.attachments?.size
      ? message.attachments.map((a) => `[${a.name ?? "archivo"}](${a.url})`).join(", ")
      : null;

    const embed = createKoyaBaseEmbed("🗑️ Mensaje eliminado", KOYA_STYLE_COLORS.delete, guild)
      .setDescription(`Mensaje eliminado en <#${message.channelId}>.`)
      .addFields(
        { name: "Autor", value: formatUser(message.author?.id, message.author?.tag), inline: true },
        { name: "Canal", value: `<#${message.channelId}> (\`${message.channelId}\`)`, inline: true },
        { name: "Contenido", value: truncateText(message.content), inline: false },
      );

    if (attachments) {
      embed.addFields({ name: "Adjuntos", value: truncateText(attachments), inline: false });
    }

    await sendLog(client, embed);
  });

  // 3. MENSAJES: ELIMINACIÓN MASIVA
  client.on(Events.MessageBulkDelete, async (messages: Collection<Snowflake, Message | PartialMessage>, channel) => {
    if (!("guild" in channel) || channel.guild.id !== SERVER_ORIGIN_ID) return;

    const sample = Array.from(messages.values())
      .slice(0, 10)
      .map((m) => `• \`${m.author?.tag ?? m.author?.id ?? "N/A"}\`: ${truncateText(m.content, 120)}`)
      .join("\n");

    const embed = createKoyaBaseEmbed("🧹 Eliminación masiva de mensajes", KOYA_STYLE_COLORS.delete, channel.guild)
      .addFields(
        { name: "Canal", value: `<#${channel.id}> (\`${channel.id}\`)`, inline: true },
        { name: "Cantidad", value: `\`${messages.size}\``, inline: true },
        { name: "Muestra", value: truncateText(sample || "*[Sin contenido en caché]*"), inline: false },
      );

    await sendLog(client, embed);
  });

  // 4. MENSAJES: FIJADOS / DESPRENDIDOS (vía actualización de pins)
  client.on(Events.GuildAuditLogEntryCreate, async (auditEntry, guild) => {
    if (guild.id !== SERVER_ORIGIN_ID) return;

    const { action, executor, target, reason, changes } = auditEntry;

    if (action === AuditLogEvent.MessagePin || action === AuditLogEvent.MessageUnpin) {
      const isPin = action === AuditLogEvent.MessagePin;
      const embed = createKoyaBaseEmbed(
        isPin ? "📌 Mensaje fijado" : "📍 Mensaje desprendido",
        KOYA_STYLE_COLORS.update,
        guild,
      ).addFields(
        { name: "Moderador", value: formatUser(executor?.id, executor?.tag), inline: true },
        { name: "Objetivo", value: target && "id" in target ? `\`${target.id}\`` : "N/A", inline: true },
      );
      await sendLog(client, embed);
      return;
    }

    // Casos de moderación estilo Koya (Case #N)
    if (
      action === AuditLogEvent.MemberBanAdd ||
      action === AuditLogEvent.MemberBanRemove ||
      action === AuditLogEvent.MemberKick
    ) {
      const caseNum = nextCaseNumber();
      const actionLabel =
        action === AuditLogEvent.MemberBanAdd
          ? "Ban"
          : action === AuditLogEvent.MemberBanRemove
            ? "Unban"
            : "Kick";

      const targetUser = target && "tag" in target ? target : null;
      const embed = createKoyaBaseEmbed(`⚖️ Case #${caseNum} · ${actionLabel}`, KOYA_STYLE_COLORS.moderation, guild)
        .addFields(
          { name: "Action", value: actionLabel, inline: true },
          { name: "User", value: formatUser(targetUser?.id, targetUser?.tag), inline: true },
          { name: "Moderator", value: formatUser(executor?.id, executor?.tag), inline: true },
          { name: "Reason", value: truncateText(reason ?? "Sin razón especificada"), inline: false },
        );

      await sendLog(client, embed);
      return;
    }

    if (action === AuditLogEvent.MemberUpdate) {
      const timeoutChange = changes?.find((c) => c.key === "communication_disabled_until");
      if (timeoutChange) {
        const caseNum = nextCaseNumber();
        const isTimeout = Boolean(timeoutChange.new);
        const targetUser = target && "tag" in target ? target : null;

        const embed = createKoyaBaseEmbed(
          `⚖️ Case #${caseNum} · ${isTimeout ? "Timeout" : "Untimeout"}`,
          KOYA_STYLE_COLORS.moderation,
          guild,
        ).addFields(
          { name: "Action", value: isTimeout ? "Timeout" : "Untimeout", inline: true },
          { name: "User", value: formatUser(targetUser?.id, targetUser?.tag), inline: true },
          { name: "Moderator", value: formatUser(executor?.id, executor?.tag), inline: true },
          { name: "Duration / Until", value: timeoutChange.new ? String(timeoutChange.new) : "Removido", inline: true },
          { name: "Reason", value: truncateText(reason ?? "Sin razón especificada"), inline: false },
        );

        await sendLog(client, embed);
      }
    }
  });

  // 5. MIEMBROS: ENTRADA / SALIDA
  client.on(Events.GuildMemberAdd, async (member: GuildMember) => {
    if (member.guild.id !== SERVER_ORIGIN_ID) return;

    const embed = createKoyaBaseEmbed("📥 Miembro se unió", KOYA_STYLE_COLORS.create, member.guild).addFields(
      { name: "Usuario", value: formatUser(member.id, member.user.tag), inline: true },
      { name: "Cuenta creada", value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
    );

    await sendLog(client, embed);
  });

  client.on(Events.GuildMemberRemove, async (member: GuildMember | PartialGuildMember) => {
    if (member.guild.id !== SERVER_ORIGIN_ID) return;

    const embed = createKoyaBaseEmbed("📤 Miembro salió", KOYA_STYLE_COLORS.delete, member.guild).addFields(
      { name: "Usuario", value: formatUser(member.id, member.user?.tag), inline: true },
    );

    await sendLog(client, embed);
  });

  // 6. MIEMBROS: APODO Y ROLES
  client.on(Events.GuildMemberUpdate, async (oldMember: GuildMember | PartialGuildMember, newMember: GuildMember) => {
    if (newMember.guild.id !== SERVER_ORIGIN_ID) return;

    if (oldMember.nickname !== newMember.nickname) {
      const embed = createKoyaBaseEmbed("🪪 Apodo actualizado", KOYA_STYLE_COLORS.update, newMember.guild).addFields(
        { name: "Usuario", value: formatUser(newMember.id, newMember.user.tag), inline: false },
        { name: "Antes", value: oldMember.nickname || "*[Ninguno]*", inline: true },
        { name: "Después", value: newMember.nickname || "*[Ninguno]*", inline: true },
      );
      await sendLog(client, embed);
    }

    if (!oldMember.partial) {
      const oldRoles = oldMember.roles.cache;
      const newRoles = newMember.roles.cache;
      const added = newRoles.filter((r) => !oldRoles.has(r.id));
      const removed = oldRoles.filter((r) => !newRoles.has(r.id));

      if (added.size > 0 || removed.size > 0) {
        const embed = createKoyaBaseEmbed("🎭 Roles de miembro actualizados", KOYA_STYLE_COLORS.update, newMember.guild).addFields(
          { name: "Usuario", value: formatUser(newMember.id, newMember.user.tag), inline: false },
          ...(added.size > 0 ? [{ name: "Añadidos", value: added.map((r) => `<@&${r.id}>`).join(", "), inline: false }] : []),
          ...(removed.size > 0 ? [{ name: "Quitados", value: removed.map((r) => `<@&${r.id}>`).join(", "), inline: false }] : []),
        );
        await sendLog(client, embed);
      }
    }
  });

  // 7. SERVIDOR: ACTUALIZACIÓN
  client.on(Events.GuildUpdate, async (oldGuild: Guild, newGuild: Guild) => {
    if (newGuild.id !== SERVER_ORIGIN_ID) return;

    const changes: string[] = [];
    if (oldGuild.name !== newGuild.name) changes.push(`Nombre: \`${oldGuild.name}\` → \`${newGuild.name}\``);
    if (oldGuild.verificationLevel !== newGuild.verificationLevel) {
      changes.push(`Verificación: \`${oldGuild.verificationLevel}\` → \`${newGuild.verificationLevel}\``);
    }
    if (changes.length === 0) return;

    const embed = createKoyaBaseEmbed("🏰 Servidor actualizado", KOYA_STYLE_COLORS.update, newGuild).addFields({
      name: "Cambios",
      value: changes.join("\n"),
      inline: false,
    });

    await sendLog(client, embed);
  });

  // 8. CANALES: CREAR / BORRAR / ACTUALIZAR
  client.on(Events.ChannelCreate, async (channel: GuildBasedChannel) => {
    if (channel.guild.id !== SERVER_ORIGIN_ID) return;

    const embed = createKoyaBaseEmbed("📁 Canal creado", KOYA_STYLE_COLORS.create, channel.guild).addFields(
      { name: "Canal", value: `<#${channel.id}> (\`${channel.id}\`)`, inline: true },
      { name: "Tipo", value: `\`${channel.type}\``, inline: true },
    );
    await sendLog(client, embed);
  });

  client.on(Events.ChannelDelete, async (channel: GuildBasedChannel) => {
    if (channel.guild.id !== SERVER_ORIGIN_ID) return;

    const embed = createKoyaBaseEmbed("🗑️ Canal eliminado", KOYA_STYLE_COLORS.delete, channel.guild).addFields(
      { name: "Nombre", value: `${channel.name} (\`${channel.id}\`)`, inline: true },
      { name: "Tipo", value: `\`${channel.type}\``, inline: true },
    );
    await sendLog(client, embed);
  });

  client.on(Events.ChannelUpdate, async (oldChannel, newChannel) => {
    if (!("guild" in newChannel) || newChannel.guild.id !== SERVER_ORIGIN_ID) return;

    const changes: string[] = [];
    if ("name" in oldChannel && "name" in newChannel && oldChannel.name !== newChannel.name) {
      changes.push(`Nombre: \`${oldChannel.name}\` → \`${newChannel.name}\``);
    }
    if ("topic" in oldChannel && "topic" in newChannel && oldChannel.topic !== newChannel.topic) {
      changes.push("Tema modificado");
    }
    if (changes.length === 0) return;

    const embed = createKoyaBaseEmbed("✏️ Canal actualizado", KOYA_STYLE_COLORS.update, newChannel.guild).addFields(
      { name: "Canal", value: `<#${newChannel.id}> (\`${newChannel.id}\`)`, inline: false },
      { name: "Cambios", value: changes.join("\n"), inline: false },
    );
    await sendLog(client, embed);
  });

  // 9. ROLES: CREAR / BORRAR / ACTUALIZAR
  client.on(Events.GuildRoleCreate, async (role: Role) => {
    if (role.guild.id !== SERVER_ORIGIN_ID) return;

    const embed = createKoyaBaseEmbed("✨ Rol creado", KOYA_STYLE_COLORS.create, role.guild).addFields(
      { name: "Rol", value: `<@&${role.id}> (\`${role.id}\`)`, inline: true },
      { name: "Color", value: `\`#${role.color.toString(16).padStart(6, "0")}\``, inline: true },
    );
    await sendLog(client, embed);
  });

  client.on(Events.GuildRoleDelete, async (role: Role) => {
    if (role.guild.id !== SERVER_ORIGIN_ID) return;

    const embed = createKoyaBaseEmbed("🗑️ Rol eliminado", KOYA_STYLE_COLORS.delete, role.guild).addFields(
      { name: "Rol", value: `${role.name} (\`${role.id}\`)`, inline: true },
    );
    await sendLog(client, embed);
  });

  client.on(Events.GuildRoleUpdate, async (oldRole: Role, newRole: Role) => {
    if (newRole.guild.id !== SERVER_ORIGIN_ID) return;

    const changes: string[] = [];
    if (oldRole.name !== newRole.name) changes.push(`Nombre: \`${oldRole.name}\` → \`${newRole.name}\``);
    if (oldRole.color !== newRole.color) changes.push(`Color: \`#${oldRole.color.toString(16)}\` → \`#${newRole.color.toString(16)}\``);
    if (oldRole.permissions.bitfield !== newRole.permissions.bitfield) changes.push("Permisos modificados");
    if (changes.length === 0) return;

    const embed = createKoyaBaseEmbed("✏️ Rol actualizado", KOYA_STYLE_COLORS.update, newRole.guild).addFields(
      { name: "Rol", value: `<@&${newRole.id}> (\`${newRole.id}\`)`, inline: false },
      { name: "Cambios", value: changes.join("\n"), inline: false },
    );
    await sendLog(client, embed);
  });

  // 10. VOZ: CONEXIÓN / DESCONEXIÓN / CAMBIO
  client.on(Events.VoiceStateUpdate, async (oldState: VoiceState, newState: VoiceState) => {
    if (newState.guild.id !== SERVER_ORIGIN_ID) return;
    const member = newState.member;
    if (!member) return;

    const oldChannel = oldState.channel;
    const newChannel = newState.channel;

    if (!oldChannel && newChannel) {
      const embed = createKoyaBaseEmbed("🔊 Voz: conectado", KOYA_STYLE_COLORS.voice, newState.guild).addFields(
        { name: "Usuario", value: formatUser(member.id, member.user.tag), inline: true },
        { name: "Canal", value: `${newChannel.name} (\`${newChannel.id}\`)`, inline: true },
      );
      await sendLog(client, embed);
    } else if (oldChannel && !newChannel) {
      const embed = createKoyaBaseEmbed("🔇 Voz: desconectado", KOYA_STYLE_COLORS.delete, newState.guild).addFields(
        { name: "Usuario", value: formatUser(member.id, member.user.tag), inline: true },
        { name: "Canal", value: `${oldChannel.name} (\`${oldChannel.id}\`)`, inline: true },
      );
      await sendLog(client, embed);
    } else if (oldChannel && newChannel && oldChannel.id !== newChannel.id) {
      const embed = createKoyaBaseEmbed("🔀 Voz: cambio de canal", KOYA_STYLE_COLORS.update, newState.guild).addFields(
        { name: "Usuario", value: formatUser(member.id, member.user.tag), inline: true },
        { name: "De", value: oldChannel.name, inline: true },
        { name: "A", value: newChannel.name, inline: true },
      );
      await sendLog(client, embed);
    }
  });

  logger.info(
    { originGuildId: SERVER_ORIGIN_ID, targetGuildId: SERVER_TARGET_ID, channelId: LOG_CHANNEL_ID },
    "Sistema de Server Logs (Koya-style Cross-Server) inicializado.",
  );
}
