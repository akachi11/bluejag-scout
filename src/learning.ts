import {
  getFan,
  getOrCreateLearningRule,
  getAllLearningRules,
  reinforceLearningRule,
  logFeedback,
  updateQualityScore,
  skipFan,
  saveDb,
  getDb,
  logAutoSkip,
  undoAutoSkips,
  deleteLearningRule,
  decayLearningRules,
  getFeedbackStats,
} from "./database.js";
import { isGymRelated } from "./filter.js";

function getFollowerBucket(count: number): string {
  if (count < 500) return "under_500";
  if (count < 5000) return "500_to_5k";
  if (count < 50000) return "5k_to_50k";
  return "over_50k";
}

function extractBioPhrases(bio: string): string[] {
  if (!bio) return [];
  const lower = bio.toLowerCase();
  const phrases: string[] = [];
  const words = lower.split(/[\s|•·,]+/).filter((w) => w.length > 3);
  for (const word of words) {
    if (!["this", "that", "with", "from", "have", "been", "just", "your", "more", "also", "they", "than", "them", "will", "what"].includes(word)) {
      phrases.push(word);
    }
  }
  return phrases;
}

export function processEngaged(username: string) {
  logFeedback(username, "engaged");
  const fan = getFan(username);
  if (!fan) return;

  const newScore = Math.min(1, (fan.quality_score ?? 0.5) + 0.1);
  updateQualityScore(username, newScore);

  if (fan.follower_count) {
    getOrCreateLearningRule("positive_range", getFollowerBucket(fan.follower_count), 0.05);
  }
  if (fan.discovered_via) {
    getOrCreateLearningRule("positive_source", fan.discovered_via.toLowerCase(), 0.03);
  }

  const bioPhrases = extractBioPhrases(fan.bio ?? "");
  for (const phrase of bioPhrases) {
    if (isGymRelated(phrase)) {
      getOrCreateLearningRule("positive_bio", phrase, 0.03);
    }
  }

  boostSimilarFans(fan);
}

export function processNotRelevant(username: string, reason: string) {
  logFeedback(username, "not_relevant", reason);
  skipFan(username, reason);
  const fan = getFan(username);
  if (!fan) return;

  switch (reason) {
    case "wrong_niche": {
      const phrases = extractBioPhrases(fan.bio ?? "");
      for (const phrase of phrases) {
        if (!isGymRelated(phrase)) {
          getOrCreateLearningRule("niche_skip", phrase, -0.08);
        }
      }
      break;
    }
    case "clothing_brand":
    case "supplement_brand": {
      const phrases = extractBioPhrases(fan.bio ?? "");
      for (const phrase of phrases) {
        getOrCreateLearningRule("brand_bio", phrase, -0.1);
      }
      if (fan.follower_count && fan.follower_count > 10000) {
        getOrCreateLearningRule("brand_range", getFollowerBucket(fan.follower_count), -0.05);
      }
      break;
    }
    case "too_big": {
      if (fan.follower_count) {
        getOrCreateLearningRule("follower_avoid", getFollowerBucket(fan.follower_count), -0.15);
      }
      break;
    }
    case "inactive":
      break;
    default: {
      const keywords = reason.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
      for (const keyword of keywords) {
        getOrCreateLearningRule("custom_skip", keyword, -0.08);
      }
      break;
    }
  }

  penalizeSimilarFans(fan, reason);
}

export function processGreatFind(username: string) {
  logFeedback(username, "great_find");
  const fan = getFan(username);
  if (!fan) return;

  const newScore = Math.min(1, (fan.quality_score ?? 0.5) + 0.2);
  updateQualityScore(username, newScore);

  if (fan.follower_count) {
    const rule = getOrCreateLearningRule("positive_range", getFollowerBucket(fan.follower_count), 0.08);
    if (rule?.id) reinforceLearningRule(rule.id);
  }
  if (fan.discovered_via) {
    const rule = getOrCreateLearningRule("positive_source", fan.discovered_via.toLowerCase(), 0.05);
    if (rule?.id) reinforceLearningRule(rule.id);
  }

  boostSimilarFans(fan);
}

