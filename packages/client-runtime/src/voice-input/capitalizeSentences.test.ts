import { describe, expect, it } from "vite-plus/test";

import { capitalizeSentences } from "./capitalizeSentences.ts";

describe("capitalizeSentences", () => {
  it.each([
    [
      "Is it open? it was. the dot is on! turn it off.",
      "Is it open? It was. The dot is on! Turn it off.",
    ],
    ["Half the wire. and I placed it. so it fits.", "Half the wire. And I placed it. So it fits."],
    ["Did it ship? and when?", "Did it ship? And when?"],
    ["He said “stop.” then he left.", "He said “stop.” Then he left."],
    ["we should say it.", "We should say it."],
  ])("capitalizes %s", (transcript, capitalized) => {
    expect(capitalizeSentences(transcript, "")).toBe(capitalized);
  });

  it("capitalizes a first word that follows a sentence in the draft", () => {
    expect(capitalizeSentences("for Phil, I go.", "I need to do it.\n")).toBe("For Phil, I go.");
    expect(capitalizeSentences("and then more.", "Some words ")).toBe("and then more.");
    expect(capitalizeSentences("or less.", "It takes 5 min. ")).toBe("or less.");
  });

  it.each([
    "It works. And it is fast.",
    "Bring tape, glue, etc. and a U.S. or E.U. plug, e.g. this one vs. that one.",
    "Fruit (apples, etc.) and snacks (e.g. chips) are fine.",
    "Let's add... logging of the clips.",
    "I use both. iPhone first. claude.ai second. me@example.com third.",
    "It is 10 ft. long and takes 5 min. or less.",
    "Version 2.5 and hex.config.ts",
    "",
    "iPhone first.",
  ])("leaves %s", (transcript) => {
    expect(capitalizeSentences(transcript, "")).toBe(transcript);
  });
});
