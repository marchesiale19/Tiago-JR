import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type Message,
  type TextChannel,
  type User,
} from "discord.js";

import { logger } from "../lib/logger";
import {
  activeLuckyboxDrops,
  createLuckyboxDropButton,
  createLuckyboxDropEmbed,
  getLuckyboxItemId,
} from "./luckybox";
import {
  activeBombDrops,
  createBombDropButton,
  createBombDropEmbed,
  type BombType,
} from "./bomb";

/* ========================================================================== */
/*                              CONFIGURACIÓN                                 */
/* ========================================================================== */

const CASINO_ANNOUNCEMENTS_CHANNEL_ID = "1543114382689574932";
const DROP_INTERVAL_MS = 10_000;

const ADMIN_ABUSE_AUTHORIZED_ROLES = new Set<string>([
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

const ABUSE_BOXES = [
  "Mr Lucky Común",
  "Mr Lucky Raro",
  "Mr Lucky Épico",
  "Mr Lucky Admin",
] as const;

const ABUSE_BOMBS = [
  "comun",
  "raro",
  "epico",
  "admin",
] as const satisfies readonly BombType[];

/* ========================================================================== */
/*                           ESTADO EN MEMORIA                                */
/* ========================================================================== */

interface ActiveAdminAbuseSession {
  guildId: string;
  channelId: string;
  startedBy: string;
  startedAt: number;
  timer: ReturnType<typeof setInterval>;
  tickRunning: boolean;
}

const activeSessions = new Map<string, ActiveAdminAbuseSession>();

export function isAdminAbuseActive(guildId: string): boolean {
  return activeSessions.has(guildId);
}

/* ========================================================================== */
/*                         PERMISOS Y UTILIDADES                              */
/* ========================================================================== */

async function canUseAdminAbuse(
  guild: Guild,
  user: User,
  memberArg?: Message["member"] | null,
): Promise<boolean> {
  const member =
    memberArg ??
    (await guild.members.fetch(user.id).catch(() => null));

  if (!member) return false;

  return member.roles.cache.some((role) =>
    ADMIN_ABUSE_AUTHORIZED_ROLES.has(role.id),
  );
}

function pickRandom<T>(items: readonly T[]): T {
  const idx = Math.floor(Math.random() * items.length);
  return items[idx]!;
}

async function fetchCasinoChannel(
  guild: Guild,
): Promise<TextChannel | null> {
  const channel = await guild.channels
    .fetch(CASINO_ANNOUNCEMENTS_CHANNEL_ID)
    .catch(() => null);

  if (!channel || !channel.isTextBased() || !("send" in channel)) {
    return null;
  }

  return channel as TextChannel;
}

async function spawnRandomAbuseDrop(
  guild: Guild,
  channel: TextChannel,
  moderatorId: string,
): Promise<void> {
  const spawnBox = Math.random() < 0.5;
  const dropId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  if (spawnBox) {
    const cajaNombre = pickRandom(ABUSE_BOXES);
    const itemId = getLuckyboxItemId(cajaNombre);
    if (!itemId) return;

    const embed = createLuckyboxDropEmbed(cajaNombre);
    const row = createLuckyboxDropButton(dropId);

    const dropMessage = await channel.send({
      embeds: [embed],
      components: [row],
      allowedMentions: { parse: [] },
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

    logger.info(
      { guildId: guild.id, moderatorId, cajaNombre, dropId },
      "Admin Abuse: Luckybox soltada.",
    );
    return;
  }

  const bombType = pickRandom(ABUSE_BOMBS);
  const embed = createBombDropEmbed(bombType);
  const row = createBombDropButton(dropId);

  const dropMessage = await channel.send({
    embeds: [embed],
    components: [row],
    allowedMentions: { parse: [] },
  });

  activeBombDrops.set(dropId, {
    dropId,
    guildId: guild.id,
    channelId: dropMessage.channelId,
    messageId: dropMessage.id,
    bombType,
    claimed: false,
  });

  logger.info(
    { guildId: guild.id, moderatorId, bombType, dropId },
    "Admin Abuse: Bomba soltada.",
  );
}

/* ========================================================================== */
/*                        INICIAR / FINALIZAR ABUSE                           */
/* ========================================================================== */

async function startAdminAbuse(
  guild: Guild,
  moderator: User,
  memberArg: Message["member"] | null | undefined,
  replyFn: (options: any) => Promise<any>,
): Promise<void> {
  const allowed = await canUseAdminAbuse(guild, moderator, memberArg);
  if (!allowed) {
    await replyFn({
      content: "❌ No tenés un rol autorizado para usar este comando.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (activeSessions.has(guild.id)) {
    await replyFn({
      content:
        `⚠️ Ya hay un **Admin Abuse** activo en <#${CASINO_ANNOUNCEMENTS_CHANNEL_ID}>. Usá \`-admin abuse finalizar\` para detenerlo.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const channel = await fetchCasinoChannel(guild);
  if (!channel) {
    await replyFn({
      content: `❌ No pude acceder al canal de anuncios del casino (\`${CASINO_ANNOUNCEMENTS_CHANNEL_ID}\`).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const startEmbed = new EmbedBuilder()
    .setColor(0xff4500)
    .setTitle("🔥 ¡ADMIN ABUSE ACTIVADO!")
    .setDescription(
      "La hora del poder a comenzado! Preparate para reclamar las cajas lo mas rapido que puedas\n\n" +
        "Ojo: cuidado con las bombas",
    )
    .addFields(
      {
        name: "⏱️ Frecuencia",
        value: "Cajas y bombas de rarezas al azar cada **10 segundos**",
        inline: true,
      },
      {
        name: "🔓 Cooldowns",
        value: "Desactivados durante el evento",
        inline: true,
      },
    )
    .setFooter({ text: `Iniciado por ${moderator.username}` })
    .setTimestamp();

 await channel.send({
  content: "<@&1543094224403308639>",
  embeds: [startEmbed],
  allowedMentions: { roles: ["1543094224403308639"] },
});

  const session: ActiveAdminAbuseSession = {
    guildId: guild.id,
    channelId: channel.id,
    startedBy: moderator.id,
    startedAt: Date.now(),
    tickRunning: false,
    timer: setInterval(() => {
      if (session.tickRunning) return;
      session.tickRunning = true;

      spawnRandomAbuseDrop(guild, channel, moderator.id)
        .catch((err) => {
          logger.error(
            { err, guildId: guild.id },
            "Error soltando drop en Admin Abuse.",
          );
        })
        .finally(() => {
          session.tickRunning = false;
        });
    }, DROP_INTERVAL_MS),
  };

  activeSessions.set(guild.id, session);

  await replyFn({
    content: `✅ **Admin Abuse iniciado** en <#${CASINO_ANNOUNCEMENTS_CHANNEL_ID}>. Lanzará cajas y bombas cada **10 segundos** hasta que uses \`-admin abuse finalizar\`.`,
    flags: MessageFlags.Ephemeral,
  });
}

async function stopAdminAbuse(
  guild: Guild,
  moderator: User,
  memberArg: Message["member"] | null | undefined,
  replyFn: (options: any) => Promise<any>,
): Promise<void> {
  const allowed = await canUseAdminAbuse(guild, moderator, memberArg);
  if (!allowed) {
    await replyFn({
      content: "❌ No tenés un rol autorizado para usar este comando.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const session = activeSessions.get(guild.id);
  if (!session) {
    await replyFn({
      content: "❌ No hay ningún **Admin Abuse** activo en este servidor.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  clearInterval(session.timer);
  activeSessions.delete(guild.id);

  const channel = await fetchCasinoChannel(guild);
  if (channel) {
    const endEmbed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle("🛑 ¡ADMIN ABUSE FINALIZADO!")
      .setDescription(
        `El evento especial ha terminado por orden de <@${moderator.id}>. ¡Gracias por participar!`,
      )
      .setTimestamp();

    await channel.send({
      embeds: [endEmbed],
      allowedMentions: { parse: [] },
    });
  }

  await replyFn({
    content: "✅ **Admin Abuse finalizado.** Se detuvieron los drops cada 10 segundos.",
    flags: MessageFlags.Ephemeral,
  });
}

/* ========================================================================== */
/*                        SLASH Y PREFIJO (-admin abuse)                      */
/* ========================================================================== */

export const data = new SlashCommandBuilder()
  .setName("admin")
  .setDescription("Comandos de administración.")
  .addSubcommandGroup((group) =>
    group
      .setName("abuse")
      .setDescription("Gestioná el evento especial de Admin Abuse en el casino.")
      .addSubcommand((sub) =>
        sub
          .setName("empezar")
          .setDescription("Inicia el Admin Abuse cada 10 segundos en anuncios del casino."),
      )
      .addSubcommand((sub) =>
        sub
          .setName("finalizar")
          .setDescription("Detiene el Admin Abuse activo."),
      ),
  );

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: "❌ Este comando solamente se puede usar en servidores.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const group = interaction.options.getSubcommandGroup(false);
  const sub = interaction.options.getSubcommand(false);

  if (group !== "abuse" || (sub !== "empezar" && sub !== "finalizar")) {
    await interaction.reply({
      content: "❌ Usá `/admin abuse empezar` o `/admin abuse finalizar`.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === "empezar") {
    await startAdminAbuse(
      interaction.guild,
      interaction.user,
      interaction.member as Message["member"] | null,
      (opts) => interaction.reply(opts),
    );
    return;
  }

  await stopAdminAbuse(
    interaction.guild,
    interaction.user,
    interaction.member as Message["member"] | null,
    (opts) => interaction.reply(opts),
  );
}

export async function run(
  message: Message,
  args: string[],
): Promise<void> {
  if (!message.guild || !message.guildId) {
    await message.reply("❌ Este comando solamente se puede usar en servidores.");
    return;
  }

  const subGroup = (args[0] ?? "").toLowerCase();
  const action = (args[1] ?? "").toLowerCase();

  if (subGroup !== "abuse" || (action !== "empezar" && action !== "finalizar")) {
    await message.reply(
      "❌ Uso correcto: `-admin abuse empezar` o `-admin abuse finalizar`.",
    );
    return;
  }

  if (action === "empezar") {
    await startAdminAbuse(
      message.guild,
      message.author,
      message.member,
      (opts) => message.reply(opts.content ?? { embeds: opts.embeds }),
    );
    return;
  }

  await stopAdminAbuse(
    message.guild,
    message.author,
    message.member,
    (opts) => message.reply(opts.content ?? { embeds: opts.embeds }),
  );
}
