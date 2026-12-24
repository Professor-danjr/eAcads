// Vercel Edge Function — dynamic score-card PNG for OG previews.
// GET /api/og?name=DJ[&score=&stars=&games=&rank=&overall=]
// Renders the player's score card (1200x630) from their CURRENT standings
// in the rankings API; the URL params are only a fallback. Used as the
// og:image / twitter:image of /s share links (see middleware.js).
import { ImageResponse } from "@vercel/og";
import React from "react";

export const config = { runtime: "edge" };

const RANKINGS_API = "https://eacads.dansoftware.workers.dev/rankings";
const SITE = "https://eacads.vercel.app";

function norm(s) {
  return String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function clampInt(v) {
  var n = parseInt(v, 10) || 0;
  return n < 0 ? 0 : n;
}

async function lookup(nameParam) {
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
      if (norm(p.key) === want || (want === "guest player" && p.key === "__device") || norm(p.name) === want) {
        return {
          name: String(p.name || nameParam).slice(0, 24),
          score: clampInt(p.score),
          stars: clampInt(p.stars),
          games: clampInt(p.sessions),
          rank: i + 1,
          overall: (p.overall === null || p.overall === undefined) ? null : clampInt(p.overall)
        };
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

function h(type, props) {
  var children = Array.prototype.slice.call(arguments, 2);
  return React.createElement.apply(null, [type, props].concat(children));
}

export default async function handler(req) {
  try {
    var url = new URL(req.url);
    var nameParam = (url.searchParams.get("name") || "Player").slice(0, 24);
    var st = await lookup(nameParam);
    if (!st && url.searchParams.has("score")) {
      st = {
        name: nameParam,
        score: clampInt(url.searchParams.get("score")),
        stars: clampInt(url.searchParams.get("stars")),
        games: clampInt(url.searchParams.get("games")),
        rank: clampInt(url.searchParams.get("rank")),
        overall: url.searchParams.has("overall") ? clampInt(url.searchParams.get("overall")) : null
      };
    }
    if (!st) st = { name: "eAcads", score: 0, stars: 0, games: 0, rank: 0, overall: null };
    var overallTxt = st.overall === null ? "—" : st.overall + "%";
    var link = "Play free: " + SITE + "/s?name=" + encodeURIComponent(st.name);
    var rankPill = (st.rank >= 1 && st.rank <= 3)
      ? h("div", { style: { display: "flex", backgroundColor: "#f59e0b", color: "#ffffff", fontWeight: 800, fontSize: 21, padding: "7px 16px", borderRadius: 999 } }, "#" + st.rank + " RANK")
      : h("div", null, "");
    var tree = h("div", { style: { display: "flex", flexDirection: "column", width: "100%", height: "100%", padding: "40px 56px", backgroundImage: "linear-gradient(120deg,#4338ca,#6d28d9,#a21caf)", color: "#ffffff", fontFamily: "sans-serif" } },
      h("div", { style: { display: "flex", flexDirection: "column" } },
        h("div", { style: { fontSize: 60, fontWeight: 900, lineHeight: 1 } }, "eAcads"),
        h("div", { style: { fontSize: 24, fontWeight: 600, opacity: 0.9, marginTop: 4 } }, "Practice makes perfect.")),
      h("div", { style: { display: "flex", flexDirection: "column", backgroundColor: "#ffffff", borderRadius: 28, padding: "22px 34px", marginTop: 22, width: 700 } },
        h("div", { style: { display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "center" } },
          h("div", { style: { color: "#7c3aed", fontWeight: 800, fontSize: 23, letterSpacing: 2 } }, "MY LEADERBOARD SCORE"),
          rankPill),
        h("div", { style: { color: "#1e1b4b", fontWeight: 900, fontSize: 54, marginTop: 8 } }, st.name),
        h("div", { style: { display: "flex", flexDirection: "row", alignItems: "flex-end", marginTop: 4 } },
          h("div", { style: { color: "#4f46e5", fontWeight: 900, fontSize: 88, lineHeight: 1 } }, String(st.score)),
          h("div", { style: { color: "#6b7280", fontWeight: 700, fontSize: 24, marginLeft: 14, marginBottom: 8 } }, "POINTS")),
        h("div", { style: { color: "#374151", fontWeight: 600, fontSize: 27, marginTop: 10 } },
          st.stars + (st.stars === 1 ? " star" : " stars") + "   •   Overall " + overallTxt + "   •   " + st.games + (st.games === 1 ? " game" : " games") + " played")),
      h("div", { style: { display: "flex", flexDirection: "column", marginTop: 20 } },
        h("div", { style: { fontSize: 24, opacity: 0.92 } }, "Math • English • History — free practice for Filipino learners"),
        h("div", { style: { display: "flex", alignSelf: "flex-start", backgroundColor: "#ffffff", color: "#4338ca", fontWeight: 800, fontSize: 27, padding: "9px 24px", borderRadius: 999, marginTop: 12 } }, link)));
    return new ImageResponse(tree, {
      width: 1200,
      height: 630,
      headers: { "Cache-Control": "public, max-age=300, s-maxage=300" }
    });
  } catch (e) {
    return new Response("eAcads", { status: 500 });
  }
}
