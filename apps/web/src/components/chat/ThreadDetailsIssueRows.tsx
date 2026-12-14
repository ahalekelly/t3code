import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadIssueKeyOf, type ThreadIssueLink } from "@t3tools/contracts/issue";
import { formatCount } from "@t3tools/shared/usageFormat";
import { msg, useGT, useLocale, plural, part, T } from "gt-react";
import { ArrowUpRightIcon, EyeIcon, LinkIcon, MessageSquareIcon } from "lucide-react";
import { memo, type MouseEvent } from "react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell, useThreadIssueLinks } from "~/state/entities";
import { useLinkedIssueDetail } from "~/state/issues";
import { environmentPresentations } from "~/state/presentation";
import { textDirection } from "~/textDirection";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { setThreadDetailsExpanded, useThreadDetailsExpanded } from "~/threadDetailsExpandedStore";

import {
  IssueGlyph,
  issueStatePresentation,
  issueTrackerPresentation,
} from "../issue/issuePresentation";
import {
  LinkedItemMenu,
  LinkedItemWatchMenuItem,
  useLinkedItemMenu,
} from "../pullRequest/LinkedItemMenu";
import {
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
  PullRequestRowLines,
} from "../pullRequest/PullRequestListRow";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  PullRequestActorAvatar,
  PullRequestActorLabel,
} from "../pullRequest/pullRequestPresentation";
import { ThreadDetailsControl, ThreadDetailsMoreButton } from "./ThreadDetailsControl";
import { ThreadDetailsWatchControl } from "./ThreadDetailsWatchControl";
import { preloadIssueDetailPanel } from "./rightPanelSurfacePreload";
import { MenuItem } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function LinkedIssueRow({
  link,
  threadRef,
  compact,
  mountScope,
  canStartWatch,
  onOpen,
}: {
  link: ThreadIssueLink;
  threadRef: ScopedThreadRef;
  compact: boolean;
  mountScope: "thread-details" | "linked-items" | "sidebar-tooltip";
  canStartWatch: boolean;
  onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const capabilities = useAtomValue(
    environmentPresentations.serverConfigsAtom,
    (configs) => configs.get(threadRef.environmentId)?.environment.capabilities,
  );
  const menu = useLinkedItemMenu();
  const unlink = useAtomCommand(threadEnvironment.unlinkIssue, { reportFailure: true });
  const watch = useAtomCommand(threadEnvironment.watchIssue, { reportFailure: true });
  const issueKey = { tracker: link.tracker, host: link.host, scope: link.scope, key: link.key };
  const setWatching = (watching: boolean) =>
    void watch({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, ...issueKey, watching },
    });
  const watching = link.watch !== undefined;
  const opensInPanel = capabilities?.issues === true;
  const openInPanel = () => {
    useRightPanelStore.getState().openIssue(threadRef, link);
    onOpen?.();
  };
  const detail = useLinkedIssueDetail(threadRef.environmentId, link, mountScope);
  const trackerPresentation = issueTrackerPresentation(link.tracker);
  const state = detail === null ? null : issueStatePresentation(detail.state);
  const Icon = state?.Icon ?? IssueGlyph.issue;
  const title = detail?.title ?? link.title;
  const anchorProps = {
    href: link.url,
    target: "_blank",
    rel: "noopener noreferrer",
    "aria-label": gt`Issue ${{ key: link.displayKey }}: ${{ title }}`,
    onPointerEnter: preloadIssueDetailPanel,
    onFocus: preloadIssueDetailPanel,
    onClick: (event: MouseEvent<HTMLElement>) => {
      event.stopPropagation();
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!opensInPanel) return;
      event.preventDefault();
      openInPanel();
    },
  };
  const glyph = (
    <Icon
      aria-hidden={state === null ? true : undefined}
      role={state === null ? undefined : "img"}
      aria-label={state?.label}
      className={cn("size-4 shrink-0", state?.toneClassName ?? "text-muted-foreground")}
    />
  );
  const comments =
    detail !== null && detail.commentCount > 0 ? (
      <span
        role="img"
        aria-label={gt`${plural(
          { count: detail.commentCount },
          {
            one: part`${{ count: detail.commentCount }} comment`,
            other: part`${{ count: detail.commentCount }} comments`,
          },
        )}`}
        className="inline-flex shrink-0 items-center gap-0.5 tabular-nums"
      >
        <MessageSquareIcon aria-hidden className="size-3" />
        <span aria-hidden>{formatCount(detail.commentCount, formattingLocale)}</span>
      </span>
    ) : null;
  const assignedActors = detail?.assignees ?? [];
  const [firstAssignee] = assignedActors;
  const assigneeLabel = firstAssignee
    ? gt`Assignees: ${{
        names: new Intl.ListFormat(locale).format(
          assignedActors.map((assignee) => assignee.name || assignee.login),
        ),
      }}`
    : undefined;
  const assignees = firstAssignee ? (
    <SharedTooltipTrigger
      render={
        <span role="img" aria-label={assigneeLabel} className="flex shrink-0 items-center gap-1" />
      }
      label={assigneeLabel}
      disabled={mountScope === "sidebar-tooltip"}
    >
      <span className="flex items-center -space-x-1">
        {assignedActors.slice(0, 3).map((assignee) => (
          <PullRequestActorAvatar
            key={assignee.login}
            actor={assignee}
            className="ring-1 ring-background"
          />
        ))}
      </span>
      {assignedActors.length > 3 ? <span aria-hidden>+{assignedActors.length - 3}</span> : null}
    </SharedTooltipTrigger>
  ) : null;
  const status =
    assignees || comments ? (
      <>
        {assignees}
        {comments}
      </>
    ) : null;
  const trackerIcon = (
    <trackerPresentation.Icon
      role="img"
      aria-label={trackerPresentation.providerName}
      className="size-3 shrink-0"
    />
  );
  const lines = (
    <>
      {glyph}
      <PullRequestRowLines
        number={<span className={PULL_REQUEST_ROW_NUMBER_CLASS}>{link.displayKey}</span>}
        title={title}
        signals={
          watching ? (
            <SharedTooltipTrigger
              render={<span className="inline-flex shrink-0" />}
              label={
                <>
                  <T>
                    Watching: the agent wakes when someone else comments or the issue closes or
                    reopens
                  </T>
                </>
              }
            >
              <EyeIcon role="img" aria-label={gt`Watching`} className="size-3.5" />
            </SharedTooltipTrigger>
          ) : null
        }
        status={status}
        meta={
          <>
            {detail?.author ? (
              <PullRequestActorLabel actor={detail.author} tooltip={false} />
            ) : null}
            {trackerIcon}
            <span className="truncate">{link.scope}</span>
          </>
        }
        updatedAt={detail?.updatedAt ?? link.linkedAt}
      />
    </>
  );
  return compact ? (
    <div className="pb-1.5">
      <SharedTooltipTrigger
        render={<ThreadDetailsControl part="title" render={<a {...anchorProps} />} />}
        label={
          <>
            <div className="flex min-w-0 items-center gap-2">{lines}</div>
          </>
        }
        align="start"
        variant="glass"
        className="w-80 max-w-[calc(100vw-2rem)]"
      >
        {glyph}
        <span
          className="min-w-0 flex-1 line-clamp-2 whitespace-normal text-start leading-4.5"
          dir={textDirection(title)}
        >
          {title}
        </span>
      </SharedTooltipTrigger>
      <div className="flex h-5 min-w-0 items-center gap-1.5 ps-9 pe-2.5 text-xs text-muted-foreground">
        <span aria-hidden className="shrink-0 tabular-nums">
          {link.displayKey}
        </span>
        {trackerIcon}
        {status}
        {watching && capabilities?.threadIssueWatch === true && mountScope !== "sidebar-tooltip" ? (
          <ThreadDetailsWatchControl
            part="icon"
            label={gt`Stop watching ${{ key: link.displayKey }}`}
            tooltip={
              <T>
                Watching: the agent wakes when someone else comments or the issue closes or reopens.
                Click to stop.
              </T>
            }
            onStop={() => setWatching(false)}
          />
        ) : null}
      </div>
    </div>
  ) : (
    <div
      className={cn(PULL_REQUEST_ROW_CLASS, "relative px-2 hover:bg-accent/60")}
      onContextMenu={mountScope === "linked-items" ? menu.onContextMenu : undefined}
    >
      <a
        {...anchorProps}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {lines}
      </a>
      {mountScope === "linked-items" ? (
        <LinkedItemMenu menu={menu} label={gt`Actions for ${{ key: link.displayKey }}`}>
          <MenuItem
            onClick={() =>
              void writeTextToClipboard(link.url, {
                target: "link",
                unavailableMessage: msg("Clipboard API is unavailable while copying link."),
                failureMessage: msg("Failed to copy link to the clipboard."),
              })
            }
          >
            <LinkIcon className="size-3.5" />
            <T>Copy link</T>
          </MenuItem>
          <MenuItem
            onClick={() =>
              opensInPanel ? openInPanel() : window.open(link.url, "_blank", "noopener,noreferrer")
            }
          >
            <ArrowUpRightIcon className="size-3.5" />
            <T context="verb, open a link">Open</T>
          </MenuItem>
          {capabilities?.threadIssueWatch === true && (watching || canStartWatch) ? (
            <LinkedItemWatchMenuItem watching={watching} onSetWatching={setWatching} />
          ) : null}
          <MenuItem
            onClick={() =>
              void unlink({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId, ...issueKey },
              })
            }
          >
            <PullRequestGlyph.unlink className="size-3.5" />
            {gt`Unlink from thread`}
          </MenuItem>
        </LinkedItemMenu>
      ) : null}
    </div>
  );
}

