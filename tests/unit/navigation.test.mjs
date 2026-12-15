import test from "node:test";
import assert from "node:assert/strict";
import {
  applicationHref,
  canonicalHref,
  legacyLocation,
} from "../../shared/navigation.ts";
const origins = ["https://cahier.example.test", "https://worker.example.test"];
test("old bookmarks and embedded application references preserve versions, paths and sections", () => {
  for (const target of [
    "/documents/id?version=7#comparaison",
    "/corpus?path=Pi%C3%A8ces%2Fa.zip&snapshot=abc&member=b%2Fnote.md&fragment=section",
    "/historique?publication=id",
    "/",
  ]) {
    assert.equal(legacyLocation("#" + target), target);
    for (const prefix of [
      "",
      "#",
      "/#",
      "https://cahier.example.test/#",
      "https://worker.example.test",
    ])
      assert.equal(applicationHref(prefix + target, origins), target);
  }
  for (const invalid of [
    "//evil.test/",
    "/\\evil.test/",
    "javascript:alert(1)",
    "https://evil.test/corpus",
    "/api/session",
    "/documents/../api/session",
    "/documents/%2e%2e/api/session",
    "https://user:secret@cahier.example.test/corpus",
  ])
    assert.equal(applicationHref(invalid, origins), null);
  assert.equal(legacyLocation("#section"), null);
  assert.equal(canonicalHref("#section"), "#section");
});
