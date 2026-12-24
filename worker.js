// eAcads online rankings API — Cloudflare Worker + D1 database.
// Setup: bind a D1 database as variable name "DB", run schema.sql once.
// Routes: GET /rankings -> {total, players:[...]} ; POST /sync {players:[...]} -> same rankings JSON.

var ENG_IDS = ["pos", "sva", "articles", "plurals", "compare", "sentences", "greetings", "polite-requests", "conversations", "formal-speaking"];
var STORY_IDS = ["broken-jar", "mango-tree", "brave-puppy", "singing-river", "lost-kitten", "wooden-boat", "big-umbrella", "library-book"];
var HIST_IDS = ["geography", "ancient", "barangay", "sultanates", "magellan", "spanish-era", "revolts", "propaganda", "revolution", "american-era", "wwii", "independence", "presidents", "martial-law", "heroes", "more-heroes", "women-heroes", "government", "resilience", "firsts", "arts-music", "symbols", "culture", "heritage-sites", "timeline"];
var SCI_IDS = ["scientific-method", "living-things", "animals", "plants", "matter", "senses-health", "ecosystems", "human-body", "light-sound-heat", "weather-water", "earth-space", "forces-motion", "electricity-magnetism", "rocks-earth", "environment"];
var MAX_PLAYERS = 5000;
var MAX_SYNC_PLAYERS = 200;
var MAX_RETURN = 500;
var MAX_PHOTO_LEN = 24000;
var photoColumnEnsured = false;
var adjColumnEnsured = false;
var histColumnEnsured = false;
var sciColumnEnsured = false;
var lesColumnsEnsured = false;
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
    var parts = [];
    if (mathGrade !== null) parts.push(mathGrade);
    if (engScore !== null) parts.push(engScore);
    if (histScore !== null) parts.push(histScore);
    if (sciScore !== null) parts.push(sciScore);
    var overall = parts.length ? Math.round(parts.reduce(function (a, b) { return a + b; }, 0) / parts.length) : null;
    var lesPoints = (r.les_points || 0) > 0 ? r.les_points : engPoints + histPoints + sciPoints;
    var lesStars = (r.les_stars || 0) > 0 ? r.les_stars : engStars + histStars + sciStars;
    arr.push({
      name: r.name, key: r.key,
      sessions: (r.sessions || 0) + (r.les_games || 0), total: (r.timed_total || 0) + (r.les_total || 0), correct: (r.timed_correct || 0) + (r.les_correct || 0), adjCorrect: r.adj_correct || 0,
      stars: (r.stars || 0) + lesStars, score: Math.round((r.score || 0) + lesPoints), best: r.best || 0,
      mathGrade: mathGrade, engScore: engScore, histScore: histScore, sciScore: sciScore, overall: overall,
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
    var hasAny = inc.sessions > 0 || inc.timed_correct > 0 || inc.timed_total > 0 || inc.stars > 0 || inc.score > 0 || inc.les_games > 0 || inc.les_correct > 0 || inc.les_total > 0 || inc.les_points > 0 || inc.les_stars > 0 || Object.keys(engSrc).length > 0 || Object.keys(storiesSrc).length > 0 || Object.keys(histSrc).length > 0 || Object.keys(sciSrc).length > 0;
    if (!hasAny) continue;
    var old = byKey[key];
    if (!old) {
      if (count >= MAX_PLAYERS) continue;
      old = byKey[key] = {
        key: key, name: name, sessions: 0, timed_correct: 0, timed_total: 0, adj_correct: 0,
        stars: 0, score: 0, best: 0, les_games: 0, les_correct: 0, les_total: 0, les_points: 0, les_stars: 0, eng: "{}", stories: "{}", hist: "{}", sci: "{}", photo: "", updated: 0
      };
      count++;
    }
    var eng = parseJsonObj(old.eng);
    var stories = parseJsonObj(old.stories);
    var hist = parseJsonObj(old.hist);
    var sci = parseJsonObj(old.sci);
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
    old.eng = JSON.stringify(eng);
    old.stories = JSON.stringify(stories);
    old.hist = JSON.stringify(hist);
    old.sci = JSON.stringify(sci);
    if (incPhoto) old.photo = incPhoto;
    old.updated = now;
    await env.DB.prepare(
      "INSERT INTO players (key,name,sessions,timed_correct,timed_total,adj_correct,stars,score,best,eng,stories,hist,sci,photo,updated,les_games,les_correct,les_total,les_points,les_stars) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(key) DO UPDATE SET name=excluded.name, sessions=excluded.sessions, timed_correct=excluded.timed_correct, timed_total=excluded.timed_total, adj_correct=excluded.adj_correct, stars=excluded.stars, score=excluded.score, best=excluded.best, eng=excluded.eng, stories=excluded.stories, hist=excluded.hist, sci=excluded.sci, photo=excluded.photo, updated=excluded.updated, les_games=excluded.les_games, les_correct=excluded.les_correct, les_total=excluded.les_total, les_points=excluded.les_points, les_stars=excluded.les_stars"
    ).bind(old.key, old.name, old.sessions, old.timed_correct, old.timed_total, old.adj_correct || 0, old.stars, old.score, old.best, old.eng, old.stories, old.hist || "{}", old.sci || "{}", old.photo || "", old.updated, old.les_games || 0, old.les_correct || 0, old.les_total || 0, old.les_points || 0, old.les_stars || 0).run();
  }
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
      if (path === "/") {
        return jsonRes({ ok: true, service: "eAcads rankings" });
      }
      return jsonRes({ error: "not found" }, 404);
    } catch (e) {
      return jsonRes({ error: String((e && e.message) || e) }, 500);
    }
  }
};
