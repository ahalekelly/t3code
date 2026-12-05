import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildHomeProjectScopes } from "./homeThreadList";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListV2Items, buildThreadListV2ListItems } from "../threads/threadListV2";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

describe("home project scopes", () => {
  it("filters threads across both scratch hosts while retaining the selected environment boundary", () => {
    const localEnvironmentId = EnvironmentId.make("local");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("scratch-local"),
        title: "No project",
        workspaceRoot: "/local/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("scratch-remote"),
        title: "No project",
        workspaceRoot: "/remote/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("ordinary"),
        title: "No project",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.id,
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "separate",
    });
    expect(scopes).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch)!;
    const filtered = buildThreadListV2Items({
      threads,
      environmentId: null,
      projectRefs: scratchScope.projectRefs,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(filtered.items.map((item) => item.thread.id).sort()).toEqual(
      threads
        .slice(0, 2)
        .map((thread) => thread.id)
        .sort(),
    );
    const remoteScopes = buildHomeProjectScopes({
      projects,
      environmentId: remoteEnvironmentId,
      projectGroupingMode: "separate",
    });
    const remoteScratch = remoteScopes.find((scope) => scope.representative.isScratch)!;
    expect(remoteScratch.key).toBe(scratchScope.key);
    expect(remoteScratch.projectRefs).toEqual([
      { environmentId: remoteEnvironmentId, projectId: projects[1]!.id },
    ]);
    expect(
      buildThreadListV2Items({
        threads,
        environmentId: remoteEnvironmentId,
        projectRefs: remoteScratch.projectRefs,
        searchQuery: "",
        now: "2026-06-01T00:00:00.000Z",
      }).items.map((item) => item.thread.id),
    ).toEqual([threads[1]!.id]);
  });

  it("does not merge unrelated repositories that share a title", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const projects = ["one", "two"].map((name) =>
      makeProject({
        environmentId,
        id: ProjectId.make(`project-${name}`),
        title: "app",
        repositoryIdentity: {
          canonicalKey: `github.com/example/${name}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${name}.git`,
          },
        },
      }),
    );

    expect(
      buildHomeProjectScopes({
        projects,
        environmentId: null,
        projectGroupingMode: "repository",
      }),
    ).toHaveLength(2);
  });
});

describe("project folders", () => {
  it("groups active threads into folders, newest message first, and closes folders", () => {
    const environmentId = EnvironmentId.make("local");
    const app = makeProject({ environmentId, id: ProjectId.make("app"), title: "App" });
    const docs = makeProject({ environmentId, id: ProjectId.make("docs"), title: "Docs" });
    const thread = (id: string, project: EnvironmentProject, sentAt: string, extra = {}) =>
      makeThread({
        environmentId,
        id: ThreadId.make(id),
        projectId: project.id,
        title: id,
        latestUserAuthoredMessageAt: sentAt,
        updatedAt: sentAt,
        ...extra,
      });
    const threads = [
      thread("app-old", app, "2026-06-01T01:00:00.000Z"),
      thread("docs-new", docs, "2026-06-01T04:00:00.000Z"),
      thread("app-new", app, "2026-06-01T03:00:00.000Z"),
      thread("docs-asks", docs, "2026-06-01T02:00:00.000Z", { hasPendingApprovals: true }),
      thread("pinned", app, "2026-06-01T05:00:00.000Z", { pinnedAt: "2026-06-01T00:00:00.000Z" }),
    ];
    const scopes = buildHomeProjectScopes({
      projects: [app, docs],
      environmentId: null,
      projectGroupingMode: "repository",
    });
    const layout = (collapsedKeys: ReadonlySet<string>, selectedThreadKey: string | null) => {
      const result = buildThreadListV2Items({
        threads,
        environmentId: null,
        searchQuery: "",
        now: "2026-06-02T00:00:00.000Z",
        selectedThreadKey,
        projectFolders: scopes.map((scope) => ({
          key: scope.key,
          title: scope.title,
          project: scope.representative,
          memberProjectRefs: scope.projectRefs,
          pinned: scope.pinned,
          archived: scope.archived,
          collapsed: collapsedKeys.has(scope.key),
        })),
      });
      return buildThreadListV2ListItems({
        items: result.items,
        pendingTasks: [],
        folderHeaders: result.folderHeaders,
      }).map((item) =>
        item.type === "v2-project-folder"
          ? `${item.folder.title} ${item.hiddenCount} ${item.dot}`
          : item.type === "v2-thread"
            ? item.item.thread.id
            : item.type,
      );
    };

    expect(layout(new Set(), null)).toEqual([
      "pinned",
      "Docs 0 null",
      "docs-new",
      "docs-asks",
      "App 0 null",
      "app-new",
      "app-old",
    ]);

    const docsKey = scopes.find((scope) => scope.title === "Docs")!.key;
    expect(layout(new Set([docsKey]), `${environmentId}:docs-new`)).toEqual([
      "pinned",
      "Docs 1 attention",
      "docs-new",
      "App 0 null",
      "app-new",
      "app-old",
    ]);
  });
});
