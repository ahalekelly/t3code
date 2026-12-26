/**
 * Wakes a thread when an issue it watches gets a comment from another account, or closes or
 * reopens. Trackers offer no change feed here, so each watched issue is reread on a sweep.
 *
 * @module orchestration-v2/IssueWatchReactor
 */
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ThreadIssueLink,
  threadIssueKeyOf,
  type IssueActor,
  type IssueDetail,
  type ThreadIssueWatch,
} from "@t3tools/contracts/issue";
import type { OrchestrationV2Notification } from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as IssueService from "../issue/IssueService.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { listed, snippet } from "./pullRequestWatch.ts";

const SWEEP_MINUTES = 5;
/** A day of failed sweeps: a tracker outage outlasts any shorter limit and would end every watch. */
const READ_FAILURE_LIMIT = (24 * 60) / SWEEP_MINUTES;

type WatchedIssueLink = ThreadIssueLink & { readonly watch: ThreadIssueWatch };

interface IssueWatchWake {
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
}

const issueLine = (link: ThreadIssueLink) => `issue ${link.displayKey} (${link.url})`;

/** The watch a read of the issue leaves, and the wake it owes; null when nothing changed. */
function evaluateIssueWatch(
  link: WatchedIssueLink,
  detail: IssueDetail,
): { readonly next: ThreadIssueWatch; readonly wake?: IssueWatchWake } | null {
  const { watch } = link;
  const through = Date.parse(watch.seenThrough);
  const comments = detail.commentsUnavailable === true ? [] : detail.comments;
  const unseen = comments.filter((comment) => {
    const at = Date.parse(comment.createdAt);
    return at > through || (at === through && !watch.seenIds.includes(comment.id));
  });
  const closed = detail.state.category === "closed";
  if (unseen.length === 0 && closed === watch.closed) return null;
  const latest = Math.max(through, ...unseen.map((comment) => Date.parse(comment.createdAt)));
  const atLatest = unseen.filter((comment) => Date.parse(comment.createdAt) === latest);
  const next: ThreadIssueWatch = {
    ...watch,
    seenThrough: latest === through ? watch.seenThrough : atLatest[0]!.createdAt,
    seenIds: [...(latest === through ? watch.seenIds : []), ...atLatest.map(({ id }) => id)],
    closed,
  };
  const byViewer = (actor: IssueActor | null) => actor !== null && actor.login === detail.viewer;
  const remarks = unseen.filter((comment) => !byViewer(comment.author));
  const stateEvent =
    closed === watch.closed
      ? undefined
      : detail.events.findLast(
          (event) =>
            event.kind === (closed ? "closed" : "reopened") || event.kind === "state-changed",
        );
  // The first read has no recorded state, so only a state event since the watch began is news.
  const flipped =
    stateEvent === undefined
      ? watch.closed !== null && closed !== watch.closed
      : !byViewer(stateEvent.actor) &&
        (watch.closed !== null || Date.parse(stateEvent.createdAt) >= through);
  if (remarks.length === 0 && !flipped) return { next };
  const by = stateEvent?.actor ? ` by ${stateEvent.actor.login}` : "";
  const commentsLabel = `${remarks.length} new ${remarks.length === 1 ? "comment" : "comments"}`;
  const text = [
    `Update on ${issueLine(link)}, which T3 Code is watching for you:`,
    ...(flipped
      ? [`- ${closed ? "Closed" : "Reopened"}${by}; it is now "${detail.state.name}".`]
      : []),
    ...(remarks.length === 0
      ? []
      : [
          `- ${commentsLabel}:`,
          ...listed(
            remarks,
            (comment) =>
              `  - ${comment.author?.login ?? "someone"}: "${snippet(comment.body)}"${comment.url ? ` ${comment.url}` : ""}`,
          ),
        ]),
    "",
    "Act on it as your task requires; read_issue has the full comments. The issue stays linked and watched, so do not link or watch it again. End your turn when you are done, and T3 Code wakes you on the next change. Call unwatch_issue once you no longer need updates.",
  ].join("\n");
  const summary = [
    ...(flipped ? [closed ? "closed" : "reopened"] : []),
    ...(remarks.length === 0 ? [] : [commentsLabel]),
  ].join(", ");
  return {
    next,
    wake: {
      text,
      notification: {
        source: { kind: "monitor" },
        outcome: "updated",
        summary: `${link.displayKey}: ${summary}`,
      },
    },
  };
}

export class IssueWatchReactor extends Context.Service<
  IssueWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/IssueWatchReactor") {}

const decodeLink = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadIssueLink));

