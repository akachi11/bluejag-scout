import initSqlJs, { Database as SqlJsDatabase } from "sql.js";
import path from "path";
import fs from "fs";

const DB_PATH = path.join(process.cwd(), "scout.db");

let db: SqlJsDatabase | null = null;

function save() {
  if (!db) return;
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

export async function initDb() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }
  initTables();
}

export function getDb(): SqlJsDatabase {
  if (!db) throw new Error("Database not initialized. Call initDb() first.");
  return db;
}

export function saveDb() {
  save();
}

function initTables() {
  const d = getDb();

  d.run(`
    CREATE TABLE IF NOT EXISTS influencers (
      username TEXT PRIMARY KEY,
      added_at TEXT DEFAULT (datetime('now')),
      active INTEGER DEFAULT 1
    )
  `);

  d.run(`
    CREATE TABLE IF NOT EXISTS fans (
      username TEXT PRIMARY KEY,
      discovered_via TEXT NOT NULL,
      discovered_at TEXT DEFAULT (datetime('now')),
      follower_count INTEGER,
      bio TEXT,
      is_private INTEGER DEFAULT 0,
      is_brand INTEGER DEFAULT 0,
      post_count INTEGER,
      last_scanned_at TEXT,
      times_surfaced INTEGER DEFAULT 0,
      times_interacted INTEGER DEFAULT 0,
      quality_score REAL DEFAULT 0.5,
      skipped INTEGER DEFAULT 0,
      skip_reason TEXT
    )
  `);

  d.run(`
    CREATE TABLE IF NOT EXISTS posts (
      post_id TEXT PRIMARY KEY,
      fan_username TEXT NOT NULL,
      url TEXT NOT NULL,
      caption TEXT,
      post_type TEXT,
      is_gym_related INTEGER DEFAULT 0,
      likes_count INTEGER,
      surfaced_at TEXT,
      interacted INTEGER DEFAULT 0,
      interacted_at TEXT,
      feedback TEXT
    )
  `);

  d.run(`
    CREATE TABLE IF NOT EXISTS scan_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_at TEXT DEFAULT (datetime('now')),
      influencer TEXT,
      fans_found INTEGER DEFAULT 0,
      fans_surfaced INTEGER DEFAULT 0,
      posts_surfaced INTEGER DEFAULT 0
    )
  `);

  d.run(`
    CREATE TABLE IF NOT EXISTS filter_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_type TEXT NOT NULL,
      pattern TEXT NOT NULL,
      action TEXT NOT NULL DEFAULT 'skip',
      learned_from TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  migrateDb(d);
  save();
}

function migrateDb(d: SqlJsDatabase) {
  const addColumn = (table: string, col: string, type: string) => {
    try { d.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); } catch {}
  };

  addColumn("fans", "last_post_scan", "TEXT");
  addColumn("fans", "is_consistent", "INTEGER DEFAULT 0");
  addColumn("fans", "consecutive_good_scans", "INTEGER DEFAULT 0");

  d.run(`
    CREATE TABLE IF NOT EXISTS learning_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_type TEXT NOT NULL,
      pattern TEXT NOT NULL,
      weight REAL DEFAULT -0.05,
      confirmations INTEGER DEFAULT 1,
      contradictions INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      last_reinforced_at TEXT DEFAULT (datetime('now')),
      UNIQUE(rule_type, pattern)
    )
  `);

  d.run(`
    CREATE TABLE IF NOT EXISTS feedback_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fan_username TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  d.run(`
    CREATE TABLE IF NOT EXISTS auto_skip_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fan_username TEXT NOT NULL,
      rule_id INTEGER,
      skipped_at TEXT DEFAULT (datetime('now')),
      undone INTEGER DEFAULT 0
    )
  `);
}

