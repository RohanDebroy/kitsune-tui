import { expect, test } from "bun:test";
import { CookieJar } from "../src/net";

test("header() sends exact-domain and parent-domain cookies", () => {
  const jar = new CookieJar();
  jar.set({ name: "cf_clearance", value: "good", domain: "luciferdonghua.in", path: "/" });
  expect(jar.header("https://luciferdonghua.in/watch/ep-1/")).toContain("cf_clearance=good");
  expect(jar.header("https://sub.luciferdonghua.in/")).toContain("cf_clearance=good");
});

test("header() never leaks domain cookies to other origins (incl. lookalike hosts)", () => {
  const jar = new CookieJar();
  jar.set({ name: "cf_clearance", value: "good", domain: "luciferdonghua.in", path: "/" });
  expect(jar.header("https://evil.example/")).toBe("");
  expect(jar.header("https://luciferdonghua.in.evil.example/")).toBe("");
  expect(jar.header("https://notluciferdonghua.in/")).toBe("");
});

test("header() honours path scope, longest path first", () => {
  const jar = new CookieJar();
  jar.set({ name: "root", value: "1", path: "/" });
  jar.set({ name: "deep", value: "2", path: "/anime" });
  const deep = jar.header("https://x.example/anime/one-piece/");
  expect(deep.indexOf("deep=2")).toBeLessThan(deep.indexOf("root=1"));
  expect(jar.header("https://x.example/watch/ep-1/")).toBe("root=1");
});

test("constructor cookie header + absorb() replaces same name|domain|path", () => {
  const jar = new CookieJar("cf_clearance=old; other=1");
  expect(jar.header("https://anything.example/")).toContain("cf_clearance=old");
  jar.absorb([{ name: "cf_clearance", value: "new" }]);
  const header = jar.header("https://anything.example/");
  expect(header).toContain("cf_clearance=new");
  expect(header).not.toContain("cf_clearance=old");
  expect(header).toContain("other=1");
});

test("host-only Set-Cookie (no Domain attr) is scoped to the response host, never leaked", () => {
  const jar = new CookieJar();
  const headers = new Headers();
  headers.set("set-cookie", "session=abc123; Path=/");
  jar.addSetCookieHeaders(headers, "https://luciferdonghua.in/login");
  expect(jar.header("https://luciferdonghua.in/watch/ep-1/")).toContain("session=abc123");
  expect(jar.header("https://evil.example/")).toBe("");
});

test("header() with an unparseable URL returns empty (fail closed)", () => {
  const jar = new CookieJar("cf_clearance=good");
  expect(jar.header("not a url")).toBe("");
});
