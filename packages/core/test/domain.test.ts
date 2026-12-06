import { expect, test } from "bun:test";
import { normalizeTitleKey } from "../src/domain";

test("normalizeTitleKey lowercases, strips punctuation and collapses whitespace", () => {
  expect(normalizeTitleKey("  The Great Ruler [Da Zhuzai] ")).toBe("the great ruler da zhuzai");
  expect(normalizeTitleKey("Martial Universe:  Season 7!")).toBe("martial universe season 7");
  expect(normalizeTitleKey("")).toBe("");
});
