import type { GuestId } from "@t3tools/contracts/baseSchemas";
import type { GuestShareView, GuestThreadModel } from "@t3tools/contracts/guestStream";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";

/** The thread's model as the owner's composer labels it, from the configured providers. */
export function guestThreadModel(
  selection: OrchestrationV2AppThread["modelSelection"],
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "models">>,
): GuestThreadModel {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  return {
    driver: provider?.driver ?? null,
    name: model?.name ?? selection.model,
    ...(model?.shortName === undefined ? {} : { shortName: model.shortName }),
    ...(model?.subProvider === undefined ? {} : { subProvider: model.subProvider }),
  };
}

/** The share as one guest sees it, with only their own messages, or null once it is gone. */
export function guestShareView(
  thread: OrchestrationV2AppThread,
  model: GuestThreadModel,
  guest: { readonly guestId: GuestId; readonly guestName: string },
): GuestShareView | null {
  const share = thread.guestShare;
  if (!share) return null;
  return {
    shareId: share.id,
    title: thread.title,
    guestName: guest.guestName,
    expiresAt: share.expiresAt,
    messages: share.messages.filter((message) => message.guestId === guest.guestId),
    model,
  };
}
