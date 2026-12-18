import {
  TextChannel,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import dotenv from "dotenv";

dotenv.config();

const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL!;
let botChannel: TextChannel | null = null;
let logChannel: TextChannel | null = null;

export function setBotChannel(channel: TextChannel) {
  botChannel = channel;
}

export function setLogChannel(channel: TextChannel) {
  logChannel = channel;
}

async function sendToLog(embed: { title: string; description: string; color: number }) {
  const target = logChannel || botChannel;
  if (target) {
    const e = new EmbedBuilder()
      .setTitle(embed.title)
      .setDescription(embed.description)
      .setColor(embed.color)
      .setTimestamp();
    await target.send({ embeds: [e] });
  }
}

interface FanReport {
  username: string;
  followerCount: number;
  bio: string;
  discoveredVia: string;
  qualityScore: number;
  posts: Array<{
    url: string;
    caption: string;
    postType: string;
    likesCount?: number;
  }>;
}

export async function sendFanToDiscord(fan: FanReport) {
  const qualityBar =
    "█".repeat(Math.round(fan.qualityScore * 10)) +
    "░".repeat(10 - Math.round(fan.qualityScore * 10));

  const postsText = fan.posts
    .map((p, i) => {
      const typeLabel = formatPostType(p.postType);
      const likes = p.likesCount ? ` (${p.likesCount} likes)` : "";
      const caption =
        p.caption.length > 100 ? p.caption.slice(0, 100) + "..." : p.caption;
      return `**${i + 1}.** ${typeLabel}${likes}\n${caption}\n🔗 ${p.url}`;
    })
    .join("\n\n");

  const description = [
    `**Followers:** ${formatNumber(fan.followerCount)}`,
    `**Found via:** @${fan.discoveredVia}'s comments`,
    `**Quality:** ${qualityBar} ${Math.round(fan.qualityScore * 100)}%`,
    fan.bio ? `**Bio:** ${fan.bio.slice(0, 150)}` : "",
    "",
    "━━━ **Posts to engage with** ━━━",
    "",
    postsText,
  ]
    .filter(Boolean)
    .join("\n");

  if (botChannel) {
    const embed = new EmbedBuilder()
      .setTitle(`🏋️ @${fan.username}`)
      .setURL(`https://www.instagram.com/${fan.username}/`)
      .setDescription(description)
      .setColor(0x1e90ff)
      .setTimestamp();

    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`engaged:${fan.username}`)
        .setLabel("Engaged")
        .setEmoji("✅")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`not_relevant:${fan.username}`)
        .setLabel("Not Relevant")
        .setEmoji("❌")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`great_find:${fan.username}`)
        .setLabel("Great Find")
        .setEmoji("⭐")
        .setStyle(ButtonStyle.Primary)
    );

    await botChannel.send({ embeds: [embed], components: [buttons] });
  } else {
    await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        embeds: [
          {
            title: `🏋️ @${fan.username}`,
            url: `https://www.instagram.com/${fan.username}/`,
            description,
            color: 0x1e90ff,
            timestamp: new Date().toISOString(),
          },
        ],
      }),
    });
  }
}

export async function sendRunSummary(stats: {
  fansFound: number;
  fansSurfaced: number;
  postsSurfaced: number;
  influencerScanned: string;
  totalFansInDb: number;
  totalInteracted: number;
  runTime: number;
  consistentChecked?: number;
  resurfaced?: number;
}) {
  const lines = [
    `**Influencer scanned:** @${stats.influencerScanned}`,
    `**New fans found:** ${stats.fansFound}`,
    `**Fans sent to you:** ${stats.fansSurfaced}`,
    `**Posts to engage with:** ${stats.postsSurfaced}`,
  ];

  if (stats.consistentChecked && stats.consistentChecked > 0) {
    lines.push(`**Consistent fans re-checked:** ${stats.consistentChecked}`);
  }
  if (stats.resurfaced && stats.resurfaced > 0) {
    lines.push(`**Fans resurfaced with new posts:** ${stats.resurfaced}`);
  }

  lines.push(
    "",
    "**All-time stats:**",
    `Fans in database: ${stats.totalFansInDb}`,
    `Posts interacted with: ${stats.totalInteracted}`,
    `Run time: ${Math.round(stats.runTime / 1000)}s`
  );

  const embedData = {
    title: "📊 BlueJag Scout — Run Complete",
    description: lines.join("\n"),
    color: 0x2ecc71,
    timestamp: new Date().toISOString(),
  };

  const target = logChannel || botChannel;
  if (target) {
    const embed = new EmbedBuilder()
      .setTitle(embedData.title)
      .setDescription(embedData.description)
      .setColor(embedData.color)
      .setTimestamp();
    await target.send({ embeds: [embed] });
  } else {
    await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embeds: [embedData] }),
    });
  }
}

export async function sendError(message: string) {
  await sendToLog({
    title: "⚠️ BlueJag Scout — Error",
    description: message,
    color: 0xe74c3c,
  });
}

export async function sendFeedbackLog(action: string, username: string, reason?: string) {
  const labels: Record<string, { emoji: string; text: string; color: number }> = {
    engaged: { emoji: "✅", text: "Engaged", color: 0x2ecc71 },
    great_find: { emoji: "⭐", text: "Great Find", color: 0xf1c40f },
    not_relevant: { emoji: "❌", text: "Not Relevant", color: 0xe74c3c },
  };
  const info = labels[action] || { emoji: "❓", text: action, color: 0x95a5a6 };
  const desc = reason
    ? `${info.emoji} **@${username}** — ${info.text}: ${reason}`
    : `${info.emoji} **@${username}** — ${info.text}`;
  await sendToLog({ title: "Feedback", description: desc, color: info.color });
}

export async function sendLearningSummary(summaryText: string) {
  await sendToLog({
    title: "📚 BlueJag Scout — Weekly Learning Report",
    description: summaryText,
    color: 0x9b59b6,
  });
}

function formatPostType(type: string): string {
  const labels: Record<string, string> = {
    pr: "🏆 PR / Lift",
    transformation: "📈 Transformation",
    gym_setup: "🏠 Gym Setup",
    tutorial: "📝 Tutorial",
    nutrition: "🍗 Nutrition",
    general_gym: "💪 Gym Post",
  };
  return labels[type] || "💪 Gym Post";
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "K";
  return n.toString();
}
