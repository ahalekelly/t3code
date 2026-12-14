import { DateTime, Option, Schema } from "effect";
import { msg, type M, type Msg } from "gt-i18n";
import type { ThreadPendingApproval } from "./threadRequests.ts";

const QUEUE_PREFIX = "/home/akelly/.agents/bin/coach-send-later.py queue";
const HEREDOC_OPEN = " <<'SCHEDULED_MESSAGE'\n";
const HEREDOC_CLOSE = "\nSCHEDULED_MESSAGE";
const SHELL_SAFE_WORD = /^[-a-zA-Z0-9_@%+=:,./]+$/;
const EMAIL = /^[^\s<>(),;:@]+@[^\s<>(),;:@]+\.[^\s<>(),;:@]+$/;
const PHONE = /^\+[1-9][0-9]{6,14}$/;
const SIGNAL_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CHANNELS = { gmail: "Gmail", signal: "Signal", imessage: "iMessage", sms: "SMS" };
const PACIFIC_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZoneName: "short",
});
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function isPacificTime(value: string): boolean {
  const time =
    /^(?<weekday>[A-Za-z]+), (?<month>[A-Za-z]+) (?<day>\d{1,2}), (?<year>\d{4}) at (?<hour>\d{1,2}):(?<minute>\d{2}) (?<dayPeriod>AM|PM) (?<timeZoneName>PST|PDT)$/.exec(
      value,
    )?.groups;
  if (!time || Number(time.hour) < 1 || Number(time.hour) > 12) return false;
  const month = MONTHS.indexOf(time.month!) + 1;
  if (month === 0 || Number(time.year) === 0) return false;
  const wallTime = DateTime.makeUnsafe({
    year: Number(time.year),
    month,
    day: Number(time.day),
    hour: (Number(time.hour) % 12) + (time.dayPeriod === "PM" ? 12 : 0),
    minute: Number(time.minute),
  });
  const instant = DateTime.add(wallTime, { hours: time.timeZoneName === "PST" ? 8 : 7 });
  return PACIFIC_TIME.formatToParts(DateTime.toEpochMillis(instant)).every(
    ({ type, value }) =>
      type === "literal" ||
      (type === "day" || type === "hour" || type === "year"
        ? Number(time[type]) === Number(value)
        : time[type] === value),
  );
}

function queueMessage(command: string) {
  if (!command.startsWith(QUEUE_PREFIX + " ")) return null;
  const raw = command.endsWith("\n") ? command.slice(0, -1) : command;
  if (raw.length > 100_000 || /[\r\0]/.test(raw) || !raw.endsWith(HEREDOC_CLOSE)) return null;
  const opening = raw.indexOf(HEREDOC_OPEN);
  if (opening === -1) return null;
  const body = raw.slice(opening + HEREDOC_OPEN.length, -HEREDOC_CLOSE.length);
  if (
    !body.trim() ||
    /(?:^|[\n\v\f\x1c-\x1e\x85\u2028\u2029])SCHEDULED_MESSAGE(?=$|[\n\v\f\x1c-\x1e\x85\u2028\u2029])/.test(
      body,
    )
  )
    return null;

  // Python shlex.join emits safe words bare and encodes apostrophes with the "'" sequence.
  const argument = / (--[a-z]+) ([-a-zA-Z0-9_@%+=:,./]+|'[^'\n]*'(?:"'"'[^'\n]*')*)/y;
  const header = raw.slice(0, opening);
  const fields = new Map<string, string>();
  const replyHandles: string[] = [];
  for (
    let position = QUEUE_PREFIX.length;
    position < header.length;
    position = argument.lastIndex
  ) {
    argument.lastIndex = position;
    const [, flag, word] = argument.exec(header) ?? [];
    if (flag === undefined || word === undefined) return null;
    const quoted = word.startsWith("'");
    const value = quoted ? word.slice(1, -1).replaceAll("'\"'\"'", "'") : word;
    if ((quoted && SHELL_SAFE_WORD.test(value)) || /^-(?!$|\d+$|\d*\.\d+$)/.test(value))
      return null;
    switch (flag) {
      case "--email":
        if (!EMAIL.test(value)) return null;
        replyHandles.push(value);
        break;
      case "--phone":
        if (!PHONE.test(value)) return null;
        replyHandles.push(value);
        break;
      case "--signal":
        if (!SIGNAL_ID.test(value)) return null;
        replyHandles.push(value);
        break;
      case "--to":
      case "--via":
      case "--when":
      case "--subject":
        if (fields.has(flag)) return null;
        fields.set(flag, value);
        break;
      default:
        return null;
    }
  }

  const to = fields.get("--to");
  const destination = to && /^[^<>]+ <([^<>]+)>$/.exec(to)?.[1];
  const via = fields.get("--via")?.toLowerCase();
  const when = fields.get("--when");
  const subject = fields.get("--subject") ?? "";
  if (!to || !destination || !when || !isPacificTime(when)) return null;
  if (via !== "gmail" && subject) return null;
  switch (via) {
    case "gmail":
      return EMAIL.test(destination)
        ? { to, via: CHANNELS[via], when, subject, body, replyHandles }
        : null;
    case "signal":
      if (destination !== "self" && !PHONE.test(destination) && !SIGNAL_ID.test(destination))
        return null;
      break;
    case "imessage":
      if (!EMAIL.test(destination) && !PHONE.test(destination)) return null;
      break;
    case "sms":
      if (!PHONE.test(destination)) return null;
      break;
    default:
      return null;
  }
  return { to, via: CHANNELS[via], when, subject: undefined, body, replyHandles };
}

