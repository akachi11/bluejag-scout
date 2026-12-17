import { chromium, Browser, BrowserContext, Page } from "playwright";
import path from "path";
import fs from "fs";

const AUTH_DIR = path.join(process.cwd(), "auth");
const STORAGE_PATH = path.join(AUTH_DIR, "instagram-session.json");

function randomDelay(min: number, max: number): Promise<void> {
  const ms = Math.floor(Math.random() * (max - min) + min);
  return new Promise((r) => setTimeout(r, ms));
}

export class InstagramScraper {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;

  async init() {
    if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

    this.browser = await chromium.launch({
      headless: true,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-dev-shm-usage",
      ],
    });

    const storageState = fs.existsSync(STORAGE_PATH) ? STORAGE_PATH : undefined;

    this.context = await this.browser.newContext({
      storageState,
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 900 },
    });

    this.page = await this.context.newPage();
  }

  async login(username: string, password: string) {
    if (!this.page) throw new Error("Call init() first");

    await this.page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60000 });
    await randomDelay(3000, 5000);

    // wait for page to actually render (Instagram's React app)
    try {
      await this.page.waitForSelector("body", { timeout: 10000 });
    } catch {}

    // check if already logged in by looking for navigation elements
    const pageContent = await this.page.content();
    const isLoggedIn =
      pageContent.includes('"viewer"') ||
      (await this.page.locator('svg[aria-label="Home"]').count()) > 0 ||
      (await this.page.locator('a[href="/direct/inbox/"]').count()) > 0 ||
      (await this.page.locator('[aria-label="New post"]').count()) > 0;

    if (isLoggedIn) {
      console.log("Already logged in via saved session.");
      return;
    }

    console.log("Not logged in. Run 'npx tsx src/index.ts login' first to log in manually (supports 2FA).");
    throw new Error("No valid session. Run the login command first.");
  }

  private async saveSession() {
    if (!this.context) return;
    const storage = await this.context.storageState();
    fs.writeFileSync(STORAGE_PATH, JSON.stringify(storage));
  }

  async getInfluencerGymPosts(username: string, maxPosts = 12): Promise<string[]> {
    if (!this.page) throw new Error("Not initialized");

    await this.page.goto(`https://www.instagram.com/${username}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await randomDelay(3000, 5000);

    // wait for posts to render
    try {
      await this.page.waitForSelector('a[href*="/p/"], article', { timeout: 15000 });
    } catch {
      console.log(`  No posts found on @${username}'s profile page, trying scroll...`);
    }

    // scroll to load posts
    for (let i = 0; i < 4; i++) {
      await this.page.evaluate(() => window.scrollBy(0, 800));
      await randomDelay(1500, 3000);
    }

    const postLinks = await this.page.locator('a[href*="/p/"]').all();
    const urls: string[] = [];
    const seen = new Set<string>();
    for (const link of postLinks) {
      if (urls.length >= maxPosts) break;
      const href = await link.getAttribute("href");
      if (href && !seen.has(href)) {
        seen.add(href);
        urls.push(`https://www.instagram.com${href}`);
      }
    }

    return urls;
  }

  async getPostCommenters(postUrl: string, maxComments = 30): Promise<string[]> {
    if (!this.page) throw new Error("Not initialized");

    await this.page.goto(postUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await randomDelay(2000, 4000);

    // try to load more comments
    for (let i = 0; i < 3; i++) {
      try {
        const loadMore = this.page.locator('button:has-text("View more comments"), button:has-text("Load more comments"), svg[aria-label="Load more comments"]');
        if (await loadMore.count() > 0) {
          await loadMore.first().click();
          await randomDelay(1500, 3000);
        }
      } catch {
        break;
      }
    }

    // extract commenter usernames from the comments section
    const SYSTEM_PAGES = new Set([
      "reels", "explore", "accounts", "direct", "stories", "about",
      "legal", "privacy", "terms", "help", "developer", "press",
      "api", "jobs", "blog", "nametag", "session", "lite",
      "emails", "ar", "web", "directory",
    ]);

    const commenters = await this.page.evaluate((systemPages: string[]) => {
      const blocked = new Set(systemPages);
      const usernames = new Set<string>();
      const commentLinks = document.querySelectorAll('a[href^="/"]');
      for (const link of commentLinks) {
        const href = link.getAttribute("href");
        if (
          href &&
          href.match(/^\/[a-zA-Z0-9._]+\/$/) &&
          !href.includes("/p/") &&
          !href.includes("/explore/") &&
          !href.includes("/reel/")
        ) {
          const username = href.replace(/\//g, "");
          if (username.length > 0 && username.length < 31 && !blocked.has(username)) {
            usernames.add(username);
          }
        }
      }
      return Array.from(usernames);
    }, Array.from(SYSTEM_PAGES));

    return commenters.slice(0, maxComments);
  }

  async getProfileInfo(username: string): Promise<{
    followerCount: number;
    bio: string;
    postCount: number;
    isPrivate: boolean;
    fullName: string;
  } | null> {
    if (!this.page) throw new Error("Not initialized");

    try {
      await this.page.goto(`https://www.instagram.com/${username}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await randomDelay(2000, 4000);

      const pageText = await this.page.textContent("body") ?? "";

      // check for private account
      const isPrivate = pageText.includes("This account is private") || pageText.includes("This Account is Private");

      // extract numbers from the header section (posts, followers, following)
      const metaContent = await this.page.locator('meta[property="og:description"]').getAttribute("content") ?? "";
      const numbers = metaContent.match(/([\d,.]+[KkMm]?)\s+(Followers|Following|Posts)/gi) ?? [];

      let followerCount = 0;
      let postCount = 0;

      for (const match of numbers) {
        const num = parseCount(match);
        if (/follower/i.test(match)) followerCount = num;
        if (/post/i.test(match)) postCount = num;
      }

      // try getting from the page itself if meta didn't work
      if (followerCount === 0) {
        const headerText = await this.page.locator("header").first().textContent() ?? "";
        const followerMatch = headerText.match(/([\d,.]+[KkMm]?)\s*follower/i);
        if (followerMatch) followerCount = parseCount(followerMatch[1]);
        const postMatch = headerText.match(/([\d,.]+)\s*post/i);
        if (postMatch) postCount = parseCount(postMatch[1]);
      }

      const bio = await this.page.locator('meta[name="description"]').getAttribute("content") ?? "";
      const fullName = await this.page.locator('meta[property="og:title"]').getAttribute("content") ?? "";

      return { followerCount, bio, postCount, isPrivate, fullName };
    } catch (e) {
      console.error(`Failed to get profile for ${username}:`, e);
      return null;
    }
  }

  async getUserGymPosts(username: string, maxPosts = 6): Promise<Array<{
    postId: string;
    url: string;
    caption: string;
  }>> {
    if (!this.page) throw new Error("Not initialized");

    await this.page.goto(`https://www.instagram.com/${username}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await randomDelay(3000, 5000);

    // wait for posts, but don't crash if none appear
    try {
      await this.page.waitForSelector('a[href*="/p/"]', { timeout: 10000 });
    } catch {
      return [];
    }

    // scroll to load more posts
    for (let i = 0; i < 2; i++) {
      await this.page.evaluate(() => window.scrollBy(0, 600));
      await randomDelay(1000, 2000);
    }

    // collect all post URLs from the profile page first
    const hrefs = await this.page.locator('a[href*="/p/"]').evaluateAll(
      (els) => els.map((e) => e.getAttribute("href")).filter(Boolean)
    ) as string[];

    const uniqueHrefs = [...new Set(hrefs)].slice(0, maxPosts);
    const posts: Array<{ postId: string; url: string; caption: string }> = [];

    for (const href of uniqueHrefs) {
      try {
        const postId = href.split("/p/")[1]?.replace(/\//g, "") ?? "";
        const url = `https://www.instagram.com${href}`;

        await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await randomDelay(2000, 4000);

        let caption = "";
        try {
          caption = await this.page.locator('meta[property="og:description"]').getAttribute("content", { timeout: 5000 }) ?? "";
        } catch {}

        posts.push({ postId, url, caption });
      } catch {
        continue;
      }
    }

    return posts;
  }

  async close() {
    if (this.context) await this.saveSession();
    if (this.browser) await this.browser.close();
    this.browser = null;
    this.context = null;
    this.page = null;
  }
}

export async function manualLogin() {
  if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

  console.log("Opening a visible browser window — log in to Instagram yourself.");
  console.log("Complete 2FA if prompted, then wait on the home feed.");
  console.log("Once you're on the home feed, press Enter here to save the session.\n");

  const browser = await chromium.launch({
    headless: false,
    args: ["--disable-blink-features=AutomationControlled"],
  });

  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 900 },
  });

  const page = await context.newPage();
  await page.goto("https://www.instagram.com/accounts/login/", { waitUntil: "domcontentloaded", timeout: 60000 });

  // wait for user to press Enter
  await new Promise<void>((resolve) => {
    process.stdin.once("data", () => resolve());
  });

  const storage = await context.storageState();
  fs.writeFileSync(STORAGE_PATH, JSON.stringify(storage));
  console.log("\nSession saved! You can now close this window.");
  console.log("Future runs will use this session automatically.");

  await browser.close();
}

function parseCount(text: string): number {
  const cleaned = text.replace(/[^0-9.KkMm,]/g, "").replace(/,/g, "");
  const num = parseFloat(cleaned);
  if (/[Kk]/.test(cleaned)) return Math.round(num * 1000);
  if (/[Mm]/.test(cleaned)) return Math.round(num * 1000000);
  return Math.round(num) || 0;
}
