// eAcads online rankings API — Cloudflare Worker + D1 database.
// Setup: bind a D1 database as variable name "DB", run schema.sql once.
// Routes: GET /rankings -> {total, players:[...]} ; POST /sync {players:[...]} -> same rankings JSON.
// Site-wide seasonal theme: GET /season -> {theme, expires} (theme null when never set by dev);
// POST /season {theme, dev:1, expires} -> {theme, expires} (dev sets the theme for every user; expires auto-removes it after its last day).

var ENG_IDS = ["pos", "sva", "articles", "plurals", "compare", "sentences", "greetings", "polite-requests", "conversations", "formal-speaking"];
var STORY_IDS = ["broken-jar", "mango-tree", "brave-puppy", "singing-river", "lost-kitten", "wooden-boat", "big-umbrella", "library-book"];
var HIST_IDS = ["geography", "ancient", "barangay", "sultanates", "magellan", "spanish-era", "revolts", "propaganda", "revolution", "american-era", "wwii", "independence", "presidents", "martial-law", "heroes", "more-heroes", "women-heroes", "government", "resilience", "firsts", "arts-music", "symbols", "culture", "heritage-sites", "timeline"];
var FIN_IDS = ["needs-wants", "coins-and-bills", "piggy-bank-saving", "budgeting-allowance", "making-a-budget", "prices-and-change", "comparing-prices", "spending-wisely", "saving-for-a-goal", "earning-money", "sharing-and-giving", "banks-and-safety", "handling-gift-money", "save-first-spend-later", "saving-for-emergencies", "reading-receipts", "borrowing-and-lending", "spotting-money-scams"];
var ENTRE_IDS = ["what-is-a-business", "business-ideas", "cost-price-profit", "starting-small", "making-products", "selling-to-customers", "advertising-honestly", "keeping-records", "know-your-customers", "pricing-fairly", "teamwork-in-business", "growing-your-business", "learning-from-mistakes", "selling-safely-online"];
var SCI_IDS = ["scientific-method", "living-things", "animals", "plants", "matter", "senses-health", "ecosystems", "human-body", "light-sound-heat", "weather-water", "earth-space", "forces-motion", "electricity-magnetism", "rocks-earth", "environment"];
var MAX_PLAYERS = 5000;
var MAX_SYNC_PLAYERS = 200;
var MAX_RETURN = 500;
var MAX_PHOTO_LEN = 24000;
var photoColumnEnsured = false;
var adjColumnEnsured = false;
var histColumnEnsured = false;
var sciColumnEnsured = false;
var finColumnEnsured = false;
var entreColumnEnsured = false;
var lesColumnsEnsured = false;
var accountsColsEnsured = false;
function validPhoto(v) {
  if (typeof v !== "string" || v.length > MAX_PHOTO_LEN) return "";
  if (v.indexOf("data:image/jpeg;base64,") !== 0) return "";
  return /^[A-Za-z0-9+/=]+$/.test(v.slice(23)) ? v : "";
}
var SEASON_LENGTH_MS = 90 * 24 * 60 * 60 * 1000;
var SEASON_EPOCH_MS = Date.UTC(2026, 11, 23); // season 1 starts 2026-12-23
function seasonStartMs(now) {
  now = now || Date.now();
  return SEASON_EPOCH_MS + Math.floor((now - SEASON_EPOCH_MS) / SEASON_LENGTH_MS) * SEASON_LENGTH_MS;
}
async function ensureSeason(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  var cur = String(seasonStartMs());
  var res = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind("season_start").all();
  var stored = res.results && res.results[0] ? String(res.results[0].value) : null;
  if (stored !== cur) {
    await env.DB.prepare("DELETE FROM players").run();
    await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind("season_start", cur).run();
  }
}

var SEASON_THEMES_W = ["christmas", "newyear", "valentine", "anniversary", "halloween", "auto"];
async function seasonGet(env) {
  await ensureBeeTables(env);
  var res = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind("season_theme").all();
  var v = res.results && res.results[0] ? String(res.results[0].value) : null;
  if (v !== null && v !== "" && SEASON_THEMES_W.indexOf(v) < 0) v = null;
  var eres = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind("season_theme_expires").all();
  var estr = eres.results && eres.results[0] ? String(eres.results[0].value) : "";
  var exp = parseInt(eres.results && eres.results[0] ? String(eres.results[0].value) : "", 10) || 0;
  return { theme: v, expires: exp > 0 ? exp : null };
}
async function seasonSet(env, body) {
  var o = body && typeof body === "object" ? body : {};
  if (o.dev !== 1 && o.dev !== true) return { error: "dev only", status: 403 };
  var t = typeof o.theme === "string" ? o.theme.trim().toLowerCase() : "";
  if (t !== "" && SEASON_THEMES_W.indexOf(t) < 0) return { error: "bad theme", status: 400 };
  var exp = 0;
  if (o.expires !== null && o.expires !== undefined && o.expires !== "") {
    if (typeof o.expires !== "number" || !isFinite(o.expires)) return { error: "bad expires", status: 400 };
    exp = Math.floor(o.expires);
    if (!(exp > 0) || exp > 4102444800000) return { error: "bad expires", status: 400 };
  }
  if (!t || t === "auto") exp = 0;
  await ensureBeeTables(env);
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind("season_theme", t).run();
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind("season_theme_expires", exp > 0 ? String(exp) : "").run();
  return { theme: t, expires: exp > 0 ? exp : null };
}

