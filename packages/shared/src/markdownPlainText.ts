import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const processor = unified().use(remarkParse).use(remarkGfm);

function nodeText(node: Nodes): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "code":
      return node.value;
    case "break":
      return "\n";
    case "image":
      return node.alt ?? "";
    case "list":
      return node.children
        .map((item, index) => {
          const marker = node.ordered ? `${(node.start ?? 1) + index}.` : "•";
          return `${marker} ${nodeText(item)}`;
        })
        .join("\n");
    case "tableRow":
      return node.children.map(nodeText).join(" | ");
    case "root":
    case "blockquote":
    case "listItem":
    case "table":
      return node.children.map(nodeText).filter(Boolean).join("\n");
    default:
      return "children" in node ? node.children.map(nodeText).join("") : "";
  }
}

/** The text Markdown renders, one line per block, for places that cannot show formatting. */
export const markdownPlainText = (markdown: string): string =>
  nodeText(processor.parse(markdown)).trim();
