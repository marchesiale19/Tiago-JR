
import {
  SlashCommandBuilder,
  EmbedBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";

export const data = new SlashCommandBuilder()
  .setName("presencia")
  .setDescription("Consulta el estado y las actividades de un miembro.")
  .addUserOption((option) =>
    option
      .setName("usuario")
      .setDescription("Miembro cuya presencia quieres consultar.")
      .setRequired(false),
  );

export async function execute(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guild) {
    await interaction.reply({
      content: "Este comando solo puede utilizarse dentro de un servidor.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply();

  const user = interaction.options.getUser("usuario") ?? interaction.user;

  const member = await interaction.guild.members
    .fetch(user.id)
    .catch(() => null);

  if (!member) {
    await interaction.editReply({
      content: "No pude encontrar a ese miembro en el servidor.",
    });
    return;
  }

  const presence = member.presence;

  const statusLabels: Record<string, string> = {
    online: "🟢 En línea",
    idle: "🌙 Ausente",
    dnd: "⛔ No molestar",
    offline: "⚫ Desconectado",
  };

  const status = presence?.status ?? "offline";

  const activities = presence?.activities.length
    ? presence.activities
        .map((activity) => {
          const typeLabels: Record<number, string> = {
            0: "Jugando",
            1: "Transmitiendo",
            2: "Escuchando",
            3: "Viendo",
            4: "Personalizado",
            5: "Compitiendo",
          };

          const type = typeLabels[activity.type] ?? "Actividad";

          return `• **${type}:** ${activity.name}${
            activity.details ? `\n  ${activity.details}` : ""
          }`;
        })
        .join("\n\n")
    : "No hay actividades disponibles.";

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({
      name: `Presencia de ${user.username}`,
      iconURL: user.displayAvatarURL(),
    })
    .addFields(
      {
        name: "Estado",
        value: statusLabels[status] ?? "Desconocido",
        inline: true,
      },
      {
        name: "Actividades",
        value: activities.slice(0, 1024),
        inline: false,
      },
    )
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}