// ---------- Shared Weekly Boss: one HP pool for everyone (meta boss_state) ----------
var BOSS_MAX_HP_W = 5000;
function bossMondayOkW(wk) {
  if (typeof wk !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(wk)) return false;
  var p = wk.split("-").map(Number);
  var monday = Date.UTC(p[0], p[1] - 1, p[2]);
  if (isNaN(monday) || new Date(monday).getUTCDay() !== 1) return false;
  var nowDay = Math.floor(Date.now() / 86400000) * 86400000;
  var diff = (nowDay - monday) / 86400000;
  return diff >= -1 && diff <= 8;
}
function bossWeekIdxW(wk) {
  var p = wk.split("-").map(Number);
  var idx = Math.round((Date.UTC(p[0], p[1] - 1, p[2]) - Date.UTC(2026, 11, 21)) / 604800000);
  return idx < 0 ? 0 : idx;
}
function bossKeyOkW(raw) {
  return (typeof raw === "string" && /^[a-z0-9_ -]{1,45}$/.test(raw)) ? raw : "__device";
}
async function bossLoadW(env, week) {
  await ensureBeeTables(env);
  var res = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind("boss_state").all();
  var st = null;
  try { st = JSON.parse(res.results && res.results[0] ? String(res.results[0].value) : "null"); } catch (e) { st = null; }
  if (!st || st.week !== week || typeof st.hp !== "number") st = { week: week, hp: BOSS_MAX_HP_W, parts: {} };
  if (!st.parts || typeof st.parts !== "object") st.parts = {};
  return st;
}
async function bossSaveW(env, st) {
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind("boss_state", JSON.stringify(st)).run();
}
function bossPubW(st, key) {
  var hp = Math.max(0, Math.min(BOSS_MAX_HP_W, Math.floor(st.hp) || 0));
  return {
    week: st.week, idx: bossWeekIdxW(st.week), hp: hp, maxHp: BOSS_MAX_HP_W,
    defeated: hp <= 0, fighters: Object.keys(st.parts).length,
    mine: key && st.parts[key] ? Math.floor(st.parts[key]) || 0 : 0
  };
}
async function bossGetW(env, week, key) {
  if (!bossMondayOkW(week)) return { error: "bad_week", status: 400 };
  var st = await bossLoadW(env, week);
  return bossPubW(st, bossKeyOkW(key));
}
async function bossDamageW(env, body) {
  var o = body && typeof body === "object" ? body : {};
  var week = String(o.week || "");
  if (!bossMondayOkW(week)) return { error: "bad_week", status: 400 };
  var dmg = Math.floor(Number(o.dmg));
  if (!(dmg >= 1 && dmg <= 5)) return { error: "bad_dmg", status: 400 };
  var key = bossKeyOkW(o.key);
  var st = await bossLoadW(env, week);
  var applied = 0;
  if (st.hp > 0) {
    applied = Math.min(dmg, Math.floor(st.hp));
    st.hp -= applied;
    st.parts[key] = (Math.floor(st.parts[key]) || 0) + applied;
    await bossSaveW(env, st);
  }
  var out = bossPubW(st, key);
  out.applied = applied;
  return out;
}

