import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { childInputNowItem } from "./ThreadActivityBanners";

const envId = EnvironmentId.make("local");
const orchestratorId = ThreadId.make("orch-1");
const parentId = ThreadId.make("parent-1");

describe("childInputNowItem", () => {
  it("uses Worker waiting / Workers waiting for managed workers", () => {
    const workerA = makeThreadFixture({
      id: ThreadId.make("worker-a"),
      environmentId: envId,
      title: "Worker A",
      managedByThreadId: orchestratorId,
      hasPendingUserInput: true,
    });
    const workerB = makeThreadFixture({
      id: ThreadId.make("worker-b"),
      environmentId: envId,
      title: "Worker B",
      managedByThreadId: orchestratorId,
      hasPendingApprovals: true,
    });

    const single = childInputNowItem({
      childThreadInputs: [workerA],
      parentAwaitingUser: false,
      onOpenThread: vi.fn(),
    });
    expect(single?.waitingLabel).toBe("Worker waiting");

    const multiple = childInputNowItem({
      childThreadInputs: [workerA, workerB],
      parentAwaitingUser: false,
      onOpenThread: vi.fn(),
    });
    expect(multiple?.waitingLabel).toBe("Workers waiting");
  });

  it("keeps Side chat waiting and Subagent waiting for non-worker children", () => {
    const sideChat = makeThreadFixture({
      id: ThreadId.make("side-1"),
      environmentId: envId,
      title: "Side chat",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "fork",
        rootThreadId: parentId,
        sideChat: true,
      },
      hasPendingUserInput: true,
    });
    const subagent = makeThreadFixture({
      id: ThreadId.make("sub-1"),
      environmentId: envId,
      title: "Subagent",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent",
        rootThreadId: parentId,
      },
      hasPendingApprovals: true,
    });

    expect(
      childInputNowItem({
        childThreadInputs: [sideChat],
        parentAwaitingUser: false,
        onOpenThread: vi.fn(),
      })?.waitingLabel,
    ).toBe("Side chat waiting");

    expect(
      childInputNowItem({
        childThreadInputs: [subagent],
        parentAwaitingUser: false,
        onOpenThread: vi.fn(),
      })?.waitingLabel,
    ).toBe("Subagent waiting");
  });

  it("uses Threads waiting when mixed child thread kinds are waiting simultaneously", () => {
    const worker = makeThreadFixture({
      id: ThreadId.make("worker-mix"),
      environmentId: envId,
      title: "Worker Mix",
      managedByThreadId: orchestratorId,
      hasPendingUserInput: true,
    });
    const sideChat = makeThreadFixture({
      id: ThreadId.make("side-mix"),
      environmentId: envId,
      title: "Side Mix",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "fork",
        rootThreadId: parentId,
        sideChat: true,
      },
      hasPendingUserInput: true,
    });
    const subagent = makeThreadFixture({
      id: ThreadId.make("sub-mix"),
      environmentId: envId,
      title: "Subagent Mix",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent",
        rootThreadId: parentId,
      },
      hasPendingApprovals: true,
    });

    expect(
      childInputNowItem({
        childThreadInputs: [worker, sideChat],
        parentAwaitingUser: false,
        onOpenThread: vi.fn(),
      })?.waitingLabel,
    ).toBe("Threads waiting");

    expect(
      childInputNowItem({
        childThreadInputs: [worker, subagent],
        parentAwaitingUser: false,
        onOpenThread: vi.fn(),
      })?.waitingLabel,
    ).toBe("Threads waiting");

    expect(
      childInputNowItem({
        childThreadInputs: [sideChat, subagent],
        parentAwaitingUser: false,
        onOpenThread: vi.fn(),
      })?.waitingLabel,
    ).toBe("Threads waiting");
  });
});
