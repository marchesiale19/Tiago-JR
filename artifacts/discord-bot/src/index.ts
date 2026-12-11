import http from "node:http";
import dns from "node:dns";
import https from "node:https";
import {
  Client,
  Events,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type GuildMember,
  REST,
  Routes,
  AuditLogEvent,
} from "discord.js";

import { commands } from "./commands";
import { logger } from "./lib/logger";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { setupServerLogs } from "./services/serverLogs";
import { setupNameFilter } from "./services/NameFilterService";
import * as reputacionCommand from "./commands/reputacion";
import { setupVoiceRewards } from "./services/VoiceRewardService";
import { setupVoiceStreaks } from "./services/VoiceStreakService";
import { handleAhorcadoButton } from "./commands/ahorcado";
import { startLuckyboxAutoDropService } from "./services/luckybox-auto-drop"; 
import { BirthdayRewardService } from "./services/birthdayRewardService";
import {
  handleAntiFarmButton,
  handleAntiFarmVoiceUpdate,
  ANTI_FARM_BUTTON_PREFIX,
} from "./services/AntiFarmService";
import { handleBoosterMemberUpdate } from "./commands/topboosters";
import { setupEasterEggListener } from "./commands/easteregg";

/* ============================================================
 * RENDER / HTTP HEALTH SERVER
 * ============================================================ */
dns.setDefaultResultOrder("ipv4first");
const PORT = Number(process.env.PORT) || 10000;

const server = http.createServer((_req, res) => {
  try {
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
    });

    res.end("Bot funcionando correctamente!\n");
  } catch (err) {
    console.error("❌ Error respondiendo al health check:", err);

    try {
      res.writeHead(500);
      res.end("Error interno del servidor\n");
    } catch {
      // Ignorado: la respuesta pudo haberse cerrado.
    }
  }
});

server.on("error", (err) => {
  console.error("❌ Error crítico del servidor HTTP:", err);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`✅ Servidor HTTP de health check escuchando en el puerto ${PORT}`);
});

/* ============================================================
 * PATHS / ENV
 * ============================================================ */

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const token = process.env["DISCORD_BOT_TOKEN"];

if (!token) {
  console.error("❌ Falta configurar la variable DISCORD_BOT_TOKEN.");
}

/* ============================================================
 * DISCORD CLIENT
 * ============================================================ */

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildPresences,
  ],
  ws: {
    version: 10,
    compress: true,
  },
  rest: {
    timeout: 30000,
    retries: 5,
  },
});

/* ============================================================
 * ANTI-FARM VOICE UPDATE
 * ============================================================ */

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  try {
    handleAntiFarmVoiceUpdate(oldState, newState);
  } catch (err) {
    logger.error(
      { err },
      "Error handling AntiFarm voice state update",
    );
  }
});

/* ============================================================
 * CLIENT READY
 * ============================================================ */

client.once(Events.ClientReady, (readyClient) => {
  logger.info(
    { tag: readyClient.user.username },
    "Discord bot logged in",
  );

  console.log(
    `✅ Discord conectado como ${readyClient.user.tag}`,
  );

  // Inicialización de recompensas de voz
  try {
    setupVoiceRewards(client);
    console.log("✅ VoiceRewardService inicializado.");
  } catch (err) {
    logger.error(
      { err },
      "Error inicializando VoiceRewardService",
    );
  }

  // Inicialización del filtro de nombres
  try {
    setupNameFilter(client);
    console.log("✅ NameFilterService inicializado.");
  } catch (err) {
    logger.error(
      { err },
      "Error inicializando NameFilterService",
    );
  }

  // Inicialización de Server Logs cruzados
  try {
    setupServerLogs(client);
    console.log("✅ ServerLogsService inicializado.");
  } catch (err) {
    logger.error(
      { err },
      "Error inicializando ServerLogsService",
    );
  }

  try {
    startLuckyboxAutoDropService(readyClient);
  } catch (err) {
    logger.error(
      { err },
      "Error inicializando LuckyboxAutoDropService",
    );
  }

  try {
    setupEasterEggListener(readyClient);
    console.log("✅ EasterEgg listener inicializado.");
  } catch (err) {
    logger.error(
      { err },
      "Error inicializando EasterEgg listener",
    );
  }
  
  // Inicialización de la base de datos
  import("./database/init")
    .then(async ({ initDatabase }) => {
      const databaseReady = await initDatabase(readyClient);

      if (!databaseReady) {
        logger.warn(
          "La base de datos no está lista; se omite la inicialización de servicios dependientes.",
        );
        return;
      }

      // Inicialización de Voice Streaks
      try {
        setupVoiceStreaks(readyClient);
        console.log("✅ VoiceStreakService inicializado.");
      } catch (err) {
        logger.error(
          { err },
          "Error inicializando VoiceStreakService",
        );
      }
    })
    .catch((error) => {
      console.error(
        "❌ Error inicializando la base de datos:",
        error,
      );

      logger.error(
        {
          error:
            error instanceof Error
              ? {
                  name: error.name,
                  message: error.message,
                  stack: error.stack,
                }
              : String(error),
        },
        "No se pudo inicializar la base de datos.",
      );
    });
});

/* ============================================================
 * POSTULACIONES
 * ============================================================ */

const REJECTION_COOLDOWN = 7 * 24 * 60 * 60 * 1000;

const REJECT_REASON_INPUT_ID = "postular_reject_reason";

const COOLDOWNS_FILE = path.join(
  __dirname,
  "cooldowns.json",
);

const rejectionRegistry = loadCooldowns();

/* ============================================================
 * BAN REGISTRY
 * ============================================================ */

const BANS_FILE = path.join(
  __dirname,
  "bans_registry.json",
);

const banRegistry = loadBansRegistry();

function loadBansRegistry(): Map<string, any> {
  try {
    if (fs.existsSync(BANS_FILE)) {
      const data = fs.readFileSync(
        BANS_FILE,
        "utf-8",
      );

      return new Map(
        Object.entries(JSON.parse(data)),
      );
    }
  } catch (err) {
    logger.error(
      { err },
      "Error cargando archivo de registro de bans",
    );
  }

  return new Map<string, any>();
}

function saveBansRegistry(
  map: Map<string, any>,
): void {
  try {
    const obj = Object.fromEntries(map);

    fs.writeFileSync(
      BANS_FILE,
      JSON.stringify(obj, null, 2),
    );
  } catch (err) {
    logger.error(
      { err },
      "Error guardando archivo de registro de bans",
    );
  }
}

/* ============================================================
 * COOLDOWNS
 * ============================================================ */

function loadCooldowns(): Map<string, number> {
  try {
    if (fs.existsSync(COOLDOWNS_FILE)) {
      const data = fs.readFileSync(
        COOLDOWNS_FILE,
        "utf-8",
      );

      const parsed = JSON.parse(data);

      return new Map(
        Object.entries(parsed).map(
          ([key, value]) => [
            key,
            Number(value),
          ],
        ),
      );
    }
  } catch (err) {
    logger.error(
      { err },
      "Error cargando archivo de cooldowns",
    );
  }

  return new Map<string, number>();
}

function saveCooldowns(
  map: Map<string, number>,
): void {
  try {
    const obj = Object.fromEntries(map);

    fs.writeFileSync(
      COOLDOWNS_FILE,
      JSON.stringify(obj, null, 2),
    );
  } catch (err) {
    logger.error(
      { err },
      "Error guardando archivo de cooldowns",
    );
  }
}

/* ============================================================
 * DATE FORMAT
 * ============================================================ */

function formatActionTimestamp(date: Date): string {
  const day = String(
    date.getDate(),
  ).padStart(2, "0");

  const month = String(
    date.getMonth() + 1,
  ).padStart(2, "0");

  const year = date.getFullYear();

  return `${day}/${month}/${year}`;
}

/* ============================================================
 * ROLES
 * ============================================================ */

