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
export const PencilIcon = (p: P) => (
  <Icon {...p}>
    <path d="M10.5 2.5l3 3-8 8H2.5v-3z" />
    <path d="M9 4l3 3" />
  </Icon>
);
export const ChordIcon = (p: P) => (
  <Icon {...p}>
    <path d="M3 4h6M5 8h6M3 12h6" strokeWidth={2.2} />
  </Icon>
);
export const LinkIcon = (p: P) => (
  <Icon {...p}>
    <path d="M6.5 9.5l3-3" />
    <path d="M7.5 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M8.5 11.5l-1 1A2.5 2.5 0 0 1 4 9l1-1" />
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
export const PointerIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 2.5v10l2.6-2.4 1.9 4 1.7-.8-1.9-3.9 3.5-.2z" strokeWidth={1.3} />
  </Icon>
);
export const QuantizeIcon = (p: P) => (
  <Icon {...p}>
    <path d="M2.5 13.5h11M4 13.5v-2M8 13.5v-2M12 13.5v-2" />
    <rect x="3.5" y="3" width="5" height="3" rx="0.5" />
    <path d="M6 6v3.5M11 4.5v5" strokeDasharray="1.2 1.4" />
  </Icon>
);
export const KeyIcon = (p: P) => (
  <Icon {...p}>
    <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
    <path d="M6.2 2.5v6.5M9.8 2.5v6.5M6.2 9v4.5M9.8 9v4.5" />
  </Icon>
);
export const GrooveIcon = (p: P) => (
  <Icon {...p}>
    <path d="M2 10.5c1.5 0 1.8-5 3.4-5s1.7 5 3.3 5 1.8-5 3.4-5c.8 0 1.3 1 1.6 2" />
    <path d="M2.5 13.5h11" strokeWidth={1.2} />
  </Icon>
);
export const HandIcon = (p: P) => (
  <Icon {...p}>
    <path d="M5.5 8.5V3.8a1 1 0 0 1 2 0V8M7.5 7.5V2.8a1 1 0 0 1 2 0v4.7M9.5 7.5V3.8a1 1 0 0 1 2 0V9.5M5.5 8.5l-.9-1.2a1.1 1.1 0 0 0-1.8 1.2l2.1 3.6A3.7 3.7 0 0 0 8.1 14h.9a3.5 3.5 0 0 0 3.5-3.5V5.8" strokeWidth={1.3} />
  </Icon>
);
export const ListIcon = (p: P) => (
  <Icon {...p}>
    <rect x="2.5" y="3" width="11" height="3" rx="0.8" />
    <rect x="2.5" y="10" width="11" height="3" rx="0.8" />
  </Icon>
);
export const MenuIcon = (p: P) => (
  <Icon {...p}>
    <path d="M2.5 4h11M2.5 8h11M2.5 12h11" strokeWidth={1.5} strokeLinecap="round" />
  </Icon>
);
export const StarIcon = ({ filled, ...p }: P & { filled?: boolean }) => (
  <Icon {...p}>
    <path d="M8 2.3l1.7 3.6 3.9.5-2.9 2.7.7 3.9L8 11.1 4.6 13l.7-3.9-2.9-2.7 3.9-.5z" fill={filled ? "currentColor" : "none"} strokeWidth={1.2} />
  </Icon>
);
