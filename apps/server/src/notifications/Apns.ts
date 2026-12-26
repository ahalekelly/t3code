// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto cannot sign with a PEM key.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp2 from "node:http2";

import {
  PhoneNotificationError,
  type PhoneNotification,
  type PhoneNotificationDevice,
} from "@t3tools/contracts/phoneNotifications";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const ORIGINS = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
} as const;
// Apple names the download after its key id, which every request must carry.
const KEY_FILE = /^AuthKey_([A-Z0-9]{10})\.p8$/;
// Apple rejects tokens older than an hour, and new ones made more than every 20 minutes.
const TOKEN_LIFETIME_MS = 40 * 60_000;
const REQUEST_TIMEOUT = "10 seconds";
const KEEP_UNDELIVERED_SECONDS = 12 * 60 * 60;
const DEAD_TOKEN_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"]);

const decodeRejection = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ reason: Schema.String })),
);

const encodePayload = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      aps: Schema.Struct({
        alert: Schema.Struct({ title: Schema.String, body: Schema.String }),
        sound: Schema.String,
        "thread-id": Schema.String,
      }),
      // Expo exposes userInfo.body as notification.content.data for remote pushes.
      body: Schema.Struct({ deepLink: Schema.String }),
    }),
  ),
);

export class Apns extends Context.Service<
  Apns,
  {
    /** `unregistered`: this push token no longer reaches the app, so forget it. */
    readonly send: (
      device: PhoneNotificationDevice,
      notification: PhoneNotification,
    ) => Effect.Effect<"sent" | "unregistered", PhoneNotificationError>;
  }
>()("t3/notifications/Apns") {}

const base64Url = (value: string) => Buffer.from(value).toString("base64url");

function signProviderToken(input: {
  readonly keyId: string;
  readonly teamId: string;
  readonly privateKey: string;
  readonly issuedAtSeconds: number;
}): string {
  const unsigned = [
    base64Url(JSON.stringify({ alg: "ES256", kid: input.keyId })),
    base64Url(JSON.stringify({ iss: input.teamId, iat: input.issuedAtSeconds })),
  ].join(".");
  const signature = NodeCrypto.sign("sha256", Buffer.from(unsigned), {
    key: input.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${unsigned}.${signature.toString("base64url")}`;
}

const unreachable = () =>
  new PhoneNotificationError({ detail: "Could not reach Apple's push service.", retryable: true });

/** One connection per notification: they are rare, and an idle one would need keeping alive. */
const post = (
  origin: string,
  headers: NodeHttp2.OutgoingHttpHeaders,
  body: string,
): Effect.Effect<{ readonly status: number; readonly body: string }, PhoneNotificationError> =>
  Effect.callback<{ readonly status: number; readonly body: string }, PhoneNotificationError>(
    (resume) => {
      const session = NodeHttp2.connect(origin);
      const fail = () => resume(Effect.fail(unreachable()));
      session.on("error", fail);
      const request = session.request({ ":method": "POST", ...headers });
      let status = 0;
      let received = "";
      request.setEncoding("utf8");
      request.on("response", (response) => {
        status = response[":status"] ?? 0;
      });
      request.on("data", (chunk: string) => {
        received += chunk;
      });
      request.on("error", fail);
      request.on("end", () => {
        session.close();
        resume(
          status === 0 ? Effect.fail(unreachable()) : Effect.succeed({ status, body: received }),
        );
      });
      request.end(body);
      return Effect.sync(() => session.destroy());
    },
  ).pipe(
    Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: () => Effect.fail(unreachable()) }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { secretsDir } = yield* ServerConfig.ServerConfig;
  let cached: {
    readonly keyId: string;
    readonly teamId: string;
    readonly token: string;
    readonly issuedAtMs: number;
  } | null = null;

  const providerToken = Effect.fn("Apns.providerToken")(function* (teamId: string) {
    const missing = () =>
      new PhoneNotificationError({
        detail: `Add an Apple push key (AuthKey_<key id>.p8) to ${secretsDir} to send notifications.`,
        retryable: false,
      });
    const names = yield* fileSystem.readDirectory(secretsDir).pipe(Effect.mapError(missing));
    const name = names.toSorted().find((candidate) => KEY_FILE.test(candidate));
    const keyId = name === undefined ? undefined : KEY_FILE.exec(name)?.[1];
    if (name === undefined || keyId === undefined) return yield* missing();
    const nowMs = yield* Clock.currentTimeMillis;
    if (
      cached !== null &&
      cached.keyId === keyId &&
      cached.teamId === teamId &&
      nowMs - cached.issuedAtMs < TOKEN_LIFETIME_MS
    ) {
      return cached.token;
    }
    const privateKey = yield* fileSystem
      .readFileString(path.join(secretsDir, name))
      .pipe(Effect.mapError(missing));
    const token = yield* Effect.try({
      try: () =>
        signProviderToken({
          keyId,
          teamId,
          privateKey,
          issuedAtSeconds: Math.floor(nowMs / 1_000),
        }),
      // The cause can quote the key file, so it stays out of the error.
      catch: () =>
        new PhoneNotificationError({
          detail: `${name} is not a usable Apple push key.`,
          retryable: false,
        }),
    });
    cached = { keyId, teamId, token, issuedAtMs: nowMs };
    return token;
  });

  const attempt = Effect.fn("Apns.attempt")(function* (
    device: PhoneNotificationDevice,
    notification: PhoneNotification,
  ) {
    const token = yield* providerToken(device.teamId);
    const nowMs = yield* Clock.currentTimeMillis;
    const payload = yield* encodePayload({
      aps: {
        alert: { title: notification.title, body: notification.body },
        sound: "default",
        "thread-id": notification.link,
      },
      body: { deepLink: notification.link },
    }).pipe(Effect.orDie);
    const response = yield* post(
      ORIGINS[device.apnsEnvironment],
      {
        ":path": `/3/device/${device.pushToken}`,
        authorization: `bearer ${token}`,
        "apns-topic": device.bundleId,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(nowMs / 1_000) + KEEP_UNDELIVERED_SECONDS),
        // A repeated reminder alerts again but replaces its earlier copy.
        "apns-collapse-id": NodeCrypto.createHash("sha256")
          .update([notification.title, notification.body, notification.link].join("\n"))
          .digest("hex")
          .slice(0, 32),
      },
      payload,
    );
    if (response.status === 200) return "sent" as const;
    const reason = Option.match(decodeRejection(response.body), {
      onNone: () => `status ${response.status}`,
      onSome: (rejection) => rejection.reason,
    });
    if (response.status === 410 || DEAD_TOKEN_REASONS.has(reason)) return "unregistered" as const;
    if (reason === "ExpiredProviderToken") cached = null;
    return yield* new PhoneNotificationError({
      detail: `Apple refused the notification: ${reason}.`,
      retryable:
        response.status === 429 || response.status >= 500 || reason === "ExpiredProviderToken",
    });
  });

  return Apns.of({
    send: Effect.fn("Apns.send")(function* (device, notification) {
      return yield* attempt(device, notification).pipe(
        Effect.retry({
          schedule: Schedule.exponential("1 second"),
          times: 3,
          while: (error) => error.retryable,
        }),
      );
    }),
  });
});

export const layer = Layer.effect(Apns, make);
