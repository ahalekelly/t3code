import { useGT } from "gt-react";
import { EyeIcon, EyeOffIcon, MoreHorizontalIcon } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

/** Open state for a linked row's actions, which its hover button or a right-click opens. */
export function useLinkedItemMenu() {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  return {
    open,
    position,
    onOpenChange: (next: boolean) => {
      setOpen(next);
      if (!next) setPosition(null);
    },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setPosition({ x: event.clientX, y: event.clientY });
      setOpen(true);
    },
  };
}

/** The actions button that appears over the end of a `group/pr-row` row on hover or focus. */
export function LinkedItemMenu({
  menu,
  label,
  className,
  children,
}: {
  menu: ReturnType<typeof useLinkedItemMenu>;
  label: string;
  className?: string | false;
  children: ReactNode;
}) {
  const { position } = menu;
  return (
    <span
      className={cn(
        "absolute right-0 bottom-0.5 flex items-center rounded-r-md bg-background pr-1 pl-5",
        "[mask-image:linear-gradient(to_right,transparent,black_1rem)]",
        // Hidden controls would intercept link taps on touch screens.
        "pointer-events-none opacity-0 group-hover/pr-row:pointer-events-auto group-hover/pr-row:opacity-100",
        "has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100",
        "has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100",
        className,
      )}
    >
      <span aria-hidden className="absolute inset-0 bg-accent/60" />
      <Menu open={menu.open} onOpenChange={menu.onOpenChange}>
        <MenuTrigger
          render={
            <Button variant="ghost" size="icon-micro" aria-label={label} className="relative">
              <MoreHorizontalIcon className="size-3.5" />
            </Button>
          }
        />
        <MenuPopup
          anchor={
            position
              ? { getBoundingClientRect: () => new DOMRect(position.x, position.y, 0, 0) }
              : undefined
          }
          align={position ? "start" : "end"}
          side="bottom"
          sideOffset={position ? 0 : 4}
        >
          {children}
        </MenuPopup>
      </Menu>
    </span>
  );
}

export function LinkedItemWatchMenuItem({
  watching,
  onSetWatching,
}: {
  watching: boolean;
  onSetWatching: (watching: boolean) => void;
}) {
  const gt = useGT();
  return (
    <MenuItem onClick={() => onSetWatching(!watching)}>
      {watching ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
      {watching ? gt`Stop watching` : gt`Watch for changes`}
    </MenuItem>
  );
}
