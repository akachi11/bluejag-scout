import {
  getDb,
  getFilterRules,
  recordInteraction,
  updateQualityScore,
  skipFan,
  addFilterRule,
  saveDb,
} from "./database.js";

/**
 * The learning system works like this:
 *
 * 1. You interact with fans in Discord using the CLI commands below
 * 2. The bot adjusts quality scores based on your feedback
 * 3. Fans similar to ones you engage with get boosted
 * 4. Fans similar to ones you skip get deprioritized
 * 5. New filter rules get added from patterns you flag
 *
 * Over time, the bot learns:
 * - What follower range you actually engage with
 * - What bio keywords correlate with fans you like
 * - What account types to skip
 * - Which influencers produce the best fans
 */

export function markInteracted(postId: string) {
  recordInteraction(postId);
  boostFanFromPost(postId);
}

export function markSkipped(username: string, reason: string) {
  skipFan(username, reason);
  penalizeSimilar(username, reason);
}

export function teachSkipPattern(pattern: string, ruleType: string = "brand_keyword") {
  addFilterRule(ruleType, pattern, "skip", "user_feedback");
  console.log(`Learned new rule: skip accounts with "${pattern}" in ${ruleType === "brand_keyword" ? "bio" : "posts"}`);
}

export function teachGymKeyword(keyword: string) {
  addFilterRule("gym_keyword", keyword.toLowerCase(), "include", "user_feedback");
  console.log(`Learned new gym keyword: "${keyword}"`);
}

function qOne(sql: string, params: any[] = []): any | null {
  const d = getDb();
  const stmt = d.prepare(sql);
  if (params.length) stmt.bind(params);
  if (stmt.step()) { const r = stmt.getAsObject(); stmt.free(); return r; }
  stmt.free();
  return null;
}

function boostFanFromPost(postId: string) {
  const post = qOne("SELECT fan_username FROM posts WHERE post_id = ?", [postId]);
  if (!post) return;

  const fan = qOne("SELECT * FROM fans WHERE username = ?", [post.fan_username]);
  if (!fan) return;

  const newScore = Math.min(1, (fan.quality_score ?? 0.5) + 0.1);
  updateQualityScore(fan.username, newScore);

  boostSimilarFans(fan);
}

function boostSimilarFans(fan: any) {
  const db = getDb();
  const followerMin = Math.round((fan.follower_count ?? 0) * 0.5);
  const followerMax = Math.round((fan.follower_count ?? 0) * 2);

  db.run(
    `UPDATE fans SET quality_score = MIN(1, quality_score + 0.03)
     WHERE username != ? AND follower_count BETWEEN ? AND ? AND discovered_via = ? AND skipped = 0`,
    [fan.username, followerMin, followerMax, fan.discovered_via]
  );
  saveDb();
}

function penalizeSimilar(username: string, reason: string) {
  const fan = qOne("SELECT * FROM fans WHERE username = ?", [username]);
  if (!fan) return;

  if (reason.includes("not relevant") || reason.includes("wrong niche")) {
    const db = getDb();
    db.run(
      `UPDATE fans SET quality_score = MAX(0, quality_score - 0.05)
       WHERE discovered_via = ? AND username != ? AND times_surfaced = 0`,
      [fan.discovered_via, username]
    );
    saveDb();
  }
}

export function getLearningSummary(): string {
  const rulesCount = getFilterRules().filter((r) => r.learned_from === "user_feedback").length;

  const interacted = qOne("SELECT COUNT(*) as c FROM posts WHERE interacted = 1");
  const skippedFans = qOne("SELECT COUNT(*) as c FROM fans WHERE skipped = 1");
  const bestInfluencer = qOne(`
    SELECT discovered_via, AVG(quality_score) as avg_score, COUNT(*) as fan_count
    FROM fans WHERE times_interacted > 0
    GROUP BY discovered_via ORDER BY avg_score DESC LIMIT 1
  `);
  const idealRange = qOne(`
    SELECT MIN(follower_count) as min_f, MAX(follower_count) as max_f, AVG(follower_count) as avg_f
    FROM fans WHERE times_interacted > 0
  `);

  let summary = `📚 Learning Summary:\n`;
  summary += `  Rules learned from your feedback: ${rulesCount}\n`;
  summary += `  Posts you've interacted with: ${interacted?.c ?? 0}\n`;
  summary += `  Fans you've skipped: ${skippedFans?.c ?? 0}\n`;

  if (bestInfluencer) {
    summary += `  Best influencer for fans: @${bestInfluencer.discovered_via} (${bestInfluencer.fan_count} engaged fans)\n`;
  }

  if (idealRange && idealRange.avg_f) {
    summary += `  Your ideal fan range: ${idealRange.min_f}-${idealRange.max_f} followers (avg ${Math.round(idealRange.avg_f)})\n`;
  }

  return summary;
}
