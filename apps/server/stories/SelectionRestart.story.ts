import { assert, describe, it } from "@effect/vitest";
import { ScheduledTaskId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import { ChatAttachmentId, ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

describe("Spec: Selection Restart & Account Switches", () => {
  const primaryId = ProviderInstanceId.make("codex_primary");
  const shadowId = ProviderInstanceId.make("codex_shadow");
  const modelA = { instanceId: primaryId, model: "restart-model-a" };
  const modelB = { instanceId: primaryId, model: "restart-model-b" };

  it.effect("retries a failed selection restart session open before completing", () => {
    const story = Story.make({
      name: "selection-restart-retry-open",
      defaultModel: modelA,
      providers: {
        codex_primary: {
          driver: "codex",
          scriptOpenSession: true,
          planSelectionTransition: ({ current, target }) =>
            Effect.succeed(
              current.model === target.model
                ? { type: "apply_on_next_turn" }
                : { type: "restart_session" },
            ),
        },
      },
    });
    const t1 = Thread.ref("retry-open");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "first")),
      Story.call(Provider.openSession, { threadId: t1, model: modelA.model }),
      Story.succeed(Provider.openSession),
      Story.turnStarts(t1, "first", { model: modelA.model }),

      // Restart active turn on model B: old turn interrupts, first replacement open fails,
      // outbox retry opens the replacement session cleanly and completes the run.
      Story.when(Thread.restart(t1, "second", { modelSelection: modelB })),
      Story.turnInterrupts(t1),
      Story.call(Provider.openSession, { threadId: t1, model: modelB.model }),
      Story.fail(Provider.openSession, Provider.openSessionError("simulated open failure")),
      Story.advance("10 seconds"),
      Story.call(Provider.openSession, { threadId: t1, model: modelB.model }),
      Story.succeed(Provider.openSession),
      Story.turnStarts(t1, "second", { model: modelB.model }),
      Story.emit(Provider.turnCompleted(t1)),

      Story.runs(t1, ["completed"]),
      Story.projection(t1, (p) => {
        assert.deepEqual(
          p.attempts.map((attempt) => attempt.status),
          ["superseded", "completed"],
        );
        assert.deepEqual(
          p.providerTurns.map((turn) => turn.status),
          ["interrupted", "completed"],
        );
        assert.isFalse(
          p.turnItems.some(
            (item) => item.type === "run_interrupt_request" || item.type === "run_interrupt_result",
          ),
        );
        assert.equal(p.runs.at(-1)?.modelSelection.model, modelB.model);
        assert.deepEqual(
          p.turnItems.flatMap((item) =>
            item.type === "user_message" && item.modelSwitch !== undefined
              ? [item.modelSwitch]
              : [],
          ),
          [{ from: modelA, to: modelB }],
        );
        const replacement = p.providerSessions.find((session) => session.model === modelB.model);
        assert.isDefined(replacement);
        assert.equal(p.providerThreads[0]?.providerSessionId, replacement.id);
        assert.notEqual(p.providerSessions[0]?.id, replacement.id);
      }),
    );
  });

  const modelCatalog = (
    readMachine: () => ReadonlyArray<string>,
    readWorkspace: () => ReadonlyArray<string>,
    refreshInstance = Effect.void,
  ) => {
    const model = (slug: string) => ({ slug, name: slug, capabilities: null, isCustom: false });
    return Layer.effect(
      ProviderRegistry.ProviderRegistry,
      Effect.map(ProviderRegistry.ProviderRegistry, (empty) => ({
        ...empty,
        refreshInstance: () => refreshInstance.pipe(Effect.as([])),
        refreshWorkspaceSnapshot: ({ cwd }) =>
          Effect.sync(() => [
            {
              instanceId: primaryId,
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              installed: true,
              status: "ready",
              auth: { status: "authenticated" },
              checkedAt: "1970-01-01T00:00:00.000Z",
              version: null,
              models: readMachine().map(model),
              slashCommands: [],
              skills: [],
              workspaceSnapshots: [
                {
                  cwd,
                  checkedAt: "1970-01-01T00:00:00.000Z",
                  slashCommands: [],
                  skills: [],
                  models: readWorkspace().map(model),
                },
              ],
            } satisfies ServerProvider,
          ]),
      })),
    ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
  };

  it.effect("follows the workspace catalog across turns and records each concrete model", () => {
    const selection = { instanceId: primaryId, model: "latest:sol" };
    const original = { instanceId: primaryId, model: "gpt-8.2-sol" };
    const upgraded = { instanceId: primaryId, model: "gpt-8.3-sol" };
    const story = Story.make({
      name: "follow-model-class",
      defaultModel: selection,
      providers: { codex_primary: { driver: "codex" } },
    });
    const t1 = Thread.ref("following");
    let reads = 0;
    const catalog = modelCatalog(
      () => ["gpt-9-sol"],
      () => (reads++ === 0 ? [original.model] : [original.model, upgraded.model]),
    );
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "first")),
      Story.turnStarts(t1, "first", { model: original.model }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.send(t1, "second")),
      Story.turnStarts(t1, "second", { model: upgraded.model }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.send(t1, "third")),
      Story.turnStarts(t1, "third", { model: upgraded.model }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "completed"]),
      Story.projection(t1, (projection) => {
        assert.deepEqual(projection.thread.modelSelection, selection);
        assert.deepEqual(
          projection.runs.map((run) => run.modelSelection),
          [original, upgraded, upgraded],
        );
        assert.deepEqual(
          projection.turnItems.flatMap((item) =>
            item.type === "user_message" && item.modelSwitch !== undefined
              ? [item.modelSwitch]
              : [],
          ),
          [{ from: original, to: upgraded }],
        );
        assert.lengthOf(projection.providerSessions, 1);
      }),
    ).pipe(Effect.provide(catalog));
  });

  it.effect(
    "keeps following its model class when background messages steer or restart a turn",
    () => {
      const selection = { instanceId: primaryId, model: "latest:sol" };
      const model = "gpt-8.2-sol";
      const story = Story.make({
        name: "background-steer-model-class",
        defaultModel: selection,
        providers: {
          codex_primary: {
            driver: "codex",
            capabilities: {
              turns: {
                activeSteeringAcceptsAttachments: false,
                supportsSteeringByInterruptRestart: true,
              },
            },
          },
        },
      });
      const parent = Thread.ref("class-parent");
      const child = Thread.ref("class-child");
      let catalogReady = false;
      const catalog = modelCatalog(
        () => (catalogReady ? [model] : []),
        () => [],
        Effect.sync(() => {
          catalogReady = true;
        }),
      );
      return story(
        Story.runningTurn(parent, "Delegate a review"),
        Story.when(
          Thread.delegate(parent, "Review the change", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /Review the change/, { model }),
        Story.emit(Provider.assistantMessage(child, "REVIEW_RESULT")),
        Story.emit(Provider.turnCompleted(child)),
        Story.call(Provider.steerTurn, { threadId: parent, text: /REVIEW_RESULT/ }),
        Story.succeed(Provider.steerTurn),
        Story.when(
          Thread.queue(parent, "Read the review notes", {
            createdBy: "agent",
            creationSource: "server",
            notification: {
              source: { kind: "delegated_task", taskIds: [] },
              outcome: "updated",
              summary: "Review notes",
            },
            attachments: [
              ChatFileAttachment.make({
                type: "file",
                id: ChatAttachmentId.make("review-notes-12345678-1234-1234-1234-123456789abc"),
                name: "review.txt",
                mimeType: "text/plain",
                sizeBytes: 1,
              }),
            ],
          }),
        ),
        Story.turnInterrupts(parent),
        Story.turnStarts(parent, "Read the review notes", { model }),
        Story.projection(parent, (projection) => {
          assert.deepEqual(projection.thread.modelSelection, selection);
          assert.equal(projection.runs[0]?.modelSelection.model, model);
        }),
        Story.emit(Provider.turnCompleted(parent)),
      ).pipe(Effect.provide(catalog));
    },
  );

  it.effect("a scheduled steer joins a turn that runs the thread's class", () => {
    const story = Story.make({
      name: "scheduled-steer-model-class",
      defaultModel: { instanceId: primaryId, model: "latest:sol" },
      providers: { codex_primary: { driver: "codex" } },
    });
    const t1 = Thread.ref("scheduled-class");
    let models = ["gpt-8.2-sol"];
    const scheduled = {
      scheduledTaskId: ScheduledTaskId.make("task:watchdog"),
      deliveryIntent: "auto",
      creationSource: "mcp",
    } as const;
    return story(
      Story.runningTurn(t1, "coordinate"),
      Story.when(Thread.steer(t1, "check on the subagents", scheduled)),
      Story.call(Provider.steerTurn, { threadId: t1, text: /check on the subagents/ }),
      Story.succeed(Provider.steerTurn),

      // The class has moved on, so joining would switch the running turn's model.
      Story.projection(t1, () => {
        models = ["gpt-8.2-sol", "gpt-8.3-sol"];
      }),
      Story.when(Thread.steer(t1, "check again", scheduled)),
      Story.runs(t1, ["running", "queued"]),
    ).pipe(
      Effect.provide(
        modelCatalog(
          () => models,
          () => [],
        ),
      ),
    );
  });

  it.effect("sends concrete models for live changes while keeping the thread's class", () => {
    const sol = { instanceId: primaryId, model: "latest:sol" };
    const astra = { instanceId: primaryId, model: "latest:astra" };
    const story = Story.make({
      name: "live-model-class-selection",
      defaultModel: modelA,
      providers: { codex_primary: { driver: "codex" } },
    });
    const t1 = Thread.ref("live-selection");
    const catalog = modelCatalog(
      () => ["gpt-8.2-sol", "gpt-8.3-astra"],
      () => [],
    );
    return story(
      Story.runningTurn(t1, "First prompt"),
      Story.when(Thread.setModel(t1, sol)),
      Story.call(Provider.applyModelSelection, { threadId: t1, model: "gpt-8.2-sol" }),
      Story.succeed(Provider.applyModelSelection),
      Story.projection(t1, (projection) => assert.deepEqual(projection.thread.modelSelection, sol)),
      Story.when(Thread.steer(t1, "Change direction", { modelSelection: astra })),
      Story.call(Provider.steerTurn, { threadId: t1, text: "Change direction" }),
      Story.fail(Provider.steerTurn, (call) => {
        assert.equal(call.raw.modelSelection?.model, "gpt-8.3-astra");
        return Provider.steerDeclined()(call);
      }),
      Story.projection(t1, (projection) => {
        assert.deepEqual(projection.thread.modelSelection, astra);
        assert.deepEqual(
          projection.runs.find((run) => run.status === "queued")?.modelSelection,
          astra,
        );
      }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "Change direction", { model: "gpt-8.3-astra" }),
      Story.emit(Provider.turnCompleted(t1)),
    ).pipe(Effect.provide(catalog));
  });

  const accountSwitchModes = ["active", "pooled", "active-pooled", "separate-home"] as const;

  it.effect.each(accountSwitchModes)(
    "preserves native history only for compatible account switches (%s)",
    (mode) => {
      const active = mode === "active" || mode === "active-pooled";
      const separateHome = mode === "separate-home";
      const pooled = mode === "pooled" || mode === "active-pooled";
      const capabilities = pooled
        ? {}
        : {
            sessions: {
              supportsMultipleProviderThreadsPerSession: false,
              supportsModelSwitchInSession: false,
            },
          };
      const primarySelection = { instanceId: primaryId, model: "gpt-5.4" };
      const shadowSelection = { instanceId: shadowId, model: "gpt-5.4" };
      const story = Story.make({
        name: `account-switch-${mode}`,
        defaultModel: primarySelection,
        providers: {
          codex_primary: {
            driver: "codex",
            capabilities,
            scriptResumeThread: true,
            continuationKey: separateHome ? "codex:home:/primary" : "codex:home:/shared",
          },
          codex_shadow: {
            driver: "codex",
            capabilities,
            scriptResumeThread: true,
            continuationKey: separateHome ? "codex:home:/shadow" : "codex:home:/shared",
          },
        },
      });
      const { codex_primary: primary, codex_shadow: shadow } = story.providers;
      const t1 = Thread.ref(`switch-${mode}`);
      let originalProviderThreadId = "";
      let originalSessionId = "";

      return story(
        Story.when(Thread.create(t1)),
        Story.when(Thread.send(t1, "first")),
        Story.turnStarts(t1, "first", { provider: primary }),
        ...(active ? [] : [Story.emit(Provider.turnCompleted(t1))]),
        Story.projection(t1, (p) => {
          const current = p.providerThreads.find((pt) => pt.id === p.thread.activeProviderThreadId);
          assert.isDefined(current);
          originalProviderThreadId = current.id;
          originalSessionId = current.providerSessionId ?? "";
        }),

        Story.when(
          active
            ? Thread.restart(t1, "second", { modelSelection: shadowSelection })
            : Thread.send(t1, "second", { modelSelection: shadowSelection }),
        ),
        ...(active ? [Story.turnInterrupts(t1, { provider: primary })] : []),
        ...(pooled
          ? [
              Story.call(primary.unloadThread, { threadId: t1 }),
              Story.succeed(primary.unloadThread),
            ]
          : []),

        ...(separateHome
          ? [
              // Incompatible account home creates a fresh thread with handoff, never resumes.
              Story.turnStarts(t1, /first[\s\S]*second/, { provider: shadow }),
              Story.emit(Provider.turnCompleted(t1)),
              Story.projection(t1, (p) => {
                const target = p.providerThreads.find(
                  (pt) => pt.id === p.thread.activeProviderThreadId,
                );
                assert.isDefined(target);
                assert.notEqual(target.id, originalProviderThreadId);
                assert.lengthOf(p.contextHandoffs, 1);
                assert.lengthOf(p.contextTransfers, 1);
                assert.deepEqual(
                  p.turnItems.flatMap((item) =>
                    item.type === "handoff" ? [item.contextHandoffId] : [],
                  ),
                  [p.contextHandoffs[0]!.id],
                );
              }),
            ]
          : [
              // Compatible account home resumes the native thread directly with no handoff,
              // then round-trips back to the original instance just as cleanly.
              Story.call(shadow.resumeThread, { threadId: t1 }),
              Story.succeed(shadow.resumeThread),
              Story.turnStarts(t1, "second", { provider: shadow }),
              Story.emit(Provider.turnCompleted(t1)),
              Story.projection(t1, (p) => {
                const target = p.providerThreads.find(
                  (pt) => pt.id === p.thread.activeProviderThreadId,
                );
                assert.isDefined(target);
                assert.equal(target.id, originalProviderThreadId);
                assert.equal(target.providerInstanceId, shadowId);
                assert.notEqual(target.providerSessionId, originalSessionId);
                assert.isEmpty(p.contextHandoffs);
                assert.isEmpty(p.contextTransfers);
              }),

              Story.when(Thread.send(t1, "third", { modelSelection: primarySelection })),
              ...(pooled
                ? [
                    Story.call(shadow.unloadThread, { threadId: t1 }),
                    Story.succeed(shadow.unloadThread),
                  ]
                : []),
              Story.call(primary.resumeThread, { threadId: t1 }),
              Story.succeed(primary.resumeThread),
              Story.turnStarts(t1, "third", { provider: primary }),
              Story.emit(Provider.turnCompleted(t1)),
              Story.projection(t1, (p) => {
                const returned = p.providerThreads.find(
                  (pt) => pt.id === p.thread.activeProviderThreadId,
                );
                assert.equal(returned?.id, originalProviderThreadId);
                assert.equal(returned?.providerInstanceId, primaryId);
                assert.isEmpty(p.contextHandoffs);
              }),
            ]),
      );
    },
  );

  it.effect("[#54516] retries the release after the old account keeps a steered thread", () => {
    const primarySelection = { instanceId: primaryId, model: "gpt-5.4" };
    const shadowSelection = { instanceId: shadowId, model: "gpt-5.4" };
    const account = {
      driver: "codex",
      scriptResumeThread: true,
      continuationKey: "codex:home:/shared",
    } as const;
    const story = Story.make({
      name: "account-switch-unreleased",
      defaultModel: primarySelection,
      providers: { codex_primary: account, codex_shadow: account },
    });
    const { codex_primary: primary, codex_shadow: shadow } = story.providers;
    const t1 = Thread.ref("switch-unreleased");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "first")),
      Story.turnStarts(t1, "first", { provider: primary }),
      Story.when(Thread.restart(t1, "second", { modelSelection: shadowSelection })),
      Story.turnInterrupts(t1, { provider: primary }),
      Story.call(primary.unloadThread, { threadId: t1 }),
      Story.fail(
        primary.unloadThread,
        (call) =>
          new ProviderAdapterProtocolError({ driver: call.driver, detail: "thread not closed" }),
      ),
      Story.runs(t1, ["failed"]),

      Story.when(Thread.send(t1, "third", { modelSelection: shadowSelection })),
      Story.call(primary.unloadThread, { threadId: t1 }),
      Story.succeed(primary.unloadThread),
      Story.call(shadow.resumeThread, { threadId: t1 }),
      Story.succeed(shadow.resumeThread),
      // The failed run's message never reached a provider, so it goes along with this one.
      Story.turnStarts(t1, /second[\s\S]*third/, { provider: shadow }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "completed"]),
      Story.projection(t1, (p) => {
        assert.lengthOf(p.providerThreads, 1);
        assert.equal(p.providerThreads[0]?.providerInstanceId, shadowId);
      }),
    );
  });
});

