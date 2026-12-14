import { fromMarkdown } from "mdast-util-from-markdown";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { applicationHref } from "../shared/navigation.ts";
// Parse links without executing HTML or document instructions. Parsing input is
// bounded by the index's per-file byte cap; keep at most 256 distinct references.
export function extractLinks(body: string, isHtml = false) {
  const links = new Set<string>();
  const add = (href: string) => {
    if (href.length > 2000 || links.size >= 256) return;
    if (
      applicationHref(href) ||
      (!href.startsWith("#") && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href))
    )
      links.add(href);
  };
  if (isHtml) {
    const walk = (node: DefaultTreeAdapterMap["node"]) => {
      if ("tagName" in node && ["a", "img", "link"].includes(node.tagName))
        for (const attr of node.attrs)
          if (["href", "src"].includes(attr.name)) add(attr.value);
      if ("childNodes" in node)
        for (const child of node.childNodes) walk(child);
    };
    walk(parseFragment(body));
  } else {
    const tree = fromMarkdown(body);
    const definitions = new Map<string, string>();
    type Node = {
      type: string;
      url?: string;
      identifier?: string;
      children?: Node[];
    };
    const collect = (node: Node) => {
      if (node.type === "definition" && node.identifier && node.url)
        definitions.set(node.identifier, node.url);
      for (const child of node.children || []) collect(child);
    };
    collect(tree);
    const walk = (node: Node) => {
      if (["link", "image"].includes(node.type) && node.url) add(node.url);
      if (
        ["linkReference", "imageReference"].includes(node.type) &&
        node.identifier
      ) {
        const href = definitions.get(node.identifier);
        if (href) add(href);
      }
      for (const child of node.children || []) walk(child);
    };
    walk(tree);
  }
  return [...links];
}
