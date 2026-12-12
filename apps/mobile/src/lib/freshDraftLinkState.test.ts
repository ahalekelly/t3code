import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

import { restoreDraftLinkState } from "./appLinking";
import {
  workspaceDetailLinkAction,
  workspaceDetailRouter,
} from "../features/layout/workspace/workspace-detail-selection";
import { freshDraftLinkState } from "./freshDraftLinkState";

// @react-navigation/native loads React Native, so take its routing from the core package.
const require = NodeModule.createRequire(import.meta.url);
const requireFromNative = NodeModule.createRequire(
  require.resolve("@react-navigation/native/package.json"),
);
const { getStateFromPath, StackRouter } = requireFromNative(
  "@react-navigation/core",
) as typeof import("@react-navigation/native");

const config = {
  initialRouteName: "Home",
  screens: {
    Home: "",
    Thread: { path: "threads/:environmentId?/:threadId?", alias: ["new/draft"] },
    NewTaskProject: "new",
  },
};

function parse(path: string) {
  const state = restoreDraftLinkState(getStateFromPath(path, config), path);
  if (!state) throw new Error(`Could not parse ${path}`);
  return state;
}

describe("project chat links", () => {
  it("cold-starts in the requested environment and project with a route home", () => {
    const state = parse("new/draft?environmentId=remote%20%26%20one&projectId=project%2Ftwo");
    expect(state.routes[0]?.name).toBe("Home");
    expect(state.routes.at(-1)).toMatchObject({
      name: "Thread",
      params: { draft: { environmentId: "remote & one", projectId: "project/two" } },
    });
  });

  it("opens a fresh draft on every tap", () => {
    const stack = StackRouter({ initialRouteName: "Home" });
    const router = { ...stack, ...workspaceDetailRouter(stack) };
    const options = {
      routeNames: ["Home", "Thread", "NewTaskProject"],
      routeParamList: {},
      routeGetIdList: {},
    };
    let state = router.getInitialState(options);
    const link = parse("new/draft?environmentId=env-1&projectId=project-1");
    for (let tap = 0; tap < 3; tap++) {
      const action = workspaceDetailLinkAction(freshDraftLinkState(link, `request-${tap}`));
      if (!action) throw new Error("Missing navigation action");
      const next = router.getStateForAction(state, action as never, options);
      if (!next) throw new Error("Navigation action was not handled");
      state = router.getRehydratedState(next, options);
      expect(state.routes.map((route) => route.name)).toEqual(["Home", "Thread"]);
      const params = state.routes.at(-1)?.params as { draft: Record<string, unknown> };
      expect(params.draft).toEqual({
        environmentId: "env-1",
        projectId: "project-1",
        requestId: `request-${tap}`,
      });
    }
  });

  it.each([
    "new",
    "threads/env-1/thread-1",
    "new/draft?environmentId=env-1&projectId=project-1&draftId=saved",
    "new/draft?environmentId=env-1&projectId=project-1&incomingShareId=share",
  ])("leaves %s unchanged", (path) => {
    const state = parse(path);
    expect(freshDraftLinkState(state, "request")).toBe(state);
  });
});
