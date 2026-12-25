import { fromMarkdown } from "mdast-util-from-markdown";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { resolveCorpusLink } from "../shared/corpus.ts";
import { applicationHref } from "../shared/navigation.ts";

export const DOCUMENT_LINK_LIMIT = 256;
// The index caps each file's bytes. Also bound the parsed tree, above what
// ordinary files reach within that cap.
export const DOCUMENT_COMPLEXITY_LIMITS = {
  depth: 256,
  nodes: 262144,
  containers: 16,
};
const complexityError = () => Error("DOCUMENT_LINK_COMPLEXITY_LIMIT");
function traverse<Node extends { children?: Node[] }>(
  root: Node,
  visit: (node: Node) => void,
) {
  const pending = [{ node: root, depth: 0 }];
  let visited = 0;
  while (pending.length) {
    const current = pending.pop()!;
    visited++;
    if (visited > DOCUMENT_COMPLEXITY_LIMITS.nodes) throw complexityError();
    visit(current.node);
    const descendants = current.node.children || [];
    if (!descendants.length) continue;
    if (
      current.depth >= DOCUMENT_COMPLEXITY_LIMITS.depth ||
      visited + pending.length + descendants.length >
        DOCUMENT_COMPLEXITY_LIMITS.nodes
    )
      throw complexityError();
    for (let i = descendants.length - 1; i >= 0; i--)
      pending.push({ node: descendants[i], depth: current.depth + 1 });
  }
}
// Micromark's cost grows quadratically with quotes and lists nested on one
// line, before any tree exists. Refuse such lines without parsing them.
function boundContainers(body: string) {
  const marker = /[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))/y;
  for (const line of body.split(/\r\n?|\n/)) {
    marker.lastIndex = 0;
    let count = 0;
    while (count <= DOCUMENT_COMPLEXITY_LIMITS.containers && marker.test(line))
      count++;
    if (
      count > DOCUMENT_COMPLEXITY_LIMITS.containers &&
      !/^[ \t]*([-*])(?:[ \t]*\1)+[ \t]*$/.test(line)
    )
      throw complexityError();
  }
}
const htmlBlock =
  /^(address|article|aside|blockquote|br|caption|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)$/;
const hiddenHtmlText = new Set(["script", "style", "template", "noscript"]);

export function resolveDocumentLink(
  base: string,
  href: string,
  roots?: readonly string[],
): {
  path: string;
  fragment: string;
  snapshot?: string;
  member?: string;
} | null {
  const app = applicationHref(href);
  if (!app) return resolveCorpusLink(base, href, roots);
  const url = new URL(app, "https://local.invalid");
  const path = url.searchParams.get("path");
  return url.pathname === "/corpus" && path
    ? {
        path,
        fragment: url.searchParams.get("fragment") || "",
        snapshot: url.searchParams.get("snapshot") || undefined,
        member: url.searchParams.get("member") || undefined,
      }
    : null;
}

function collectDocumentLinks(body: string, isHtml: boolean, text?: string[]) {
  const links = new Set<string>();
  const add = (href: string) => {
    if (href.length > 2000 || links.size >= DOCUMENT_LINK_LIMIT) return;
    if (
      applicationHref(href) ||
      (!href.startsWith("#") && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href))
    )
      links.add(href);
  };
  if (isHtml) {
    const pending: ({
      node: DefaultTreeAdapterMap["node"];
      includeText: boolean;
    } | null)[] = [{ node: parseFragment(body), includeText: Boolean(text) }];
    while (pending.length) {
      const current = pending.pop();
      if (!current) {
        text?.push(" ");
        continue;
      }
      const { node } = current;
      let includeText = current.includeText;
      if ("tagName" in node) {
        if (["a", "img", "link"].includes(node.tagName))
          for (const attr of node.attrs)
            if (["href", "src"].includes(attr.name)) add(attr.value);
        includeText &&= !hiddenHtmlText.has(node.tagName);
        if (includeText && htmlBlock.test(node.tagName)) {
          text?.push(" ");
          pending.push(null);
        }
      } else if (includeText && node.nodeName === "#text" && "value" in node) {
        text?.push(node.value);
      }
      if ("childNodes" in node)
        for (let i = node.childNodes.length - 1; i >= 0; i--)
          pending.push({ node: node.childNodes[i], includeText });
    }
  } else {
    boundContainers(body);
    // Emphasis never changes a link target, and resolving it is quadratic.
    const tree = fromMarkdown(body, {
      extensions: [{ disable: { null: ["attention"] } }],
    });
    const definitions = new Map<string, string>();
    type Node = {
      type: string;
      url?: string;
      identifier?: string;
      children?: Node[];
    };
    traverse<Node>(tree, (node) => {
      if (node.type === "definition" && node.identifier && node.url)
        definitions.set(node.identifier, node.url);
    });
    traverse<Node>(tree, (node) => {
      if (["link", "image"].includes(node.type) && node.url) add(node.url);
      if (
        ["linkReference", "imageReference"].includes(node.type) &&
        node.identifier
      ) {
        const href = definitions.get(node.identifier);
        if (href) add(href);
      }
    });
  }
  return [...links];
}

// Parse links without executing HTML or document instructions. The index's
// per-file byte cap bounds the input and the link cap bounds the result.
export function extractLinks(body: string, isHtml = false) {
  return collectDocumentLinks(body, isHtml);
}

export function extractHtmlIndex(body: string) {
  const text: string[] = [];
  const links = collectDocumentLinks(body, true, text);
  return { text: text.join("").replace(/\s+/g, " ").trim(), links };
}
