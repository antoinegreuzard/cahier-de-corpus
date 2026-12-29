import assert from "node:assert/strict";
import test from "node:test";

test("the history guard starts before the router and keeps a traversal from it", async () => {
  const page = new EventTarget();
  const visited = [];
  let reloads = 0;
  for (const name of ["addEventListener", "dispatchEvent"])
    globalThis[name] = page[name].bind(page);
  globalThis.document = { documentElement: { dataset: {} } };
  globalThis.location = {
    pathname: "/journal",
    search: "?q=a%20b",
    reload: () => reloads++,
  };
  // Every frontend loads this file before its router.
  await import("../../instrumentation-client.ts");
  const { pageShown } = await import("../../src/history-guard.ts");
  // Some routers listen before hydration and display the page they kept.
  addEventListener("popstate", () => {
    visited.push(location.pathname + location.search);
    pageShown(location.pathname, location.search);
  });
  const traverse = (pathname, search = "") => {
    Object.assign(location, { pathname, search });
    dispatchEvent(new Event("popstate"));
  };

  // Only the section changed, whatever the encoding of the query.
  traverse("/journal", "?q=a+b");
  assert.equal(reloads, 0);
  assert.deepEqual(visited, ["/journal?q=a+b"]);

  traverse("/historique");
  assert.equal(reloads, 1);
  traverse("/journal", "?q=c");
  assert.equal(reloads, 2);
  assert.equal(visited.length, 1);

  // A page being left stays concealed until it has been loaded again.
  document.documentElement.dataset.sessionHidden = "leaving";
  traverse("/journal", "?q=a+b");
  assert.equal(reloads, 3);
});