describe("Regressions: Selection Restart & Workspace Handoff", () => {
  const codexModel = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "restart-model-a",
  };

  it.effect.each([{ mode: "pooled" }, { mode: "exclusive" }] as const)(
    "[#22971] [#39410] a workspace handoff on a $mode session resumes in the worktree",
    ({ mode }) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`story-handoff-${mode}`);
        const handoffCwd = yield* checkpointWorkspace(`story-handoff-${mode}-target`);
        const exclusive = mode === "exclusive";
        let nativeThreadId: string | undefined;
        const story = Story.make({
          name: `workspace-handoff-${mode}`,
          defaultModel: codexModel,
          providers: {
            codex: {
              driver: "codex",
              scriptResumeThread: true,
              capabilities: exclusive
                ? {
                    sessions: {
                      supportsMultipleProviderThreadsPerSession: false,
                      supportsModelSwitchInSession: false,
                    },
                  }
                : {},
            },
          },
        });
        const t1 = Thread.ref(`handoff-${mode}`);
        const handoffTool = {
          id: TurnItemId.make(`turn-item:handoff:${mode}:tool`),
          type: "dynamic_tool",
          toolName: exclusive ? "mcp__t3-code__t3_worktree_handoff" : "t3-code.t3_worktree_handoff",
          input: { branch: "repro-handoff" },
          output: null,
        } as const;

        yield* story(
          Story.when(Thread.create(t1, { worktreePath: cwd })),
          Story.when(Thread.send(t1, "move to a worktree")),
          Story.call(Provider.startTurn, { threadId: t1, text: "move to a worktree", cwd }),
          Story.succeed(Provider.startTurn),
          Story.emit(Provider.turnRunning(t1)),
          Story.projection(t1, (p) => {
            nativeThreadId = p.providerThreads[0]?.nativeThreadRef?.nativeId ?? undefined;
            assert.isDefined(nativeThreadId);
          }),
          Story.emit(Provider.turnItem(t1, { ...handoffTool, status: "running" })),

          // Handoff rebinds the thread's worktree and commits a queued continuation in one command.
          Story.when(
            Thread.updateMetadata(t1, {
              branch: "repro-handoff",
              worktreePath: handoffCwd,
              continuation: "resume",
            }),
          ),
          // Pooled sessions interrupt and unload the old turn; the server settles the handoff run as completed.
          ...(exclusive
            ? []
            : [
                Story.call(Provider.interruptTurn, { threadId: t1 }),
                Story.succeed(Provider.interruptTurn),
                Story.emit(Provider.turnItem(t1, { ...handoffTool, status: "interrupted" })),
                Story.emit(Provider.noWait(Provider.turnInterrupted(t1))),
                Story.call(Provider.unloadThread, { threadId: t1 }),
                Story.succeed(Provider.unloadThread),
              ]),
          Story.call(Provider.resumeThread, { threadId: t1, nativeThreadId: /^native:/ }),
          Story.succeed(Provider.resumeThread),
          Story.call(Provider.startTurn, {
            threadId: t1,
            text: /Handoff succeeded\..*If work remains, continue here\. Otherwise, confirm the move and stop\./,
            cwd: handoffCwd,
          }),
          Story.succeed(Provider.startTurn),
          Story.emit(Provider.turnRunning(t1)),
          Story.emit(Provider.turnCompleted(t1)),

          Story.runs(t1, ["completed", "completed"]),
          Story.projection(t1, (p) => {
            assert.equal(p.thread.worktreePath, handoffCwd);
            assert.deepEqual(
              p.turnItems.filter((item) => item.type === "user_message").map((item) => item.text),
              ["move to a worktree"],
            );
            assert.isTrue(
              p.turnItems.some(
                (item) => item.type === "notification" && item.summary === "Resumed thread",
              ),
            );
            assert.equal(p.runs[1]?.providerThreadId, p.runs[0]?.providerThreadId);
            assert.equal(p.providerThreads[0]?.nativeThreadRef?.nativeId, nativeThreadId);
            assert.isFalse(
              p.turnItems.some(
                (item) => item.type === "run_interrupt_result" || item.type === "error",
              ),
            );
            assert.equal(
              p.turnItems.find((item) => item.id === handoffTool.id)?.status,
              "completed",
            );
          }),
        );
      }),
  );

  it.effect("[#64083] a handoff that lands after Stop moves the thread without resuming it", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("story-handoff-stopped");
      const handoffCwd = yield* checkpointWorkspace("story-handoff-stopped-target");
      const story = Story.make({ name: "handoff-stopped-caller", defaultModel: codexModel });
      const t1 = Thread.ref("handoff-stopped-caller");
      yield* story(
        Story.when(Thread.create(t1, { worktreePath: cwd })),
        Story.when(Thread.send(t1, "move to a worktree")),
        Story.call(Provider.startTurn, { threadId: t1, cwd }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.when(Thread.interrupt(t1)),
        Story.call(Provider.interruptTurn, { threadId: t1 }),
        Story.when(Thread.updateMetadata(t1, { worktreePath: handoffCwd, continuation: "resume" })),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(t1)),
        Story.call(Provider.unloadThread, { threadId: t1 }),
        Story.succeed(Provider.unloadThread),
        Story.runs(t1, ["interrupted"]),
        Story.projection(t1, (p) => {
          assert.equal(p.thread.worktreePath, handoffCwd);
        }),
      );
    }),
  );

  it.effect(
    "[PR #27141] Stop during a restart interrupts the turn the restart could not stop",
    () => {
      const story = Story.make({ name: "stop-during-restart", defaultModel: codexModel });
      const t1 = Thread.ref("stop-during-restart");
      const softCancel = Story.tag("soft-cancel", Provider.interruptTurn);
      const hardStop = Story.tag("hard-stop", Provider.interruptTurn);

      return story(
        Story.runningTurn(t1, "first"),
        // Restart's soft interrupt hangs (wedged provider); user Stop sends requestRuntimeRestart=true.
        Story.when(Thread.restart(t1, "Are you still going?")),
        Story.call(softCancel, { threadId: t1 }),
        Story.when(Thread.interrupt(t1)),
        Story.call(hardStop, { threadId: t1, requestRuntimeRestart: true }),
        Story.succeed(hardStop),
        Story.emit(Provider.turnInterrupted(t1)),

        Story.runs(t1, ["interrupted"]),
        Story.projection(t1, (p) => {
          assert.deepEqual(
            p.providerTurns.map((turn) => turn.status),
            ["interrupted"],
          );
        }),
      );
    },
  );
});
