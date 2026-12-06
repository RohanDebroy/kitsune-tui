import { expect, test } from "bun:test";
import { BrowserFetcher } from "../src/net-browser";

function fakeBrowser(counter: { launches: number; browserClosed: number; contextClosed: number }) {
  const page = {
    goto: async () => null,
    title: async () => "ok",
    content: async () => "<html><head><title>ok</title></head><body>hi</body></html>",
    waitForLoadState: async () => {},
    url: () => "https://x.example/",
  };
  const context = {
    newPage: async () => page,
    cookies: async () => [],
    close: async () => {
      counter.contextClosed++;
    },
  };
  return {
    newContext: async () => context,
    close: async () => {
      counter.browserClosed++;
    },
  };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("concurrent solves share one browser launch", async () => {
  const counter = { launches: 0, browserClosed: 0, contextClosed: 0 };
  const fetcher = new BrowserFetcher({
    timeoutMs: 5_000,
    launchBrowser: async () => {
      counter.launches++;
      await delay(30);
      return fakeBrowser(counter);
    },
  });
  const [a, b] = await Promise.all([fetcher.solve("https://x.example/a"), fetcher.solve("https://x.example/b")]);
  expect(counter.launches).toBe(1);
  expect(a.html).toContain("hi");
  expect(b.html).toContain("hi");
  await fetcher.close();
  expect(counter.browserClosed).toBe(1);
  expect(counter.contextClosed).toBe(2);
});

test("close() during an in-flight launch still closes the browser (no leak)", async () => {
  const counter = { launches: 0, browserClosed: 0, contextClosed: 0 };
  const fetcher = new BrowserFetcher({
    timeoutMs: 5_000,
    launchBrowser: async () => {
      counter.launches++;
      await delay(50);
      return fakeBrowser(counter);
    },
  });
  const solving = fetcher.solve("https://x.example/");
  const closing = fetcher.close();
  await Promise.allSettled([solving, closing]);
  expect(counter.launches).toBe(1);
  expect(counter.browserClosed).toBe(1);
});
