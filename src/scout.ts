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
  saveDb,
} from "./database.js";
import { isGymRelated, isBrandAccount, calculateQualityScore, categorizePost } from "./filter.js";
import { sendFanToDiscord, sendRunSummary, sendError } from "./discord.js";
import dotenv from "dotenv";

dotenv.config();

const FANS_PER_RUN = 17;
const POSTS_PER_FAN = 3;
const MIN_GYM_POSTS = 1;

export async function runScout() {
  const startTime = Date.now();
  console.log(`\n[${new Date().toISOString()}] BlueJag Scout starting...`);

  const scraper = new InstagramScraper();
  let fansSurfacedThisRun = 0;
  let postsSurfacedThisRun = 0;
  let commentersChecked = 0;
  let influencerScanned = "";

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
    const stmt = db.prepare(`
      SELECT i.username, MAX(s.run_at) as last_run
      FROM influencers i
      LEFT JOIN scan_log s ON s.influencer = i.username
      WHERE i.active = 1
      GROUP BY i.username
      ORDER BY last_run ASC NULLS FIRST
      LIMIT 1
    `);
    let leastScanned: any = null;
    if (stmt.step()) leastScanned = stmt.getAsObject();
    stmt.free();
    if (!leastScanned) {
      console.log("No influencers found.");
      return;
    }

    influencerScanned = leastScanned.username;
    console.log(`Scanning influencer: @${influencerScanned}`);

    // get influencer's posts
    const postUrls = await scraper.getInfluencerGymPosts(influencerScanned, 9);
    console.log(`Found ${postUrls.length} posts from @${influencerScanned}\n`);

    // process post by post, commenter by commenter
    const processedCommenters = new Set<string>();

    for (const postUrl of postUrls) {
      if (fansSurfacedThisRun >= FANS_PER_RUN) break;

      const postId = postUrl.split("/p/")[1]?.slice(0, 8) ?? "???";
      console.log(`📌 Post ${postId}...`);

      const commenters = await scraper.getPostCommenters(postUrl, 20);
      console.log(`  ${commenters.length} commenters found`);

      const ownUsername = process.env.INSTAGRAM_USERNAME?.toLowerCase();

      for (const commenter of commenters) {
        if (fansSurfacedThisRun >= FANS_PER_RUN) break;
        if (commenter === influencerScanned) continue;
        if (commenter.toLowerCase() === ownUsername) continue;
        if (processedCommenters.has(commenter)) continue;
        processedCommenters.add(commenter);

        try {
          // skip if already in db
          const existStmt = db.prepare("SELECT username, times_surfaced FROM fans WHERE username = ?");
          existStmt.bind([commenter]);
          let existing: any = null;
          if (existStmt.step()) existing = existStmt.getAsObject();
          existStmt.free();
          if (existing) {
            console.log(`  → @${commenter} — already in DB, skipping`);
            continue;
          }

          // step 1: check profile
          console.log(`  → @${commenter} — checking profile...`);
          const profile = await scraper.getProfileInfo(commenter);
          if (!profile) {
            console.log(`    ✗ could not load profile`);
            continue;
          }

          if (profile.isPrivate) {
            console.log(`    ✗ private account`);
            saveFan({ username: commenter, discovered_via: influencerScanned, is_private: true });
            continue;
          }

          if (isBrandAccount(profile.bio, commenter)) {
            console.log(`    ✗ brand/business account`);
            saveFan({ username: commenter, discovered_via: influencerScanned, is_brand: true });
            continue;
          }

          // step 2: get their gym posts
          console.log(`    ✓ ${profile.followerCount} followers — scanning posts...`);
          let userPosts: Awaited<ReturnType<typeof scraper.getUserGymPosts>> = [];
          try {
            userPosts = await scraper.getUserGymPosts(commenter, 6);
          } catch (e: any) {
            console.log(`    ⚠ could not fetch posts (${e.name})`);
          }

          const gymPosts = userPosts.filter((p) => isGymRelated(p.caption));

          // save fan to DB
          const qualityScore = calculateQualityScore({
            followerCount: profile.followerCount,
            postCount: profile.postCount,
            bio: profile.bio,
          });

          saveFan({
            username: commenter,
            discovered_via: influencerScanned,
            follower_count: profile.followerCount,
            bio: profile.bio,
            is_private: false,
            is_brand: false,
            post_count: profile.postCount,
          });

          // save all posts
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

          // step 3: if enough gym posts, send to Discord immediately
          if (gymPosts.length >= MIN_GYM_POSTS) {
            const postsToSend = gymPosts.slice(0, POSTS_PER_FAN);

            await sendFanToDiscord({
              username: commenter,
              followerCount: profile.followerCount,
              bio: profile.bio,
              discoveredVia: influencerScanned,
              qualityScore,
              posts: postsToSend.map((p) => ({
                url: p.url,
                caption: p.caption,
                postType: categorizePost(p.caption),
              })),
            });

            markFanSurfaced(commenter);
            for (const p of postsToSend) markPostSurfaced(p.postId);

            fansSurfacedThisRun++;
            postsSurfacedThisRun += postsToSend.length;
            commentersChecked++;

            console.log(`    🚀 SENT TO DISCORD — ${gymPosts.length} gym posts (${fansSurfacedThisRun}/${FANS_PER_RUN} fans this run)`);
          } else {
            commentersChecked++;
            console.log(`    ✗ ${gymPosts.length} gym posts — not enough, skipping`);
          }
        } catch (e: any) {
          console.log(`    ⚠ error: ${e.message?.slice(0, 80)}`);
        }
      }
    }

    // log and send summary
    logScan(influencerScanned, commentersChecked, fansSurfacedThisRun, postsSurfacedThisRun);

    const stats = getStats();
    await sendRunSummary({
      fansFound: commentersChecked,
      fansSurfaced: fansSurfacedThisRun,
      postsSurfaced: postsSurfacedThisRun,
      influencerScanned,
      totalFansInDb: stats.totalFans,
      totalInteracted: stats.interactedPosts,
      runTime: Date.now() - startTime,
    });

    console.log(`\n✅ Run complete. ${fansSurfacedThisRun} fans, ${postsSurfacedThisRun} posts sent to Discord.`);
  } catch (err: any) {
    console.error("Scout error:", err);
    await sendError(`Run failed: ${err.message}`);
  } finally {
    await scraper.close();
  }
}
