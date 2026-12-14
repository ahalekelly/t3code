import { describe, expect, it } from "vite-plus/test";

import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import { markdownForNativeRendering, markdownWithFileLinkText } from "./markdownDocument";
const render = (markdown: string) =>
  markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);

describe("bare URLs next to CJK text", () => {
  it.each([
    [
      "参考链接：https://github.com/pingdotgg/t3code",
      "参考链接：<https://github.com/pingdotgg/t3code>",
    ],
    [
      "详见 https://github.com/pingdotgg/t3code，这里有说明",
      "详见 <https://github.com/pingdotgg/t3code>，这里有说明",
    ],
  ])("are wrapped for the native renderer: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it.each(["Control: see https://github.com/pingdotgg/t3code here", "参考：<https://example.com>"])(
    "are left alone when md4c already decides them: %s",
    (markdown) => {
      expect(render(markdown)).toBe(markdown);
    },
  );
});

describe("markdownWithFileLinkText", () => {
  const text = (href: string) => `~/repo/${href.replace(/:(\d+)$/, " · L$1")}`;

  it("rewrites links whose text is their own path, keeping descriptions and web links", () => {
    expect(
      markdownWithFileLinkText(
        "[src/a_b.ts:3](src/a_b.ts:3), [the view](src/View.tsx) and [docs](https://example.com)",
        text,
      ),
    ).toBe(
      "[\\~/repo/src/a\\_b.ts · L3](src/a_b.ts:3), [the view](src/View.tsx) and [docs](https://example.com)",
    );
  });

  it("keeps linked images", () => {
    const markdown = "[![diagram](docs/d.png)](docs/d.png)";
    expect(markdownWithFileLinkText(markdown, text)).toBe(markdown);
  });

  it("keeps a link when no text is known for it", () => {
    expect(markdownWithFileLinkText("[src/a.ts](src/a.ts)", () => null)).toBe(
      "[src/a.ts](src/a.ts)",
    );
  });
});
