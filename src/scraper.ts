import { chromium as baseChromium } from "playwright-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import { Browser, BrowserContext, Page } from "playwright";
import path from "path";
import fs from "fs";

baseChromium.use(StealthPlugin());

const AUTH_DIR = path.join(process.cwd(), "auth");
const STORAGE_PATH = path.join(AUTH_DIR, "instagram-session.json");

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function randomDelay(min: number, max: number): Promise<void> {
  const ms = Math.floor(Math.random() * (max - min) + min);
  return new Promise((r) => setTimeout(r, ms));
}

function isLoginWall(pageText: string): boolean {
  return (
    pageText.includes("Log in to Instagram") ||
    pageText.includes("Log In") && pageText.includes("Sign Up") && !pageText.includes("followers") ||
    pageText.includes("Create an account") ||
    pageText.includes("Sorry, this page isn't available")
  );
}

export class InstagramScraper {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;

  async init() {
    if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

    this.browser = await baseChromium.launch({
      headless: true,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-web-security",
        "--disable-features=IsolateOrigins,site-per-process",
      ],
    });

    const storageState = fs.existsSync(STORAGE_PATH) ? STORAGE_PATH : undefined;

    this.context = await this.browser.newContext({
      storageState,
      userAgent: USER_AGENT,
      viewport: { width: 1440, height: 900 },
      locale: "en-US",
      timezoneId: "America/New_York",
      deviceScaleFactor: 2,
    });

    // block unnecessary resources to speed things up and reduce detection
    await this.context.route("**/*", (route) => {
      const type = route.request().resourceType();
      if (type === "image" || type === "media" || type === "font") {
        route.abort();
      } else {
        route.continue();
      }
    });