// lista de roles auras autorizados
const ROLES_AUTORIZADOS = [
  "1451383215603585140", // Owner
  "1508266687689003039", // Co-Owner
  "1512634750152478851", // Jefe Staff
  "1485101671875874997", // Administrador Elite
  "1455419124732657801", // Equipo Administrativo
  "1522434536796061816", // Desarrollador
  "1453211902267228160", // Administrador
  "1509760475653472287", // Administrador [PB]
];

const ROLES_FORENSIC_AUTORIZADOS = [
  ...ROLES_AUTORIZADOS,
  "1455419124732657801", // Equipo Administrativo
  "1453211902267228160", // Administrador
  "1509760475653472287", // Administrador [PB]
  "1522807097920720967", // Manager
  "1452784726413672643", // Moderador
  "1509760381525164123", // Moderador [PB]
];

/* ============================================================
 * PERMISSIONS
 * ============================================================ */

function hasReviewPermission(
  member: any,
): boolean {
  if (!member) return false;

  if (typeof member !== "object") {
    return false;
  }

  if (
    !("guild" in member) ||
    !member.guild ||
    !("roles" in member) ||
    !member.roles?.cache
  ) {
    return false;
  }

  if (
    member.roles.cache.has(
      "1522434536796061816",
    ) ||
    member.roles.cache.has(
      "1539368076326473868",
    )
  ) {
    return true;
  }

  return ROLES_AUTORIZADOS.some(
    (roleId) =>
      member.roles.cache.has(roleId),
  );
}

function hasForensicPermission(
  member: any,
): boolean {
  if (!member) return false;

  if (typeof member !== "object") {
    return false;
  }

  if (
    !("guild" in member) ||
    !member.guild ||
    !("roles" in member) ||
    !member.roles?.cache
  ) {
    return false;
  }

  if (
    member.roles.cache.has(
      "1522434536796061816",
    ) ||
    member.roles.cache.has(
      "1539368076326473868",
    )
  ) {
    return true;
  }

  return ROLES_FORENSIC_AUTORIZADOS.some(
    (roleId) =>
      member.roles.cache.has(roleId),
  );
}

/* ============================================================
 * POSTULADOS ROLE
 * ============================================================ */

const POSTULADOS_ROLE_ID =
  "1509745451224797274";

/* ============================================================
 * DISABLED BUTTONS
 * ============================================================ */

const disabledRow =
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(
        "postular_approve_disabled",
      )
      .setLabel("Aceptar")
      .setStyle(ButtonStyle.Success)
      .setDisabled(true),

    new ButtonBuilder()
      .setCustomId(
        "postular_reject_disabled",
      )
      .setLabel("Rechazar")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(true),
  );

/* ============================================================
 * ASSIGN POSTULADOS ROLE
 * ============================================================ */

async function assignPostuladosRole(
  interaction: ButtonInteraction,
  applicantId: string,
): Promise<void> {
  const guild = interaction.guild;

  if (!guild) return;

  try {
    const member =
      await guild.members.fetch(
        applicantId,
      );

    await member.roles.add(
      POSTULADOS_ROLE_ID,
    );

    console.log(
      `[DEBUG] ¡Rol con ID "${POSTULADOS_ROLE_ID}" asignado correctamente a ${member.user.username}!`,
    );
  } catch (err) {
    console.log(
      `[DEBUG] Error crítico: No pude asignar el rol.`,
    );

    console.error(err);
  }
}

/* ============================================================
 * APPROVE APPLICATION
 * ============================================================ */

async function handleApprove(
  interaction: ButtonInteraction,
  applicantId: string,
): Promise<void> {
  if (
    interaction.message.embeds[0]?.title?.includes(
      "APROBADA",
    )
  ) {
    return;
  }

  const originalEmbed =
    interaction.message.embeds[0];

  const now =
    formatActionTimestamp(
      new Date(),
    );

  const updatedEmbed =
    originalEmbed
      ? EmbedBuilder.from(originalEmbed)
          .setColor("Green")
          .setTitle(
            "✅ Postulación APROBADA",
          )
          .setImage(
            "https://i.postimg.cc/x86X0Z13/file-000000005990720eb92eca47227692a2.png",
          )
          .setFooter({
            text: `✅ Aprobado por ${interaction.user.username} el ${now}`,
          })
      : null;

  try {
    await interaction.update({
      embeds: updatedEmbed
        ? [updatedEmbed]
        : undefined,
      components: [disabledRow],
    });
  } catch (err) {
    logger.warn(
      { err },
      "Failed to update application message",
    );
  }

  try {
    const applicant =
      await interaction.client.users.fetch(
        applicantId,
      );

    await applicant.send(
      "¡Buenas noticias! Tu postulación fue preseleccionada y avanzaste a la siguiente etapa del proceso. Por favor, entra a <#1510589941413838878> lobby para continuar a la segunda etapa.",
    );
  } catch (err) {
    logger.info(
      { err, applicantId },
      "Could not DM applicant about decision",
    );
  }

  await assignPostuladosRole(
    interaction,
    applicantId,
  );
}

/* ============================================================
 * REJECTION MODAL SUBMIT
 * ============================================================ */

async function handleRejectionModalSubmit(
  interaction: ModalSubmitInteraction,
): Promise<void> {
  const match =
    interaction.customId.match(
      /^postular_reject_modal_(\d+)$/,
    );

  if (!match) {
    console.error(
      `[ERROR] El ID del modal no coincide con el formato esperado: ${interaction.customId}`,
    );
    return;
  }

  const [, applicantId] = match;

  if (!applicantId) return;

  if (
    !hasReviewPermission(
      interaction.member,
    )
  ) {
    await interaction.reply({
      content:
        "No tenés permiso para revisar postulaciones.",
      ephemeral: true,
    });

    return;
  }

  const reason =
    interaction.fields
      .getTextInputValue(
        REJECT_REASON_INPUT_ID,
      )
      .trim();

  const message =
    interaction.message;

  const originalEmbed =
    message?.embeds[0];

  const now =
    formatActionTimestamp(
      new Date(),
    );

  const updatedEmbed =
    originalEmbed
      ? EmbedBuilder.from(originalEmbed)
          .setColor("Red")
          .setTitle(
            "❌ Postulación RECHAZADA",
          )
          .addFields({
            name: "Razón del rechazo",
            value:
              reason ||
              "Sin razón especificada",
          })
          .setImage(
            "https://i.postimg.cc/k5NXJHjB/file000000003dfc720e904bc161db2db57a.png",
          )
          .setFooter({
            text: `❌ Rechazado por ${interaction.user.username} el ${now}`,
          })
      : null;

  try {
    if (
      interaction.isFromMessage() &&
      message
    ) {
      await interaction.update({
        embeds: updatedEmbed
          ? [updatedEmbed]
          : undefined,
        components: [disabledRow],
      });
    } else {
      await interaction.deferUpdate();
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to update application message",
    );
  }

  const cooldownKey =
    `${interaction.guildId}-${applicantId}`;

  rejectionRegistry.set(
    cooldownKey,
    Date.now(),
  );

  saveCooldowns(
    rejectionRegistry,
  );

  try {
    const applicant =
      await interaction.client.users.fetch(
        applicantId,
      );

    await applicant.send(
      `❌ Tu postulación fue RECHAZADA. Razón: ${reason || "Sin razón especificada"}`,
    );

    const guild =
      interaction.guild;

    if (guild) {
      const member =
        await guild.members
          .fetch(applicantId)
          .catch(() => null);

      if (
        member &&
        member.roles.cache.has(
          POSTULADOS_ROLE_ID,
        )
      ) {
        await member.roles.remove(
          POSTULADOS_ROLE_ID,
        );
      }
    }
  } catch (err) {
    logger.info(
      { err, applicantId },
      "Could not DM applicant or remove role",
    );
  }
}

/* ============================================================
 * REJECT BUTTON
 * ============================================================ */