function queryAll(sql: string, params: any[] = []): any[] {
  const d = getDb();
  const stmt = d.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows: any[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(sql: string, params: any[] = []): any | null {
  const rows = queryAll(sql, params);
  return rows[0] ?? null;
}

function execute(sql: string, params: any[] = []) {
  const d = getDb();
  d.run(sql, params);
  save();
}

export function addInfluencer(username: string) {
  execute("INSERT OR IGNORE INTO influencers (username) VALUES (?)", [username]);
}

export function getActiveInfluencers(): string[] {
  return queryAll("SELECT username FROM influencers WHERE active = 1").map((r) => r.username);
}

export function saveFan(fan: {
  username: string;
  discovered_via: string;
  follower_count?: number;
  bio?: string;
  is_private?: boolean;
  is_brand?: boolean;
  post_count?: number;
}) {
  const existing = queryOne("SELECT username FROM fans WHERE username = ?", [fan.username]);
  if (existing) {
    execute(
      `UPDATE fans SET
        follower_count = COALESCE(?, follower_count),
        bio = COALESCE(?, bio),
        post_count = COALESCE(?, post_count),
        last_scanned_at = datetime('now')
      WHERE username = ?`,
      [fan.follower_count ?? null, fan.bio ?? null, fan.post_count ?? null, fan.username]
    );
  } else {
    execute(
      `INSERT INTO fans (username, discovered_via, follower_count, bio, is_private, is_brand, post_count)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        fan.username,
        fan.discovered_via,
        fan.follower_count ?? null,
        fan.bio ?? null,
        fan.is_private ? 1 : 0,
        fan.is_brand ? 1 : 0,
        fan.post_count ?? null,
      ]
    );
  }
}

export function savePost(post: {
  post_id: string;
  fan_username: string;
  url: string;
  caption?: string;
  post_type?: string;
  is_gym_related?: boolean;
  likes_count?: number;
}) {
  execute(
    `INSERT OR IGNORE INTO posts (post_id, fan_username, url, caption, post_type, is_gym_related, likes_count)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      post.post_id,
      post.fan_username,
      post.url,
      post.caption ?? null,
      post.post_type ?? null,
      post.is_gym_related ? 1 : 0,
      post.likes_count ?? null,
    ]
  );
}

export function getUnsurfacedFans(limit: number): any[] {
  return queryAll(
    `SELECT * FROM fans
     WHERE is_private = 0 AND is_brand = 0 AND skipped = 0 AND times_surfaced = 0
     ORDER BY quality_score DESC, discovered_at ASC
     LIMIT ?`,
    [limit]
  );
}

export function getFanGymPosts(username: string, limit: number): any[] {
  return queryAll(
    `SELECT * FROM posts
     WHERE fan_username = ? AND is_gym_related = 1 AND interacted = 0
     ORDER BY likes_count DESC
     LIMIT ?`,
    [username, limit]
  );
}

export function markFanSurfaced(username: string) {
  execute("UPDATE fans SET times_surfaced = times_surfaced + 1 WHERE username = ?", [username]);
}

export function markPostSurfaced(postId: string) {
  execute("UPDATE posts SET surfaced_at = datetime('now') WHERE post_id = ?", [postId]);
}

export function recordInteraction(postId: string, feedback?: string) {
  execute("UPDATE posts SET interacted = 1, interacted_at = datetime('now'), feedback = ? WHERE post_id = ?", [
    feedback ?? null,
    postId,
  ]);

  const post = queryOne("SELECT fan_username FROM posts WHERE post_id = ?", [postId]);
  if (post) {
    execute("UPDATE fans SET times_interacted = times_interacted + 1 WHERE username = ?", [
      post.fan_username,
    ]);
  }
}

export function updateQualityScore(username: string, score: number) {
  execute("UPDATE fans SET quality_score = ? WHERE username = ?", [score, username]);
}

export function skipFan(username: string, reason: string) {
  execute("UPDATE fans SET skipped = 1, skip_reason = ? WHERE username = ?", [reason, username]);
}

export function addFilterRule(ruleType: string, pattern: string, action: string, learnedFrom?: string) {
  execute("INSERT INTO filter_rules (rule_type, pattern, action, learned_from) VALUES (?, ?, ?, ?)", [
    ruleType,
    pattern,
    action,
    learnedFrom ?? null,
  ]);
}

export function getFilterRules(): any[] {
  return queryAll("SELECT * FROM filter_rules");
}

export function logScan(influencer: string, fansFound: number, fansSurfaced: number, postsSurfaced: number) {
  execute("INSERT INTO scan_log (influencer, fans_found, fans_surfaced, posts_surfaced) VALUES (?, ?, ?, ?)", [
    influencer,
    fansFound,
    fansSurfaced,
    postsSurfaced,
  ]);
}

export function getStats() {
  return {
    totalFans: queryOne("SELECT COUNT(*) as c FROM fans WHERE is_private = 0 AND is_brand = 0")?.c ?? 0,
    totalPosts: queryOne("SELECT COUNT(*) as c FROM posts WHERE is_gym_related = 1")?.c ?? 0,
    surfacedFans: queryOne("SELECT COUNT(*) as c FROM fans WHERE times_surfaced > 0")?.c ?? 0,
    interactedPosts: queryOne("SELECT COUNT(*) as c FROM posts WHERE interacted = 1")?.c ?? 0,
    totalRuns: queryOne("SELECT COUNT(*) as c FROM scan_log")?.c ?? 0,
  };
}

// --- Learning rules ---

export function getOrCreateLearningRule(ruleType: string, pattern: string, weight: number): any {
  const existing = queryOne(
    "SELECT * FROM learning_rules WHERE rule_type = ? AND pattern = ?",
    [ruleType, pattern]
  );
  if (existing) {
    execute(
      "UPDATE learning_rules SET confirmations = confirmations + 1, last_reinforced_at = datetime('now') WHERE id = ?",
      [existing.id]
    );
    return { ...existing, confirmations: existing.confirmations + 1 };
  }
  execute(
    "INSERT INTO learning_rules (rule_type, pattern, weight) VALUES (?, ?, ?)",
    [ruleType, pattern, weight]
  );
  return queryOne(
    "SELECT * FROM learning_rules WHERE rule_type = ? AND pattern = ?",
    [ruleType, pattern]
  );
}

export function getAllLearningRules(): any[] {
  return queryAll("SELECT * FROM learning_rules");
}

export function reinforceLearningRule(id: number) {
  execute(
    "UPDATE learning_rules SET confirmations = confirmations + 1, last_reinforced_at = datetime('now') WHERE id = ?",
    [id]
  );
}

export function contradictLearningRule(id: number) {
  execute(
    "UPDATE learning_rules SET contradictions = contradictions + 1 WHERE id = ?",
    [id]
  );
}

export function deleteLearningRule(id: number) {
  execute("DELETE FROM learning_rules WHERE id = ?", [id]);
}

export function decayLearningRules() {
  execute(
    `UPDATE learning_rules SET confirmations = MAX(1, confirmations - 1)
     WHERE last_reinforced_at < datetime('now', '-30 days') AND confirmations > 1`
  );
}

// --- Feedback log ---

export function logFeedback(username: string, action: string, reason?: string) {
  execute(
    "INSERT INTO feedback_log (fan_username, action, reason) VALUES (?, ?, ?)",
    [username, action, reason ?? null]
  );
}

export function getFeedbackStats() {
  return {
    engaged: queryOne("SELECT COUNT(*) as c FROM feedback_log WHERE action = 'engaged'")?.c ?? 0,
    notRelevant: queryOne("SELECT COUNT(*) as c FROM feedback_log WHERE action = 'not_relevant'")?.c ?? 0,
    greatFinds: queryOne("SELECT COUNT(*) as c FROM feedback_log WHERE action = 'great_find'")?.c ?? 0,
    rulesLearned: queryOne("SELECT COUNT(*) as c FROM learning_rules")?.c ?? 0,
  };
}

// --- Auto-skip log ---

export function logAutoSkip(username: string, ruleId: number) {
  execute(
    "INSERT INTO auto_skip_log (fan_username, rule_id) VALUES (?, ?)",
    [username, ruleId]
  );
}

export function undoAutoSkips(ruleId: number) {
  const skipped = queryAll(
    "SELECT fan_username FROM auto_skip_log WHERE rule_id = ? AND undone = 0",
    [ruleId]
  );
  for (const row of skipped) {
    execute("UPDATE fans SET skipped = 0, skip_reason = NULL WHERE username = ?", [row.fan_username]);
  }
  execute("UPDATE auto_skip_log SET undone = 1 WHERE rule_id = ?", [ruleId]);
  return skipped.length;
}

// --- Consistent fans + rescan ---

export function getFan(username: string): any | null {
  return queryOne("SELECT * FROM fans WHERE username = ?", [username]);
}

export function updateFanPostScan(username: string) {
  execute("UPDATE fans SET last_post_scan = datetime('now') WHERE username = ?", [username]);
}

export function incrementConsecutiveGoodScans(username: string) {
  execute(
    "UPDATE fans SET consecutive_good_scans = consecutive_good_scans + 1 WHERE username = ?",
    [username]
  );
  const fan = queryOne("SELECT consecutive_good_scans FROM fans WHERE username = ?", [username]);
  if (fan && fan.consecutive_good_scans >= 3) {
    execute("UPDATE fans SET is_consistent = 1 WHERE username = ?", [username]);
  }
}

export function getConsistentFansDueForRescan(limit: number): any[] {
  return queryAll(
    `SELECT * FROM fans
     WHERE is_consistent = 1 AND skipped = 0 AND is_private = 0
       AND (last_post_scan IS NULL OR last_post_scan < datetime('now', '-7 days'))
     ORDER BY quality_score DESC
     LIMIT ?`,
    [limit]
  );
}

export function getFansWithNewPostPotential(olderThanDays: number, limit: number): any[] {
  return queryAll(
    `SELECT * FROM fans
     WHERE is_private = 0 AND skipped = 0 AND times_surfaced > 0
       AND (last_post_scan IS NULL OR last_post_scan < datetime('now', '-' || ? || ' days'))
     ORDER BY quality_score DESC
     LIMIT ?`,
    [olderThanDays, limit]
  );
}