export function getLearnedScoreAdjustment(profile: {
  bio: string;
  followerCount: number;
  discoveredVia: string;
}): { adjustment: number; autoSkipRuleId: number | null } {
  let adjustment = 0;
  let autoSkipRuleId: number | null = null;
  const rules = getAllLearningRules();
  const bioLower = (profile.bio || "").toLowerCase();
  const followerBucket = getFollowerBucket(profile.followerCount);

  for (const rule of rules) {
    const confidence = getConfidenceMultiplier(rule);
    let applies = false;

    switch (rule.rule_type) {
      case "brand_bio":
      case "niche_skip":
      case "custom_skip":
        applies = bioLower.includes(rule.pattern);
        break;
      case "positive_bio":
        applies = bioLower.includes(rule.pattern);
        break;
      case "positive_source":
        applies = profile.discoveredVia.toLowerCase() === rule.pattern;
        break;
      case "follower_avoid":
      case "brand_range":
      case "positive_range":
        applies = followerBucket === rule.pattern;
        break;
    }

    if (applies) {
      const ruleAdjustment = rule.weight * confidence;
      adjustment += ruleAdjustment;

      const netConfirmations = (rule.confirmations ?? 1) - (rule.contradictions ?? 0);
      if (rule.weight < 0 && netConfirmations >= 5 && autoSkipRuleId === null) {
        autoSkipRuleId = rule.id;
      }
    }
  }

  return { adjustment, autoSkipRuleId };
}

function getConfidenceMultiplier(rule: any): number {
  const net = (rule.confirmations ?? 1) - (rule.contradictions ?? 0);
  if (net >= 5) return 1.0;
  if (net >= 3) return 0.7;
  if (net >= 1) return 0.4;
  return 0.2;
}

function boostSimilarFans(fan: any) {
  if (!fan.follower_count || !fan.discovered_via) return;
  const db = getDb();
  const followerMin = Math.round(fan.follower_count * 0.5);
  const followerMax = Math.round(fan.follower_count * 2);
  db.run(
    `UPDATE fans SET quality_score = MIN(1, quality_score + 0.03)
     WHERE username != ? AND follower_count BETWEEN ? AND ?
       AND discovered_via = ? AND skipped = 0`,
    [fan.username, followerMin, followerMax, fan.discovered_via]
  );
  saveDb();
}

function penalizeSimilarFans(fan: any, reason: string) {
  if (!fan.discovered_via) return;
  if (!reason.includes("wrong") && !reason.includes("niche") && !reason.includes("brand")) return;
  const db = getDb();
  db.run(
    `UPDATE fans SET quality_score = MAX(0, quality_score - 0.05)
     WHERE discovered_via = ? AND username != ? AND times_surfaced = 0`,
    [fan.discovered_via, fan.username]
  );
  saveDb();
}

export function runDecay() {
  decayLearningRules();
}

export function undoRule(ruleId: number): number {
  const count = undoAutoSkips(ruleId);
  deleteLearningRule(ruleId);
  return count;
}

export function getSmartLearningSummary(): string {
  const stats = getFeedbackStats();
  const rules = getAllLearningRules();

  const positiveRules = rules.filter((r) => r.weight > 0);
  const negativeRules = rules.filter((r) => r.weight < 0);
  const highConfidence = rules.filter((r) => (r.confirmations - r.contradictions) >= 5);

  let summary = "📚 **Learning Summary**\n";
  summary += `Interactions logged: ${stats.engaged} engaged, ${stats.greatFinds} great finds, ${stats.notRelevant} not relevant\n`;
  summary += `Rules learned: ${positiveRules.length} positive, ${negativeRules.length} negative (${highConfidence.length} high-confidence)\n`;

  if (highConfidence.length > 0) {
    summary += "\n**High-confidence rules (auto-applying):**\n";
    for (const rule of highConfidence.slice(0, 5)) {
      const direction = rule.weight > 0 ? "boost" : "penalize";
      summary += `  ${direction}: "${rule.pattern}" (${rule.rule_type}, ${rule.confirmations} confirmations)\n`;
    }
  }

  return summary;
}