async function handleRejectButton(
  interaction: ButtonInteraction,
  applicantId: string,
): Promise<void> {
  const modal =
    new ModalBuilder()
      .setCustomId(
        `postular_reject_modal_${applicantId}`,
      )
      .setTitle("Razón del rechazo");

  const reasonInput =
    new TextInputBuilder()
      .setCustomId(
        REJECT_REASON_INPUT_ID,
      )
      .setLabel(
        "Razón del rechazo",
      )
      .setStyle(
        TextInputStyle.Paragraph,
      )
      .setRequired(true)
      .setMaxLength(1000);

  const row =
    new ActionRowBuilder<TextInputBuilder>()
      .addComponents(reasonInput);

  modal.addComponents(row);

  try {
    await interaction.showModal(
      modal,
    );
  } catch (err) {
    logger.error(
      { err, applicantId },
      "Failed to show rejection modal",
    );
  }
}

/* ============================================================
 * POSTULATION DECISION
 * ============================================================ */

async function handlePostulationDecision(
  interaction: ButtonInteraction,
): Promise<void> {
  const match =
    interaction.customId.match(
      /^postular_(approve|reject)_(\d+)$/,
    );

  if (!match) return;

  const [, decision, applicantId] =
    match;

  if (!applicantId) return;

  if (
    !hasReviewPermission(
      interaction.member,
    )
  ) {
    await interaction.reply({
      content: "No tenés permiso.",
      ephemeral: true,
    });

    return;
  }

  if (decision === "approve") {
    await handleApprove(
      interaction,
      applicantId,
    );
  } else {
    await handleRejectButton(
      interaction,
      applicantId,
    );
  }
}

/* ============================================================
 * INTERACTIONS
 * ============================================================ */

