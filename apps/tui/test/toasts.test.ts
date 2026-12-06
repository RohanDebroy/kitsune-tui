import { expect, test } from "bun:test";
import { ToastService } from "../src/services/toasts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("push/list preserves order and returns ids", () => {
  const toasts = new ToastService();
  const id1 = toasts.push("error", "boom");
  const id2 = toasts.push("done", "ok");
  expect(toasts.list()).toEqual([
    { id: id1, kind: "error", message: "boom" },
    { id: id2, kind: "done", message: "ok" },
  ]);
});

test("toasts expire after ttl", async () => {
  const toasts = new ToastService({ ttlMs: 30 });
  toasts.push("info", "short");
  expect(toasts.list()).toHaveLength(1);
  await sleep(70);
  expect(toasts.list()).toEqual([]);
});

test("cap drops oldest beyond max", () => {
  const toasts = new ToastService({ max: 3 });
  toasts.push("info", "1");
  toasts.push("info", "2");
  toasts.push("info", "3");
  toasts.push("info", "4");
  expect(toasts.list().map((t) => t.message)).toEqual(["2", "3", "4"]);
});

test("dismiss removes one toast", () => {
  const toasts = new ToastService();
  const id = toasts.push("error", "gone soon");
  toasts.push("done", "stays");
  toasts.dismiss(id);
  expect(toasts.list().map((t) => t.message)).toEqual(["stays"]);
});

test("subscribe fires immediately and stops after unsubscribe", async () => {
  const toasts = new ToastService({ ttlMs: 30 });
  const seen: string[][] = [];
  const unsub = toasts.subscribe((list) => seen.push(list.map((t) => t.message)));
  expect(seen).toEqual([[]]); // immediate callback with current list
  toasts.push("info", "hi");
  expect(seen.at(-1)).toEqual(["hi"]);
  unsub();
  toasts.push("info", "after");
  await sleep(60); // let expiry fire too — no more callbacks after unsubscribe
  expect(seen.at(-1)).toEqual(["hi"]);
});

test("dispose clears pending expiry timers (quit path: no lingering handles)", async () => {
  const toasts = new ToastService({ ttlMs: 30 });
  toasts.push("info", "linger");
  toasts.dispose();
  await sleep(70);
  // Toast remains listed (dispose only stops expiry, so the process can exit promptly).
  expect(toasts.list().map((t) => t.message)).toEqual(["linger"]);
});
