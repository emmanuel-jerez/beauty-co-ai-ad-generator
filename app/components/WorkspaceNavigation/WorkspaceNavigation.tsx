import clsx from "clsx";
import { NavLink } from "react-router";

import { WORKSPACE_NAVIGATION_ITEMS } from "./WorkspaceNavigation.items";
import type { WorkspaceNavigationProps } from "./WorkspaceNavigation.types";

/**
 * The application shell's navigation. Hidden for a signed-out visitor: the
 * sign-in page renders inside this shell too, and every destination here is
 * behind the wall. The current section is marked for assistive technology as
 * well as by colour.
 */
export function WorkspaceNavigation({ isVisible }: WorkspaceNavigationProps) {
  if (!isVisible) return null;
  return (
    <nav
      aria-label="Workspace"
      className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
    >
      {WORKSPACE_NAVIGATION_ITEMS.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.to === "/"}
          className={({ isActive }) =>
            clsx(
              "cursor-pointer rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              isActive
                ? "bg-muted text-foreground shadow-sm underline decoration-2 underline-offset-4"
                : "text-muted-foreground hover:text-foreground",
            )
          }
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
