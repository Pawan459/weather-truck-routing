// The public address. Cloudflare serves the page and every kept answer from the city next to the
// visitor; only a question nobody asked lately runs this Worker, which passes it on to Django.
const HELPERS = ["api.open-meteo.com", "photon.komoot.io", "nominatim.openstreetmap.org"];

export default {
  async fetch(request, env) {
    const { pathname, search } = new URL(request.url);
    if (pathname.startsWith("/out/")) return goOut(request, env, pathname.slice(5) + search);
    return fetch(env.API + pathname + search, {
      method: request.method,
      headers: {
        "Accept-Encoding": "gzip",
        "X-Edge-Key": env.EDGE_KEY,
        "X-Visitor": request.headers.get("CF-Connecting-IP") ?? "",
      },
    });
  },

  // The free API host sleeps after 15 quiet minutes and takes most of a minute to wake up.
  async scheduled(_event, env) {
    await fetch(env.API + "/api/health");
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
