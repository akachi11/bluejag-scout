import { runScout } from "./scout.js";
import { initDb, addInfluencer, getActiveInfluencers, getStats, getDb } from "./database.js";
import { markInteracted, markSkipped, teachSkipPattern, teachGymKeyword, getLearningSummary } from "./feedback.js";

const args = process.argv.slice(2);
const command = args[0];

async function main() {
  await initDb();
  switch (command) {
    case "run":
      await runScout();
      break;

    case "login": {
      const { manualLogin } = await import("./scraper.js");
      await manualLogin();
      break;
    }

    case "add": {
      const username = args[1]?.replace("@", "");
      if (!username) {
        console.log("Usage: npx tsx src/index.ts add <username>");
        break;
      }
      addInfluencer(username);
      console.log(`Added @${username} to influencer list.`);
      break;
    }

    case "list": {
      const influencers = getActiveInfluencers();
      console.log(`\nInfluencers (${influencers.length}):`);
      influencers.forEach((u) => console.log(`  @${u}`));
      break;
    }

    case "stats": {
      const stats = getStats();
      console.log("\n📊 BlueJag Scout Stats:");
      console.log(`  Fans in database: ${stats.totalFans}`);
      console.log(`  Gym posts found: ${stats.totalPosts}`);
      console.log(`  Fans surfaced: ${stats.surfacedFans}`);
      console.log(`  Posts interacted: ${stats.interactedPosts}`);
      console.log(`  Total runs: ${stats.totalRuns}`);
      console.log(getLearningSummary());
      break;
    }

    case "done": {
      const postId = args[1];
      if (!postId) {
        console.log("Usage: npx tsx src/index.ts done <post_id>");
        break;
      }
      markInteracted(postId);
      console.log(`Marked post ${postId} as interacted. Quality scores adjusted.`);
      break;
    }

    case "skip": {
      const username = args[1]?.replace("@", "");
      const reason = args.slice(2).join(" ") || "manual skip";
      if (!username) {
        console.log("Usage: npx tsx src/index.ts skip <username> [reason]");
        break;
      }
      markSkipped(username, reason);
      console.log(`Skipped @${username} (${reason}). Similar accounts deprioritized.`);
      break;
    }

    case "teach-skip": {
      const pattern = args[1];
      if (!pattern) {
        console.log("Usage: npx tsx src/index.ts teach-skip <pattern>");
        console.log("Example: npx tsx src/index.ts teach-skip 'supplement brand'");
        break;
      }
      teachSkipPattern(pattern);
      break;
    }

    case "teach-gym": {
      const keyword = args[1];
      if (!keyword) {
        console.log("Usage: npx tsx src/index.ts teach-gym <keyword>");
        console.log("Example: npx tsx src/index.ts teach-gym 'calisthenics'");
        break;
      }
      teachGymKeyword(keyword);
      break;
    }

    case "pending": {
      const db = getDb();
      const stmt = db.prepare(`
        SELECT f.username, f.follower_count, f.discovered_via, f.quality_score,
          (SELECT COUNT(*) FROM posts p WHERE p.fan_username = f.username AND p.is_gym_related = 1 AND p.interacted = 0) as gym_posts
        FROM fans f
        WHERE f.times_surfaced > 0 AND f.skipped = 0
          AND EXISTS (SELECT 1 FROM posts p WHERE p.fan_username = f.username AND p.is_gym_related = 1 AND p.interacted = 0)
        ORDER BY f.quality_score DESC
        LIMIT 20
      `);
      const pending: any[] = [];
      while (stmt.step()) pending.push(stmt.getAsObject());
      stmt.free();

      console.log(`\n📋 Pending interactions (${pending.length} fans):`);
      for (const f of pending) {
        console.log(`  @${f.username} — ${f.follower_count} followers, ${f.gym_posts} posts left (via @${f.discovered_via}) [${Math.round((f.quality_score as number) * 100)}%]`);
      }
      break;
    }

    default:
      console.log(`
BlueJag Scout — Instagram Fan Discovery for BlueJag

COMMANDS:
  login                      Open a browser to log in manually (for 2FA accounts)
  run                        Run the scout (scan influencers, find fans, send to Discord)
  add <username>             Add an influencer to monitor
  list                       List all monitored influencers
  stats                      Show stats and learning summary
  pending                    Show fans with posts still to interact with

FEEDBACK (makes the bot smarter):
  done <post_id>             Mark a post as interacted with
  skip <username> [reason]   Skip a fan (adjusts future scoring)
  teach-skip <pattern>       Teach: skip accounts with this in their bio
  teach-gym <keyword>        Teach: this keyword means gym content

EXAMPLES:
  npx tsx src/index.ts add cbum
  npx tsx src/index.ts add davidlaid
  npx tsx src/index.ts run
  npx tsx src/index.ts done CxYzAbC1234
  npx tsx src/index.ts skip some_brand "competitor brand"
  npx tsx src/index.ts teach-skip "fitness apparel"
  npx tsx src/index.ts teach-gym "calisthenics"
      `);
  }
}

main().catch(console.error);
