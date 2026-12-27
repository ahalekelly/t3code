import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** An iPhone app build, signed by the user's own Apple team, that this server can push to. */
export const PhoneNotificationDevice = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  pushToken: TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-fA-F]+$/)),
  bundleId: TrimmedNonEmptyString,
  teamId: TrimmedNonEmptyString,
  apnsEnvironment: Schema.Literals(["sandbox", "production"]),
});
export type PhoneNotificationDevice = typeof PhoneNotificationDevice.Type;

export const PhoneNotification = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  /** Opened by a tap: a web address, or a thread's `/threads/<environment>/<thread>` path. */
  link: TrimmedNonEmptyString.check(
    Schema.isMaxLength(1_000),
    Schema.isPattern(/^(https?:\/\/|\/threads\/)/),
  ),
});
export type PhoneNotification = typeof PhoneNotification.Type;

/** `silenced`: the user is at the desktop app, so nothing was sent. The caller decides whether to retry. */
export const PhoneNotificationResult = Schema.Struct({
  outcome: Schema.Literals(["sent", "silenced"]),
});
export type PhoneNotificationResult = typeof PhoneNotificationResult.Type;

export class PhoneNotificationError extends Schema.TaggedError<PhoneNotificationError>()(
  "PhoneNotificationError",
  { detail: Schema.String, retryable: Schema.Boolean },
  { httpApiStatus: 503 },
) {
  override get message(): string {
    return this.detail;
  }
}
