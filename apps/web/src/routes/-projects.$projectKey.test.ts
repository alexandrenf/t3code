import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { Route } from "./projects.$projectKey";

describe("projects.$projectKey redirect", () => {
  it("forwards #project-orchestrator hash to /settings/projects", async () => {
    const beforeLoad = Route.options.beforeLoad!;
    let thrown: unknown = null;
    try {
      await beforeLoad({
        context: { authGateState: { status: "authenticated" } } as never,
        params: { projectKey: "repo-1" },
        location: { hash: "#project-orchestrator" } as never,
      } as never);
    } catch (error) {
      thrown = error;
    }

    expect(isRedirect(thrown)).toBe(true);
    if (isRedirect(thrown)) {
      expect(thrown.options).toMatchObject({
        to: "/settings/projects",
        search: { project: "repo-1", machine: undefined },
        hash: "project-orchestrator",
        replace: true,
      });
    }
  });

  it("omits hash when location.hash is empty", async () => {
    const beforeLoad = Route.options.beforeLoad!;
    let thrown: unknown = null;
    try {
      await beforeLoad({
        context: { authGateState: { status: "authenticated" } } as never,
        params: { projectKey: "repo-1" },
        location: { hash: "" } as never,
      } as never);
    } catch (error) {
      thrown = error;
    }

    expect(isRedirect(thrown)).toBe(true);
    if (isRedirect(thrown)) {
      expect(thrown.options).toMatchObject({
        to: "/settings/projects",
        search: { project: "repo-1", machine: undefined },
        replace: true,
      });
      expect(thrown.options.hash).toBeUndefined();
    }
  });
});
