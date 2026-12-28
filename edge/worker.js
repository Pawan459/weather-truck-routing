// The public address. Cloudflare serves the page and every kept answer from the city next to the
// visitor; only a question nobody asked lately runs this Worker, which passes it on to Django.
export default {
  async fetch(request, env) {
    const { pathname, search } = new URL(request.url);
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