// ---------- Accounts: one-time username + password (salted SHA-256, never plaintext) ----------
var ACCT_CD_MS_W = 7 * 24 * 60 * 60 * 1000;
var acctRateW = new Map();
function acctKeyOkW(name) {
  var n = String(name || "").replace(/\s+/g, " ").trim().slice(0, 40).toLowerCase();
  return /^[a-z0-9_ -]{1,45}$/.test(n) ? n : "";
}
async function acctHashHexW(salt, pw) {
  var buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + pw));
  var bytes = new Uint8Array(buf);
  var hex = "";
  for (var i = 0; i < bytes.length; i++) { var h = bytes[i].toString(16); hex += h.length < 2 ? "0" + h : h; }
  return hex;
}
async function accountAuthW(env, body, ipKey) {
  var o = body && typeof body === "object" ? body : {};
  var key = acctKeyOkW(o.u);
  if (!key) return { result: "badname", status: 400 };
  var pw = o.p;
  if (typeof pw !== "string" || pw.length < 4 || pw.length > 64) return { result: "weak", status: 400 };
  // basic rate limit: max 10 attempts per minute per IP+username (best effort, per-isolate)
  var rKey = String(ipKey || "unknown") + "|" + key;
  var now = Date.now();
  var rec = acctRateW.get(rKey);
  if (rec && now - rec.t < 60000 && rec.n >= 10) return { result: "slowdown", status: 429 };
  if (!rec || now - rec.t >= 60000) acctRateW.set(rKey, { n: 1, t: now }); else rec.n++;
  if (acctRateW.size > 5000) acctRateW.clear();
  await ensureBeeTables(env);
  var res = await env.DB.prepare("SELECT salt, hash, lc, lp FROM accounts WHERE key = ?").bind(key).all();
  var row = res.results && res.results[0] ? res.results[0] : null;
  if (row && typeof row.hash === "string" && row.hash) {
    var h = await acctHashHexW(String(row.salt || ""), pw);
    return { result: h === String(row.hash) ? "ok" : "badpass" };
  }
  var salt = crypto.randomUUID();
  var hash = await acctHashHexW(salt, pw);
  await env.DB.prepare("INSERT INTO accounts (key, salt, hash, lc, lp) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING").bind(key, salt, hash, 0, 0).run();
  return { result: "reg" };
}
function acctNextW(ts) {
  var t = typeof ts === "number" && isFinite(ts) ? Math.floor(ts) : 0;
  if (!t || t < 0) t = 0;
  var next = t + ACCT_CD_MS_W;
  return t && Date.now() < next ? next : 0;
}
function acctRateHitW(ipKey, key, purpose) {
  var rKey = String(ipKey || "unknown") + "|" + (purpose || "acct") + "|" + key;
  var now = Date.now();
  var rec = acctRateW.get(rKey);
  if (rec && now - rec.t < 60000 && rec.n >= 10) return true;
  if (!rec || now - rec.t >= 60000) acctRateW.set(rKey, { n: 1, t: now }); else rec.n++;
  if (acctRateW.size > 5000) acctRateW.clear();
  return false;
}
async function accountStatusW(env, body) {
  var o = body && typeof body === "object" ? body : {};
  var key = acctKeyOkW(o.u);
  if (!key) return { exists: false, hasPw: false, nextNameAt: 0, nextPhotoAt: 0 };
  await ensureBeeTables(env);
  var res = await env.DB.prepare("SELECT salt, hash, lc, lp FROM accounts WHERE key = ?").bind(key).all();
  var row = res.results && res.results[0] ? res.results[0] : null;
  var hasPw = !!(row && typeof row.hash === "string" && row.hash);
  return { exists: hasPw, hasPw: hasPw, nextNameAt: acctNextW(row ? row.lc : 0), nextPhotoAt: acctNextW(row ? row.lp : 0) };
}
async function accountChangePwW(env, body, ipKey) {
  var o = body && typeof body === "object" ? body : {};
  var key = acctKeyOkW(o.u);
  if (!key) return { result: "badname", status: 400 };
  var npw = o.p;
  if (typeof npw !== "string" || npw.length < 4 || npw.length > 64) return { result: "weak", status: 400 };
  if (acctRateHitW(ipKey, key, "pw")) return { result: "slowdown", status: 429 };
  await ensureBeeTables(env);
  var res = await env.DB.prepare("SELECT salt, hash, lc, lp FROM accounts WHERE key = ?").bind(key).all();
  var row = res.results && res.results[0] ? res.results[0] : null;
  if (!row || typeof row.hash !== "string" || !row.hash) return { result: "noaccount", status: 400 };
  var cur = o.cur;
  if (typeof cur !== "string" || !cur) return { result: "badpass" };
  var h = await acctHashHexW(String(row.salt || ""), cur);
  if (h !== String(row.hash)) return { result: "badpass" };
  var salt = crypto.randomUUID();
  var hash = await acctHashHexW(salt, npw);
  await env.DB.prepare("UPDATE accounts SET salt = ?, hash = ? WHERE key = ?").bind(salt, hash, key).run();
  return { result: "ok" };
}
async function accountChangeNameW(env, body, ipKey) {
  var o = body && typeof body === "object" ? body : {};
  var oldKey = acctKeyOkW(o.u);
  var dispNew = String(o.nu || "").replace(/\s+/g, " ").trim().slice(0, 40);
  var newKey = acctKeyOkW(dispNew);
  if (!oldKey || !newKey) return { result: "badname", status: 400 };
  if (oldKey === newKey) return { result: "same" };
  if (acctRateHitW(ipKey, oldKey, "name")) return { result: "slowdown", status: 429 };
  await ensureBeeTables(env);
  var res = await env.DB.prepare("SELECT salt, hash, lc, lp FROM accounts WHERE key = ?").bind(oldKey).all();
  var row = res.results && res.results[0] ? res.results[0] : null;
  if (!row || typeof row.hash !== "string" || !row.hash) return { result: "noaccount", status: 400 };
  var pw = o.p;
  if (typeof pw !== "string" || !pw) return { result: "badpass" };
  var h = await acctHashHexW(String(row.salt || ""), pw);
  if (h !== String(row.hash)) return { result: "badpass" };
  var now = Date.now();
  var lc = typeof row.lc === "number" ? Math.floor(row.lc) : 0;
  if (lc && now - lc < ACCT_CD_MS_W) return { result: "cooldown", nextNameAt: lc + ACCT_CD_MS_W };
  var nres = await env.DB.prepare("SELECT salt, hash, lc, lp FROM accounts WHERE key = ?").bind(newKey).all();
  var nrow = nres.results && nres.results[0] ? nres.results[0] : null;
  if (nrow && typeof nrow.hash === "string" && nrow.hash) return { result: "taken" };
  var pTaken = false;
  try {
    var pres = await env.DB.prepare("SELECT key FROM players WHERE key = ?").bind(newKey).all();
    pTaken = !!(pres.results && pres.results[0]);
  } catch (e) { pTaken = false; }
  if (pTaken) return { result: "taken" };
  // Move the account, rankings player, and weekly-boss damage to the new key.
  await env.DB.prepare("UPDATE accounts SET key = ?, lc = ? WHERE key = ?").bind(newKey, now, oldKey).run();
  try { await env.DB.prepare("UPDATE players SET key = ?, name = ? WHERE key = ?").bind(newKey, dispNew, oldKey).run(); } catch (e) {}
  var bres = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind("boss_state").all();
  var bst = null;
  try { bst = JSON.parse(bres.results && bres.results[0] ? String(bres.results[0].value) : "null"); } catch (e) { bst = null; }
  if (bst && bst.parts && typeof bst.parts === "object" && bst.parts[oldKey]) {
    bst.parts[newKey] = (Math.floor(bst.parts[newKey]) || 0) + (Math.floor(bst.parts[oldKey]) || 0);
    delete bst.parts[oldKey];
    await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind("boss_state", JSON.stringify(bst)).run();
  }
  return { result: "ok", key: newKey };
}

var CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jsonRes(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json" }, CORS)
  });
}

function depEdGradeSv(raw) {
  raw = Math.max(0, Math.min(100, raw));
  if (raw >= 50) return Math.min(100, 75 + Math.floor((raw - 50) / 2));
  return Math.max(60, 75 - Math.ceil((50 - raw) / 2));
}

function clampAdj(v) {
  var n = Number(v);
  if (!isFinite(n) || n < 0) return 0;
  n = Math.round(n * 10) / 10;
  return n > 1000000000 ? 1000000000 : n;
}

// Grade from bonus-adjusted correct answers (falls back to plain correct for
// players synced before adjCorrect existed).
function mathGradeAdjSv(adjCorrect, correct, total) {
  if (!(total > 0)) return null;
  var eff = adjCorrect > 0 ? adjCorrect : (correct || 0);
  return depEdGradeSv(Math.round(Math.min(total, eff) / total * 100));
}

