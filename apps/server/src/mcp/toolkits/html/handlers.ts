import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit, type HtmlToolkit } from "./tools.ts";

const INVALID_PAGE_ERRORS = new Set([
  "HtmlRenderFileError",
  "HtmlRenderFileNotFoundError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderViewportHeightError",
]);

const toFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "HtmlRenderLocalImagesDeniedError" ||
      error._tag === "HtmlRenderFileOutsideRootsError"
        ? "capability_denied"
        : INVALID_PAGE_ERRORS.has(error._tag)
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

// The server reads the page file, and each local image the page names, for the caller. A
// full-access thread may name any file. Another may name a page in its workspace or its
// provider's temp directory, which it can already read, and passes image data inline.
const readableRoots = Effect.fn("HtmlToolkit.readableRoots")(function* (
  caller: OrchestrationV2ThreadShell,
) {
  const workspaceRoot = yield* threadWorkspaceRoot(caller.id);
  if (workspaceRoot === undefined) return [];
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const instance = yield* registry.getInstance(caller.providerInstanceId);
  const tempDirectory = instance?.tempDirectoryForCwd?.(workspaceRoot);
  return tempDirectory === undefined ? [workspaceRoot] : [workspaceRoot, tempDirectory];
});

const pageSource = Effect.fn("HtmlToolkit.pageSource")(function* (input: {
  readonly html?: string | undefined;
  readonly path?: string | undefined;
}) {
  const { limits, caller } = yield* loadCaller();
  const anywhere = limits.runtimeMode === "full-access";
  // Some models fill the unused html with a space and repeat the call when it is refused.
  const html = input.path !== undefined && input.html?.trim() === "" ? undefined : input.html;
  if (html !== undefined && input.path === undefined) {
    return { html, fileAccess: anywhere ? ("anywhere" as const) : { roots: [] } };
  }
  if (input.path === undefined || html !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  const fileAccess: HtmlRender.HtmlRenderFileAccess = anywhere
    ? "anywhere"
    : { roots: caller === undefined ? [] : yield* readableRoots(caller) };
  return { path: input.path, fileAccess };
});

const handlers = {
  // Local-file access limits this host browser to T3-launched agents.
  html_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const { png, ...preview } = yield* htmlRender
        .preview({
          ...source,
          threadId: scope.thread?.threadId,
          width: input.width,
          appearance: input.appearance,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
  html_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "html_render");
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const reference = yield* htmlRender
        .publish({ ...source, threadId: thread.threadId, title: input.title, height: input.height })
        .pipe(Effect.mapError(toFailure));
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HtmlToolkit.tools>;

export const layerPreview = McpToolAccess.toLayer(HtmlPreviewToolkit, {
  html_preview: handlers.html_preview,
});

export const layerRender = McpToolAccess.toLayer(HtmlRenderToolkit, {
  html_render: handlers.html_render,
});
