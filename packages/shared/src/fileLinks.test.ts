import { describe, expect, it } from "vite-plus/test";
import {
  fileLinkLabel,
  parseFileUrlHref,
  splitFilePathPosition,
  resolvePathLinkTarget,
} from "./fileLinks.ts";

describe("parseFileUrlHref", () => {
  it.each([
    [
      "file:///D:/Programme/t3code/OpenInPicker.tsx#L69",
      "D:/Programme/t3code/OpenInPicker.tsx",
      "#L69",
    ],
    ["file://localhost/home/me/notes.md", "/home/me/notes.md", ""],
  ])("parses %s", (href, path, hash, localHostname?: string) => {
    expect(parseFileUrlHref(href, localHostname)).toEqual({ path, hash });
  });
});

describe("splitFilePathPosition", () => {
  it.each([
    ["src/main.ts:12:5", "", { path: "src/main.ts", line: 12, column: 5 }],
    ["src/main.ts", "#L18C2", { path: "src/main.ts", line: 18, column: 2 }],
    ["src/main.ts:42-64", "", { path: "src/main.ts", line: 42, endLine: 64 }],
  ])("splits %s%s", (path, hash, expected) => {
    expect(splitFilePathPosition(path, hash)).toEqual(expected);
  });
});

describe("resolvePathLinkTarget", () => {
  // regression: #21199 Windows terminal file links resolve against a Windows cwd
  it.each([
    [
      String.raw`src\index.ts:12:7`,
      String.raw`C:\Users\Jane Doe\project`,
      String.raw`C:\Users\Jane Doe\project\src\index.ts:12:7`,
    ],
    ["src/index.ts:12", "/home/jane/project", "/home/jane/project/src/index.ts:12"],
    ["./reports/draft.md:2", "/home/jane/project", "/home/jane/project/reports/draft.md:2"],
  ])("resolves %s using the connected environment cwd %s", (path, cwd, expected) => {
    expect(resolvePathLinkTarget(path, cwd)).toBe(expected);
  });

  it("keeps Windows absolute paths with forward slashes unchanged", () => {
    expect(
      resolvePathLinkTarget("C:/Users/julius/project/src/main.ts:12", "C:\\Users\\julius\\project"),
    ).toBe("C:/Users/julius/project/src/main.ts:12");
  });

  // regression: #19627 Windows home paths match case-insensitively
  it.each([["C:\\users\\alice\\project", "C:\\users\\alice\\notes.md:3"]])(
    "resolves home paths against the Windows cwd %s",
    (cwd, expected) => {
      expect(resolvePathLinkTarget("~/notes.md:3", cwd)).toBe(expected);
    },
  );
});

describe("fileLinkLabel", () => {
  it.each([
    [{ path: "src/http.ts", line: 42, column: 7 }, "src/http.ts · L42:C7"],
    [{ path: "src/http.ts", line: 42, endLine: 64 }, "src/http.ts · L42–64"],
    // macOS file names can be NFD (decomposed Hangul jamo); the label shows composed syllables.
    [{ path: "/repo/\u1109\u1175\u110b\u1161\u11ab" }, "/repo/\uc2dc\uc548"],
  ])("labels %o", (file, label) => {
    expect(fileLinkLabel(file, undefined)).toBe(label);
  });
});
