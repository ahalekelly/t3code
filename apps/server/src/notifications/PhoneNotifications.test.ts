import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthSessionId,
  EventId,
  MessageId,
  ProjectId,
  RpcClientId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type {
  PhoneNotification,
  PhoneNotificationDevice,
} from "@t3tools/contracts/phoneNotifications";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Apns from "./Apns.ts";
import * as PhoneNotifications from "./PhoneNotifications.ts";

const CHOSEN = ThreadId.make("chosen");
const OTHER = ThreadId.make("other");
const PROVIDER = ProviderInstanceId.make("codex");
const MODEL = { instanceId: PROVIDER, model: "test-model" };
const FINISHED = DateTime.makeUnsafe(1_000);

const PHONE: PhoneNotificationDevice = {
  deviceId: "phone",
  pushToken: "aa11",
  bundleId: "com.example.app",
  teamId: "TEAM123456",
  apnsEnvironment: "production",
};
const REMINDER: PhoneNotification = {
  title: "Coach",
  body: "Take out the bins",
  link: "https://todo.example.test",
};

function finishedThread(
  id: ThreadId,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    id,
    projectId: ProjectId.make("project"),
    title: `Thread ${id}`,
    providerInstanceId: PROVIDER,
    modelSelection: MODEL,
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "completed",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: RunId.make(`run:${id}`),
    latestRunRequestedAt: FINISHED,
    latestRunStartedAt: FINISHED,
    latestRunCompletedAt: FINISHED,
    latestUserMessageAt: null,
    createdAt: FINISHED,
    updatedAt: FINISHED,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const runFinished = (threadId: ThreadId): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${threadId}`),
  threadId,
  runId: RunId.make(`run:${threadId}`),
  occurredAt: FINISHED,
  type: "run.updated",
  payload: {
    id: RunId.make(`run:${threadId}`),
    threadId,
    ordinal: 1,
    providerInstanceId: PROVIDER,
    modelSelection: MODEL,
    providerThreadId: null,
    userMessageId: MessageId.make("message"),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: FINISHED,
    startedAt: FINISHED,
    completedAt: FINISHED,
    checkpointId: null,
    contextHandoffId: null,
  },
});

const layerPlatform = Layer.merge(NodeServices.layer, NodeCrypto.layer);
const layerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-phone-notifications-",
}).pipe(Layer.provide(layerPlatform));

const layerHostPower = Layer.succeed(
  HostPowerMonitor.HostPowerMonitor,
  HostPowerMonitor.HostPowerMonitor.of({
    snapshot: Effect.succeed({
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: true,
      updatedAt: FINISHED,
    }),
    report: () => Effect.void,
    streamChanges: Stream.empty,
  }),
);

/** In memory, so a send never waits on real file IO that the test clock cannot see. */
function memorySecrets() {
  const stored = new Map<string, Uint8Array>();
  const set = (name: string, value: Uint8Array) => Effect.sync(() => void stored.set(name, value));
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.sync(() => Option.fromUndefinedOr(stored.get(name))),
    set,
    create: set,
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
}

/** `finish` replays one run's end through the watcher, which then waits on the test clock. */
const setup = Effect.fn("setup")(function* () {
  const sent: Array<PhoneNotification> = [];
  const tokenIsDead = yield* Ref.make(false);
  const shells = new Map([CHOSEN, OTHER].map((id) => [id, finishedThread(id)]));
  const replies = new Map<ThreadId, string>();
  let events: ReadonlyArray<OrchestrationV2DomainEvent> = [];

  const layerSettings = ServerSettings.layerTest({ phoneNotificationThreadIds: [CHOSEN] });
  const services = yield* Layer.build(
    Layer.mergeAll(
      BackgroundPolicy.layer.pipe(Layer.provide(layerHostPower), Layer.provideMerge(layerSettings)),
      ServerEnvironment.layerIdentity.pipe(
        Layer.provide(layerConfig),
        Layer.provide(layerPlatform),
      ),
      Layer.succeed(ServerSecretStore.ServerSecretStore, memorySecrets()),
      Layer.succeed(
        Apns.Apns,
        Apns.Apns.of({
          send: (_device, notification) =>
            Ref.get(tokenIsDead).pipe(
              Effect.map((dead) => {
                if (dead) return "unregistered" as const;
                sent.push(notification);
                return "sent" as const;
              }),
            ),
        }),
      ),
    ),
  );
  const service = yield* PhoneNotifications.makeWithThreads({
    getThreadShell: (threadId) => Effect.sync(() => shells.get(threadId) ?? null),
    getThreadRecords: (threadId, _fields, filter) =>
      Effect.sync(
        () =>
          ({
            messages: [replies.get(threadId) ?? "", ""].map((text) => ({
              runId: filter?.messageRunIds?.[0],
              role: "assistant",
              text,
            })),
          }) as never,
      ),
    streamDomainEvents: Stream.suspend(() => Stream.fromIterable(events)),
  }).pipe(Effect.provide(services));
  yield* service.registerDevice(PHONE);

  const policy = Context.get(services, BackgroundPolicy.BackgroundPolicy);
  const environmentId = yield* Context.get(services, ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  return {
    service,
    sent,
    tokenIsDead,
    shells,
    replies,
    environmentId,
    /** The desktop app's own report: its window stays open and focused after the user leaves. */
    reportDesktop: (recentlyInteracted: boolean) =>
      policy.reportClientActivity(AuthSessionId.make("session"), RpcClientId.make(1), {
        clientId: "mac",
        clientKind: "desktop-renderer",
        visible: true,
        focused: true,
        recentlyInteracted,
        scopes: [],
        ttlMs: 120_000,
        observedAt: FINISHED,
      }),
    finish: (threadId: ThreadId) =>
      Effect.suspend(() => {
        events = [runFinished(threadId)];
        return service.start;
      }),
  };
});

describe("PhoneNotifications", () => {
  it.effect("notifies once per reply, for chosen threads only", () =>
    Effect.gen(function* () {
      const { sent, finish, environmentId } = yield* setup();
      yield* finish(OTHER);
      yield* finish(CHOSEN);
      yield* TestClock.adjust("1 minute");
      yield* finish(CHOSEN);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(sent, [
        { title: "Thread chosen", body: "New message", link: `/threads/${environmentId}/chosen` },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("shows the start of the reply without its Markdown", () =>
    Effect.gen(function* () {
      const { sent, finish, replies } = yield* setup();
      replies.set(CHOSEN, `**Done.** ${"a".repeat(600)}`);
      yield* finish(CHOSEN);
      // The first import of the Markdown parser takes real time, which the test clock skips.
      yield* Effect.promise(() => import("@t3tools/shared/markdownPlainText"));
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(
        sent.map(({ body }) => body),
        [`Done. ${"a".repeat(244)}...`],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("shows at most four lines of the reply", () =>
    Effect.gen(function* () {
      const { sent, finish, replies } = yield* setup();
      replies.set(CHOSEN, "One\n\n- Two\n- Three\n\nFour\n\nFive");
      yield* finish(CHOSEN);
      yield* Effect.promise(() => import("@t3tools/shared/markdownPlainText"));
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(
        sent.map(({ body }) => body),
        ["One\n• Two\n• Three\nFour..."],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("holds a reply while the user is at the desktop app, then sends it if unread", () =>
    Effect.gen(function* () {
      const { sent, reportDesktop, finish } = yield* setup();
      yield* reportDesktop(true);
      yield* finish(CHOSEN);
      yield* TestClock.adjust("1 minute");
      assert.lengthOf(sent, 0);
      yield* reportDesktop(false);
      yield* TestClock.adjust("15 seconds");
      assert.lengthOf(sent, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("sends a held reply once a sleeping computer stops reporting", () =>
    Effect.gen(function* () {
      const { sent, reportDesktop, finish } = yield* setup();
      yield* reportDesktop(true);
      yield* finish(CHOSEN);
      yield* TestClock.adjust("100 seconds");
      assert.lengthOf(sent, 0);
      yield* TestClock.adjust("40 seconds");
      assert.lengthOf(sent, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("drops a held reply that was read at the desktop app", () =>
    Effect.gen(function* () {
      const { sent, reportDesktop, shells, finish } = yield* setup();
      yield* reportDesktop(true);
      yield* finish(CHOSEN);
      yield* TestClock.adjust("1 minute");
      shells.set(CHOSEN, finishedThread(CHOSEN, { lastVisitedAt: DateTime.makeUnsafe(2_000) }));
      yield* TestClock.adjust("15 seconds");
      yield* reportDesktop(false);
      yield* TestClock.adjust("1 minute");
      assert.lengthOf(sent, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("tells a script whether its notification was sent, and forgets a dead phone", () =>
    Effect.gen(function* () {
      const { service, sent, reportDesktop, tokenIsDead } = yield* setup();
      yield* reportDesktop(true);
      assert.deepEqual(yield* service.notify(REMINDER), { outcome: "silenced" });
      assert.lengthOf(sent, 0);
      yield* reportDesktop(false);
      assert.deepEqual(yield* service.notify(REMINDER), { outcome: "sent" });
      assert.deepEqual(sent, [REMINDER]);

      yield* Ref.set(tokenIsDead, true);
      yield* Effect.flip(service.notify(REMINDER));
      yield* Ref.set(tokenIsDead, false);
      const error = yield* Effect.flip(service.notify(REMINDER));
      assert.include(error.message, "No phone is registered");
      assert.lengthOf(sent, 1);
    }).pipe(Effect.scoped),
  );
});