client.on(
  Events.InteractionCreate,
  async (interaction) => {
    /* --------------------------------------------------------
     * POSTULAR
     * -------------------------------------------------------- */

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "postular"
    ) {
      const cooldownKey =
        `${interaction.guildId}-${interaction.user.id}`;

      const rejectionTime =
        rejectionRegistry.get(
          cooldownKey,
        );

      if (rejectionTime) {
        const elapsed =
          Date.now() -
          rejectionTime;

        if (
          elapsed <
          REJECTION_COOLDOWN
        ) {
          const daysLeft =
            Math.ceil(
              (REJECTION_COOLDOWN -
                elapsed) /
                (24 *
                  60 *
                  60 *
                  1000),
            );

          await interaction.reply({
            content: `❌ Fuiste rechazado recientemente. Tenés que esperar ${daysLeft} días para volver a postularte.`,
            ephemeral: true,
          });

          return;
        }

        rejectionRegistry.delete(
          cooldownKey,
        );

        saveCooldowns(
          rejectionRegistry,
        );
      }

      const member =
        interaction.member;

      if (
        member &&
        typeof member !== "string" &&
        "roles" in member
      ) {
        const tieneRolActivo =
          (member.roles as any)
            .cache.has(
              POSTULADOS_ROLE_ID,
            );

        if (tieneRolActivo) {
          await interaction.reply({
            content:
              "❌ Ya tenés el rol de 'Postulados'. No podés postularte nuevamente.",
            ephemeral: true,
          });

          return;
        }
      }

      const createdAt =
        interaction.user.createdAt;

      const sevenDaysAgo =
        new Date();

      sevenDaysAgo.setDate(
        sevenDaysAgo.getDate() -
          7,
      );

      if (
        createdAt >
        sevenDaysAgo
      ) {
        await interaction.reply({
          content:
            "❌ Tu cuenta es muy nueva para postularte. Tenés que tener al menos 7 días de antigüedad.",
          ephemeral: true,
        });

        return;
      }

      const command =
        commands.get(
          "postular",
        );

      if (command) {
        try {
          await command.execute(
            interaction,
          );
        } catch (err) {
          logger.error(
            { err },
            "Error executing postular command",
          );
        }
      }

      return;
    }

    /* --------------------------------------------------------
     * AUTOCOMPLETE
     * -------------------------------------------------------- */

    if (interaction.isAutocomplete()) {
      const command =
        commands.get(
          interaction.commandName,
        );

      if (command?.autocomplete) {
        try {
          await command.autocomplete(
            interaction,
          );
        } catch (err) {
          logger.error(
            {
              err,
              commandName:
                interaction.commandName,
            },
            "Error handling autocomplete",
          );
        }
      }

      return;
    }

    /* --------------------------------------------------------
     * BUTTONS
     * -------------------------------------------------------- */

    if (interaction.isButton()) {

      /* ------------------------------------------------------
       * ANTI-FARM BUTTONS (Among Us)
       * ------------------------------------------------------ */

      if (interaction.customId.startsWith(ANTI_FARM_BUTTON_PREFIX)) {
        try {
          await handleAntiFarmButton(interaction);
        } catch (err) {
          logger.error(
            { err },
            "Error handling anti-farm button interaction",
          );

          if (!interaction.replied && !interaction.deferred) {
            await interaction
              .reply({
                content: "❌ Hubo un error al procesar tu respuesta.",
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * LUCKYBOX DROP
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "luckybox_drop_claim:",
        )
      ) {
        try {
          const {
            handleLuckyboxDropButton,
          } = await import(
            "./commands/luckybox"
          );

          await handleLuckyboxDropButton(
            interaction,
          );
        } catch (err) {
          logger.error(
            { err },
            "Error handling Luckybox drop claim button",
          );

          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction
              .reply({
                content:
                  "❌ Hubo un error al procesar el reclamo de la Luckybox.",
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * BOMB DROP
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "bomb_drop_claim:",
        )
      ) {
        try {
          const {
            handleBombDropButton,
          } = await import(
            "./commands/bomb"
          );

          await handleBombDropButton(
            interaction,
          );
        } catch (err) {
          logger.error(
            { err },
            "Error handling Bomb drop claim button",
          );

          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction
              .reply({
                content:
                  "❌ Hubo un error al procesar el reclamo de la bomba.",
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

     /* ------------------------------------------------------
 * AHORCADO BUTTONS (LETRAS Y PAGINACIÓN)
 * ------------------------------------------------------ */

if (
  interaction.customId.startsWith("ahorcado_guess:") ||
  interaction.customId.startsWith("ahorcado_page:")
) {
  try {
    await handleAhorcadoButton(interaction);
  } catch (err) {
    logger.error(
      { err, customId: interaction.customId },
      "Error handling Ahorcado button",
    );

    if (
      !interaction.replied &&
      !interaction.deferred
    ) {
      await interaction
        .reply({
          content:
            "❌ Hubo un error al procesar esta acción del Ahorcado.",
          ephemeral: true,
        })
        .catch(() => {});
    }
  }

  return;
}
      
      /* ------------------------------------------------------
       * POSTULACIONES
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "postular_",
        )
      ) {
        try {
          await handlePostulationDecision(
            interaction,
          );
        } catch (err) {
          logger.error(
            { err },
            "Error handling postulation decision button",
          );
        }

        return;
      }

      /* ------------------------------------------------------
       * REPUTACION
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "reputacion_",
        )
      ) {
        try {
          await reputacionCommand.handleButton(
            interaction,
          );
        } catch (err) {
          logger.error(
            { err },
            "Error handling reputation button",
          );

          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction
              .reply({
                content:
                  "❌ Hubo un error al procesar la reputación.",
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * TATETI
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "tateti_",
        )
      ) {
        try {
          const tatetiModule =
            commands.get(
              "tateti",
            ) as any;

          if (
            tatetiModule &&
            typeof tatetiModule.handleButton ===
              "function"
          ) {
            await tatetiModule.handleButton(
              interaction,
            );
          }
        } catch (err) {
          logger.error(
            { err },
            "Error handling tateti button",
          );
        }

        return;
      }


/* ------------------------------------------------------
 * PENAL
 * ------------------------------------------------------ */

if (
  interaction.customId.startsWith(
    "penal_",
  )
) {
  try {
    const penalModule =
      commands.get(
        "penal",
      ) as any;

    if (
      penalModule &&
      typeof penalModule.handleButton ===
        "function"
    ) {
      await penalModule.handleButton(
        interaction,
      );
    } else {
      logger.error(
        "No se encontró handleButton en el módulo penal.",
      );

      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: "❌ No se pudo procesar el botón del penal.",
          ephemeral: true,
        });
      }
    }
  } catch (err) {
    logger.error(
      { err, customId: interaction.customId },
      "Error handling penal button",
    );

    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: "❌ Hubo un error al procesar el penal.",
        ephemeral: true,
      }).catch(() => {});
    }
  }

  return;
}

/* ------------------------------------------------------
       * MINES (BUSCAMINAS)
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "mines_",
        )
      ) {
        try {
          const minesModule =
            commands.get(
              "mines",
            ) as any;

          if (
            minesModule &&
            typeof minesModule.handleButton ===
              "function"
          ) {
            await minesModule.handleButton(
              interaction,
            );
          }
        } catch (err) {
          logger.error(
            { err },
            "Error handling mines button",
          );
        }

        return;
      }
      
      /* ------------------------------------------------------
       * SUPERVISION ACCEPT
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "supervision_accept_",
        )
      ) {
        const lobbyId = interaction.customId.slice(
          "supervision_accept_".length,
        );

        const member =
          interaction.member as GuildMember | null;

        if (!member) {
          await interaction.reply({
            content:
              "❌ Este botón sólo funciona desde el servidor.",
            ephemeral: true,
          });
          return;
        }

        try {
          const { handleSupervisionAccept } =
            await import("./services/SupervisorService");

          await interaction.deferReply({
            ephemeral: true,
          });

          await handleSupervisionAccept(
            interaction.user.id,
            lobbyId,
            member,
            interaction.client,
          );

          const originalEmbed =
            interaction.message.embeds[0];

          const updatedEmbed = originalEmbed
            ? EmbedBuilder.from(originalEmbed)
                .setColor(0x2ecc71)
                .setTitle("✅ Supervisor asignado")
                .setDescription(
                  `La supervisión fue aceptada por <@${interaction.user.id}>.\n\n` +
                    "La solicitud ya no está disponible para otros supervisores.",
                )
            : new EmbedBuilder()
                .setColor(0x2ecc71)
                .setTitle("✅ Supervisor asignado")
                .setDescription(
                  `La supervisión fue aceptada por <@${interaction.user.id}>.`,
                );

          const disabledRows =
            interaction.message.components.map((row) => {
              const newRow = ActionRowBuilder.from(
                row as any,
              );

              newRow.setComponents(
                row.components.map((component) => {
                  const button = ButtonBuilder.from(
                    component as any,
                  );

                  button.setDisabled(true);
                  return button;
                }),
              );

              return newRow;
            });

          await interaction.message.edit({
            embeds: [updatedEmbed],
            components: disabledRows,
          });

          await interaction.editReply(
            "✅ Aceptaste la supervisión. La solicitud quedó cerrada.",
          );
        } catch (err: any) {
          logger.error(
            {
              err,
              lobbyId,
              supervisorId: interaction.user.id,
            },
            "Error handling supervision accept",
          );

          const message =
            `❌ ${
              err?.message ??
              "No se pudo aceptar la supervisión."
            }`;

          if (
            interaction.deferred ||
            interaction.replied
          ) {
            await interaction
              .editReply(message)
              .catch(() => {});
          } else {
            await interaction
              .reply({
                content: message,
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * SUPERVISION REPLACE
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "supervision_replace_",
        )
      ) {
        const lobbyId = interaction.customId.slice(
          "supervision_replace_".length,
        );

        const member =
          interaction.member as GuildMember | null;

        if (!member) {
          await interaction.reply({
            content:
              "❌ Este botón sólo funciona desde el servidor.",
            ephemeral: true,
          });
          return;
        }

        try {
          const { handleSupervisionReplace } =
            await import("./services/SupervisorService");

          await interaction.deferReply({
            ephemeral: true,
          });

          await handleSupervisionReplace(
            interaction.user.id,
            lobbyId,
            member,
            interaction.client,
          );

          await interaction.editReply(
            "✅ Tomaste el control de la partida como supervisor de reemplazo.",
          );
        } catch (err: any) {
          logger.error(
            {
              err,
              lobbyId,
              supervisorId: interaction.user.id,
            },
            "Error handling supervision replace",
          );

          const message =
            `❌ ${
              err?.message ??
              "No se pudo reemplazar al supervisor."
            }`;

          if (
            interaction.deferred ||
            interaction.replied
          ) {
            await interaction
              .editReply(message)
              .catch(() => {});
          } else {
            await interaction
              .reply({
                content: message,
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * QUESTIONNAIRE OPEN
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "q_open_",
        )
      ) {
        const [
          matchId,
          discordId,
        ] = interaction.customId
          .slice(
            "q_open_".length,
          )
          .split("_");

        if (
          matchId &&
          discordId
        ) {
          try {
            const {
              openQuestionnaireModal,
            } = await import(
              "./services/QuestionnaireService"
            );

            await openQuestionnaireModal(
              interaction,
              matchId,
              discordId,
            );
          } catch (err) {
            logger.error(
              { err },
              "Error opening questionnaire modal",
            );

            if (
              !interaction.replied &&
              !interaction.deferred
            ) {
              await interaction
                .reply({
                  content:
                    "❌ Hubo un error al abrir el cuestionario.",
                  ephemeral: true,
                })
                .catch(() => {});
            }
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * PLAY AGAIN
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "play_again_",
        )
      ) {
        const matchId =
          interaction.customId.slice(
            "play_again_".length,
          );

        try {
          const {
            handlePlayAgain,
          } = await import(
            "./services/QuestionnaireService"
          );

          await interaction.deferReply({
            ephemeral: true,
          });

          await handlePlayAgain(
            matchId,
            interaction.user.id,
            interaction.client,
          );

          await interaction.editReply(
            "🎮 ¡Te quedás en el canal para la próxima partida!",
          );
        } catch (err) {
          logger.error(
            { err },
            "Error handling play again",
          );

          if (
            interaction.deferred
          ) {
            await interaction
              .editReply(
                "❌ Hubo un error al procesar la acción.",
              )
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * LEAVE MATCH
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "leave_match_",
        )
      ) {
        const matchId =
          interaction.customId.slice(
            "leave_match_".length,
          );

        try {
          const {
            handleLeaveMatch,
          } = await import(
            "./services/QuestionnaireService"
          );

          await interaction.deferReply({
            ephemeral: true,
          });

          await handleLeaveMatch(
            matchId,
            interaction.user.id,
            interaction.client,
          );

          await interaction.editReply(
            "🚪 Saliste del canal de voz.",
          );
        } catch (err) {
          logger.error(
            { err },
            "Error handling leave match",
          );

          if (
            interaction.deferred
          ) {
            await interaction
              .editReply(
                "❌ Hubo un error al procesar la salida.",
              )
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * FORENSIC
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "forensic_untimeout_",
        ) ||
        interaction.customId.startsWith(
          "forensic_ban_",
        )
      ) {
        const member =
          interaction.member as GuildMember | null;

        if (
          !hasForensicPermission(
            member,
          )
        ) {
          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction.reply({
              content:
                "❌ No tenés los permisos necesarios para interactuar con esta alerta.",
              ephemeral: true,
            });
          }

          return;
        }

        const action =
          interaction.customId.startsWith(
            "forensic_untimeout_",
          )
            ? "untimeout"
            : "ban";

        const prefix =
          action === "untimeout"
            ? "forensic_untimeout_"
            : "forensic_ban_";

        const targetUserId =
          interaction.customId.replace(
            prefix,
            "",
          );

        try {
          const guildMember =
            await interaction.guild?.members
              .fetch(targetUserId)
              .catch(() => null);

          const moderatorName =
            interaction.user.username;

          if (
            action === "untimeout"
          ) {
            if (guildMember) {
              await guildMember.timeout(
                null,
                `Revisado y marcado como seguro por ${moderatorName}`,
              );
            }

            if (
              !interaction.replied &&
              !interaction.deferred
            ) {
              await interaction.update({
                content: `✅ Timeout retirado. <@${targetUserId}> fue marcado como seguro por **${moderatorName}**.`,
                components: [],
              });
            }
          } else {
            if (guildMember) {
              await guildMember.ban({
                reason: `Confirmado como alt/amenaza por ${moderatorName}`,
              });
            }

            if (
              !interaction.replied &&
              !interaction.deferred
            ) {
              await interaction.update({
                content: `🔨 <@${targetUserId}> fue baneado del servidor por **${moderatorName}**.`,
                components: [],
              });
            }
          }
        } catch (err) {
          logger.error(
            { err },
            "Error procesando acción forense sobre el usuario",
          );

          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction
              .reply({
                content:
                  "❌ Hubo un error al ejecutar la acción sobre el usuario.",
                ephemeral: true,
              })
              .catch(() => {});
          } else {
            await interaction
              .followUp({
                content:
                  "❌ Hubo un error al ejecutar la acción sobre el usuario.",
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * HARASSMENT
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "harassment_timeout_",
        ) ||
        interaction.customId.startsWith(
          "harassment_ignore_",
        ) ||
        interaction.customId.startsWith(
          "harassment_confirm_",
        ) ||
        interaction.customId.startsWith(
          "harassment_cancel_",
        )
      ) {
        const member =
          interaction.member as GuildMember | null;

        if (
          !hasForensicPermission(
            member,
          )
        ) {
          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction.reply({
              content:
                "❌ No tenés los permisos necesarios para interactuar con esta alerta.",
              ephemeral: true,
            });
          }

          return;
        }

        const targetUserId =
          interaction.customId
            .split("_")
            .pop();

        if (!targetUserId) return;

        /* ----------------------------------------------------
         * CANCEL
         * ---------------------------------------------------- */

        if (
          interaction.customId.startsWith(
            "harassment_cancel_",
          )
        ) {
          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction.update({
              content: `⚠️ Acción de timeout cancelada por **${interaction.user.username}**.`,
              components: [],
            });
          }

          return;
        }

        /* ----------------------------------------------------
         * TIMEOUT REQUEST
         * ---------------------------------------------------- */

        if (
          interaction.customId.startsWith(
            "harassment_timeout_",
          )
        ) {
          const targetMember =
            await interaction.guild?.members
              .fetch(targetUserId)
              .catch(() => null);

          if (!targetMember) {
            await interaction.reply({
              content:
                "❌ No se pudo encontrar al usuario en el servidor. Es posible que ya no esté acá.",
              ephemeral: true,
            });

            return;
          }

          const moderatorHighestRole =
            member?.roles.highest;

          const targetHighestRole =
            targetMember.roles.highest;

          if (
            interaction.guild
              ?.ownerId !==
            member?.id
          ) {
            if (
              moderatorHighestRole &&
              targetHighestRole &&
              moderatorHighestRole.position <=
                targetHighestRole.position
            ) {
              await interaction.reply({
                content:
                  "❌ **Error de Jerarquía:** No podés sancionar a un usuario con un rol igual o superior al tuyo.",
                ephemeral: true,
              });

              return;
            }
          }

          const confirmRow =
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder()
                .setCustomId(
                  `harassment_confirm_${targetUserId}`,
                )
                .setLabel(
                  "✅ Sí, aplicar timeout (10m)",
                )
                .setStyle(
                  ButtonStyle.Danger,
                ),

              new ButtonBuilder()
                .setCustomId(
                  `harassment_cancel_${targetUserId}`,
                )
                .setLabel(
                  "❌ Cancelar",
                )
                .setStyle(
                  ButtonStyle.Secondary,
                ),
            );

          await interaction.reply({
            content: `⚠️ **CONFIRMACIÓN DE SEGURIDAD** ⚠️\n¿Estás seguro de que querés aplicar un timeout de 10 minutos a <@${targetUserId}>?\nEsta acción se aplica inmediatamente al confirmar.`,
            components: [
              confirmRow,
            ],
            ephemeral: true,
          });

          return;
        }

        /* ----------------------------------------------------
         * TIMEOUT CONFIRM
         * ---------------------------------------------------- */

        if (
          interaction.customId.startsWith(
            "harassment_confirm_",
          )
        ) {
          const moderatorName =
            interaction.user.username;

          try {
            const guildMember =
              await interaction.guild?.members
                .fetch(
                  targetUserId,
                )
                .catch(
                  () => null,
                );

            if (guildMember) {
              await guildMember.timeout(
                10 * 60 * 1000,
                `Timeout por hostigamiento aplicado por ${moderatorName} (Confirmado)`,
              );

              if (
                interaction.message &&
                interaction.message.editable
              ) {
                await interaction.message
                  .edit({
                    content: `✅ **TIMEOUT EJECUTADO**\nEl usuario <@${targetUserId}> recibió un timeout de 10 minutos por **${moderatorName}**.`,
                    components: [],
                  })
                  .catch(() =>
                    logger.warn(
                      "No se pudo editar el mensaje original de alerta",
                    ),
                  );
              }

              await interaction.update({
                content: `✅ Sanción aplicada correctamente a <@${targetUserId}>.`,
                components: [],
              });
            } else {
              await interaction.update({
                content:
                  "❌ El usuario ya no está en el servidor, así que no se pudo aplicar la sanción.",
                components: [],
              });
            }
          } catch (err) {
            logger.error(
              {
                err,
                userId:
                  targetUserId,
              },
              "Error crítico al aplicar timeout confirmado",
            );

            if (
              !interaction.replied &&
              !interaction.deferred
            ) {
              await interaction
                .reply({
                  content:
                    "❌ Hubo un error grave al intentar aplicar el timeout.",
                  ephemeral: true,
                })
                .catch(
                  () => {},
                );
            }
          }

          return;
        }

        /* ----------------------------------------------------
         * IGNORE
         * ---------------------------------------------------- */

        if (
          interaction.customId.startsWith(
            "harassment_ignore_",
          )
        ) {
          const moderatorName =
            interaction.user.username;

          try {
            if (
              !interaction.replied &&
              !interaction.deferred
            ) {
              await interaction.update({
                content: `✅ Alerta de hostigamiento marcada como **resuelta/ignorada** por **${moderatorName}**.`,
                components: [],
              });
            }
          } catch (err) {
            logger.error(
              { err },
              "Error procesando ignorar alerta de hostigamiento",
            );
          }

          return;
        }
      }
    }

    /* ========================================================
     * MODALS
     * ======================================================== */

    if (interaction.isModalSubmit()) {
      /* ------------------------------------------------------
       * POSTULAR REJECTION
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "postular_reject_modal_",
        )
      ) {
        try {
          await handleRejectionModalSubmit(
            interaction,
          );
        } catch (err) {
          logger.error(
            { err },
            "Error handling rejection modal submission",
          );

          if (
            !interaction.replied &&
            !interaction.deferred
          ) {
            await interaction
              .reply({
                content:
                  "Hubo un error al procesar el rechazo.",
                ephemeral: true,
              })
              .catch(() => {});
          }
        }

        return;
      }

      /* ------------------------------------------------------
       * QUESTIONNAIRE FORM
       * ------------------------------------------------------ */

      if (
        interaction.customId.startsWith(
          "q_form_",
        )
      ) {
        const rest =
          interaction.customId.slice(
            "q_form_".length,
          );

        const underscoreIdx =
          rest.indexOf("_");

        if (
          underscoreIdx !== -1
        ) {
          const matchId =
            rest.slice(
              0,
              underscoreIdx,
            );

          const discordId =
            rest.slice(
              underscoreIdx + 1,
            );

          try {
            const {
              recordAnswer,
            } = await import(
              "./services/QuestionnaireService"
            );

            await recordAnswer(
              interaction,
              matchId,
              discordId,
              interaction.client,
            );
          } catch (err) {
            logger.error(
              { err },
              "Error recording questionnaire answer",
            );

            if (
              !interaction.replied &&
              !interaction.deferred
            ) {
              await interaction
                .reply({
                  content:
                    "❌ Hubo un error al registrar tu respuesta.",
                  ephemeral: true,
                })
                .catch(() => {});
            }
          }
        }

        return;
      }

if (interaction.customId === "missions:create") {
  try {
    const { handleCreateMissionModal } = await import(
      "./commands/crearmision"
    );

    await handleCreateMissionModal(interaction);
  } catch (err) {
    logger.error(
      { err },
      "Error al procesar el modal de creación de misiones",
    );

    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: "❌ No se pudo crear la misión.",
        ephemeral: true,
      }).catch(() => {});
    }
  }

  return;
}
      return;
    }

    /* ========================================================
     * SLASH COMMANDS GENERIC
     * ======================================================== */

    if (
      !interaction.isChatInputCommand()
    ) {
      return;
    }

    const command =
      commands.get(
        interaction.commandName,
      );

    if (!command) return;

    try {
      await command.execute(
        interaction,
      );
    } catch (err) {
      logger.error(
        {
          err,
          commandName:
            interaction.commandName,
        },
        "Error executing command",
      );

      const errorMessage = {
        content:
          "Hubo un error al ejecutar este comando.",
        ephemeral: true,
      };

      if (
        interaction.replied ||
        interaction.deferred
      ) {
        await interaction.followUp(
          errorMessage,
        );
      } else {
        await interaction.reply(
          errorMessage,
        );
      }
    }
  },
);

