import { expect, test } from "bun:test";
import { FetchFetcher } from "../src/net";
import { NetworkError } from "../src/errors";

async function serveFixture() {
  let cookieSeen: string | null = null;
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      cookieSeen = req.headers.get("cookie");
      if (url.pathname === "/redirect") return Response.redirect(new URL("/target", req.url).href, 302);
      if (url.pathname === "/target") return new Response("landed", { headers: { "x-test": "yes" } });
      if (url.pathname === "/set-cookie")
        return new Response("ok", { headers: { "set-cookie": "session=abc123; Path=/; HttpOnly" } });
      if (url.pathname === "/echo") return new Response(cookieSeen ?? "");
      if (url.pathname === "/hang") return new Promise<Response>(() => {});
      if (url.pathname === "/form") return req.text().then((body) => new Response(body));
      return new Response("hello", { headers: { "content-type": "text/plain" } });
    },
  });
  return { server, base: `http://127.0.0.1:${server.port}`, seenCookie: () => cookieSeen };
}

test("get returns status/finalUrl/html/headers and follows redirects", async () => {
  const { server, base } = await serveFixture();
  try {
    const fetcher = new FetchFetcher();
    const page = await fetcher.get(`${base}/redirect`);
    expect(page.status).toBe(200);
    expect(page.finalUrl).toBe(`${base}/target`);
    expect(page.html).toBe("landed");
    expect(page.headers["x-test"]).toBe("yes");
  } finally {
    server.stop(true);
  }
});

test("cookies set by one response are sent on the next request to the same origin", async () => {
  const { server, base } = await serveFixture();
  try {
    const fetcher = new FetchFetcher();
    await fetcher.get(`${base}/set-cookie`);
    const page = await fetcher.get(`${base}/echo`);
    expect(page.html).toContain("session=abc123");
  } finally {
    server.stop(true);
  }
});

test("post sends a form body and returns the response", async () => {
  const { server, base } = await serveFixture();
  try {
    const fetcher = new FetchFetcher();
    const page = await fetcher.post(`${base}/form`, "a=1&b=2", "application/x-www-form-urlencoded");
    expect(page.html).toBe("a=1&b=2");
    expect(page.status).toBe(200);
  } finally {
    server.stop(true);
  }
});

test("timeout aborts a hanging server -> NetworkError", async () => {
  const { server, base } = await serveFixture();
  try {
    const fetcher = new FetchFetcher({ timeoutMs: 50 });
    await expect(fetcher.get(`${base}/hang`)).rejects.toBeInstanceOf(NetworkError);
  } finally {
    server.stop(true);
  }
});

test("invalid URL surfaces as NetworkError, not a raw TypeError", async () => {
  const fetcher = new FetchFetcher();
  await expect(fetcher.get("not a url")).rejects.toBeInstanceOf(NetworkError);
});
