// Small stroke icons, drawn on a 16-unit grid so they line up with 13px text.
// They take the current text colour.

import type { ReactNode, SVGProps } from "react";

function Icon({ children, size = 14, ...rest }: SVGProps<SVGSVGElement> & { size?: number; children: ReactNode }) {
  return (
    <svg
      className="icon-svg"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...rest}
    >
      {children}
    </svg>
  );
}

type P = { size?: number };

export const PlayIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4.5 2.8v10.4L13 8z" fill="currentColor" />
  </Icon>
);
export const StopIcon = (p: P) => (
  <Icon {...p}>
    <rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="currentColor" />
  </Icon>
);
export const LoopIcon = (p: P) => (
  <Icon {...p}>
    <path d="M2.5 7.5V6.5a2 2 0 0 1 2-2h8.5M11 2.5l2 2-2 2" />
    <path d="M13.5 8.5v1a2 2 0 0 1-2 2H3M5 13.5l-2-2 2-2" />
  </Icon>
);
export const MetronomeIcon = (p: P) => (
  <Icon {...p}>
    <path d="M6 2.5h4l2.6 11H3.4z" />
    <path d="M8 10.5 11.5 4" />
  </Icon>
);
export const UndoIcon = (p: P) => (
  <Icon {...p}>
    <path d="M5.5 3 2.5 6l3 3" />
    <path d="M2.5 6h7a4 4 0 0 1 0 8H7" />
  </Icon>
);
export const RedoIcon = (p: P) => (
  <Icon {...p}>
    <path d="M10.5 3l3 3-3 3" />
    <path d="M13.5 6h-7a4 4 0 0 0 0 8H9" />
  </Icon>
);
/** The iOS-style share glyph: a box with an arrow out of the top. */
export const ShareIcon = (p: P) => (
  <Icon {...p}>
    <path d="M8 10V1.8M5.2 4.4 8 1.6l2.8 2.8" />
    <path d="M5.5 6.5H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1h-1.5" />
  </Icon>
);
export const MoreIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="3.5" cy="8" r="0.6" fill="currentColor" />
    <circle cx="8" cy="8" r="0.6" fill="currentColor" />
    <circle cx="12.5" cy="8" r="0.6" fill="currentColor" />
  </Icon>
);
export const CloseIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);
export const PlusIcon = (p: P) => (
  <Icon {...p}>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);
export const ChordIcon = (p: P) => (
  <Icon {...p}>
    <path d="M3 4h6M5 8h6M3 12h6" strokeWidth={2.2} />
  </Icon>
);
export const VelocityIcon = (p: P) => (
  <Icon {...p}>
    <path d="M3 13V9.5M6.3 13V7M9.6 13V5M12.9 13v-2.5" strokeWidth={2} />
  </Icon>
);
export const LinkIcon = (p: P) => (
  <Icon {...p}>
    <path d="M6.5 9.5l3-3" />
    <path d="M7.5 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M8.5 11.5l-1 1A2.5 2.5 0 0 1 4 9l1-1" />
  </Icon>
);
/** A clip with an automation line under it: "automation follows clips". */
export const FollowIcon = (p: P) => (
  <Icon {...p}>
    <rect x="3" y="2.5" width="10" height="5" rx="1" />
    <path d="M2 13.5c2 0 2.5-3 4.5-3s2.5 2 4.5 2 2-1.5 3-1.5" />
  </Icon>
);
/** A sidebar with a chevron: collapse it (left) or expand it (right). */
export const SidebarIcon = ({ expand, ...p }: P & { expand?: boolean }) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M6 3v10" />
    <path d={expand ? "M9 6l2 2-2 2" : "M11 6l-2 2 2 2"} />
  </Icon>
);
export const CaretIcon = (p: P) => (
  <Icon size={10} {...p}>
    <path d="M4 6l4 4 4-4" strokeWidth={1.8} />
  </Icon>
);
export const ZoomInIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5 14 14M5 7h4M7 5v4" />
  </Icon>
);
export const ZoomOutIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5 14 14M5 7h4" />
  </Icon>
);
export const FitIcon = (p: P) => (
  <Icon {...p}>
    <path d="M2.5 4v8M13.5 4v8M5 8h6M6.5 6 5 8l1.5 2M9.5 6 11 8l-1.5 2" />
  </Icon>
);
export const ListIcon = (p: P) => (
  <Icon {...p}>
    <rect x="2.5" y="3" width="11" height="3" rx="0.8" />
    <rect x="2.5" y="10" width="11" height="3" rx="0.8" />
  </Icon>
);
export const SignalIcon = (p: P) => (
  <Icon {...p}>
    <path d="M9 2 4 9h3.5L7 14l5-7H8.5z" strokeLinejoin="round" />
  </Icon>
);
export const MenuIcon = (p: P) => (
  <Icon {...p}>
    <path d="M2.5 4h11M2.5 8h11M2.5 12h11" strokeWidth={1.5} strokeLinecap="round" />
  </Icon>
);
export const HelpIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M6.3 6.3a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.6-.7 1.1v.4" />
    <circle cx="8" cy="11.4" r=".4" fill="currentColor" />
  </Icon>
);
export const SettingsIcon = (p: P) => (
  <Icon {...p}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    <circle cx="10.5" cy="4.5" r="1.5" fill="var(--panel)" />
    <circle cx="5.5" cy="8" r="1.5" fill="var(--panel)" />
    <circle cx="9" cy="11.5" r="1.5" fill="var(--panel)" />
  </Icon>
);