/* ============================================================
 * PREFIX COMMANDS
 * ============================================================ */

client.on(
  Events.MessageCreate,
  async (message) => {
    // Procesar servicio de recompensas de cumpleaños (solo hoy 11 de noviembre)
    await BirthdayRewardService.processMessage(message);

    if (
      message.author.bot ||
      !message.content.startsWith("-")
    ) {
      return;
    }

    const args =
      message.content
        .slice(1)
        .trim()
        .split(/ +/);

    const commandName =
      args
        .shift()
        ?.toLowerCase();

    if (!commandName) return;

    // Alias: -ppt → comando piedrapapeltijera
    const resolvedCommandName =
      commandName === "ppt"
        ? "piedrapapeltijera"
        : commandName;

/* --------------------------------------------------------
     * DARROL / QUITARROL
     * -------------------------------------------------------- */

if (
  commandName === "darrol" ||
  commandName === "quitarrol" ||
  (
    (commandName === "dar" || commandName === "quitar") &&
    args[0]?.toLowerCase() === "rol"
  )
) {
  try {
    const rolesModule = commands.get("rol") as any;

    if (typeof rolesModule?.run === "function") {
      await rolesModule.run(message, args, commandName);
    } else {
      await message.reply(
        "❌ No se pudo cargar el comando de roles."
      );
    }
  } catch (err) {
    console.error(
      "❌ ERROR EN COMANDO DE ROLES POR PREFIJO:",
      err,
    );

    logger.error(
      { err, commandName },
      "Error executing roles command via prefix",
    );

    await message.reply(
      `Hubo un error al ejecutar el comando de roles: \`${err}\``,
    ).catch(() => {});
  }

  return;
}

    /* --------------------------------------------------------
     * CLEAR
     * -------------------------------------------------------- */

    if (commandName === "clear") {
      const clearCommand = commands.get("clear") as any || await import("./commands/clear").catch(() => null);

      try {
        if (typeof clearCommand?.run === "function") {
          await clearCommand.run(message, args);
        } else {
          // Si lo manejas mediante un objeto de comandos por prefijo independiente:
          // Asegúrate de invocar la función run del módulo importado de clear.
          await import("./commands/clear").then((mod) => mod.run(message, args));
        }
      } catch (err) {
        console.error("❌ ERROR EN -clear:", err);
        logger.error({ err, commandName: "clear" }, "Error executing clear via prefix");
        await message.reply(`Hubo un error al ejecutar \`-clear\`: \`${err}\``).catch(() => {});
      }

      return;
    }
    
    /* --------------------------------------------------------
     * LUCKYBOX COLLECT
     * -------------------------------------------------------- */

    if (commandName === "collect") {
      const luckyboxCommand =
        commands.get("luckybox") as any;

      if (!luckyboxCommand) {
        console.error(
          "❌ No se encontró el comando luckybox.",
        );

        return;
      }

      try {
        const subcommand =
          args[0]?.toLowerCase();

        if (args.length > 0 && subcommand !== "collect") {
          await message.reply(
            "❌ Uso incorrecto. Tenés que usar: `-collect`.",
          );

          return;
        }

        const member =
          message.member;

        const fakeInteraction =
          {
            commandName:
              "luckybox",

            user:
              message.author,

            client:
              message.client,

            guild:
              message.guild,

            guildId:
              message.guild?.id,

            member:
              member,

            channel:
              message.channel,

            options: {
              getSubcommand: () =>
                "collect",

              getString: (
                _name: string,
              ) => null,

              getInteger: (
                _name: string,
              ) => null,

              getBoolean: (
                _name: string,
              ) => false,

              getUser: () =>
                message.mentions.users.first() ||
                null,

              getMember: () =>
                message.mentions.members?.first() ||
                null,

              getChannel: () =>
                message.mentions.channels.first() ||
                null,
            },

            replied: false,

            deferred: false,

            isChatInputCommand:
              () => true,

            isCommand:
              () => true,

            async reply(
              options: any,
            ) {
              this.replied =
                true;

              const content =
                typeof options ===
                "string"
                  ? options
                  : options.content;

              return message.reply({
                content,
                embeds:
                  options.embeds ||
                  [],
                components:
                  options.components ||
                  [],
              });
            },

            async followUp(
              options: any,
            ) {
              const content =
                typeof options ===
                "string"
                  ? options
                  : options.content;

              return message.channel.send({
                content,
                embeds:
                  options.embeds ||
                  [],
                components:
                  options.components ||
                  [],
              });
            },

            async deferReply(
              options: any,
            ) {
              this.deferred =
                true;

              return message.channel.send({
                content:
                  "⏳ Procesando...",
                flags:
                  options?.flags,
              });
            },

            async editReply(
              options: any,
            ) {
              this.replied =
                true;

              const content =
                typeof options ===
                "string"
                  ? options
                  : options.content;

              return message.reply({
                content,
                embeds:
                  options.embeds ||
                  [],
                components:
                  options.components ||
                  [],
              });
            },
          };

        await luckyboxCommand.execute(
          fakeInteraction as any,
        );
      } catch (err) {
        console.error(
          "❌ ERROR EN -collect:",
          err,
        );

        logger.error(
          {
            err,
            commandName: "collect",
          },
          "Error executing luckybox collect via prefix",
        );

        await message
          .reply(
            `Hubo un error al ejecutar \`-collect\`: \`${err}\``,
          )
          .catch(() => {});
      }

      return;
    }

    
    /* --------------------------------------------------------
     * ABRIR
     * -------------------------------------------------------- */

    if (
      commandName === "abrir"
    ) {
      const sub =
        args[0]?.toLowerCase();

      if (
        sub !== "temporada" &&
        sub !== "postulaciones"
      ) {
        await message.reply(
          "❌ Uso incorrecto. Tenés que usar: `-abrir temporada` o `-abrir postulaciones`.",
        );

        return;
      }
    }

    const command =
      commands.get(
        resolvedCommandName,
      );

    if (!command) return;

    try {
      const cmdAny =
        command as any;

      /* ------------------------------------------------------
       * COMMAND WITH run()
       * ------------------------------------------------------ */

      if (
        typeof cmdAny.run ===
        "function"
      ) {
        await cmdAny.run(
          message,
          args,
        );

        return;
      }

      /* ------------------------------------------------------
       * FAKE INTERACTION
       * ------------------------------------------------------ */

      const member =
        message.member;

      const fakeInteraction =
        {
          commandName:
            resolvedCommandName,

          user:
            message.author,

          client:
            message.client,

          guild:
            message.guild,

          guildId:
            message.guild?.id,

          member:
            member,

          channel:
            message.channel,

          options: {
            getSubcommand: () => {
              if (
                resolvedCommandName ===
                "temporada"
              ) {
                const sub =
                  args[0]?.toLowerCase();

                return sub ===
                  "info"
                  ? sub
                  : null;
              }

              const firstArg =
                args[0]?.toLowerCase();

              return (
                firstArg ===
                  "temporada" ||
                firstArg ===
                  "postulaciones"
              )
                ? firstArg
                : null;
            },

            getString: (
              name: string,
            ) => {
              if (
                name ===
                  "infraccion" ||
                args.length === 1
              ) {
                return (
                  args.join(
                    " ",
                  ) || null
                );
              }

              const subArgs =
                [...args];

              if (
                resolvedCommandName ===
                "temporada"
              ) {
                subArgs.shift();
              }

              subArgs.shift();

              return (
                subArgs.join(
                  " ",
                ) || null
              );
            },

            getInteger: () => {
              if (
                resolvedCommandName ===
                "temporada"
              ) {
                return (
                  parseInt(
                    args[1],
                  ) || null
                );
              }

              return (
                parseInt(
                  args[0],
                ) || null
              );
            },

            getBoolean: () =>
              args[2] ===
                "true" ||
              args[1] ===
                "true",

            getUser: () =>
              message.mentions.users.first() ||
              null,

            getMember: () =>
              message.mentions.members?.first() ||
              null,

            getChannel: () =>
              message.mentions.channels.first() ||
              null,
          },

          replied: false,

          deferred: false,

          isChatInputCommand:
            () => true,

          isCommand:
            () => true,

          async reply(
            options: any,
          ) {
            this.replied =
              true;

            const content =
              typeof options ===
              "string"
                ? options
                : options.content;

            return message.reply({
              content,
              embeds:
                options.embeds ||
                [],
              components:
                options.components ||
                [],
            });
          },

          async followUp(
            options: any,
          ) {
            const content =
              typeof options ===
              "string"
                ? options
                : options.content;

            return message.channel.send({
              content,
              embeds:
                options.embeds ||
                [],
              components:
                options.components ||
                [],
            });
          },

          async deferReply(
            options: any,
          ) {
            this.deferred =
              true;

            return message.channel.send({
              content:
                "⏳ Procesando...",
              flags:
                options?.flags,
            });
          },

          async editReply(
            options: any,
          ) {
            this.replied =
              true;

            const content =
              typeof options ===
              "string"
                ? options
                : options.content;

            return message.reply({
              content,
              embeds:
                options.embeds ||
                [],
              components:
                options.components ||
                [],
            });
          },
        };

      await command.execute(
        fakeInteraction as any,
      );
    } catch (err) {
      console.error(
        "❌ ERROR CRÍTICO EN COMANDO POR PREFIJO:",
        err,
      );

      if (
        err instanceof Error
      ) {
        console.error(
          "Stack trace:",
          err.stack,
        );
      }

      logger.error(
        {
          err,
          commandName: resolvedCommandName,
        },
        "Error executing command via automatic prefix bridge",
      );

      await message
        .reply(
          `Hubo un error al ejecutar este comando por prefijo: \`${err}\``,
        )
        .catch(() => {});
    }
  },
);

