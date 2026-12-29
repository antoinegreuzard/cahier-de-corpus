import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import {
  parseFragment,
  Tokenizer,
  TokenizerMode,
  type DefaultTreeAdapterMap,
} from "parse5";
import { resolveCorpusLink } from "../shared/corpus.ts";
import { applicationHref } from "../shared/navigation.ts";
import { boundedHtml } from "./html-limits.ts";

export const DOCUMENT_LINK_LIMIT = 256;
// The index caps each file's bytes. Also bound the parsed tree, above what
// ordinary files reach within that cap.
export const DOCUMENT_COMPLEXITY_LIMITS = {
  depth: 256,
  nodes: 262144,
  containers: 16,
  parserSteps: 2 ** 29,
  milliseconds: 20_000,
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
type MarkdownExtension = NonNullable<Options["extensions"]>[number];
type Construct = Extract<
  NonNullable<NonNullable<MarkdownExtension["text"]>[string]>,
  { tokenize: unknown }
>;
const containers = new Set(["blockQuote", "listOrdered", "listUnordered"]);
// Micromark's cost is quadratic for some inputs, before any tree exists. Add up
// that work while it parses, within one budget for the document. One step takes
// about ten nanoseconds, so ordinary files that parse in seconds still pass.
// The clock stops what this estimate misses, except in Cloudflare Workers, where
// it stands still during a computation.
function boundedMarkdown(): MarkdownExtension {
  const deadline = performance.now() + DOCUMENT_COMPLEXITY_LIMITS.milliseconds;
  const checkClock = () => {
    if (performance.now() > deadline) throw complexityError();
  };
  let steps = 0;
  const spend = (count: number) => {
    steps += count;
    if (steps > DOCUMENT_COMPLEXITY_LIMITS.parserSteps) throw complexityError();
  };
  // An opening without its end is read up to the end of the paragraph.
  const metered = new WeakSet<object>();
  let consumed = 0;
  const meter = (effects: Parameters<Construct["tokenize"]>[0]) => {
    if (metered.has(effects)) return;
    metered.add(effects);
    const { consume } = effects;
    effects.consume = (code) => {
      // A line ending, below the codes for tabs, also creates several events.
      spend(code !== null && code < -2 ? 90 : 6);
      if (++consumed % 4096 === 0) checkClock();
      consume(code);
    };
  };
  // Tried when a special character turns out to mean nothing. The parser would
  // merge it with the text around it, moving all later events every time. This
  // token has the same value and stays apart.
  const plainCharacter: Construct = {
    tokenize(effects, ok) {
      meter(effects);
      return (code) => {
        effects.enter("codeFlowValue");
        effects.consume(code);
        effects.exit("codeFlowValue");
        return ok;
      };
    },
  };
  // The two constructs below only measure, and never match.
  let checked = 1;
  let settled = 0;
  let depth = 0;
  let last = 0;
  let paragraph = 0;
  let watched = false;
  const line: Construct = {
    tokenize(effects, _ok, nok) {
      const { events, parser } = this;
      // Read the events since the last line already seen, and return the number
      // of open quotes and lists. The parser copies every event so far when it
      // closes a nested quote or list before the next item of the outer list,
      // or before a lazy line: one that lacks its marker.
      const readEvents = () => {
        checkClock();
        let open = depth;
        let closed = false;
        let copied = false;
        for (let i = settled; i < events.length; i++) {
          const [edge, { type, start }] = events[i];
          if (containers.has(type)) {
            closed = edge === "exit";
            open += closed ? -1 : 1;
          } else if (type === "listItemPrefix") {
            copied ||= closed;
          } else if (type === "chunkFlow" && edge === "exit") {
            if (copied || (closed && parser.lazy[start.line])) spend(i);
            closed = copied = false;
            last = i;
            settled = i + 1;
            depth = open;
          }
        }
        if (open > DOCUMENT_COMPLEXITY_LIMITS.depth) throw complexityError();
        return open;
      };
      if (!watched) {
        watched = true;
        const { consume } = effects;
        effects.consume = (code) => {
          // Each line, even blank, goes through every open quote and list. Code
          // and HTML blocks skip this construct, but not the line ending.
          if (code !== null && code < -2) spend(60 * readEvents());
          consume(code);
        };
      }
      return (code) => {
        const current = this.now().line;
        if (current === checked) return nok(code);
        readEvents();
        const flow = events[last]?.[1]._tokenizer?.events || [];
        // At a lazy line, the parser walks back to the start of the paragraph,
        // usually the one of the previous lazy line.
        if (parser.lazy[current - 1]) {
          const started = (i: number) =>
            flow[i]?.[0] === "enter" && !flow[i][1].end;
          if (!started(paragraph)) {
            paragraph = flow.length - 1;
            while (paragraph > 0 && !started(paragraph)) paragraph--;
          }
          spend(2 * (flow.length - paragraph));
        }
        // An underlined heading copies the events too, just before its line
        // ending.
        if (flow.at(-3)?.[1].type === "setextHeading") spend(flow.length);
        checked = current;
        return nok(code);
      };
    },
  };
  const labelEnd: Construct = {
    tokenize(effects, _ok, nok) {
      meter(effects);
      return (code) => {
        checkClock();
        const { events } = this;
        const label = this._labelStarts?.findLast(
          ({ _balanced }) => !_balanced,
        );
        if (label && !label._inactive) {
          // The parser reads the label again, looks it up among the definitions,
          // and a link or image copies the events it contains.
          let first = 0;
          let end = events.length;
          while (first < end) {
            const middle = (first + end) >> 1;
            const [edge, token] = events[middle];
            if (
              token[edge === "enter" ? "start" : "end"].offset <
              label.start.offset
            )
              first = middle + 1;
            else end = middle;
          }
          const now = this.now();
          spend(
            this.parser.defined.length +
              5 * (events.length - first) +
              5 * (now._index - label.end._index) +
              // Read once here, and again for the tree.
              4 * (now.offset - label.end.offset),
          );
        }
        return nok(code);
      };
    },
  };
  return {
    document: { null: line },
    text: { 93: labelEnd, null: plainCharacter },
    string: { null: plainCharacter },
  };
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

type AddLink = (href: string) => void;
const linkAttributes = (
  tag: string,
  attrs: { name: string; value: string }[],
  add: AddLink,
) => {
  if (["a", "img", "link"].includes(tag))
    for (const { name, value } of attrs)
      if (["href", "src"].includes(name)) add(value);
};

function collectTree(
  root: DefaultTreeAdapterMap["node"],
  add: AddLink,
  text?: string[],
) {
  const pending: ({
    node: DefaultTreeAdapterMap["node"];
    includeText: boolean;
  } | null)[] = [{ node: root, includeText: Boolean(text) }];
  while (pending.length) {
    const current = pending.pop();
    if (!current) {
      text?.push(" ");
      continue;
    }
    const { node } = current;
    let includeText = current.includeText;
    if ("tagName" in node) {
      linkAttributes(node.tagName, node.attrs, add);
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
}

const foreignHtml = new Set(["svg", "math"]);
const rawHtmlText: Record<string, number> = {
  script: TokenizerMode.SCRIPT_DATA,
  title: TokenizerMode.RCDATA,
  textarea: TokenizerMode.RCDATA,
  ...Object.fromEntries(
    ["style", "xmp", "iframe", "noembed", "noframes", "noscript"].map((tag) => [
      tag,
      TokenizerMode.RAWTEXT,
    ]),
  ),
};
// Read the tags and text of a document whose tree would be too large. Its cost
// is linear. Without the nesting, malformed or rare markup may read differently.
function collectTokens(body: string, add: AddLink, text?: string[]) {
  const hidden: string[] = [];
  let foreign = 0;
  const characters = ({ chars }: { chars: string }) => {
    if (!hidden.length) text?.push(chars);
  };
  const ignore = () => {};
  const tokenizer: Tokenizer = new Tokenizer(
    {},
    {
      onStartTag({ tagName, attrs, selfClosing }) {
        // Only SVG and MathML have elements that close themselves.
        const closed = selfClosing && foreign > 0;
        if (foreignHtml.has(tagName) && !selfClosing) foreign++;
        if (!closed && Object.hasOwn(rawHtmlText, tagName))
          tokenizer.state = rawHtmlText[tagName];
        if (!closed && hiddenHtmlText.has(tagName)) hidden.push(tagName);
        if (hidden.length) return;
        linkAttributes(tagName, attrs, add);
        if (htmlBlock.test(tagName)) text?.push(" ");
      },
      onEndTag({ tagName }) {
        if (foreign && foreignHtml.has(tagName)) foreign--;
        const opened = hidden.lastIndexOf(tagName);
        if (opened >= 0) hidden.length = opened;
        else if (!hidden.length && htmlBlock.test(tagName)) text?.push(" ");
      },
      onCharacter: characters,
      onWhitespaceCharacter: characters,
      onNullCharacter: ignore,
      onComment: ignore,
      onDoctype: ignore,
      onEof: ignore,
    },
  );
  tokenizer.write(body, true);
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
    try {
      const root = parseFragment(
        body,
        boundedHtml(DOCUMENT_COMPLEXITY_LIMITS.nodes, complexityError),
      );
      collectTree(root, add, text);
    } catch {
      if (text) text.length = 0;
      collectTokens(body, add, text);
    }
  } else {
    boundContainers(body);
    // Emphasis never changes a link target, and resolving it is quadratic.
    const tree = fromMarkdown(body, {
      extensions: [{ disable: { null: ["attention"] } }, boundedMarkdown()],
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
