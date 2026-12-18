import {
  Client,
  GatewayIntentBits,
  Events,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  TextChannel,
  MessageFlags,
} from "discord.js";
import { processEngaged, processNotRelevant, processGreatFind } from "./learning.js";
import { setBotChannel } from "./discord.js";
import dotenv from "dotenv";

dotenv.config();

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

client.once(Events.ClientReady, async (c) => {
  console.log(`Discord bot ready as ${c.user.tag}`);
  const channelId = process.env.DISCORD_CHANNEL_ID;
  if (channelId) {
    try {
      const channel = await c.channels.fetch(channelId);
      if (channel?.isTextBased()) {
        setBotChannel(channel as TextChannel);
        console.log(`Sending to #${(channel as TextChannel).name}`);
      }
    } catch (e: any) {
      console.error(`Could not fetch channel ${channelId}: ${e.message}`);
    }
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isButton()) {
      const colonIdx = interaction.customId.indexOf(":");
      if (colonIdx === -1) return;
      const action = interaction.customId.slice(0, colonIdx);
      const username = interaction.customId.slice(colonIdx + 1);

      switch (action) {
        case "engaged":
          processEngaged(username);
          await interaction.reply({
            content: `✅ Marked @${username} as engaged. Quality boosted and similar fans promoted.`,
            flags: [MessageFlags.Ephemeral],
          });
          break;

        case "not_relevant": {
          const reasonRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId(`reason:${username}`)
              .setPlaceholder("Why is this not relevant?")
              .addOptions(
                { label: "Wrong Niche", value: "wrong_niche", description: "Not fitness/gym related" },
                { label: "Clothing/Gymwear Brand", value: "clothing_brand", description: "Sells gymwear or clothing" },
                { label: "Supplement Brand", value: "supplement_brand", description: "Sells supplements" },
                { label: "Too Big (Influencer)", value: "too_big", description: "Too many followers to engage with us" },
                { label: "Inactive Account", value: "inactive", description: "Hasn't posted recently" },
                { label: "Other", value: "other", description: "Type a custom reason" },
              )
          );
          await interaction.reply({
            content: `Why is @${username} not relevant?`,
            components: [reasonRow],
            flags: [MessageFlags.Ephemeral],
          });
          break;
        }

        case "great_find":
          processGreatFind(username);
          await interaction.reply({
            content: `⭐ @${username} marked as a great find! Learning what makes this account ideal.`,
            flags: [MessageFlags.Ephemeral],
          });
          break;
      }
    }

    if (interaction.isStringSelectMenu()) {
      const colonIdx = interaction.customId.indexOf(":");
      if (colonIdx === -1) return;
      const username = interaction.customId.slice(colonIdx + 1);
      const reason = interaction.values[0];

      if (reason === "other") {
        const modal = new ModalBuilder()
          .setCustomId(`custom_reason:${username}`)
          .setTitle(`Skip @${username}`)
          .addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder()
                .setCustomId("reason_text")
                .setLabel("Why should we skip accounts like this?")
                .setStyle(TextInputStyle.Short)
                .setPlaceholder('e.g. "sells supplements"')
                .setRequired(true)
            )
          );
        await interaction.showModal(modal);
        return;
      }

      const labels: Record<string, string> = {
        wrong_niche: "Wrong Niche",
        clothing_brand: "Clothing Brand",
        supplement_brand: "Supplement Brand",
        too_big: "Too Big",
        inactive: "Inactive",
      };

      processNotRelevant(username, reason);
      await interaction.update({
        content: `❌ @${username} skipped: ${labels[reason]}. Learning to avoid similar accounts.`,
        components: [],
      });
    }

    if (interaction.isModalSubmit()) {
      const colonIdx = interaction.customId.indexOf(":");
      if (colonIdx === -1) return;
      const username = interaction.customId.slice(colonIdx + 1);
      const reason = interaction.fields.getTextInputValue("reason_text");

      processNotRelevant(username, reason);
      await interaction.reply({
        content: `❌ @${username} skipped: "${reason}". Learning to avoid similar accounts.`,
        flags: [MessageFlags.Ephemeral],
      });
    }
  } catch (e: any) {
    if (e.code === 10062) return; // Unknown interaction — button from a previous session, ignore
    console.error("Interaction error:", e.message);
    try {
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: "Something went wrong processing that.", flags: [MessageFlags.Ephemeral] });
      }
    } catch {}
  }
});

export function getDiscordClient() {
  return client;
}

export async function startBot(): Promise<void> {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) {
    console.log("No DISCORD_BOT_TOKEN in .env — running without bot (no feedback buttons).");
    return;
  }
  const channelId = process.env.DISCORD_CHANNEL_ID;
  if (!channelId) {
    console.log("No DISCORD_CHANNEL_ID in .env — running without bot (no feedback buttons).");
    return;
  }
  await client.login(token);
}

export function isBotRunning(): boolean {
  return client.isReady();
}