/* ============================================================
 * POSTULADOS ROLE UPDATE
 * ============================================================ */

client.on(
  Events.GuildMemberUpdate,
  async (
    oldMember,
    newMember,
  ) => {
    try {
      await handleBoosterMemberUpdate(oldMember, newMember);
    } catch (err) {
      logger.error(
        { err, userId: newMember.id },
        "Error updating booster points in GuildMemberUpdate",
      );
    }
    const role =
      newMember.guild.roles.cache.get(
        POSTULADOS_ROLE_ID,
      );

    if (!role) return;

    if (
      oldMember.roles.cache.has(
        role.id,
      ) &&
      !newMember.roles.cache.has(
        role.id,
      )
    ) {
      const cooldownKey =
        `${newMember.guild.id}-${newMember.id}`;

      rejectionRegistry.set(
        cooldownKey,
        Date.now(),
      );

      saveCooldowns(
        rejectionRegistry,
      );

      console.log(
        `[EVENTO] Rol con ID ${POSTULADOS_ROLE_ID} quitado a ${newMember.user.username}. Cooldown aplicado.`,
      );
    }
  },
);

/* ============================================================
 * BAN REGISTRY EVENT
 * ============================================================ */

client.on(
  Events.GuildBanAdd,
  async (ban) => {
    try {
      await new Promise(
        (resolve) =>
          setTimeout(
            resolve,
            500,
          ),
      );

      const fetchedLogs =
        await ban.guild.fetchAuditLogs(
          {
            limit: 1,
            type:
              AuditLogEvent.MemberBanAdd,
          },
        );

      const banLog =
        fetchedLogs.entries.first();

      const executor =
        banLog?.executor
          ?.username ??
        "Staff";

      const reason =
        banLog?.reason ??
        ban.reason ??
        "Sin razón especificada";

      banRegistry.set(
        ban.user.id,
        {
          reason,
          timestamp:
            Date.now(),
          moderator:
            executor,
        },
      );

      saveBansRegistry(
        banRegistry,
      );

      logger.info(
        {
          userId:
            ban.user.id,
          username:
            ban.user.username,
        },
        "Usuario baneado registrado en el historial forense",
      );
    } catch (err) {
      logger.error(
        { err },
        "Error al registrar baneo en ForensicRegistry",
      );
    }
  },
);