function clampNum(v, lo, hi) {
  var n = typeof v === "number" && isFinite(v) ? Math.floor(v) : 0;
  return Math.max(lo, Math.min(hi, n));
}

function mergeItems(dst, src, whitelist) {
  if (!src || typeof src !== "object") return;
  for (var i = 0; i < whitelist.length; i++) {
    var id = whitelist[i];
    if (Object.prototype.hasOwnProperty.call(src, id)) {
      var v = clampNum(src[id], 0, 100);
      if (v > (dst[id] || 0)) dst[id] = v;
    }
  }
}

function parseJsonObj(text) {
  try {
    var v = JSON.parse(text || "{}");
    return v && typeof v === "object" ? v : {};
  } catch (e) { return {}; }
}

async function loadPlayers(env) {
  if (!env || !env.DB) throw new Error("DB binding missing: bind your D1 database as variable name DB");
  await ensureSeason(env);
  if (!photoColumnEnsured) {
    try {
      await env.DB.prepare("ALTER TABLE players ADD COLUMN photo TEXT").run();
      photoColumnEnsured = true;
    } catch (e) {
      if (/duplicate/i.test(String((e && e.message) || e))) photoColumnEnsured = true;
    }
  }
  if (!adjColumnEnsured) {
    try {
      await env.DB.prepare("ALTER TABLE players ADD COLUMN adj_correct REAL NOT NULL DEFAULT 0").run();
      adjColumnEnsured = true;
    } catch (e) {
      if (/duplicate/i.test(String((e && e.message) || e))) adjColumnEnsured = true;
    }
  }
  if (!histColumnEnsured) {
    try {
      await env.DB.prepare("ALTER TABLE players ADD COLUMN hist TEXT").run();
      histColumnEnsured = true;
    } catch (e) {
      if (/duplicate/i.test(String((e && e.message) || e))) histColumnEnsured = true;
    }
  }
  if (!sciColumnEnsured) {
    try {
      await env.DB.prepare("ALTER TABLE players ADD COLUMN sci TEXT").run();
      sciColumnEnsured = true;
    } catch (e) {
      if (/duplicate/i.test(String((e && e.message) || e))) sciColumnEnsured = true;
    }
  }
  if (!finColumnEnsured) {
    try {
      await env.DB.prepare("ALTER TABLE players ADD COLUMN fin TEXT").run();
      finColumnEnsured = true;
    } catch (e) {
      if (/duplicate/i.test(String((e && e.message) || e))) finColumnEnsured = true;
    }
  }
  if (!entreColumnEnsured) {
    try {
      await env.DB.prepare("ALTER TABLE players ADD COLUMN entre TEXT").run();
      entreColumnEnsured = true;
    } catch (e) {
      if (/duplicate/i.test(String((e && e.message) || e))) entreColumnEnsured = true;
    }
  }
  if (!lesColumnsEnsured) {
    var lesCols = [
      "ALTER TABLE players ADD COLUMN les_games INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE players ADD COLUMN les_correct INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE players ADD COLUMN les_total INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE players ADD COLUMN les_points INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE players ADD COLUMN les_stars INTEGER NOT NULL DEFAULT 0"
    ];
    for (var li = 0; li < lesCols.length; li++) {
      try { await env.DB.prepare(lesCols[li]).run(); } catch (e) {
        if (!/duplicate/i.test(String((e && e.message) || e))) throw e;
      }
    }
    lesColumnsEnsured = true;
  }
  var res = await env.DB.prepare("SELECT * FROM players").all();
  return res.results || [];
}

