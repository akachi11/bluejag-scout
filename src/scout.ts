import { InstagramScraper } from "./scraper.js";
import {
  getDb,
  getActiveInfluencers,
  saveFan,
  savePost,
  markFanSurfaced,
  markPostSurfaced,
  logScan,
  getStats,
  updateQualityScore,
  getFan,
  updateFanPostScan,
  incrementConsecutiveGoodScans,
  getConsistentFansDueForRescan,
  logAutoSkip,
  skipFan,
} from "./database.js";
import { isGymRelated, getBrandPenalty, calculateQualityScore, categorizePost } from "./filter.js";
import { getLearnedScoreAdjustment } from "./learning.js";
import { sendFanToDiscord, sendRunSummary, sendError } from "./discord.js";
import dotenv from "dotenv";

dotenv.config();

const FANS_PER_RUN = 17;
const POSTS_PER_FAN = 3;
const MIN_GYM_POSTS = 1;
const CONSISTENT_FANS_PER_RUN = 3;
const AUTO_SKIP_THRESHOLD = 0.15;
const RESCAN_DAYS = 3;
const MAX_INFLUENCERS_PER_RUN = 5;

export async function runScout() {
  const startTime = Date.now();
  console.log(`\n[${new Date().toISOString()}] BlueJag Scout starting...`);

  const scraper = new InstagramScraper();
  let fansSurfacedThisRun = 0;
  let postsSurfacedThisRun = 0;
  let commentersChecked = 0;
  let consistentChecked = 0;
  let resurfaced = 0;
  const influencersScanned: string[] = [];

  try {
    await scraper.init();
    await scraper.login(
      process.env.INSTAGRAM_USERNAME!,
      process.env.INSTAGRAM_PASSWORD!
    );

    const influencers = getActiveInfluencers();
    if (influencers.length === 0) {
      console.log("No influencers in the database. Add some first.");
      await sendError("No influencers configured. Use the CLI to add some.");
      return;
    }

    const db = getDb();
    const ownUsername = process.env.INSTAGRAM_USERNAME?.toLowerCase();
    const influencerSet = new Set(influencers.map((u) => u.toLowerCase()));
    const processedCommenters = new Set<string>();

    // Shuffle influencer list so we start from a random one each run
    const shuffled = [...influencers].sort(() => Math.random() - 0.5);
    const maxInfluencers = Math.min(shuffled.length, MAX_INFLUENCERS_PER_RUN);

    for (let i = 0; i < maxInfluencers && fansSurfacedThisRun < FANS_PER_RUN; i++) {
      const currentInfluencer = shuffled[i];
      influencersScanned.push(currentInfluencer);
      console.log(`\n🔍 Scanning influencer: @${currentInfluencer} (${i + 1}/${maxInfluencers})`);

      const postUrls = await scraper.getInfluencerGymPosts(currentInfluencer, 9);
      console.log(`Found ${postUrls.length} posts from @${currentInfluencer}\n`);

      if (postUrls.length === 0) continue;

      for (const postUrl of postUrls) {
        if (fansSurfacedThisRun >= FANS_PER_RUN) break;

        const postId = postUrl.split("/p/")[1]?.slice(0, 8) ?? "???";
        console.log(`📌 Post ${postId}...`);

        const commenters = await scraper.getPostCommenters(postUrl, 20);
        console.log(`  ${commenters.length} commenters found`);

        for (const commenter of commenters) {
          if (fansSurfacedThisRun >= FANS_PER_RUN) break;
          const commenterLower = commenter.toLowerCase();
          if (commenterLower === ownUsername) continue;
          if (influencerSet.has(commenterLower)) continue;
          if (processedCommenters.has(commenter)) continue;
          processedCommenters.add(commenter);

          try {
            const existing = getFan(commenter);

            if (existing) {
              if (existing.skipped) {
                console.log(`  → @${commenter} — skipped, passing`);
                continue;
              }
              if (existing.is_private) {
                console.log(`  → @${commenter} — private, passing`);
                continue;
              }

              const lastScan = existing.last_post_scan;
              if (lastScan) {
                const scanDate = new Date(lastScan);
                const daysSince = (Date.now() - scanDate.getTime()) / (1000 * 60 * 60 * 24);
                if (daysSince < RESCAN_DAYS) {
                  console.log(`  → @${commenter} — scanned ${Math.round(daysSince)}d ago, passing`);
                  continue;
                }
              }

              console.log(`  → @${commenter} — re-checking for new posts...`);
              const result = await rescanFanForNewPosts(scraper, commenter, existing);
              if (result.surfaced) {
                fansSurfacedThisRun++;
                postsSurfacedThisRun += result.postCount;
                resurfaced++;
                console.log(`    🔄 RESURFACED with ${result.postCount} new posts`);
              } else {
                console.log(`    ✗ no new posts to surface`);
              }
              commentersChecked++;
              continue;
            }

            const result = await processNewCommenter(scraper, commenter, currentInfluencer);
            commentersChecked++;

            if (result.surfaced) {
              fansSurfacedThisRun++;
              postsSurfacedThisRun += result.postCount;
              console.log(`    🚀 SENT TO DISCORD — ${result.gymPostCount} gym posts (${fansSurfacedThisRun}/${FANS_PER_RUN})`);
            } else if (result.reason) {
              console.log(`    ✗ ${result.reason}`);
            }
          } catch (e: any) {
            console.log(`    ⚠ error: ${e.message?.slice(0, 80)}`);
          }
        }
      }
    }

    // Phase 2: Check consistent fans due for rescan
    if (fansSurfacedThisRun < FANS_PER_RUN) {
      const consistentFans = getConsistentFansDueForRescan(CONSISTENT_FANS_PER_RUN);
      if (consistentFans.length > 0) {
        console.log(`\n📊 Checking ${consistentFans.length} consistent fans for new posts...`);
      }

      for (const fan of consistentFans) {
        if (fansSurfacedThisRun >= FANS_PER_RUN) break;
        try {
          console.log(`  → @${fan.username} (consistent poster)...`);
          const result = await rescanFanForNewPosts(scraper, fan.username, fan);
          consistentChecked++;
          if (result.surfaced) {
            fansSurfacedThisRun++;
            postsSurfacedThisRun += result.postCount;
            resurfaced++;
            console.log(`    🔄 RESURFACED with ${result.postCount} new posts`);
          } else {
            console.log(`    ✗ no new posts`);
          }
        } catch (e: any) {
          console.log(`    ⚠ error: ${e.message?.slice(0, 80)}`);
        }
      }
    }

    for (const inf of influencersScanned) {
      logScan(inf, commentersChecked, fansSurfacedThisRun, postsSurfacedThisRun);
    }

    const stats = getStats();
    await sendRunSummary({
      fansFound: commentersChecked,
      fansSurfaced: fansSurfacedThisRun,
      postsSurfaced: postsSurfacedThisRun,
      influencerScanned: influencersScanned.map((i) => `@${i}`).join(", "),
      totalFansInDb: stats.totalFans,
      totalInteracted: stats.interactedPosts,
      runTime: Date.now() - startTime,
      consistentChecked,
      resurfaced,
    });

    console.log(`\n✅ Run complete. ${fansSurfacedThisRun} fans, ${postsSurfacedThisRun} posts sent to Discord (scanned ${influencersScanned.length} influencers).`);
  } catch (err: any) {
    console.error("Scout error:", err);
    await sendError(`Run failed: ${err.message}`);
  } finally {
    await scraper.close();
  }
}

