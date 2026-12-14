import { describe, expect, it } from "vite-plus/test";
import { approvalTextParts, messageApproval } from "./threadRequests.ts";

const queue = "/home/akelly/.agents/bin/coach-send-later.py queue";
const time = "'Sunday, December 13, 2026 at 10:42 PM PST'";
const header = `${queue} --to 'Note to Self <self>' --via Signal --when ${time}`;
const groupId = "A".repeat(43) + "=";
const namedId = "00000000-0000-4000-8000-000000000001";
const bareId = "00000000-0000-4000-8000-000000000002";
const groupFlag = "--group 'Sample Group <" + groupId + ">'";
const groupHeader = queue + " --via Signal --when " + time + " " + groupFlag;
const document = " <<'SCHEDULED_MESSAGE'\nLiteral $(test) and ${name}.\n\nSCHEDULED_MESSAGE\n";
const scheduled = (detail: string) => messageApproval({ toolName: "Bash", detail });
const gmail = (tool: string, input: unknown) =>
  messageApproval({
    toolName: `mcp__claude_ai_Gmail__${tool}`,
    detail: JSON.stringify(input),
  });

describe("message approvals", () => {
  it("shows the exact scheduled fields and only removes the heredoc's required newline", () => {
    expect(scheduled(header + document)).toMatchObject({
      title: "Schedule message",
      rows: [
        { label: "To", value: "Note to Self <self>" },
        { label: "Via", value: "Signal" },
        { label: "When", value: "Sunday, December 13, 2026 at 10:42 PM PST" },
      ],
      bodies: [{ text: "Literal $(test) and ${name}.\n" }],
      raw: header + document,
    });
    expect(
      scheduled(
        `${queue} --email alias@example.com --to 'Sam O'"'"'Brien <sam@example.com>' --via Gmail --subject 'It'"'"'s Saturday' --when ${time} --email work@example.com${document}`,
      ),
    ).toMatchObject({
      rows: [
        { label: "To", value: "Sam O'Brien <sam@example.com>" },
        { label: "Via", value: "Gmail" },
        { label: "When", value: "Sunday, December 13, 2026 at 10:42 PM PST" },
        { label: "Subject", value: "It's Saturday" },
        { label: "Check for replies from", value: "alias@example.com\nwork@example.com" },
      ],
    });
  });

  it("preserves To and CC order even when the flags are interleaved", () => {
    const command =
      queue +
      " --via Gmail --cc 'Copy One <copy1@example.test>'" +
      " --to 'First <first@example.test>' --to 'Second <second@example.test>'" +
      " --cc 'Copy Two <copy2@example.test>' --when " +
      time +
      document;
    expect(scheduled(command)).toMatchObject({
      rows: [
        { label: "To", value: "First <first@example.test>\nSecond <second@example.test>" },
        { label: "CC", value: "Copy One <copy1@example.test>\nCopy Two <copy2@example.test>" },
        { label: "Via", value: "Gmail" },
        { label: "When", value: "Sunday, December 13, 2026 at 10:42 PM PST" },
        { label: "Subject", value: "" },
      ],
      raw: command,
    });
  });

  it("shows a scheduled Gmail reply with its original subject and message ID", () => {
    const command =
      queue +
      " --via Gmail --to 'Sam <sam@example.test>' --cc 'Lee <lee@example.test>'" +
      " --reply-to 1a00000000000001 --subject 'Weekend plans' --when " +
      time +
      document;
    expect(scheduled(command)).toMatchObject({
      title: "Reply in thread: Weekend plans",
      rows: [
        { label: "To", value: "Sam <sam@example.test>" },
        { label: "CC", value: "Lee <lee@example.test>" },
        { label: "Via", value: "Gmail" },
        { label: "When", value: "Sunday, December 13, 2026 at 10:42 PM PST" },
        { label: "Message ID", value: "1a00000000000001" },
      ],
      bodies: [{ text: "Literal $(test) and ${name}.\n" }],
      raw: command,
      rawLabel: "Show command",
    });
    expect(scheduled(command.replace("'Weekend plans'", "''"))?.title).toBe(
      "Reply in thread: (no subject)",
    );
  });

  it.each([
    ["missing subject", "Gmail", "--reply-to 1a00000000000001"],
    [
      "duplicate reply target",
      "Gmail",
      "--reply-to 1a00000000000001 --reply-to 1a00000000000002 --subject Weekend",
    ],
    ["non-hex message ID", "Gmail", "--reply-to not-a-message-id --subject Weekend"],
    ["uppercase message ID", "Gmail", "--reply-to 1A00000000000001 --subject Weekend"],
    [
      "quoted ID where shlex uses a bare word",
      "Gmail",
      "--reply-to '1a00000000000001' --subject Weekend",
    ],
    ["empty message ID", "Gmail", "--reply-to '' --subject Weekend"],
    ["wrong channel", "Signal", "--reply-to 1a00000000000001 --subject ''"],
    [
      "invisible direction change in subject",
      "Gmail",
      "--reply-to 1a00000000000001 --subject 'Weekend\u202e plans'",
    ],
  ])("keeps a scheduled reply with %s in the raw command view", (_name, via, options) => {
    const recipient = via === "Signal" ? "Note to Self <self>" : "Sam <sam@example.test>";
    const command =
      queue +
      " --to '" +
      recipient +
      "' --via " +
      via +
      " --when " +
      time +
      " " +
      options +
      document;
    expect(scheduled(command)).toBeNull();
  });

  it("shows every Signal group member and explicitly approved reply-check alias", () => {
    const command =
      groupHeader +
      " --member 'Sam O'\"'\"'Brien <" +
      namedId +
      ">' --phone +12025550123" +
      " --member " +
      bareId +
      " --member +12025550124 --phone +12025550124" +
      document;
    expect(
      messageApproval({ toolName: "Bash", detail: command, bashOutsideSandbox: true }),
    ).toMatchObject({
      rows: [
        { label: "Group", value: "Sample Group <" + groupId + ">" },
        { label: "Members", value: "Sam O'Brien <" + namedId + ">\n" + bareId + "\n+12025550124" },
        { label: "Via", value: "Signal" },
        { label: "When", value: "Sunday, December 13, 2026 at 10:42 PM PST" },
        { label: "Check for replies from", value: "+12025550123\n+12025550124" },
      ],
      notes: [
        "Signal may miss last-second membership changes, and someone who just joined could receive the message.",
        "Runs outside the sandbox.",
      ],
      rawLabel: "Show command",
      raw: command,
    });
  });

  it("accepts hyphen-prefixed display names that argparse treats as values", () => {
    const command =
      groupHeader.replace("Sample Group", "- Team") + " --member " + bareId + document;
    expect(scheduled(command)?.rows[0]?.value).toBe("- Team <" + groupId + ">");
    const mail =
      queue +
      " --via Gmail --to 'Sam <sam@example.test>' --cc '- Lee <lee@example.test>' --when " +
      time +
      document;
    expect(scheduled(mail)?.rows[1]?.value).toBe("- Lee <lee@example.test>");
    expect(scheduled(mail.replace("- Lee", "--to=Lee"))).toBeNull();
  });

  it("keeps the full command at the canonical length limit including its last newline", () => {
    const opening = header + " <<'SCHEDULED_MESSAGE'\n";
    const ending = "\nSCHEDULED_MESSAGE\n";
    const command = opening + "x".repeat(100_001 - opening.length - ending.length) + ending;
    const approval = scheduled(command);
    expect(approval?.raw).toBe(command);
    expect(approvalTextParts(approval!.raw).hiddenLength).toBe(0);
  });

  it.each([
    ["another executable", "/tmp" + header + document],
    ["chained command", header + " && echo extra" + document],
    ["text after the heredoc", header + document + "echo extra"],
    ["unquoted heredoc", header + document.replace("'SCHEDULED_MESSAGE'", "SCHEDULED_MESSAGE")],
    ["early heredoc terminator", header + document.replace("Literal", "SCHEDULED_MESSAGE\necho")],
    ["unknown flag", header + " --bcc 'Other <other@example.test>'" + document],
    ["CC on Signal", header + " --cc 'Other <other@example.test>'" + document],
    ["multiple To addresses on Signal", header + " --to 'Other <self>'" + document],
    ["group without members", groupHeader + document],
    [
      "malformed group ID",
      groupHeader.replace(groupId, groupId.slice(0, -1)) + " --member " + namedId + document,
    ],
    ["group on Gmail", groupHeader.replace("Signal", "Gmail") + " --member " + namedId + document],
    [
      "group plus direct address",
      groupHeader + " --member " + namedId + " --to 'Other <self>'" + document,
    ],
    ["duplicate group flag", groupHeader + " " + groupFlag + " --member " + namedId + document],
    [
      "group with CC",
      groupHeader + " --member " + namedId + " --cc 'Copy <copy@example.test>'" + document,
    ],
    ["invalid member identity", groupHeader + " --member 'Sam <name@example.test>'" + document],
    ["noncanonical quoted bare member", groupHeader + " --member '" + namedId + "'" + document],
    [
      "duplicate member identity",
      groupHeader + " --member 'Sam <" + namedId + ">' --member " + namedId + document,
    ],
    ["member on a direct send", header + " --member " + namedId + document],
    [
      "Gmail CC with no To",
      queue + " --via Gmail --when " + time + " --cc 'Copy <copy@example.test>'" + document,
    ],
    [
      "case-insensitive Gmail duplicate across To and CC",
      queue +
        " --via Gmail --when " +
        time +
        " --to 'Sam <Sam@example.test>' --cc 'Someone else <sam@example.test>'" +
        document,
    ],
    ["noncanonical quoting", header.replace("Signal", "'Signal'") + document],
    ["substitution in argument", header.replace("Signal", "$(printf Signal)") + document],
    ["wrong weekday", header.replace("Sunday", "Monday") + document],
    ["wrong DST offset", header.replace("PST", "PDT") + document],
    ["Gmail subject on Signal", header + " --subject Saturday" + document],
    ["invisible direction change", header + document.replace("Literal", "\u202eLiteral")],
  ])("keeps the raw approval for %s", (_name, detail) => {
    expect(scheduled(detail)).toBeNull();
  });

  it("requires the native tool name, even if another approval contains the same command", () => {
    expect(messageApproval({ toolName: "OtherTool", detail: header + document })).toBeNull();
  });

  it("shows all supplied Gmail recipients and keeps HTML as literal text", () => {
    const input = {
      to: ["sam@example.com", "ben@example.com"],
      cc: ["kim@example.com"],
      bcc: ["tay@example.com"],
      subject: "Saturday",
      body: "Are we on?",
      htmlBody: "<b>Are we on?</b>",
      includeSignature: true,
      attachments: [{ filename: "notes.pdf", content: "YWJj", mimeType: "application/pdf" }],
    };
    expect(gmail("send_message", input)).toMatchObject({
      title: "Send email",
      rows: [
        { label: "To", value: "sam@example.com\nben@example.com" },
        { label: "CC", value: "kim@example.com" },
        { label: "BCC", value: "tay@example.com" },
        { label: "Via", value: "Gmail" },
        { label: "When", value: "Now" },
        { label: "Subject", value: "Saturday" },
        { label: "Signature", value: "Include Gmail signature" },
        { label: "Attachments", value: "notes.pdf (application/pdf)" },
      ],
      bodies: [
        { label: "Plain text", text: "Are we on?" },
        { label: "HTML body", text: "<b>Are we on?</b>" },
      ],
      raw: JSON.stringify(input),
    });
  });

  it("describes actions whose original message or draft lives in Gmail", () => {
    expect(gmail("reply", { messageId: "1", replyAll: true, body: "Yes." })).toMatchObject({
      title: "Reply all",
      rows: expect.arrayContaining([
        { label: "To", value: "Original message recipients" },
        { label: "Message ID", value: "1" },
      ]),
    });
    expect(
      gmail("forward", { messageId: "2", to: ["kim@example.com"], forwardText: "FYI" }),
    ).toMatchObject({
      title: "Forward email",
      notes: ["Includes the original message and its attachments."],
      bodies: [{ text: "FYI" }],
    });
    expect(
      gmail("send_message", {
        draftId: "r-1",
        to: ["ignored@example.com"],
        body: "Ignored",
      }),
    ).toMatchObject({
      title: "Send existing draft",
      notes: ["Gmail will send the saved draft and ignore the other fields."],
      rows: [
        { label: "Via", value: "Gmail" },
        { label: "When", value: "Now" },
        { label: "Draft ID", value: "r-1" },
      ],
      bodies: [],
    });
    expect(gmail("reply", { messageId: "1", cc: ["kim@example.com"], body: "Yes." })?.rows).toEqual(
      expect.arrayContaining([
        { label: "To", value: "Original message sender" },
        { label: "CC", value: "kim@example.com" },
      ]),
    );
    expect(gmail("create_draft", { subject: "Draft", body: "Saved only" })?.title).toBe(
      "Create draft",
    );
  });

  it("shows a reference's actual source and distinguishes omitted attachment bytes", () => {
    const hash = "a".repeat(64);
    const addressFields = { to: ["sam@example.com"], subject: "Test" };
    expect(
      gmail("send_message", {
        ...addressFields,
        attachments: [{ filename: "notes.pdf", content: "sha256:" + hash + ":/tmp/source.pdf" }],
      })?.rows,
    ).toContainEqual({ label: "Attachments", value: "notes.pdf (/tmp/source.pdf)" });

    const detail = JSON.stringify({
      ...addressFields,
      attachments: [
        { filename: "notes.pdf", content: "sha256:" + hash + ":attachment-bytes-omitted" },
      ],
    });
    const toolName = "mcp__claude_ai_Gmail__send_message";
    expect(messageApproval({ toolName, detail })).toBeNull();
    expect(messageApproval({ toolName, detail, attachmentBytesOmitted: true })).toMatchObject({
      rawLabel: "Show input and attachment hashes",
      rows: expect.arrayContaining([{ label: "Attachments", value: "notes.pdf" }]),
    });
  });

  it.each([
    ["send_message", { to: ["sam@example.com"], body: "Hi", extra: true }],
    ["send_message", { to: "sam@example.com", body: "Hi" }],
    [
      "send_message",
      { to: ["sam@example.com"], attachments: [{ filename: "a", content: "YQ==", extra: true }] },
    ],
    ["forward", { messageId: "1", to: [], forwardText: "FYI" }],
    ["forward", { messageId: "1", to: ["sam@example.com"], body: "Not the forward field" }],
    ["reply", { body: "Hi" }],
    ["reply", { messageId: "1", to: [], body: "Hi" }],
    ["other", { body: "Hi" }],
  ])("keeps unrecognized %s inputs raw", (tool, input) => {
    expect(gmail(tool, input)).toBeNull();
  });
});