/** @public */
export const makeWithSource = Effect.fn("IssueWatchReactor.makeWithSource")(function* (
  issues: Pick<IssueService.IssueService["Service"], "detail">,
) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;
  const failures = new Map<string, number>();
  const failureKeyOf = (threadId: ThreadId, link: WatchedIssueLink) =>
    `${threadId} ${threadIssueKeyOf(link)} ${link.watch.startedAt}`;

  const watchedLinks = sql<{ readonly threadId: string; readonly link: string }>`
    SELECT t.thread_id AS "threadId", link.value AS link
    FROM orchestration_v2_projection_threads AS t
    JOIN json_each(t.payload_json, '$.issues') AS link
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_type(link.value, '$.watch') IS NOT NULL
      AND IFNULL(json_extract(t.payload_json, '$.handoff.state'), '') NOT IN ('departing', 'departed')
  `.pipe(NodeSqliteClient.readOnly);

  const record = Effect.fn("IssueWatchReactor.record")(function* (
    threadId: ThreadId,
    link: WatchedIssueLink,
    watch: ThreadIssueWatch | null,
    wake: IssueWatchWake | undefined,
  ) {
    const uuid = yield* random.uuidV4();
    yield* engine.dispatch({
      type: "thread.issue-watch.sync",
      commandId: CommandId.make(`server:issue-watch:${threadId}:${uuid}`),
      threadId,
      tracker: link.tracker,
      host: link.host,
      scope: link.scope,
      key: link.key,
      from: link.watch,
      watch,
      ...(wake === undefined
        ? {}
        : { wake: { ...wake, messageId: MessageId.make(`message:issue-watch:${uuid}`) } }),
    });
  });

  const read = Effect.fn("IssueWatchReactor.read")(function* (
    threadId: ThreadId,
    link: WatchedIssueLink,
  ) {
    const failureKey = failureKeyOf(threadId, link);
    const exit = yield* Effect.exit(
      issues.detail({
        projectId: link.projectId,
        tracker: link.tracker,
        host: link.host,
        scope: link.scope,
        key: link.key,
        refresh: true,
      }),
    );
    if (Exit.isSuccess(exit)) {
      failures.delete(failureKey);
      const result = evaluateIssueWatch(link, exit.value);
      if (result !== null) yield* record(threadId, link, result.next, result.wake);
      return;
    }
    if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.interrupt;
    const count = (failures.get(failureKey) ?? 0) + 1;
    failures.set(failureKey, count);
    if (count < READ_FAILURE_LIMIT) {
      return yield* Effect.logWarning("issue watch read failed", { threadId, cause: exit.cause });
    }
    failures.delete(failureKey);
    const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
    yield* record(threadId, link, null, {
      text: `T3 Code stopped watching ${issueLine(link)} because every read of it failed for a day${error === undefined ? "." : `: ${error.message}`} Check it yourself, and call watch_issue to watch it again.`,
      notification: {
        source: { kind: "monitor" },
        outcome: "failed",
        summary: `${link.displayKey}: stopped watching, could not read it`,
      },
    });
  });

  const logFailure =
    (message: string, fields: Record<string, unknown>) =>
    <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(message, { ...fields, cause });

  const sweep = Effect.gen(function* () {
    const rows = yield* watchedLinks;
    const watched = new Set<string>();
    yield* Effect.forEach(
      rows,
      (row) =>
        decodeLink(row.link).pipe(
          Effect.flatMap((link) => {
            if (link.watch === undefined) return Effect.void;
            const threadId = ThreadId.make(row.threadId);
            const target = { ...link, watch: link.watch };
            watched.add(failureKeyOf(threadId, target));
            return read(threadId, target);
          }),
          Effect.catchCause(logFailure("issue watch failed", { threadId: row.threadId })),
        ),
      { concurrency: 4, discard: true },
    );
    for (const key of failures.keys()) if (!watched.has(key)) failures.delete(key);
  }).pipe(
    Effect.catchCause(logFailure("issue watch sweep failed", {})),
    Effect.withSpan("IssueWatchReactor.sweep"),
  );

  const start = Effect.fn("IssueWatchReactor.start")(function* () {
    // A new watch reads at once, so its state is recorded before anything else can change it.
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        event.type !== "thread.issue-synced"
          ? Effect.void
          : Effect.forEach(
              event.payload.issues ?? [],
              (link) =>
                link.watch === undefined || link.watch.closed !== null
                  ? Effect.void
                  : read(event.threadId, { ...link, watch: link.watch }).pipe(
                      Effect.catchCause(
                        logFailure("issue watch failed", { threadId: event.threadId }),
                      ),
                    ),
              { discard: true },
            ),
      ).pipe(Effect.catchCause(logFailure("issue watch event stream failed", {}))),
    );
    yield* forkParked(
      sweep.pipe(Effect.repeat(Schedule.spaced(`${SWEEP_MINUTES} minutes`)), Effect.asVoid),
    );
  });

  return IssueWatchReactor.of({ start, sweep });
});

export const layer = Layer.effect(
  IssueWatchReactor,
  Effect.flatMap(IssueService.IssueService, makeWithSource),
);
