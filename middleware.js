// Vercel Edge Middleware — per-score Open Graph metadata for share links.
// Requests to /s?name=..&score=..&stars=..&games=..&rank=.. return the normal
// app HTML with og:title / og:description (and <title>) replaced by the
// player's own score, so link previews in Messenger/Facebook show THEIR score.
// Humans opening the link just get the regular app. All other paths untouched.
export const config = { matcher: "/s" };

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export default async function middleware(req) {
  try {
    const url = new URL(req.url);
    const name = (url.searchParams.get("name") || "Player").slice(0, 24);
    const score = Math.max(0, parseInt(url.searchParams.get("score") || "0", 10) || 0);
    const stars = Math.max(0, parseInt(url.searchParams.get("stars") || "0", 10) || 0);
    const games = Math.max(0, parseInt(url.searchParams.get("games") || "0", 10) || 0);
    const rank = parseInt(url.searchParams.get("rank") || "0", 10) || 0;
    const title = name + " scored " + score + " points on eAcads!";
    let desc = "⭐ " + stars + (stars === 1 ? " star" : " stars");
    if (games > 0) desc += " • " + games + (games === 1 ? " game" : " games") + " played";
    if (rank >= 1 && rank <= 3) desc += " • #" + rank + " rank";
    desc += " — can you beat that? Play free at eacads.vercel.app";
    const res = await fetch(new URL("/index.html", url.origin));
    let html = await res.text();
    html = html
      .replace(/<meta property="og:title"[^>]*>/, '<meta property="og:title" content="' + esc(title) + '">')
      .replace(/<meta property="og:description"[^>]*>/, '<meta property="og:description" content="' + esc(desc) + '">')
      .replace(/<title>[^<]*<\/title>/, "<title>" + esc(title) + "</title>")
      .replace(/<meta name="twitter:title"[^>]*>/, '<meta name="twitter:title" content="' + esc(title) + '">')
      .replace(/<meta name="twitter:description"[^>]*>/, '<meta name="twitter:description" content="' + esc(desc) + '">');
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=300"
      }
    });
  } catch (e) {
    return fetch(req);
  }
}