const optionalText = Schema.optionalKey(Schema.String);
const optionalFlag = Schema.optionalKey(Schema.Boolean);
const addresses = Schema.optionalKey(Schema.Array(Schema.String));
const decodeGmailInput = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      to: addresses,
      cc: addresses,
      bcc: addresses,
      subject: optionalText,
      body: optionalText,
      htmlBody: optionalText,
      includeSignature: optionalFlag,
      replyThreadId: optionalText,
      replyToMessageId: optionalText,
      draftId: optionalText,
      messageId: optionalText,
      replyAll: optionalFlag,
      forwardText: optionalText,
      attachments: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            content: Schema.String,
            filename: optionalText,
            mimeType: optionalText,
            inline: optionalFlag,
          }),
        ),
      ),
    }),
  ),
  { onExcessProperty: "error" },
);
const GMAIL_PREFIX = "mcp__claude_ai_Gmail__";
const GMAIL_FIELDS = {
  send_message: ["subject", "body", "replyThreadId", "replyToMessageId", "draftId"],
  reply: ["messageId", "replyAll", "body"],
  forward: ["messageId", "forwardText"],
  create_draft: ["subject", "body", "replyToMessageId"],
};
const GMAIL_COMMON_FIELDS = ["to", "cc", "bcc", "htmlBody", "includeSignature", "attachments"];