/* ============================================================
 * FORENSIC MEMBER JOIN
 * ============================================================ */

client.on(
  Events.GuildMemberAdd,
  async (member) => {
    try {
      const {
        ForensicService,
      } = await import(
        "./services/ForensicService"
      );

      const user =
        member.user;

      const previousBan =
        banRegistry.get(
          user.id,
        );

      const evaluation =
        ForensicService.evaluateMember(
          user.id,
          user.username ??
            "Desconocido",
          user.createdAt,
          user.bot
            ? false
            : user.avatar ===
              null,
        );

      if (previousBan) {
        evaluation.riskScore =
          100;

        evaluation.reasons.unshift(
          `🚨 ¡ESTUVO BANEADO ANTES! Razón previa: "${previousBan.reason}"`,
        );
      }

      if (
        evaluation.riskScore >=
          75 ||
        evaluation.isSuspiciousCluster ||
        previousBan
      ) {
        try {
          await member.timeout(
            10 * 60 * 1000,
            "Alerta Forense: Prevención de alt/spam en revisión",
          );
        } catch (err) {
          logger.warn(
            { err },
            "No se pudo aplicar el timeout automático al miembro sospechoso",
          );
        }

        const STAFF_LOG_CHANNEL_ID =
          "1522430713746424001";

        const channel =
          member.guild.channels.cache.get(
            STAFF_LOG_CHANNEL_ID,
          );

        if (
          channel &&
          channel.isTextBased()
        ) {
          const embed =
            new EmbedBuilder()
              .setColor("Red")
              .setTitle(
                "🚨 Alerta Forense: Usuario Sospechoso (Timeout Aplicado)",
              )
              .setDescription(
                "Se detectó una cuenta sospechosa y se le aplicó un **timeout preventivo de 10 minutos** mientras el staff revisa su historial.",
              )
              .addFields(
                {
                  name:
                    "Usuario",
                  value: `<@${evaluation.userId}> (${evaluation.username})`,
                  inline: true,
                },
                {
                  name:
                    "Riesgo Calculado",
                  value: `${evaluation.riskScore}%`,
                  inline: true,
                },
                {
                  name:
                    "Razones",
                  value:
                    evaluation.reasons
                      .map(
                        (r) =>
                          `• ${r}`,
                      )
                      .join(
                        "\n",
                      ),
                },
              )
              .setTimestamp();

          const row =
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder()
                .setCustomId(
                  `forensic_untimeout_${evaluation.userId}`,
                )
                .setLabel(
                  "Quitar Timeout (Seguro)",
                )
                .setStyle(
                  ButtonStyle.Success,
                ),

              new ButtonBuilder()
                .setCustomId(
                  `forensic_ban_${evaluation.userId}`,
                )
                .setLabel(
                  "Confirmar Baneo",
                )
                .setStyle(
                  ButtonStyle.Danger,
                ),
            );

          await channel.send({
            embeds: [embed],
            components: [
              row,
            ],
          });
        }
      }
    } catch (err) {
      logger.error(
        { err },
        "Error handling guildMemberAdd forensic evaluation",
      );
    }
  },
);

