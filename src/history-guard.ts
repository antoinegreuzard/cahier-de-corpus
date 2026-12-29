/** The page on screen, which the address no longer names after a Back. */
let shown = "";
// The router and the browser can encode the same query differently.
const pageKey = (pathname: string, search: string) =>
  `${pathname}?${new URLSearchParams(search)}`;

export function pageShown(pathname: string, search: string) {
  shown = pageKey(pathname, search);
}
/**
 * Loads the page again, hence checks the access, on Back and Forward. Listeners
 * on window can run in the order they were added, even the capturing ones: start
 * this before the router, which would otherwise display a page it kept.
 */
export function guardHistory() {
  pageShown(location.pathname, location.search);
  addEventListener("popstate", (event) => {
    // A "#section" link only moves within the page already on screen.
    if (
      document.documentElement.dataset.sessionHidden !== "leaving" &&
      pageKey(location.pathname, location.search) === shown
    )
      return;
    event.stopImmediatePropagation();
    dispatchEvent(new Event("cahier:navigate")); // Cancels a pending search.
    dispatchEvent(new Event("cahier-session-ended")); // Conceals the page.
    location.reload();
  });
}
