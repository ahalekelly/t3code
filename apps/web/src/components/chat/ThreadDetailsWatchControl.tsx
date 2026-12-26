import { EyeIcon, EyeOffIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

/** The eye on a watched linked item; it turns to a crossed eye on hover and stops the watch. */
export function ThreadDetailsWatchControl({
  part,
  label,
  tooltip,
  onStop,
}: {
  part: "secondary" | "icon";
  label: string;
  tooltip: ReactNode;
  onStop: () => void;
}) {
  const size = part === "icon" ? "size-3.5" : "size-4";
  return (
    <SharedTooltipTrigger
      render={
        <ThreadDetailsControl
          type="button"
          variant="ghost"
          size="sm"
          part={part}
          className="group/watch"
          aria-label={label}
          onClick={onStop}
        />
      }
      label={tooltip}
    >
      <EyeIcon aria-hidden className={cn(size, "group-hover/watch:hidden")} />
      <EyeOffIcon aria-hidden className={cn(size, "hidden group-hover/watch:block")} />
    </SharedTooltipTrigger>
  );
}
