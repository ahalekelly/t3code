import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  PhoneNotificationDevice,
  PhoneNotificationError,
  type PhoneNotification,
  type PhoneNotificationResult,
} from "@t3tools/contracts/phoneNotifications";
import { projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";
import { truncate } from "@t3tools/shared/String";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Apns from "./Apns.ts";

const DEVICES_SECRET = "phone-notification-devices";
// Lets a client that is showing the thread mark it read, and quick follow-up runs start.
const SETTLE_DELAY = "5 seconds";
const DESKTOP_RECHECK = "15 seconds";
// What an iPhone shows of a notification: four lines at first, about 250 characters expanded.
const REPLY_PREVIEW_LINES = 4;
const REPLY_PREVIEW_LENGTH = 250;

const Devices = Schema.fromJsonString(Schema.Array(PhoneNotificationDevice));
const decodeDevices = Schema.decodeUnknownEffect(Devices);
const encodeDevices = Schema.encodeEffect(Devices);

export class PhoneNotifications extends Context.Service<
  PhoneNotifications,
  {
    readonly registerDevice: (
      device: PhoneNotificationDevice,
    ) => Effect.Effect<void, PhoneNotificationError>;
    /** Sends now, unless the user is at the desktop app: then it sends nothing and says so. */
    readonly notify: (
      notification: PhoneNotification,
    ) => Effect.Effect<PhoneNotificationResult, PhoneNotificationError>;
    /** Watches the threads chosen in settings. */
    readonly start: Effect.Effect<void>;
  }
>()("t3/notifications/PhoneNotifications") {}

function mayNeedAttention(event: OrchestrationV2DomainEvent): boolean {
  switch (event.type) {
    case "run.updated":
    case "runtime-request.updated":
    case "subagent.updated":
    case "provider-thread.updated":
      return true;
    default:
      return false;
  }
}

/** What a thread wants the user for, keyed so each reply or request alerts once. */
function threadAttention(environmentId: EnvironmentId, thread: OrchestrationV2ThreadShell) {
  if (thread.archivedAt !== null) return null;
  const state = projectThreadAwarenessV2({ environmentId, project: { title: "" }, thread });
  if (state === null) return null;
  const alert = (key: string, at: DateTime.Utc, body: string) => ({
    key,
    at,
    repliedRunId: state.phase === "completed" ? thread.latestRunId : null,
    notification: {
      title: thread.title.trim().slice(0, 200) || "T3 Code",
      body,
      link: state.deepLink,
    },
  });
  const request = thread.pendingRuntimeRequest;
  switch (state.phase) {
    case "completed":
    case "failed":
      return alert(
        `${state.phase}:${thread.latestRunId}`,
        thread.latestRunCompletedAt ?? thread.updatedAt,
        state.phase === "completed" ? "New message" : "The reply failed",
      );
    case "waiting_for_approval":
    case "waiting_for_input":
      return alert(
        `${state.phase}:${request?.id ?? thread.latestRunId}`,
        request?.createdAt ?? thread.updatedAt,
        state.phase === "waiting_for_approval" ? "Needs your approval" : "Needs your answer",
      );
    default:
      return null;
  }
}

type ThreadSource = Pick<
  ThreadManagement.ThreadManagementService["Service"],
  "getThreadRecords" | "getThreadShell" | "streamDomainEvents"
>;

/** @public */
export const makeWithThreads = Effect.fn("PhoneNotifications.make")(function* (
  threads: ThreadSource,
) {
  const apns = yield* Apns.Apns;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const deviceWrites = yield* Semaphore.make(1);
  const startedAt = yield* DateTime.now;
  const watchers = yield* FiberMap.make<ThreadId>();
  const alerted = new Map<ThreadId, string>();

  const readDevices = secrets.get(DEVICES_SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed<ReadonlyArray<PhoneNotificationDevice>>([]),
        onSome: (bytes) => decodeDevices(new TextDecoder().decode(bytes)),
      }),
    ),
  );
  const updateDevices = (
    update: (
      devices: ReadonlyArray<PhoneNotificationDevice>,
    ) => ReadonlyArray<PhoneNotificationDevice>,
  ) =>
    readDevices.pipe(
      Effect.flatMap((devices) => encodeDevices(update(devices))),
      Effect.flatMap((json) => secrets.set(DEVICES_SECRET, new TextEncoder().encode(json))),
      deviceWrites.withPermits(1),
    );
  const deviceStoreError = () =>
    new PhoneNotificationError({
      detail: "Could not read or save this server's phones.",
      retryable: true,
    });

  // Without a desktop app connected there is no lease, so an offline or sleeping computer
  // never silences a notification.
  const isAtDesktop = backgroundPolicy.snapshot.pipe(
    Effect.map(({ leases }) =>
      leases.some(
        (lease) =>
          lease.clientKind === "desktop-renderer" &&
          lease.visible &&
          lease.focused &&
          lease.recentlyInteracted,
      ),
    ),
  );

  const registerDevice = Effect.fn("PhoneNotifications.registerDevice")(function* (
    device: PhoneNotificationDevice,
  ) {
    yield* updateDevices((devices) => [
      ...devices.filter(
        ({ deviceId, pushToken }) => deviceId !== device.deviceId && pushToken !== device.pushToken,
      ),
      device,
    ]).pipe(Effect.mapError(deviceStoreError));
  });

  const send = Effect.fn("PhoneNotifications.send")(function* (notification: PhoneNotification) {
    const devices = yield* readDevices.pipe(Effect.mapError(deviceStoreError));
    const results = yield* Effect.forEach(
      devices,
      (device) =>
        apns.send(device, notification).pipe(
          Effect.map((outcome) => ({ device, outcome })),
          Effect.catch((error) => Effect.succeed({ device, outcome: error })),
        ),
      { concurrency: "unbounded" },
    );
    const dead = new Set(
      results.flatMap(({ device, outcome }) =>
        outcome === "unregistered" ? [device.pushToken] : [],
      ),
    );
    if (dead.size > 0) {
      yield* Effect.logWarning("Apple no longer accepts a phone's push token; forgetting it", {
        count: dead.size,
      });
      yield* updateDevices((current) =>
        current.filter(({ pushToken }) => !dead.has(pushToken)),
      ).pipe(Effect.ignore({ log: true }));
    }
    if (results.some(({ outcome }) => outcome === "sent")) return;
    for (const { outcome } of results) if (typeof outcome === "object") return yield* outcome;
    return yield* new PhoneNotificationError({
      detail: "No phone is registered. Open the phone app and allow notifications.",
      retryable: false,
    });
  });

  const notify = Effect.fn("PhoneNotifications.notify")(function* (
    notification: PhoneNotification,
  ) {
    if (yield* isAtDesktop) return { outcome: "silenced" } as const;
    yield* send(notification);
    return { outcome: "sent" } as const;
  });

  const isChosen = (threadId: ThreadId) =>
    settings.getSettings.pipe(
      Effect.map(({ phoneNotificationThreadIds }) => phoneNotificationThreadIds.includes(threadId)),
    );

  /** The start of a completed run's last reply, or null when it wrote none. */
  const replyPreview = Effect.fn("PhoneNotifications.replyPreview")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageRunIds: [runId],
      messageRoles: ["assistant"],
    });
    const reply = messages.findLast(({ text }) => text.trim() !== "");
    if (reply === undefined) return null;
    const { markdownPlainText } = yield* Effect.promise(
      () => import("@t3tools/shared/markdownPlainText"),
    );
    const lines = markdownPlainText(reply.text).split("\n");
    const start = lines.slice(0, REPLY_PREVIEW_LINES).join("\n");
    const preview = truncate(start, REPLY_PREVIEW_LENGTH);
    const onlyLinesCut = lines.length > REPLY_PREVIEW_LINES && preview === start;
    return (onlyLinesCut ? `${preview}...` : preview) || null;
  });

  // Held while the user is at the desktop app: they may be in another thread, or have just
  // walked away. It goes out once they leave, unless they read the thread first.
  const alertThread = Effect.fn("PhoneNotifications.alertThread")(function* (threadId: ThreadId) {
    yield* Effect.sleep(SETTLE_DELAY);
    while (yield* isChosen(threadId)) {
      const thread = yield* threads.getThreadShell(threadId);
      const attention = thread === null ? null : threadAttention(environmentId, thread);
      if (
        thread === null ||
        attention === null ||
        alerted.get(threadId) === attention.key ||
        DateTime.isLessThan(attention.at, startedAt) ||
        (thread.lastVisitedAt != null &&
          DateTime.isGreaterThanOrEqualTo(thread.lastVisitedAt, attention.at))
      ) {
        return;
      }
      if (!(yield* isAtDesktop)) {
        const preview =
          attention.repliedRunId === null
            ? null
            : yield* replyPreview(threadId, attention.repliedRunId);
        // Recorded first, so an event during the send does not alert twice.
        alerted.set(threadId, attention.key);
        yield* send({
          ...attention.notification,
          body: preview ?? attention.notification.body,
        }).pipe(Effect.onError(() => Effect.sync(() => alerted.delete(threadId))));
        return;
      }
      yield* Effect.sleep(DESKTOP_RECHECK);
    }
  });

  const start = Stream.runForEach(threads.streamDomainEvents, (event) =>
    Effect.gen(function* () {
      if (!mayNeedAttention(event) || !(yield* isChosen(event.threadId))) return;
      yield* FiberMap.run(
        watchers,
        event.threadId,
        alertThread(event.threadId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not notify the phone about a thread", {
              threadId: event.threadId,
              cause,
            }),
          ),
        ),
      );
    }).pipe(Effect.ignore({ log: true })),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("Phone notifications for chosen threads stopped", { cause }),
    ),
  );

  return PhoneNotifications.of({ registerDevice, notify, start });
});

/** @public */
export const make = Effect.flatMap(ThreadManagement.ThreadManagementService, makeWithThreads);

export const layer = Layer.effect(PhoneNotifications, make);

/** Runs the watcher for as long as the server does. */
export const layerWatcher = Layer.effectDiscard(
  Effect.gen(function* () {
    const { start } = yield* PhoneNotifications;
    yield* forkParked(start);
  }),
);
