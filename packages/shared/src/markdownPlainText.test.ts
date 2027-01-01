import { expect, it } from "vite-plus/test";

import { markdownPlainText } from "./markdownPlainText.ts";

it("keeps the words and list structure without the markup", () => {
  expect(
    markdownPlainText(
      [
        "## Today",
        "**Call** [Kaiser](https://example.test) about `intake`.",
        "",
        "- Milk",
        "- Eggs",
        "  1. Brown",
        "",
        "| Item | Cost |",
        "| --- | --- |",
        "| Bus | $5 |",
        "",
        "<!-- hidden -->",
      ].join("\n"),
    ),
  ).toBe("Today\nCall Kaiser about intake.\n• Milk\n• Eggs\n1. Brown\nItem | Cost\nBus | $5");
});
