// eAcads online rankings API — Cloudflare Worker + D1 database.
// Setup: bind a D1 database as variable name "DB", run schema.sql once.
// Routes: GET /rankings -> {total, players:[...]} ; POST /sync {players:[...]} -> same rankings JSON.

var ENG_IDS = ["pos", "sva", "articles", "plurals", "compare", "sentences", "greetings", "polite-requests", "conversations", "formal-speaking"];
var STORY_IDS = ["broken-jar", "mango-tree", "brave-puppy", "singing-river"];
var MAX_PLAYERS = 5000;
var MAX_SYNC_PLAYERS = 200;
var MAX_RETURN = 500;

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
  var res = await env.DB.prepare("SELECT * FROM players").all();
  return res.results || [];
}

function computeRankings(rows) {
  var arr = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var eng = parseJsonObj(r.eng);
    var stories = parseJsonObj(r.stories);
    var mathGrade = (r.timed_total || 0) > 0 ? depEdGradeSv(Math.round((r.timed_correct || 0) / r.timed_total * 100)) : null;
    var vals = [];
    for (var e1 in eng) vals.push(eng[e1]);
    for (var e2 in stories) vals.push(stories[e2]);
    var engScore = vals.length ? Math.round(vals.reduce(function (a, b) { return a + b; }, 0) / vals.length) : null;
    var parts = [];
    if (mathGrade !== null) parts.push(mathGrade);
    if (engScore !== null) parts.push(engScore);
    var overall = parts.length ? Math.round(parts.reduce(function (a, b) { return a + b; }, 0) / parts.length) : null;
    arr.push({
      name: r.name, key: r.key,
      sessions: r.sessions || 0, total: r.timed_total || 0, correct: r.timed_correct || 0,
      stars: r.stars || 0, score: r.score || 0, best: r.best || 0,
      mathGrade: mathGrade, engScore: engScore, overall: overall,
      avg: overall === null ? 60 : overall
    });
  }
  arr.sort(function (a, b) {
    var ao = a.overall === null ? -1 : a.overall, bo = b.overall === null ? -1 : b.overall;
    return (bo - ao) || (b.correct - a.correct) || (b.sessions - a.sessions) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
  return { total: arr.length, players: arr.slice(0, MAX_RETURN) };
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
      stars: clampNum(p.stars, 0, 1000000000),
      score: clampNum(p.score, 0, 1000000000),
      best: clampNum(p.best, 0, 100)
    };
    var old = byKey[key];
    if (!old) {
      if (count >= MAX_PLAYERS) continue;
      old = byKey[key] = {
        key: key, name: name, sessions: 0, timed_correct: 0, timed_total: 0,
        stars: 0, score: 0, best: 0, eng: "{}", stories: "{}", updated: 0
      };
      count++;
    }
    var eng = parseJsonObj(old.eng);
    var stories = parseJsonObj(old.stories);
    if (inc.sessions >= (old.sessions || 0)) {
      old.name = name;
      old.sessions = inc.sessions;
      old.timed_correct = inc.timed_correct;
      old.timed_total = inc.timed_total;
      old.stars = inc.stars;
      old.score = inc.score;
      old.best = inc.best;
    }
    mergeItems(eng, p.eng, ENG_IDS);
    mergeItems(stories, p.stories, STORY_IDS);
    old.eng = JSON.stringify(eng);
    old.stories = JSON.stringify(stories);
    old.updated = now;
    await env.DB.prepare(
      "INSERT INTO players (key,name,sessions,timed_correct,timed_total,stars,score,best,eng,stories,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(key) DO UPDATE SET name=excluded.name, sessions=excluded.sessions, timed_correct=excluded.timed_correct, timed_total=excluded.timed_total, stars=excluded.stars, score=excluded.score, best=excluded.best, eng=excluded.eng, stories=excluded.stories, updated=excluded.updated"
    ).bind(old.key, old.name, old.sessions, old.timed_correct, old.timed_total, old.stars, old.score, old.best, old.eng, old.stories, old.updated).run();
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