function lessonStarsForSv(pct) { return pct >= 90 ? 3 : pct >= 70 ? 2 : pct >= 50 ? 1 : 0; }
function computeRankings(rows) {
  var arr = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var eng = parseJsonObj(r.eng);
    var stories = parseJsonObj(r.stories);
    var mathGrade = mathGradeAdjSv(r.adj_correct, r.timed_correct, r.timed_total);
    var vals = [], engPoints = 0, engStars = 0;
    for (var e1 in eng) { vals.push(eng[e1]); engPoints += eng[e1]; engStars += lessonStarsForSv(eng[e1]); }
    for (var e2 in stories) { vals.push(stories[e2]); engPoints += stories[e2]; engStars += lessonStarsForSv(stories[e2]); }
    var engScore = vals.length ? Math.round(vals.reduce(function (a, b) { return a + b; }, 0) / vals.length) : null;
    var hist = parseJsonObj(r.hist);
    var hVals = [], histPoints = 0, histStars = 0;
    for (var e3 in hist) { hVals.push(hist[e3]); histPoints += hist[e3]; histStars += lessonStarsForSv(hist[e3]); }
    var histScore = hVals.length ? Math.round(hVals.reduce(function (a, b) { return a + b; }, 0) / hVals.length) : null;
    var sci = parseJsonObj(r.sci);
    var sVals = [], sciPoints = 0, sciStars = 0;
    for (var e4 in sci) { sVals.push(sci[e4]); sciPoints += sci[e4]; sciStars += lessonStarsForSv(sci[e4]); }
    var sciScore = sVals.length ? Math.round(sVals.reduce(function (a, b) { return a + b; }, 0) / sVals.length) : null;
    var fin = parseJsonObj(r.fin);
    var fVals = [], finPoints = 0, finStars = 0;
    for (var e5 in fin) { fVals.push(fin[e5]); finPoints += fin[e5]; finStars += lessonStarsForSv(fin[e5]); }
    var finScore = fVals.length ? Math.round(fVals.reduce(function (a, b) { return a + b; }, 0) / fVals.length) : null;
    var entre = parseJsonObj(r.entre);
    var enVals = [], entrePoints = 0, entreStars = 0;
    for (var e6 in entre) { enVals.push(entre[e6]); entrePoints += entre[e6]; entreStars += lessonStarsForSv(entre[e6]); }
    var entreScore = enVals.length ? Math.round(enVals.reduce(function (a, b) { return a + b; }, 0) / enVals.length) : null;
    var parts = [];
    if (mathGrade !== null) parts.push(mathGrade);
    if (engScore !== null) parts.push(engScore);
    if (histScore !== null) parts.push(histScore);
    if (sciScore !== null) parts.push(sciScore);
    if (finScore !== null) parts.push(finScore);
    if (entreScore !== null) parts.push(entreScore);
    var overall = parts.length ? Math.round(parts.reduce(function (a, b) { return a + b; }, 0) / parts.length) : null;
    var lesPoints = (r.les_points || 0) > 0 ? r.les_points : engPoints + histPoints + sciPoints + finPoints + entrePoints;
    var lesStars = (r.les_stars || 0) > 0 ? r.les_stars : engStars + histStars + sciStars + finStars + entreStars;
    arr.push({
      name: r.name, key: r.key,
      sessions: (r.sessions || 0) + (r.les_games || 0), total: (r.timed_total || 0) + (r.les_total || 0), correct: (r.timed_correct || 0) + (r.les_correct || 0), adjCorrect: r.adj_correct || 0,
      stars: (r.stars || 0) + lesStars, score: Math.round((r.score || 0) + lesPoints), best: r.best || 0,
      mathGrade: mathGrade, engScore: engScore, histScore: histScore, sciScore: sciScore, finScore: finScore, entreScore: entreScore, overall: overall,
      photo: validPhoto(r.photo),
      avg: overall === null ? 60 : overall
    });
  }
  arr.sort(function (a, b) {
    var ao = a.overall === null ? -1 : a.overall, bo = b.overall === null ? -1 : b.overall;
    return ((b.score || 0) - (a.score || 0)) || ((b.stars || 0) - (a.stars || 0)) || (bo - ao) || (b.correct - a.correct) || (b.sessions - a.sessions) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
  var ss = seasonStartMs();
  return { total: arr.length, players: arr.slice(0, MAX_RETURN), seasonStart: ss, nextReset: ss + SEASON_LENGTH_MS };
}

async function syncPlayers(env, snap) {
  if (!snap || !Array.isArray(snap.players)) throw new Error("bad snapshot");
  var rows = await loadPlayers(env);
  var byKey = {};
  for (var i = 0; i < rows.length; i++) byKey[rows[i].key] = rows[i];
  await ensureBeeTables(env);
  var count = rows.length;
  var list = snap.players.slice(0, MAX_SYNC_PLAYERS);
  var now = Date.now();
  for (var j = 0; j < list.length; j++) {
    var p = list[j] || {};
    var name = String(p.name || "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!name) continue;
    var key = (typeof p.key === "string" && /^[a-z0-9_ -]{1,45}$/.test(p.key)) ? p.key : name.toLowerCase();
    var inc = {
      sessions: clampNum(p.sessions, 0, 1000000000),
      timed_correct: clampNum(p.timedCorrect, 0, 1000000000),
      timed_total: clampNum(p.timedTotal, 0, 1000000000),
      adj_correct: clampAdj(p.adjCorrect),
      stars: clampNum(p.stars, 0, 1000000000),
      score: clampNum(p.score, 0, 1000000000),
      best: clampNum(p.best, 0, 100),
      les_games: clampNum(p.lesGames, 0, 1000000000),
      les_correct: clampNum(p.lesCorrect, 0, 1000000000),
      les_total: clampNum(p.lesTotal, 0, 1000000000),
      les_points: clampNum(p.lesPoints, 0, 1000000000),
      les_stars: clampNum(p.lesStars, 0, 1000000000)
    };
    var engSrc = p.eng && typeof p.eng === "object" ? p.eng : {};
    var incPhoto = validPhoto(p.photo);
    var storiesSrc = p.stories && typeof p.stories === "object" ? p.stories : {};
    var histSrc = p.hist && typeof p.hist === "object" ? p.hist : {};
    var sciSrc = p.sci && typeof p.sci === "object" ? p.sci : {};
    var finSrc = p.fin && typeof p.fin === "object" ? p.fin : {};
    var entreSrc = p.entre && typeof p.entre === "object" ? p.entre : {};
    var hasAny = inc.sessions > 0 || inc.timed_correct > 0 || inc.timed_total > 0 || inc.stars > 0 || inc.score > 0 || inc.les_games > 0 || inc.les_correct > 0 || inc.les_total > 0 || inc.les_points > 0 || inc.les_stars > 0 || Object.keys(engSrc).length > 0 || Object.keys(storiesSrc).length > 0 || Object.keys(histSrc).length > 0 || Object.keys(sciSrc).length > 0 || Object.keys(finSrc).length > 0 || Object.keys(entreSrc).length > 0;
    if (!hasAny) continue;
    var old = byKey[key];
    if (!old) {
      if (count >= MAX_PLAYERS) continue;
      old = byKey[key] = {
        key: key, name: name, sessions: 0, timed_correct: 0, timed_total: 0, adj_correct: 0,
        stars: 0, score: 0, best: 0, les_games: 0, les_correct: 0, les_total: 0, les_points: 0, les_stars: 0, eng: "{}", stories: "{}", hist: "{}", sci: "{}", fin: "{}", entre: "{}", photo: "", updated: 0
      };
      count++;
    }
    var eng = parseJsonObj(old.eng);
    var stories = parseJsonObj(old.stories);
    var hist = parseJsonObj(old.hist);
    var sci = parseJsonObj(old.sci);
    var fin = parseJsonObj(old.fin);
    var entre = parseJsonObj(old.entre);
    if (inc.sessions >= (old.sessions || 0)) {
      old.name = name;
      old.sessions = inc.sessions;
      old.timed_correct = inc.timed_correct;
      old.timed_total = inc.timed_total;
      if (inc.adj_correct > 0) old.adj_correct = inc.adj_correct;
      old.stars = inc.stars;
      old.score = inc.score;
      old.best = inc.best;
    }
    if (inc.les_games >= (old.les_games || 0)) {
      old.les_games = inc.les_games;
      old.les_correct = inc.les_correct;
      old.les_total = inc.les_total;
    }
    if (inc.les_points > (old.les_points || 0)) old.les_points = inc.les_points;
    if (inc.les_stars > (old.les_stars || 0)) old.les_stars = inc.les_stars;
    mergeItems(eng, p.eng, ENG_IDS);
    mergeItems(stories, p.stories, STORY_IDS);
    mergeItems(hist, p.hist, HIST_IDS);
    mergeItems(sci, p.sci, SCI_IDS);
    mergeItems(fin, p.fin, FIN_IDS);
    mergeItems(entre, p.entre, ENTRE_IDS);
    old.eng = JSON.stringify(eng);
    old.stories = JSON.stringify(stories);
    old.hist = JSON.stringify(hist);
    old.sci = JSON.stringify(sci);
    old.fin = JSON.stringify(fin);
    old.entre = JSON.stringify(entre);
    if (incPhoto && incPhoto !== (old.photo || "")) {
      // Profile photo can change once every 7 days per account (server-enforced).
      var photoApplied = true;
      try {
        var apres = await env.DB.prepare("SELECT lp FROM accounts WHERE key = ?").bind(key).all();
        var arow = apres.results && apres.results[0] ? apres.results[0] : null;
        var lpv = arow && typeof arow.lp === "number" ? Math.floor(arow.lp) : 0;
        if (arow && lpv && now - lpv < ACCT_CD_MS_W) photoApplied = false;
        else if (arow) await env.DB.prepare("UPDATE accounts SET lp = ? WHERE key = ?").bind(now, key).run();
      } catch (e) { photoApplied = true; }
      if (photoApplied) old.photo = incPhoto;
    } else if (incPhoto) old.photo = incPhoto;
    old.updated = now;
    await env.DB.prepare(
      "INSERT INTO players (key,name,sessions,timed_correct,timed_total,adj_correct,stars,score,best,eng,stories,hist,sci,fin,entre,photo,updated,les_games,les_correct,les_total,les_points,les_stars) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(key) DO UPDATE SET name=excluded.name, sessions=excluded.sessions, timed_correct=excluded.timed_correct, timed_total=excluded.timed_total, adj_correct=excluded.adj_correct, stars=excluded.stars, score=excluded.score, best=excluded.best, eng=excluded.eng, stories=excluded.stories, hist=excluded.hist, sci=excluded.sci, fin=excluded.fin, entre=excluded.entre, photo=excluded.photo, updated=excluded.updated, les_games=excluded.les_games, les_correct=excluded.les_correct, les_total=excluded.les_total, les_points=excluded.les_points, les_stars=excluded.les_stars"
    ).bind(old.key, old.name, old.sessions, old.timed_correct, old.timed_total, old.adj_correct || 0, old.stars, old.score, old.best, old.eng, old.stories, old.hist || "{}", old.sci || "{}", old.fin || "{}", old.entre || "{}", old.photo || "", old.updated, old.les_games || 0, old.les_correct || 0, old.les_total || 0, old.les_points || 0, old.les_stars || 0).run();
  }
}


// ---------- Quiz Bee: real-time 2-player race (rooms in D1 races table) ----------
var BEE_QS = 10, BEE_MS = 60000, BEE_COUNTDOWN_MS = 5000;
var beeTablesEnsured = false;
async function ensureBeeTables(env) {
  if (beeTablesEnsured) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS races (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS accounts (key TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, lc INTEGER NOT NULL DEFAULT 0, lp INTEGER NOT NULL DEFAULT 0)").run();
  if (!accountsColsEnsured) {
    try { await env.DB.prepare("ALTER TABLE accounts ADD COLUMN lc INTEGER NOT NULL DEFAULT 0").run(); } catch (e) {}
    try { await env.DB.prepare("ALTER TABLE accounts ADD COLUMN lp INTEGER NOT NULL DEFAULT 0").run(); } catch (e) {}
    accountsColsEnsured = true;
  }
  beeTablesEnsured = true;
}
function beeRand(n) { return Math.floor(Math.random() * n); }
function beeGenQs() {
  var qs = [], seen = {}, guard = 0;
  var ops = ["+", "-", "×", "÷"];
  while (qs.length < BEE_QS && guard++ < 300) {
    var op = ops[beeRand(4)], a, b, ans, text;
    if (op === "+") { a = 12 + beeRand(87); b = 12 + beeRand(87); ans = a + b; text = a + " + " + b + " = ?"; }
    else if (op === "-") { a = 20 + beeRand(80); b = 5 + beeRand(Math.max(1, a - 10)); ans = a - b; text = a + " − " + b + " = ?"; }
    else if (op === "×") { a = 3 + beeRand(9); b = 3 + beeRand(9); ans = a * b; text = a + " × " + b + " = ?"; }
    else { b = 3 + beeRand(9); var c = 3 + beeRand(12); a = b * c; ans = c; text = a + " ÷ " + b + " = ?"; }
    if (seen[text]) continue;
    seen[text] = 1;
    qs.push({ text: text, answer: ans });
  }
  return qs;
}
function beeNewProg() { return { answered: 0, correct: 0, done: false, timedOut: false, finishMs: null }; }
function beeResultOf(r) {
  var p0 = r.prog[0], p1 = r.prog[1];
  if (p0.correct !== p1.correct) return p0.correct > p1.correct ? 0 : 1;
  if (p0.done && !p1.done) return 0;
  if (p1.done && !p0.done) return 1;
  if (p0.done && p1.done && p0.finishMs !== p1.finishMs) return p0.finishMs < p1.finishMs ? 0 : 1;
  return -1;
}
function beeFinalize(r, now) {
  if (r.finished) return;
  var el = now - r.startTs;
  for (var i = 0; i < 2; i++) {
    var p = r.prog[i];
    if (!p.done && !p.timedOut && el >= BEE_MS) { p.timedOut = true; p.finishMs = BEE_MS; }
  }
  if ((r.prog[0].done || r.prog[0].timedOut) && (r.prog[1].done || r.prog[1].timedOut)) {
    r.finished = true;
    r.result = { winner: beeResultOf(r), correct: [r.prog[0].correct, r.prog[1].correct], finishMs: [r.prog[0].finishMs, r.prog[1].finishMs], answered: [r.prog[0].answered, r.prog[1].answered] };
  }
}
function beePublic(r, seat) {
  beeFinalize(r, Date.now());
  return {
    roomId: r.id, raceNo: r.raceNo, seat: seat,
    players: [r.players[0].name, r.players[1].name],
    questions: r.questions.map(function (q) { return q.text; }),
    mine: r.prog[seat], rival: r.prog[1 - seat],
    finished: r.finished, result: r.result,
    elapsedMs: Math.min(Math.max(0, Date.now() - r.startTs), BEE_MS),
    startTs: r.startTs, serverNow: Date.now()
  };
}
function beeMatchPayload(r, seat) {
  return {
    status: "matched", roomId: r.id, seat: seat, raceNo: r.raceNo,
    players: [r.players[0].name, r.players[1].name],
    questions: r.questions.map(function (q) { return q.text; }),
    startTs: r.startTs, serverNow: Date.now()
  };
}
async function beeGetQueue(env) {
  var res = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind("bee_queue").all();
  var v = res.results && res.results[0] ? String(res.results[0].value) : "[]";
  try { var a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
async function beeSetQueue(env, q) {
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind("bee_queue", JSON.stringify(q.slice(-200))).run();
}
async function beeLoadRoom(env, id) {
  var res = await env.DB.prepare("SELECT data FROM races WHERE id = ?").bind(id).all();
  if (!res.results || !res.results[0]) return null;
  try { return JSON.parse(res.results[0].data); } catch (e) { return null; }
}
async function beeSaveRoom(env, r) {
  await env.DB.prepare("INSERT INTO races (id, data, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated").bind(r.id, JSON.stringify(r), Date.now()).run();
}
async function beeHandle(env, method, body) {
  await ensureBeeTables(env);
  var o = body && typeof body === "object" ? body : {};
  var now = Date.now();
  if (method === "join") {
    var queue = await beeGetQueue(env);
    queue = queue.filter(function (q) { return q.roomId || (now - q.ts < 90000); });
    var name = String(o.name || "Player").replace(/[<>]/g, "").replace(/\\s+/g, " ").trim().slice(0, 24) || "Player";
    var ticket = "t" + beeRand(1000000000).toString(36) + now.toString(36) + beeRand(1000000).toString(36);
    var entry = { ticket: ticket, name: name, ts: now, roomId: null, seat: -1 };
    var opp = null;
    for (var i = 0; i < queue.length; i++) { if (!queue[i].roomId && queue[i].ticket !== ticket) { opp = queue[i]; break; } }
    if (opp) {
      var roomId = "r" + beeRand(1000000000).toString(36) + now.toString(36);
      var room = { id: roomId, created: now, raceNo: 1, startTs: now + BEE_COUNTDOWN_MS, players: [{ name: opp.name, ticket: opp.ticket }, { name: name, ticket: ticket }], questions: beeGenQs(), prog: [beeNewProg(), beeNewProg()], wantRematch: [false, false], extended: false, finished: false, result: null };
      await beeSaveRoom(env, room);
      opp.roomId = roomId; opp.seat = 0;
      entry.roomId = roomId; entry.seat = 1;
      queue.push(entry);
      await beeSetQueue(env, queue);
      var out = beeMatchPayload(room, 1);
      out.ticket = ticket;
      return out;
    }
    queue.push(entry);
    await beeSetQueue(env, queue);
    return { ticket: ticket, status: "waiting" };
  }
  if (method === "status") {
    var q2 = await beeGetQueue(env);
    for (var j = 0; j < q2.length; j++) {
      if (q2[j].ticket === String(o.ticket || "")) {
        if (!q2[j].roomId) return { status: "waiting" };
        var rr = await beeLoadRoom(env, q2[j].roomId);
        if (!rr) return { status: "expired" };
        // Late-delivery guard (v152): the waiting player (seat 0) learns about
        // the match via polling — if less than 1.5s of countdown remains,
        // push the go-time out once so they still see a fair countdown. The
        // rival's client re-syncs from state polls, which carry startTs.
        if (q2[j].seat === 0 && !rr.extended && !rr.finished && rr.startTs - now < 1500) { rr.startTs = now + 1500; rr.extended = true; await beeSaveRoom(env, rr); }
        return beeMatchPayload(rr, q2[j].seat);
      }
    }
    return { status: "expired" };
  }
  if (method === "leave") {
    var q3 = await beeGetQueue(env);
    q3 = q3.filter(function (q) { return q.ticket !== String(o.ticket || ""); });
    await beeSetQueue(env, q3);
    return { ok: true };
  }
  var room2 = await beeLoadRoom(env, String(o.roomId || ""));
  var seat2 = o.seat === 0 || o.seat === 1 ? o.seat : -1;
  if (!room2 || seat2 < 0) return { error: "no_room" };
  if (method === "answer") {
    beeFinalize(room2, now);
    var p = room2.prog[seat2];
    var q = room2.questions[o.qIndex] || null;
    var ok = false, correct = false;
    if (q && !p.done && !p.timedOut && o.qIndex === p.answered && now >= room2.startTs && now - room2.startTs < BEE_MS) {
      ok = true;
      correct = Math.floor(Number(o.value)) === q.answer;
      p.answered++;
      if (correct) p.correct++;
      if (p.answered >= room2.questions.length) { p.done = true; p.finishMs = now - room2.startTs; }
    }
    var st = beePublic(room2, seat2);
    await beeSaveRoom(env, room2);
    st.ok = ok; st.correct = correct; st.correctAnswer = q ? q.answer : null;
    return st;
  }
  if (method === "state") {
    var st2 = beePublic(room2, seat2);
    await beeSaveRoom(env, room2);
    return st2;
  }
  if (method === "timeout") {
    var p2 = room2.prog[seat2];
    if (!p2.done && !p2.timedOut) { p2.timedOut = true; p2.finishMs = Math.min(Math.max(0, now - room2.startTs), BEE_MS); }
    var st3 = beePublic(room2, seat2);
    await beeSaveRoom(env, room2);
    return st3;
  }
  if (method === "rematch") {
    room2.wantRematch[seat2] = true;
    if (room2.wantRematch[0] && room2.wantRematch[1]) {
      room2.raceNo++;
      room2.questions = beeGenQs();
      room2.prog = [beeNewProg(), beeNewProg()];
      room2.wantRematch = [false, false];
      room2.finished = false;
      room2.result = null;
      room2.startTs = now + BEE_COUNTDOWN_MS;
      room2.extended = false;
      room2.created = now;
    }
    var st4 = beePublic(room2, seat2);
    await beeSaveRoom(env, room2);
    return st4;
  }
  return { error: "bad_method" };
}

export default {
  async fetch(request, env) {
    var url = new URL(request.url);
    var path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    try {
      if (path === "/rankings" && request.method === "GET") {
        return jsonRes(computeRankings(await loadPlayers(env)));
      }
      if (path === "/sync" && request.method === "POST") {
        var text = await request.text();
        if (text.length > 500000) return jsonRes({ error: "too large" }, 413);
        var snap = JSON.parse(text);
        await syncPlayers(env, snap);
        return jsonRes(computeRankings(await loadPlayers(env)));
      }
      if (path === "/season" && request.method === "GET") {
        return jsonRes(await seasonGet(env));
      }
      if (path === "/season" && request.method === "POST") {
        var stext = await request.text();
        if (stext.length > 10000) return jsonRes({ error: "too large" }, 413);
        var sbody = {};
        try { sbody = JSON.parse(stext || "{}"); } catch (e) { sbody = {}; }
        var sres = await seasonSet(env, sbody);
        var sstatus = sres.status || 200;
        delete sres.status;
        return jsonRes(sres, sstatus);
      }
      if (path.indexOf("/bee/") === 0 && request.method === "POST") {
        var btext = await request.text();
        if (btext.length > 100000) return jsonRes({ error: "too large" }, 413);
        var bbody = {};
        try { bbody = JSON.parse(btext || "{}"); } catch (e) { bbody = {}; }
        return jsonRes(await beeHandle(env, path.slice(5), bbody));
      }
      if (path === "/account" && request.method === "POST") {
        var atext = await request.text();
        if (atext.length > 10000) return jsonRes({ error: "too large" }, 413);
        var abody = {};
        try { abody = JSON.parse(atext || "{}"); } catch (e) { abody = {}; }
        var ares = await accountAuthW(env, abody, request.headers.get("CF-Connecting-IP") || "unknown");
        var astatus = ares.status || 200;
        delete ares.status;
        return jsonRes(ares, astatus);
      }
      if (path === "/account/status" && request.method === "POST") {
        var astext = await request.text();
        if (astext.length > 10000) return jsonRes({ error: "too large" }, 413);
        var asbody = {};
        try { asbody = JSON.parse(astext || "{}"); } catch (e) { asbody = {}; }
        return jsonRes(await accountStatusW(env, asbody));
      }
      if (path === "/account/change-password" && request.method === "POST") {
        var aptext = await request.text();
        if (aptext.length > 10000) return jsonRes({ error: "too large" }, 413);
        var apbody = {};
        try { apbody = JSON.parse(aptext || "{}"); } catch (e) { apbody = {}; }
        var apres2 = await accountChangePwW(env, apbody, request.headers.get("CF-Connecting-IP") || "unknown");
        var apstatus = apres2.status || 200;
        delete apres2.status;
        return jsonRes(apres2, apstatus);
      }
      if (path === "/account/change-name" && request.method === "POST") {
        var antext = await request.text();
        if (antext.length > 10000) return jsonRes({ error: "too large" }, 413);
        var anbody = {};
        try { anbody = JSON.parse(antext || "{}"); } catch (e) { anbody = {}; }
        var anres = await accountChangeNameW(env, anbody, request.headers.get("CF-Connecting-IP") || "unknown");
        var anstatus = anres.status || 200;
        delete anres.status;
        return jsonRes(anres, anstatus);
      }
      if (path === "/boss" && request.method === "GET") {
        var bweek = url.searchParams.get("week") || "";
        var bkey = url.searchParams.get("key") || "";
        var bres = await bossGetW(env, bweek, bkey);
        var bstatus = bres.status || 200;
        delete bres.status;
        return jsonRes(bres, bstatus);
      }
      if (path === "/boss/damage" && request.method === "POST") {
        var btext2 = await request.text();
        if (btext2.length > 10000) return jsonRes({ error: "too large" }, 413);
        var bbody2 = {};
        try { bbody2 = JSON.parse(btext2 || "{}"); } catch (e) { bbody2 = {}; }
        var dbres = await bossDamageW(env, bbody2);
        var dbstatus = dbres.status || 200;
        delete dbres.status;
        return jsonRes(dbres, dbstatus);
      }
      if (path === "/") {
        return jsonRes({ ok: true, service: "eAcads rankings" });
      }
      return jsonRes({ error: "not found" }, 404);
    } catch (e) {
      return jsonRes({ error: String((e && e.message) || e) }, 500);
    }
  }
};
