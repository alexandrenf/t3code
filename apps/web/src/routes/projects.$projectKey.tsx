import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/projects/$projectKey")({
  beforeLoad: async ({ context, location, params }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    const hash = location.hash.replace(/^#/, "");
    throw redirect({
      to: "/settings/projects",
      search: { project: params.projectKey, machine: undefined },
      ...(hash.length > 0 ? { hash } : {}),
      replace: true,
    });
  },
});
