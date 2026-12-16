import dotenv from "dotenv";
dotenv.config();

const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL!;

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
  const qualityBar = "█".repeat(Math.round(fan.qualityScore * 10)) +
    "░".repeat(10 - Math.round(fan.qualityScore * 10));

  const postsText = fan.posts
    .map((p, i) => {
      const typeLabel = formatPostType(p.postType);
      const likes = p.likesCount ? ` (${p.likesCount} likes)` : "";
      const caption = p.caption.length > 100 ? p.caption.slice(0, 100) + "..." : p.caption;
      return `**${i + 1}.** ${typeLabel}${likes}\n${caption}\n🔗 ${p.url}`;
    })
    .join("\n\n");

  const embed = {
    embeds: [
      {
        title: `🏋️ @${fan.username}`,
        url: `https://www.instagram.com/${fan.username}/`,
        description: [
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
          .join("\n"),
        color: 0x1e90ff,
        timestamp: new Date().toISOString(),
      },
    ],
  };

  const res = await fetch(WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(embed),
  });

  if (!res.ok) {
    console.error(`Discord webhook failed: ${res.status} ${await res.text()}`);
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
}) {
  const embed = {
    embeds: [
      {
        title: "📊 BlueJag Scout — Run Complete",
        description: [
          `**Influencer scanned:** @${stats.influencerScanned}`,
          `**New fans found:** ${stats.fansFound}`,
          `**Fans sent to you:** ${stats.fansSurfaced}`,
          `**Posts to engage with:** ${stats.postsSurfaced}`,
          "",
          `**All-time stats:**`,
          `Fans in database: ${stats.totalFansInDb}`,
          `Posts interacted with: ${stats.totalInteracted}`,
          `Run time: ${Math.round(stats.runTime / 1000)}s`,
        ].join("\n"),
        color: 0x2ecc71,
        timestamp: new Date().toISOString(),
      },
    ],
  };

  await fetch(WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(embed),
  });
}

export async function sendError(message: string) {
  await fetch(WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      embeds: [
        {
          title: "⚠️ BlueJag Scout — Error",
          description: message,
          color: 0xe74c3c,
          timestamp: new Date().toISOString(),
        },
      ],
    }),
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
