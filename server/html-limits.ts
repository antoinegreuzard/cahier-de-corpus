import {
  defaultTreeAdapter,
  type DefaultTreeAdapterMap,
  type ParserOptions,
} from "parse5";

const ATTRIBUTE_CHARACTERS = 64 * 1024 * 1024;
// An attribute takes memory of its own, however short its name and value.
const ATTRIBUTE_COST = 16;
const TEXTS_AND_COMMENTS = 2_000_000;

// HTML opens an unclosed formatting element again in every following block, so
// a small file can describe a tree that exhausts memory. No error can be caught
// then: count nodes and attributes while the parser creates them.
export function boundedHtml(
  elements: number,
  refuse: () => Error,
): ParserOptions<DefaultTreeAdapterMap> {
  let characters = ATTRIBUTE_CHARACTERS;
  let others = TEXTS_AND_COMMENTS;
  const count = () => {
    if (--others < 0) throw refuse();
  };
  return {
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(tagName, namespace, attrs) {
        for (const { name, value } of attrs)
          characters -= ATTRIBUTE_COST + name.length + value.length;
        if (--elements < 0 || characters < 0) throw refuse();
        return defaultTreeAdapter.createElement(tagName, namespace, attrs);
      },
      createCommentNode(data) {
        count();
        return defaultTreeAdapter.createCommentNode(data);
      },
      // The parser adds text piece by piece to the node before it.
      insertText(parent, text) {
        const { length } = parent.childNodes;
        defaultTreeAdapter.insertText(parent, text);
        if (parent.childNodes.length > length) count();
      },
      insertTextBefore(parent, text, reference) {
        const { length } = parent.childNodes;
        defaultTreeAdapter.insertTextBefore(parent, text, reference);
        if (parent.childNodes.length > length) count();
      },
    },
  };
}
