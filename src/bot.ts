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
  EmbedBuilder,
} from "discord.js";
import { processEngaged, processNotRelevant, processGreatFind } from "./learning.js";
import { setBotChannel, setLogChannel, sendFeedbackLog } from "./discord.js";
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
        console.log(`Sending fans to #${(channel as TextChannel).name}`);
      }
    } catch (e: any) {
      console.error(`Could not fetch channel ${channelId}: ${e.message}`);
    }
  }

  const logChannelId = process.env.DISCORD_LOG_CHANNEL_ID;
  if (logChannelId) {
    try {
      const channel = await c.channels.fetch(logChannelId);
      if (channel?.isTextBased()) {
        setLogChannel(channel as TextChannel);
        console.log(`Sending logs to #${(channel as TextChannel).name}`);
      }
    } catch (e: any) {
      console.error(`Could not fetch log channel ${logChannelId}: ${e.message}`);
    }
  }
});

function disabledButtons(username: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`engaged:${username}`)
      .setLabel("Engaged")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`not_relevant:${username}`)
      .setLabel("Not Relevant")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`great_find:${username}`)
      .setLabel("Great Find")
      .setEmoji("⭐")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(true),
  );
}

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isButton()) {
      await interaction.deferUpdate();

      const colonIdx = interaction.customId.indexOf(":");
      if (colonIdx === -1) return;
      const action = interaction.customId.slice(0, colonIdx);
      const username = interaction.customId.slice(colonIdx + 1);

      const originalEmbed = interaction.message.embeds[0];
      if (!originalEmbed) return;

      switch (action) {
        case "engaged": {
          processEngaged(username);
          const updated = EmbedBuilder.from(originalEmbed)
            .setColor(0x2ecc71)
            .setFooter({ text: "✅ Engaged — quality boosted" });
          await interaction.message.edit({
            embeds: [updated],
            components: [disabledButtons(username)],
          });
          sendFeedbackLog("engaged", username);
          break;
        }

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
          await interaction.followUp({
            content: `Why is @${username} not relevant?`,
            components: [reasonRow],
            flags: [MessageFlags.Ephemeral],
          });
          break;
        }

        case "great_find": {
          processGreatFind(username);
          const updated = EmbedBuilder.from(originalEmbed)
            .setColor(0xf1c40f)
            .setFooter({ text: "⭐ Great Find — learning ideal patterns" });
          await interaction.message.edit({
            embeds: [updated],
            components: [disabledButtons(username)],
          });
          sendFeedbackLog("great_find", username);
          break;
        }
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
        content: `❌ @${username} skipped: ${labels[reason]}`,
        components: [],
      });
      sendFeedbackLog("not_relevant", username, labels[reason]);

      // Update the original fan card
      const channel = interaction.message.channel as TextChannel;
      try {
        const messages = await channel.messages.fetch({ limit: 50 });
        const fanMsg = messages.find(
          (m) => m.author.id === interaction.client.user!.id
            && m.embeds[0]?.title?.includes(`@${username}`)
        );
        if (fanMsg) {
          const updated = EmbedBuilder.from(fanMsg.embeds[0])
            .setColor(0xe74c3c)
            .setFooter({ text: `❌ Skipped — ${labels[reason]}` });
          await fanMsg.edit({
            embeds: [updated],
            components: [disabledButtons(username)],
          });
        }
      } catch {}
    }

    if (interaction.isModalSubmit()) {
      const colonIdx = interaction.customId.indexOf(":");
      if (colonIdx === -1) return;
      const username = interaction.customId.slice(colonIdx + 1);
      const reason = interaction.fields.getTextInputValue("reason_text");

      processNotRelevant(username, reason);
      await interaction.reply({
        content: `❌ @${username} skipped: "${reason}"`,
        flags: [MessageFlags.Ephemeral],
      });
      sendFeedbackLog("not_relevant", username, reason);

      // Update the original fan card
      const channel = interaction.channel as TextChannel;
      if (channel) {
        try {
          const messages = await channel.messages.fetch({ limit: 50 });
          const fanMsg = messages.find(
            (m) => m.author.id === interaction.client.user!.id
              && m.embeds[0]?.title?.includes(`@${username}`)
          );
          if (fanMsg) {
            const updated = EmbedBuilder.from(fanMsg.embeds[0])
              .setColor(0xe74c3c)
              .setFooter({ text: `❌ Skipped — ${reason}` });
            await fanMsg.edit({
              embeds: [updated],
              components: [disabledButtons(username)],
            });
          }
        } catch {}
      }
    }
  } catch (e: any) {
    if (e.code === 10062) return;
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

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await client.login(token);
      return;
    } catch (e: any) {
      if (attempt === 5) throw e;
      const wait = attempt * 5;
      console.log(`Discord connect failed (attempt ${attempt}/5): ${e.message}. Retrying in ${wait}s...`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
}

export function isBotRunning(): boolean {
  return client.isReady();
}
