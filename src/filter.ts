import { getFilterRules } from "./database.js";

const GYM_KEYWORDS = [
  "gym", "workout", "training", "deadlift", "squat", "bench press",
  "bench", "leg day", "chest day", "arm day", "back day", "shoulder day",
  "pull day", "push day", "gains", "bulking", "cutting", "shredded",
  "physique", "bodybuilding", "powerlifting", "crossfit", "weightlifting",
  "dumbbell", "barbell", "pr ", " pr", "personal record", "personal best",
  "reps", "sets", "pump", "flex", "muscle", "lifting", "lift",
  "fitfam", "gymlife", "gymmotivation", "fitnessmotivation",
  "legpress", "lunges", "curls", "triceps", "biceps", "abs",
  "core", "cardio", "hiit", "strength", "hypertrophy",
  "bulk", "cut", "macros", "protein", "creatine", "preworkout",
  "pre-workout", "post workout", "gym rat", "iron", "plates",
  "home gym", "gym session", "training session", "chest pump",
  "back pump", "arm pump", "transformation", "progress pic",
  "progress photo", "before and after", "1rm", "max out",
  "grind", "no days off", "beast mode", "💪", "🏋️", "🏋", "🔥",
];

const BRAND_KEYWORDS = [
  "shop", "store", "brand", "apparel", "clothing", "merch",
  "merchandise", "discount", "code", "promo", "sale", "order",
  "shipping", "free shipping", "link in bio", "tap to shop",
  "new collection", "new drop", "limited edition", "streetwear",
  "activewear", "sportswear", "gymwear", "fitnesswear",
  "athleisure", "official", "™", "®", "wholesale", "retailer",
  "www.", ".com", "shopify", "use code",
];

const SKIP_BIO_PATTERNS = [
  /\b(ceo|founder|co-founder)\b.*\b(brand|apparel|clothing|store|shop)\b/i,
  /official\s*(page|account|store)/i,
  /dm\s*(for|to)\s*(order|price|collab)/i,
];

export function isGymRelated(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();

  const learnedRules = getFilterRules().filter((r) => r.rule_type === "gym_keyword");
  const allKeywords = [...GYM_KEYWORDS, ...learnedRules.map((r) => r.pattern)];

  let matchCount = 0;
  for (const keyword of allKeywords) {
    if (lower.includes(keyword.toLowerCase())) matchCount++;
  }

  return matchCount >= 1;
}

export function isBrandAccount(bio: string, username: string): boolean {
  return getBrandPenalty(bio, username) <= -0.25;
}

export function getBrandPenalty(bio: string, username: string): number {
  let penalty = 0;
  const bioLower = (bio || "").toLowerCase();
  const userLower = (username || "").toLowerCase();

  for (const pattern of SKIP_BIO_PATTERNS) {
    if (pattern.test(bio || "")) penalty -= 0.15;
  }

  const learnedBrandRules = getFilterRules().filter((r) => r.rule_type === "brand_keyword");
  const allBrandKeywords = [...BRAND_KEYWORDS, ...learnedBrandRules.map((r) => r.pattern)];

  let brandSignals = 0;
  for (const keyword of allBrandKeywords) {
    if (bioLower.includes(keyword.toLowerCase())) brandSignals++;
  }

  penalty -= brandSignals * 0.06;

  const usernameSignals = ["official", "hq", "store", "shop", "wear", "apparel", "brand", "co"];
  for (const signal of usernameSignals) {
    if (userLower.includes(signal)) {
      penalty -= 0.08;
    }
  }

  return Math.max(-0.5, penalty);
}

export function calculateQualityScore(profile: {
  followerCount: number;
  postCount: number;
  bio: string;
}): number {
  let score = 0.5;

  // active poster bonus
  if (profile.postCount > 50) score += 0.1;
  if (profile.postCount > 200) score += 0.1;

  // sweet spot follower range (engaged users, not influencers)
  if (profile.followerCount >= 200 && profile.followerCount <= 10000) score += 0.15;
  if (profile.followerCount > 10000) score -= 0.1; // less likely to notice you

  // gym-related bio
  if (isGymRelated(profile.bio)) score += 0.15;

  return Math.max(0, Math.min(1, score));
}

export function categorizePost(caption: string): string {
  const lower = caption.toLowerCase();
  if (/\b(pr|personal record|personal best|1rm|max)\b/.test(lower)) return "pr";
  if (/\b(transform|progress|before.*after|journey)\b/.test(lower)) return "transformation";
  if (/\b(home gym|garage gym|setup)\b/.test(lower)) return "gym_setup";
  if (/\b(form|technique|tutorial|how to)\b/.test(lower)) return "tutorial";
  if (/\b(meal|food|macro|protein|diet|nutrition)\b/.test(lower)) return "nutrition";
  return "general_gym";
}
