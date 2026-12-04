export interface WorkspaceNavigationItem {
  readonly label: string;
  /** An absolute application path behind the auth wall. */
  readonly to: string;
}

export interface WorkspaceNavigationProps {
  /** Shown only to a signed-in person: every destination is behind the wall. */
  readonly isVisible: boolean;
}
