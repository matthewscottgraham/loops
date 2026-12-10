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
export const MixerIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 2.5v11M8 2.5v11M12 2.5v11" />
    <path d="M2.5 10h3M6.5 5h3M10.5 8.5h3" />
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
