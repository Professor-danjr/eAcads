// Vercel Edge Middleware — live per-player Open Graph metadata for share links.
// Requests to /s?name=DJ return the normal app HTML with og:title /
// og:description (and <title>) built from the player's CURRENT standings
// (looked up live from the eAcads rankings API), and og:image / twitter:image
// pointed at /api/og, which renders the player's score card PNG on the fly —
// so a shared link's preview shows the card itself with their latest score.
// The score/stars/games/rank URL params (older links) are only a fallback
// when the player is not found or the API is unreachable. Humans opening
// the link just get the regular app. All other paths untouched.
export const config = { matcher: "/s" };

const RANKINGS_API = "https://eacads.dansoftware.workers.dev/rankings";

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function norm(s) {
  return String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function clampInt(v) {
  var n = parseInt(v, 10) || 0;
  return n < 0 ? 0 : n;
}

function buildMeta(name, score, stars, games, rank, showRank, overall) {
  var title = name + " scored " + score + " points on eAcads!";
  var desc = "⭐ " + stars + (stars === 1 ? " star" : " stars");
  if (games > 0) desc += " • " + games + (games === 1 ? " game" : " games") + " played";
  if (showRank && rank >= 1) desc += " • #" + rank + " rank";
  desc += " — can you beat that? Play free at eacads.vercel.app";
  return {
    title: title,
    desc: desc,
    name: name,
    score: score,
    stars: stars,
    games: games,
    rank: showRank ? rank : 0,
    overall: (overall === null || overall === undefined) ? null : overall
  };
}

// Find the player's current standing in the live rankings (already sorted
// best-first by the API). Returns null when not found / API unreachable.
async function currentStanding(nameParam) {
  try {
    var want = norm(nameParam);
    if (!want) return null;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 3000);
    var res;
    try {
      res = await fetch(RANKINGS_API, { signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return null;
    var data = await res.json();
    var players = (data && data.players) || [];
    for (var i = 0; i < players.length; i++) {
      var p = players[i] || {};
      var keyOk = norm(p.key) === want || (want === "guest player" && p.key === "__device");
      var nameOk = norm(p.name) === want;
      if (keyOk || nameOk) {
        return buildMeta(
          String(p.name || nameParam).slice(0, 24),
          clampInt(p.score),
          clampInt(p.stars),
          clampInt(p.sessions),
          i + 1,
          true,
          (p.overall === null || p.overall === undefined) ? null : clampInt(p.overall)
        );
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

function cardImageUrl(origin, meta) {
  var q = "?name=" + encodeURIComponent(meta.name) +
    "&score=" + meta.score +
    "&stars=" + meta.stars +
    "&games=" + meta.games +
    "&rank=" + meta.rank;
  if (meta.overall !== null) q += "&overall=" + meta.overall;
  return origin + "/api/og" + q;
}

export default async function middleware(req) {
  try {
    const url = new URL(req.url);
    const nameParam = (url.searchParams.get("name") || "").slice(0, 24);
    // Short links (/s?name=DJ with no score params) 302-redirect to the
    // score-versioned URL built from the player's CURRENT standings.
    // Facebook/Messenger cache previews per canonical URL, so a new score
    // means a new canonical URL and a fresh preview — no manual re-scrape
    // needed, while the link people actually send stays short.
    if (!url.searchParams.has("score")) {
      var live = await currentStanding(nameParam);
      if (live) {
        var target = new URL("/s", url.origin);
        target.searchParams.set("name", live.name);
        target.searchParams.set("score", String(live.score));
        target.searchParams.set("stars", String(live.stars));
        target.searchParams.set("games", String(live.games));
        target.searchParams.set("rank", String(live.rank));
        if (live.overall !== null) target.searchParams.set("overall", String(live.overall));
        return Response.redirect(target.href, 302);
      }
    }
    let meta = await currentStanding(nameParam);
    if (!meta && url.searchParams.has("score")) {
      // Fallback: frozen values baked into older shared links.
      var rankP = clampInt(url.searchParams.get("rank"));
      meta = buildMeta(
        nameParam || "Player",
        clampInt(url.searchParams.get("score")),
        clampInt(url.searchParams.get("stars")),
        clampInt(url.searchParams.get("games")),
        rankP,
        rankP >= 1 && rankP <= 3,
        url.searchParams.has("overall") ? clampInt(url.searchParams.get("overall")) : null
      );
    }
    const res = await fetch(new URL("/index.html", url.origin));
    let html = await res.text();
    if (meta) {
      var imgUrl = esc(cardImageUrl(url.origin, meta));
      html = html
        .replace(/<meta property="og:title"[^>]*>/, '<meta property="og:title" content="' + esc(meta.title) + '">')
        .replace(/<meta property="og:description"[^>]*>/, '<meta property="og:description" content="' + esc(meta.desc) + '">')
        .replace(/<meta property="og:image"[^>]*>/, '<meta property="og:image" content="' + imgUrl + '">')
        .replace(/<meta property="og:image:alt"[^>]*>/, '<meta property="og:image:alt" content="' + esc(meta.title) + '">')
        // Point canonical + og:url at THIS /s URL — otherwise Facebook
        // follows the root canonical and scrapes the generic homepage tags.
        .replace(/<meta property="og:url"[^>]*>/, '<meta property="og:url" content="' + esc(url.href) + '">')
        .replace(/<link rel="canonical"[^>]*>/, '<link rel="canonical" href="' + esc(url.href) + '">')
        .replace(/<title>[^<]*<\/title>/, "<title>" + esc(meta.title) + "</title>")
        .replace(/<meta name="twitter:title"[^>]*>/, '<meta name="twitter:title" content="' + esc(meta.title) + '">')
        .replace(/<meta name="twitter:description"[^>]*>/, '<meta name="twitter:description" content="' + esc(meta.desc) + '">')
        .replace(/<meta name="twitter:image"[^>]*>/, '<meta name="twitter:image" content="' + imgUrl + '">');
    }
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=60"
      }
    });
  } catch (e) {
    return fetch(req);
  }
}
