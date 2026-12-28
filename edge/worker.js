// The public address. Cloudflare serves the page from the city next to the visitor, and this code
// answers for the API: from that city's cache, or from Django for a question nobody asked lately.
//
// It runs twice. On Pages it is the site. As a Worker it has the timer, which Pages lacks, and
// takes Django's own questions to the weather and place services.
const HELPERS = [
  "api.open-meteo.com",
  "geocoding-api.open-meteo.com",
  "photon.komoot.io",
  "nominatim.openstreetmap.org",
];

export default {
  async fetch(request, env, context) {
    const { pathname, search } = new URL(request.url);
    if (pathname === "/walkthrough.mp4") return film(request, env);
    if (pathname.startsWith("/out/")) return goOut(request, env, pathname.slice(5) + search);
    if (request.method !== "GET") return new Response("Not allowed\n", { status: 405 });
    const kept = await caches.default.match(request.url);
    if (kept) return kept;
    const answer = await fetch(env.API + pathname + search, {
      headers: {
        "X-Edge-Key": env.EDGE_KEY,
        "X-Visitor": request.headers.get("CF-Connecting-IP") ?? "",
      },
    });
    if (answer.ok && /s-maxage/.test(answer.headers.get("Cache-Control") ?? "")) {
      context.waitUntil(caches.default.put(request.url, answer.clone()));
    }
    return answer;
  },

  // The free API host sleeps after 15 quiet minutes and takes most of a minute to wake up. From
  // January it may sleep from 00:00 to 13:00 UTC, so that its 750 free hours last the month.
  async scheduled({ scheduledTime }, env) {
    const at = new Date(scheduledTime);
    if (at.getUTCFullYear() > 2026 && at.getUTCHours() < 13) return;
    const others = (env.ALSO_AWAKE ?? "").split(" ").filter(Boolean);
    await Promise.allSettled([`${env.API}/api/health`, ...others].map((url) => fetch(url)));
  },
};

// The API host shares its outgoing address with strangers who use up the free weather allowance
// of that address, so Django asks the weather and place services through here.
async function goOut(request, env, address) {
  const known = HELPERS.includes(address.split("/", 1)[0]);
  if (!known || request.headers.get("X-Edge-Key") !== env.EDGE_KEY) {
    return new Response("Not found\n", { status: 404 });
  }
  const answer = await fetch(`https://${address}`, {
    headers: { "User-Agent": request.headers.get("User-Agent") ?? "" },
  });
  return new Response(answer.body, {
    status: answer.status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// Browsers jump in a video by asking for a part of it, and Safari plays none without that.
// Static files come only as a whole, so the part is cut here.
async function film(request, env) {
  const file = await env.ASSETS.fetch(request.url);
  if (!file.ok) return file;
  const bytes = await file.arrayBuffer();
  const size = bytes.byteLength;
  const headers = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
  };
  const asked = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  if (!asked || (!asked[1] && !asked[2])) return new Response(bytes, { headers });
  const from = asked[1] ? Number(asked[1]) : Math.max(size - Number(asked[2]), 0);
  const to = asked[1] && asked[2] ? Math.min(Number(asked[2]), size - 1) : size - 1;
  if (from > to) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  headers["Content-Range"] = `bytes ${from}-${to}/${size}`;
  return new Response(bytes.slice(from, to + 1), { status: 206, headers });
}
