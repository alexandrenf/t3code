import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";

export function OpenChildThreadButton({
  childRef,
  parentRef,
}: {
  readonly childRef: ScopedThreadRef;
  readonly parentRef: ScopedThreadRef | null;
}) {
  const childShell = useQuietThreadShell(childRef);
  const childKind = sideThreadKindOf(childShell);
  const navigate = useNavigate();

  const handleOpenChild = () => {
    if (parentRef !== null && parentRef.environmentId === childRef.environmentId) {
      useRightPanelStore.getState().openThread(parentRef, childRef.threadId);
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(childRef),
    });
  };

  return (
    <Button type="button" size="xs" variant="ghost" onClick={handleOpenChild}>
      <ExternalLinkIcon aria-hidden />
      {childKind === "worker" ? (
        <T>Open worker</T>
      ) : childKind === "side-chat" ? (
        <T>Open side chat</T>
      ) : (
        <T>Open subagent</T>
      )}
    </Button>
  );
}