export function ThreadDetailsIssueRows({
  links,
  threadRef,
  compact = true,
  mountScope = "thread-details",
  onOpen,
}: {
  links: ReadonlyArray<ThreadIssueLink>;
  threadRef: ScopedThreadRef;
  compact?: boolean;
  mountScope?: "thread-details" | "linked-items" | "sidebar-tooltip";
  onOpen?: () => void;
}) {
  const expanded = useThreadDetailsExpanded(compact ? threadRef : null, "issues");
  const thread = useQuietThreadShell(mountScope === "linked-items" ? threadRef : null);
  const canStartWatch =
    thread !== null &&
    thread.archivedAt === null &&
    thread.lineage.relationshipToParent !== "subagent";
  const row = (link: ThreadIssueLink) => (
    <LinkedIssueRow
      // Legacy threads can hold one issue under two key spellings until it is unlinked.
      key={`${threadIssueKeyOf(link)}\u0000${link.key}`}
      link={link}
      threadRef={threadRef}
      compact={compact}
      mountScope={mountScope}
      canStartWatch={canStartWatch}
      onOpen={onOpen}
    />
  );
  const [first, ...rest] = links;
  if (first === undefined || !compact || rest.length === 0) return <>{links.map(row)}</>;
  return (
    <>
      {row(first)}
      {expanded ? (
        <div data-thread-details-issue-list className="flex flex-col">
          {rest.map(row)}
        </div>
      ) : null}
      <ThreadDetailsMoreButton
        expanded={expanded}
        remaining={rest.length}
        onToggle={() => setThreadDetailsExpanded(threadRef, "issues", !expanded)}
      />
    </>
  );
}

// Panel parents re-render on every shell and config change; only the issue links matter here.
export const ThreadDetailsThreadIssueRows = memo(
  function ThreadDetailsThreadIssueRows({ threadRef }: { threadRef: ScopedThreadRef }) {
    const links = useThreadIssueLinks(threadRef);
    return <ThreadDetailsIssueRows links={links} threadRef={threadRef} />;
  },
  (previous, next) =>
    previous.threadRef.environmentId === next.threadRef.environmentId &&
    previous.threadRef.threadId === next.threadRef.threadId,
);
