import assert from "node:assert/strict";
import test from "node:test";
import { comparePaths } from "../../shared/collation.ts";

test("paths follow the French order with natural numbers", () => {
  const paths = ["b/10.md", "É/1.md", "b/2.md", "e/2.md", "Z.md", "a.md"];
  assert.deepEqual(
    [...paths].sort(comparePaths),
    [...paths].sort((a, b) => a.localeCompare(b, "fr", { numeric: true })),
  );
  assert.ok(comparePaths("b/2.md", "b/10.md") < 0);
  assert.ok(comparePaths("É/1.md", "Z.md") < 0);
});
