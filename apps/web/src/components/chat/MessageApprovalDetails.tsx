import type { MessageApproval } from "@t3tools/client-runtime/state/thread-requests";
import { ApprovalText } from "./ApprovalText";

export function MessageApprovalDetails({ message }: { message: MessageApproval }) {
  return (
    <>
      <div className="flex max-h-72 min-w-0 flex-col gap-2 overflow-auto select-text!">
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {message.rows.map(({ label, value }) => (
            <div key={label} className="contents">
              <dt className="font-medium text-muted-foreground">{label}</dt>
              <dd dir="auto" className="whitespace-pre-wrap text-foreground wrap-anywhere">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {message.bodies.map(({ label, text }) => (
          <div key={label ?? "body"} className="flex flex-col gap-1 border-t border-border pt-2">
            {label ? <span className="font-medium text-muted-foreground">{label}</span> : null}
            <p
              dir="auto"
              className="whitespace-pre-wrap text-sm leading-5 text-foreground wrap-anywhere"
            >
              {text}
            </p>
          </div>
        ))}
      </div>
      {message.notes.map((note) => (
        <p key={note} className="text-muted-foreground">
          {note}
        </p>
      ))}
      <details className="min-w-0 text-muted-foreground">
        <summary className="w-fit cursor-pointer">{message.rawLabel}</summary>
        <div className="mt-2">
          <ApprovalText text={message.raw} />
        </div>
      </details>
    </>
  );
}