function gmailMessage(toolName: string, raw: string, attachmentBytesOmitted: boolean, m: M) {
  const action = toolName.slice(GMAIL_PREFIX.length);
  if (!toolName.startsWith(GMAIL_PREFIX) || !Object.hasOwn(GMAIL_FIELDS, action)) return null;
  const operation = action as keyof typeof GMAIL_FIELDS;
  const decoded = decodeGmailInput(raw);
  if (Option.isNone(decoded)) return null;
  const input = decoded.value;
  const keys = Object.keys(input);
  const allowed = [...GMAIL_COMMON_FIELDS, ...GMAIL_FIELDS[operation]];
  if (keys.some((key) => !allowed.includes(key))) return null;
  if (input.draftId !== undefined) {
    if (!input.draftId.trim() || /[\r\n\t]/.test(input.draftId)) return null;
    return {
      title: m(msg("Send existing draft")),
      rows: [
        { label: m(msg("Via")), value: "Gmail" },
        { label: m(msg("When")), value: m(msg("Now")) },
        { label: m(msg("Draft ID")), value: input.draftId },
      ],
      bodies: [],
      note: m(
        keys.length === 1
          ? msg("Gmail will send the saved draft.")
          : msg("Gmail will send the saved draft and ignore the other fields."),
      ),
      rawLabel: m(
        attachmentBytesOmitted ? msg("Show input and attachment hashes") : msg("Show tool input"),
      ),
      raw,
    };
  }
  if ((operation === "reply" || operation === "forward") && !input.messageId?.trim()) return null;
  if (
    [input.messageId, input.replyThreadId, input.replyToMessageId].some(
      (id) => id !== undefined && (!id.trim() || /[\r\n\t]/.test(id)),
    )
  )
    return null;
  if (operation === "reply" && (input.to?.length === 0 || input.cc?.length === 0)) return null;

  const recipients = [...(input.to ?? []), ...(input.cc ?? []), ...(input.bcc ?? [])];
  if (recipients.some((email) => !EMAIL.test(email))) return null;
  if ((operation === "forward" || operation === "send_message") && !recipients.length) return null;

  const rows: ApprovalRow[] = [];
  const add = (label: string | Msg, value: string | undefined) => {
    if (value !== undefined) rows.push({ label: m(label), value });
  };
  const implicitReplyTo = operation === "reply" && input.to === undefined;
  add(
    msg({ context: "message recipient" })`To`,
    implicitReplyTo
      ? m(input.replyAll ? msg("Original message recipients") : msg("Original message sender"))
      : input.to?.join("\n"),
  );
  add(
    msg("CC"),
    input.cc?.join("\n") ??
      (operation === "reply" && input.replyAll
        ? m(msg("Gmail chooses from the original message"))
        : undefined),
  );

  add(msg("BCC"), input.bcc?.join("\n"));
  add(msg("Via"), "Gmail");
  add(msg("When"), m(msg("Now")));
  add(msg({ context: "email subject line" })`Subject`, input.subject);
  add(msg("Thread ID"), input.replyThreadId);
  add(msg("Message ID"), input.messageId ?? input.replyToMessageId);
  if (input.includeSignature) add(msg("Signature"), m(msg("Include Gmail signature")));
  if (input.attachments?.length) {
    const files = input.attachments.map(({ content, filename, mimeType, inline }) => {
      const reference = /^sha256:[a-fA-F0-9]{64}:(\/[^\0\r\n\t]+)$/.exec(content)?.[1];
      const bytesOmitted =
        attachmentBytesOmitted && /^sha256:[a-f0-9]{64}:attachment-bytes-omitted$/.test(content);
      if (!reference && !bytesOmitted && !/^[a-zA-Z0-9+/]+={0,2}$/.test(content)) return null;
      if (/[\r\n\t]/.test((filename ?? "") + (mimeType ?? ""))) return null;
      const name = filename || m(msg("Unnamed attachment"));
      const details = [mimeType, inline ? m(msg("Inline")) : undefined, reference].filter(Boolean);
      return details.length ? `${name} (${details.join(", ")})` : name;
    });
    if (files.includes(null)) return null;
    add(msg("Attachments"), files.join("\n"));
  }

  const title =
    operation === "create_draft"
      ? msg("Create draft")
      : operation === "forward"
        ? msg("Forward email")
        : operation === "reply" && input.replyAll
          ? msg("Reply all")
          : implicitReplyTo
            ? msg("Reply to sender")
            : operation === "reply" || input.replyThreadId || input.replyToMessageId
              ? msg("Reply in thread")
              : msg("Send email");
  const bodies: ApprovalBody[] = [];
  const plain = input.forwardText ?? input.body;
  if (plain !== undefined)
    bodies.push({
      label: input.htmlBody !== undefined ? m(msg("Plain text")) : undefined,
      text: plain,
    });
  if (input.htmlBody !== undefined)
    bodies.push({ label: m(msg("HTML body")), text: input.htmlBody });
  const note =
    operation === "forward"
      ? m(msg("Includes the original message and its attachments."))
      : undefined;
  const rawLabel = m(
    attachmentBytesOmitted ? msg("Show input and attachment hashes") : msg("Show tool input"),
  );
  return { title: m(title), rows, bodies, note, rawLabel, raw };
}

interface ApprovalRow {
  readonly label: string;
  readonly value: string;
}

interface ApprovalBody {
  readonly label: string | undefined;
  readonly text: string;
}

export interface MessageApproval {
  readonly title: string;
  readonly rows: ReadonlyArray<ApprovalRow>;
  readonly bodies: ReadonlyArray<ApprovalBody>;
  readonly note?: string | undefined;
  readonly rawLabel: string;
  readonly raw: string;
}

export function parseMessageApproval(
  approval: Pick<
    ThreadPendingApproval,
    "toolName" | "detail" | "bashOutsideSandbox" | "attachmentBytesOmitted"
  >,
  m: M,
): MessageApproval | null {
  const { detail, toolName } = approval;
  if (!detail || !toolName) return null;
  let message: MessageApproval | null;
  if (toolName === "Bash") {
    const queue = queueMessage(detail);
    if (!queue) return null;
    const rows = [
      { label: m(msg({ context: "message recipient" })`To`), value: queue.to },
      { label: m(msg("Via")), value: queue.via },
      { label: m(msg("When")), value: queue.when },
    ];
    if (queue.subject !== undefined)
      rows.push({
        label: m(msg({ context: "email subject line" })`Subject`),
        value: queue.subject,
      });
    if (queue.replyHandles.length)
      rows.push({
        label: m(msg("Check for replies from")),
        value: queue.replyHandles.join("\n"),
      });
    message = {
      title: m(msg("Schedule message")),
      note: approval.bashOutsideSandbox ? m(msg("Runs outside the sandbox.")) : undefined,
      rows,
      bodies: [{ label: undefined, text: queue.body }],
      rawLabel: m(msg("Show command")),
      raw: detail,
    };
  } else {
    message = gmailMessage(toolName, detail, approval.attachmentBytesOmitted === true, m);
  }

  return message;
}