async function processNewCommenter(
  scraper: InstagramScraper,
  commenter: string,
  influencer: string
): Promise<{ surfaced: boolean; postCount: number; gymPostCount: number; reason?: string }> {
  console.log(`  → @${commenter} — checking profile...`);
  const profile = await scraper.getProfileInfo(commenter);
  if (!profile) {
    return { surfaced: false, postCount: 0, gymPostCount: 0, reason: "could not load profile" };
  }

  if (profile.isPrivate) {
    saveFan({ username: commenter, discovered_via: influencer, is_private: true });
    return { surfaced: false, postCount: 0, gymPostCount: 0, reason: "private account" };
  }

  // Soft scoring: base quality + brand penalty + learned adjustments
  const baseScore = calculateQualityScore({
    followerCount: profile.followerCount,
    postCount: profile.postCount,
    bio: profile.bio,
  });

  const brandPenalty = getBrandPenalty(profile.bio, commenter);

  const { adjustment: learnedAdjustment, autoSkipRuleId } = getLearnedScoreAdjustment({
    bio: profile.bio,
    followerCount: profile.followerCount,
    discoveredVia: influencer,
  });

  const finalScore = Math.max(0, Math.min(1, baseScore + brandPenalty + learnedAdjustment));

  // Save fan with soft brand flag based on penalty threshold
  const isBrand = brandPenalty <= -0.25;
  saveFan({
    username: commenter,
    discovered_via: influencer,
    follower_count: profile.followerCount,
    bio: profile.bio,
    is_private: false,
    is_brand: isBrand,
    post_count: profile.postCount,
  });
  updateQualityScore(commenter, finalScore);
  updateFanPostScan(commenter);

  // Auto-skip if score is too low
  if (finalScore < AUTO_SKIP_THRESHOLD) {
    const reason = isBrand ? "brand account (auto)" : "low quality score (auto)";
    skipFan(commenter, reason);
    if (autoSkipRuleId) {
      logAutoSkip(commenter, autoSkipRuleId);
    }
    return { surfaced: false, postCount: 0, gymPostCount: 0, reason: `auto-skipped (score: ${finalScore.toFixed(2)})` };
  }

  console.log(`    ✓ ${profile.followerCount} followers, score: ${finalScore.toFixed(2)} — scanning posts...`);
  let userPosts: Awaited<ReturnType<typeof scraper.getUserGymPosts>> = [];
  try {
    userPosts = await scraper.getUserGymPosts(commenter, 6);
  } catch (e: any) {
    console.log(`    ⚠ could not fetch posts (${e.name})`);
  }

  const gymPosts = userPosts.filter((p) => isGymRelated(p.caption));

  for (const post of userPosts) {
    const gymRelated = isGymRelated(post.caption);
    savePost({
      post_id: post.postId,
      fan_username: commenter,
      url: post.url,
      caption: post.caption,
      post_type: gymRelated ? categorizePost(post.caption) : "non_gym",
      is_gym_related: gymRelated,
    });
  }

  if (gymPosts.length >= MIN_GYM_POSTS) {
    const postsToSend = gymPosts.slice(0, POSTS_PER_FAN);

    await sendFanToDiscord({
      username: commenter,
      followerCount: profile.followerCount,
      bio: profile.bio,
      discoveredVia: influencer,
      qualityScore: finalScore,
      posts: postsToSend.map((p) => ({
        url: p.url,
        caption: p.caption,
        postType: categorizePost(p.caption),
      })),
    });

    markFanSurfaced(commenter);
    for (const p of postsToSend) markPostSurfaced(p.postId);

    return { surfaced: true, postCount: postsToSend.length, gymPostCount: gymPosts.length };
  }

  return { surfaced: false, postCount: 0, gymPostCount: gymPosts.length, reason: `${gymPosts.length} gym posts — not enough` };
}