    this.page = await this.context.newPage();
  }

  async login(username: string, password: string) {
    if (!this.page) throw new Error("Call init() first");

    await this.page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 60000 });
    await randomDelay(3000, 5000);

    try {
      await this.page.waitForSelector("body", { timeout: 10000 });
    } catch {}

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

  private async navigateWithRetry(url: string, maxRetries = 2): Promise<boolean> {
    if (!this.page) return false;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await randomDelay(2000, 4000);

        const bodyText = await this.page.textContent("body") ?? "";
        if (isLoginWall(bodyText)) {
          if (attempt < maxRetries) {
            console.log(`    ⚠ Login wall detected, retrying (${attempt + 1}/${maxRetries})...`);
            await randomDelay(3000, 6000);
            continue;
          }
          console.log(`    ⚠ Login wall persisted after ${maxRetries + 1} attempts`);
          return false;
        }
        return true;
      } catch (e: any) {
        if (attempt < maxRetries) {
          console.log(`    ⚠ Navigation failed: ${e.message}, retrying...`);
          await randomDelay(3000, 6000);
          continue;
        }
        return false;
      }
    }
    return false;
  }

  async getInfluencerGymPosts(username: string, maxPosts = 12): Promise<string[]> {
    if (!this.page) throw new Error("Not initialized");

    const loaded = await this.navigateWithRetry(`https://www.instagram.com/${username}/`);
    if (!loaded) {
      console.log(`  Could not load @${username}'s profile`);
      return [];
    }

    // wait for posts grid to render — try multiple selectors
    const postSelectors = ['a[href*="/p/"]', 'a[href*="/reel/"]', 'article a'];
    let found = false;
    for (const sel of postSelectors) {
      try {
        await this.page.waitForSelector(sel, { timeout: 8000 });
        found = true;
        break;
      } catch {}
    }

    if (!found) {
      // scroll and retry — Instagram sometimes lazy-loads the grid
      for (let i = 0; i < 3; i++) {
        await this.page.evaluate(() => window.scrollBy(0, 600));
        await randomDelay(1500, 2500);
      }

      // second attempt after scrolling
      try {
        await this.page.waitForSelector('a[href*="/p/"]', { timeout: 5000 });
        found = true;
      } catch {}
    }

    if (!found) {
      console.log(`  No posts found on @${username}'s profile after retries`);
      return [];
    }

    // scroll to load more posts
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

    const loaded = await this.navigateWithRetry(postUrl);
    if (!loaded) return [];

    // wait for the post content to actually render
    try {
      await this.page.waitForSelector('article, [role="presentation"]', { timeout: 10000 });
    } catch {}

    await randomDelay(1500, 3000);

    // click "View all comments" link if present
    try {
      const viewAll = this.page.locator('a[href*="/comments/"], span:has-text("View all"), span:has-text("view all")');
      if (await viewAll.count() > 0) {
        await viewAll.first().click();
        await randomDelay(2000, 4000);
      }
    } catch {}

    // try to load more comments multiple times
    for (let i = 0; i < 5; i++) {
      try {
        const loadMore = this.page.locator(
          'button:has-text("View more comments"), button:has-text("Load more comments"), ' +
          'svg[aria-label="Load more comments"], button:has-text("+")'
        );
        if (await loadMore.count() > 0) {
          await loadMore.first().click();
          await randomDelay(1500, 3000);
        } else {
          break;
        }
      } catch {
        break;
      }
    }

    // scroll within the comments section to trigger loading
    try {
      const commentsArea = this.page.locator('ul[class*="comment"], div[class*="comment"]').first();
      if (await commentsArea.count() > 0) {
        for (let i = 0; i < 3; i++) {
          await commentsArea.evaluate((el) => el.scrollBy(0, 500));
          await randomDelay(1000, 2000);
        }
      }
    } catch {}

    const SYSTEM_PAGES = new Set([
      "reels", "explore", "accounts", "direct", "stories", "about",
      "legal", "privacy", "terms", "help", "developer", "press",
      "api", "jobs", "blog", "nametag", "session", "lite",
      "emails", "ar", "web", "directory",
    ]);

    // extract commenters — look specifically in the comments section, not the whole page
    const commenters = await this.page.evaluate((systemPages: string[]) => {
      const blocked = new Set(systemPages);
      const usernames = new Set<string>();

      // strategy 1: find links within comment containers
      const commentContainers = document.querySelectorAll(
        'ul li a[href^="/"], div[role="button"] a[href^="/"], article a[href^="/"]'
      );

      for (const link of commentContainers) {
        const href = link.getAttribute("href");
        if (!href) continue;
        // match profile links like /username/
        const match = href.match(/^\/([a-zA-Z0-9._]{1,30})\/$/);
        if (
          match &&
          !href.includes("/p/") &&
          !href.includes("/explore/") &&
          !href.includes("/reel/") &&
          !href.includes("/stories/") &&
          !blocked.has(match[1])
        ) {
          usernames.add(match[1]);
        }
      }

      // strategy 2: fallback to all profile links if strategy 1 found too few
      if (usernames.size < 3) {
        const allLinks = document.querySelectorAll('a[href^="/"]');
        for (const link of allLinks) {
          const href = link.getAttribute("href");
          if (!href) continue;
          const match = href.match(/^\/([a-zA-Z0-9._]{1,30})\/$/);
          if (
            match &&
            !href.includes("/p/") &&
            !href.includes("/explore/") &&
            !href.includes("/reel/") &&
            !href.includes("/stories/") &&
            !blocked.has(match[1])
          ) {
            usernames.add(match[1]);
          }
        }
      }

      return Array.from(usernames);
    }, Array.from(SYSTEM_PAGES));

    // remove the post author (first username is usually the poster)
    const postAuthor = postUrl.match(/instagram\.com\/p\/[^/]+/)?.[0];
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
      const loaded = await this.navigateWithRetry(`https://www.instagram.com/${username}/`);
      if (!loaded) return null;

      const pageText = await this.page.textContent("body") ?? "";

      const isPrivate = pageText.includes("This account is private") || pageText.includes("This Account is Private");

      // try meta tag first
      const metaContent = await this.page.locator('meta[property="og:description"]').getAttribute("content") ?? "";
      const numbers = metaContent.match(/([\d,.]+[KkMm]?)\s+(Followers|Following|Posts)/gi) ?? [];

      let followerCount = 0;
      let postCount = 0;

      for (const match of numbers) {
        const num = parseCount(match);
        if (/follower/i.test(match)) followerCount = num;
        if (/post/i.test(match)) postCount = num;
      }

      // fallback: parse from the header section on the page
      if (followerCount === 0) {
        const headerText = await this.page.locator("header").first().textContent() ?? "";
        const followerMatch = headerText.match(/([\d,.]+[KkMm]?)\s*follower/i);
        if (followerMatch) followerCount = parseCount(followerMatch[1]);
        const postMatch = headerText.match(/([\d,.]+)\s*post/i);
        if (postMatch) postCount = parseCount(postMatch[1]);
      }

      // fallback: try structured data in the page source
      if (followerCount === 0) {
        try {
          const content = await this.page.content();
          const followerJsonMatch = content.match(/"edge_followed_by":\s*\{"count":\s*(\d+)\}/);
          if (followerJsonMatch) followerCount = parseInt(followerJsonMatch[1]);
          const postJsonMatch = content.match(/"edge_owner_to_timeline_media":\s*\{"count":\s*(\d+)\}/);
          if (postJsonMatch) postCount = parseInt(postJsonMatch[1]);
        } catch {}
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

    const loaded = await this.navigateWithRetry(`https://www.instagram.com/${username}/`);
    if (!loaded) return [];

    // wait for posts grid with retry
    let found = false;
    const selectors = ['a[href*="/p/"]', 'a[href*="/reel/"]', 'article a'];
    for (const sel of selectors) {
      try {
        await this.page.waitForSelector(sel, { timeout: 8000 });
        found = true;
        break;
      } catch {}
    }

    if (!found) {
      // scroll and retry
      for (let i = 0; i < 3; i++) {
        await this.page.evaluate(() => window.scrollBy(0, 600));
        await randomDelay(1500, 2500);
      }
      try {
        await this.page.waitForSelector('a[href*="/p/"]', { timeout: 5000 });
        found = true;
      } catch {}
    }

    if (!found) return [];

    // scroll to load more posts
    for (let i = 0; i < 2; i++) {
      await this.page.evaluate(() => window.scrollBy(0, 600));
      await randomDelay(1000, 2000);
    }

    const hrefs = await this.page.locator('a[href*="/p/"]').evaluateAll(
      (els) => els.map((e) => e.getAttribute("href")).filter(Boolean)
    ) as string[];

    const uniqueHrefs = [...new Set(hrefs)].slice(0, maxPosts);
    const posts: Array<{ postId: string; url: string; caption: string }> = [];

    for (const href of uniqueHrefs) {
      try {
        const postId = href.split("/p/")[1]?.replace(/\//g, "") ?? "";
        const url = `https://www.instagram.com${href}`;

        const loaded = await this.navigateWithRetry(url, 1);
        if (!loaded) continue;

        let caption = "";
        try {
          caption = await this.page.locator('meta[property="og:description"]').getAttribute("content", { timeout: 5000 }) ?? "";
        } catch {}

        // fallback: grab caption from the page content
        if (!caption) {
          try {
            caption = await this.page.locator('meta[name="description"]').getAttribute("content", { timeout: 3000 }) ?? "";
          } catch {}
        }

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

  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    headless: false,
    args: ["--disable-blink-features=AutomationControlled"],
  });

  const context = await browser.newContext({
    userAgent: USER_AGENT,
    viewport: { width: 1280, height: 900 },
  });

  const page = await context.newPage();
  await page.goto("https://www.instagram.com/accounts/login/", { waitUntil: "domcontentloaded", timeout: 60000 });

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
