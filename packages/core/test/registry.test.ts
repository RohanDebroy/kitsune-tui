import { expect, test } from "bun:test";
import type { Provider } from "../src/provider";
import { Registry, type ProviderRegistration } from "../src/registry";

function fake(id: string, capabilities: Provider["capabilities"]): Provider {
  return {
    id,
    name: id,
    kinds: new Set(["anime"]),
    capabilities,
    async search() {
      return [];
    },
  };
}

const registrations: ProviderRegistration[] = [
  { provider: fake("b", new Set(["SEARCH"])), priority: 20, enabled: true },
  { provider: fake("a", new Set(["SEARCH"])), priority: 10, enabled: true },
  { provider: fake("c", new Set(["SEARCH"])), priority: 5, enabled: false },
  { provider: fake("d", new Set(["FEEDS"])), priority: 1, enabled: true },
];

test("list(SEARCH) returns enabled SEARCH-capable providers in priority order", () => {
  expect(new Registry(registrations).list("SEARCH").map((p) => p.id)).toEqual(["a", "b"]);
});

test("list() without capability returns all enabled by priority", () => {
  expect(new Registry(registrations).list().map((p) => p.id)).toEqual(["d", "a", "b"]);
});

test("get(id) returns the registration regardless of enabled state", () => {
  const registry = new Registry(registrations);
  expect(registry.get("c")?.enabled).toBe(false);
  expect(registry.get("missing")).toBeUndefined();
});