async function rescanFanForNewPosts(
  scraper: InstagramScraper,
  username: string,
  fanRecord: any
): Promise<{ surfaced: boolean; postCount: number }> {
  let userPosts: Awaited<ReturnType<typeof scraper.getUserGymPosts>> = [];
  try {
    userPosts = await scraper.getUserGymPosts(username, 6);
  } catch (e: any) {
    console.log(`    ⚠ could not fetch posts (${e.name})`);
    return { surfaced: false, postCount: 0 };
  }

  updateFanPostScan(username);

  let newGymPosts: typeof userPosts = [];
  for (const post of userPosts) {
    const gymRelated = isGymRelated(post.caption);
    savePost({
      post_id: post.postId,
      fan_username: username,
      url: post.url,
      caption: post.caption,
      post_type: gymRelated ? categorizePost(post.caption) : "non_gym",
      is_gym_related: gymRelated,
    });

    if (gymRelated) {
      // Check if this post hasn't been surfaced yet
      const db = getDb();
      const stmt = db.prepare("SELECT surfaced_at FROM posts WHERE post_id = ?");
      stmt.bind([post.postId]);
      let row: any = null;
      if (stmt.step()) row = stmt.getAsObject();
      stmt.free();
      if (!row?.surfaced_at) {
        newGymPosts.push(post);
      }
    }
  }

  if (newGymPosts.length > 0) {
    incrementConsecutiveGoodScans(username);

    const postsToSend = newGymPosts.slice(0, POSTS_PER_FAN);

    await sendFanToDiscord({
      username,
      followerCount: fanRecord.follower_count ?? 0,
      bio: fanRecord.bio ?? "",
      discoveredVia: fanRecord.discovered_via ?? "rescan",
      qualityScore: fanRecord.quality_score ?? 0.5,
      posts: postsToSend.map((p) => ({
        url: p.url,
        caption: p.caption,
        postType: categorizePost(p.caption),
      })),
    });

    markFanSurfaced(username);
    for (const p of postsToSend) markPostSurfaced(p.postId);

    return { surfaced: true, postCount: postsToSend.length };
  }

  return { surfaced: false, postCount: 0 };
}