/* ============================================================
 * HARASSMENT MONITOR
 * ============================================================ */

client.on(
  Events.MessageCreate,
  async (message) => {
    if (
      message.author.bot ||
      !message.guild
    ) {
      return;
    }

    const mentionedUser =
      message.mentions.users.first();

    if (!mentionedUser) {
      return;
    }

    if (
      mentionedUser.bot ||
      mentionedUser.id ===
        message.author.id
    ) {
      return;
    }

    try {
      const {
        HarassmentService,
      } = await import(
        "./services/HarassmentService"
      );

      const evaluation =
        HarassmentService.evaluateMention(
          message.author.id,
          mentionedUser.id,
        );

      if (
        evaluation &&
        evaluation.isHarassment
      ) {
        const STAFF_LOG_CHANNEL_ID =
          "1522430713746424001";

        const channel =
          message.guild.channels.cache.get(
            STAFF_LOG_CHANNEL_ID,
          );

        if (
          channel &&
          channel.isTextBased()
        ) {
          const embed =
            new EmbedBuilder()
              .setColor("Orange")
              .setTitle(
                "⚠️ Alerta: Posible Hostigamiento por Menciones",
              )
              .setDescription(
                `Se detectó una alta frecuencia de menciones repetidas entre usuarios en <#${message.channel.id}>.`,
              )
              .addFields(
                {
                  name:
                    "Usuario (Agresor)",
                  value: `<@${evaluation.authorId}>`,
                  inline: true,
                },
                {
                  name:
                    "Usuario Mencionado (Objetivo)",
                  value: `<@${evaluation.targetId}>`,
                  inline: true,
                },
                {
                  name:
                    "Menciones registradas",
                  value: `${evaluation.count} veces en 15 minutos o menos`,
                  inline: true,
                },
                {
                  name:
                    "Motivo",
                  value:
                    evaluation.reasons
                      .map(
                        (r) =>
                          `• ${r}`,
                      )
                      .join(
                        "\n",
                      ),
                },
              )
              .setTimestamp();

          const row =
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder()
                .setCustomId(
                  `harassment_timeout_${evaluation.authorId}`,
                )
                .setLabel(
                  "Aplicar Timeout (10m)",
                )
                .setStyle(
                  ButtonStyle.Danger,
                ),

              new ButtonBuilder()
                .setCustomId(
                  `harassment_ignore_${evaluation.authorId}`,
                )
                .setLabel(
                  "Ignorar Alerta",
                )
                .setStyle(
                  ButtonStyle.Secondary,
                ),
            );

          await channel.send({
            embeds: [embed],
            components: [
              row,
            ],
          });
        }
      }
    } catch (err) {
      logger.error(
        { err },
        "Error procesando la evaluación de hostigamiento por menciones",
      );
    }
  },
);

/* ============================================================
 * TRAFFIC MONITOR
 * ============================================================ */

client.on(
  Events.MessageCreate,
  async (message) => {
    try {
      const {
        TrafficMonitorService,
      } = await import(
        "./services/TrafficMonitorService"
      );

      TrafficMonitorService.handleMessage(
        message,
      );
    } catch (err) {
      logger.error(
        { err },
        "Error en TrafficMonitorService",
      );
    }
  },
);

/* ============================================================
 * BOT STARTUP
 * ============================================================ */

async function iniciarBot(): Promise<void> {
  const discordToken = process.env["DISCORD_BOT_TOKEN"];

  if (!discordToken) {
    console.error("❌ Falta el DISCORD_BOT_TOKEN.");
    return;
  }

  console.log("[DEBUG] Configurando manejadores de eventos de red y WS...");

  client.on("error", (error) => {
    console.error("❌ [DISCORD CLIENT ERROR]:", error);
  });

  client.on("shardError", (error, id) => {
    console.error(`❌ [DISCORD SHARD ERROR] Shard ${id}:`, error);
  });

  client.on("warn", (info) => {
    console.warn(`⚠️ [DISCORD WARN]: ${info}`);
  });

  try {
    console.log("[DEBUG] Ejecutando client.login() con reintentos de red...");
    await client.login(discordToken);
    console.log("[DEBUG] ¡client.login() finalizó con éxito!");
  } catch (err) {
    console.error("[DEBUG] ❌ Error crítico en client.login():", err);
    logger.error({ err }, "Discord login failed completely");
  }
}

/* ============================================================
 * GLOBAL COMMAND REGISTRATION
 * ============================================================ */

async function registrarComandosGlobales() {
  const discordToken = process.env["DISCORD_BOT_TOKEN"];
  const clientId = process.env["DISCORD_CLIENT_ID"];

  if (!discordToken || !clientId) {
    console.warn("⚠️ Faltan credenciales para registrar los comandos globales automáticamente.");
    return;
  }

  try {
    const rest = new REST().setToken(discordToken);
    const body = Array.from(commands.values()).map((c) => c.data.toJSON());
    console.log(
  "📋 Comandos enviados:",
  body.map((command) => command.name).join(", "),
);

    await rest.put(Routes.applicationCommands(clientId), { body });
    console.log("✅ Comandos registrados correctamente en Discord.");
  } catch (err) {
    console.error("❌ Error registrando comandos:", err);
    logger.error({ err }, "Error registering Discord commands");
  }
}

client.once(Events.ClientReady, async () => {
  await registrarComandosGlobales();
});

/* ============================================================
 * GLOBAL ERROR PROTECTION
 * ============================================================ */

process.on("uncaughtException", (err) => {
  console.error("❌ UNCAUGHT EXCEPTION:", err);
  logger.error({ err }, "Uncaught exception");
});

process.on("unhandledRejection", (reason) => {
  console.error("❌ UNHANDLED REJECTION:", reason);
  logger.error({ reason }, "Unhandled promise rejection");
});

/* ============================================================
 * GRACEFUL SHUTDOWN
 * ============================================================ */

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(
    `⚠️ ${signal} recibido. Cerrando conexiones...`,
  );

  // Cerrar servidor HTTP
  server.close(() => {
    console.log("✅ Servidor HTTP cerrado.");
  });

  // Desconectar Discord
  if (client.isReady()) {
    client.destroy();
    console.log("✅ Cliente de Discord desconectado.");
  }
}

process.on("SIGTERM", () => {
  shutdown("SIGTERM");
});

process.on("SIGINT", () => {
  shutdown("SIGINT");
});

process.on("SIGINT", () => {
  console.log("⚠️ SIGINT recibido. Cerrando conexiones...");
  server.close(() => {
    console.log("✅ Servidor HTTP cerrado.");
  });

  if (client.isReady()) {
    client.destroy();
  }
});

/* ============================================================
 * START
 * ============================================================ */

iniciarBot().catch((err) => {
  console.error("[DEBUG] Error crítico en la inicialización:", err);
  logger.error({ err }, "Critical initialization error");
});
