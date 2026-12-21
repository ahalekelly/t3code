import { describe, expect, it } from "vite-plus/test";

import { repairSentenceBreaks } from "./sentenceBreaks.ts";

describe("repairSentenceBreaks", () => {
  it.each([
    [
      "Is it open? it was. the dot is on! turn it off.",
      "Is it open? It was. The dot is on! Turn it off.",
    ],
    ["Half the wire. and I placed it. so it fits.", "Half the wire, and I placed it, so it fits."],
    ["Did it ship? and when?", "Did it ship? And when?"],
    ["He said “stop.” then he left.", "He said “stop.” Then he left."],
  ])("repairs %s", (transcript, repaired) => {
    expect(repairSentenceBreaks(transcript)).toBe(repaired);
  });

  it.each([
    "It works. And it is fast.",
    "Bring tape, glue, etc. and a U.S. or E.U. plug, e.g. this one vs. that one.",
    "Let's add... logging of the clips.",
    "I use both. iPhone first. claude.ai second. me@example.com third.",
    "It is 10 ft. long and takes 5 min. or less.",
    "Version 2.5 and hex.config.ts",
    "",
  ])("leaves %s", (transcript) => {
    expect(repairSentenceBreaks(transcript)).toBe(transcript);
  });
});
