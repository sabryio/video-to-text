/**
 * Fluent-style icon set for the app shell.
 *
 * Drawn as inline SVG on a 20×20 grid with a 1.5px stroke, matching the
 * weight of the WinUI Segoe Fluent Icons set at 16px. Inline paths instead of
 * an icon font: the app ships no extra dependency, the icons inherit
 * `currentColor` (so hover, pressed, disabled and high-contrast states come
 * for free), and they render the same on any platform. Every glyph here
 * replaces an emoji the old shell used.
 */

import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

const ICON_BASE = {
  viewBox: "0 0 20 20",
  width: 16,
  height: 16,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
} as const;

/** App identity mark: accent tile with an equalizer glyph. */
export function AppMarkIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={20}
      height={20}
      aria-hidden
      focusable={false}
      {...props}
    >
      <defs>
        <linearGradient id="app-mark-fill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0a5cad" />
          <stop offset="0.55" stopColor="#0a72cc" />
          <stop offset="1" stopColor="#4cc2ff" />
        </linearGradient>
      </defs>
      <rect width="20" height="20" rx="4.5" fill="url(#app-mark-fill)" />
      <path
        d="M6.4 12.6V9.9M10 12.6V7.4M13.6 12.6v-4.1"
        stroke="#fff"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Transcribe mode — text lines. */
export function TextIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M11.5 2.75H6.25a1 1 0 0 0-1 1v12.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V6z" />
      <path d="M11.25 2.85v3.4h3.4" />
      <path d="M7.5 10.25h5" />
      <path d="M7.5 13.25h5" />
    </svg>
  );
}

/** Audio-only mode — waveform. */
export function WaveIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M3.4 10h1.5" />
      <path d="M7.2 6.6v6.8" />
      <path d="M10 4.4v11.2" />
      <path d="M12.8 7.6v4.8" />
      <path d="M16.6 10h-1.5" />
    </svg>
  );
}

/** Drop zone — film strip. */
export function VideoIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <rect x="2.75" y="4.75" width="14.5" height="10.5" rx="2" />
      <path d="M7.1 4.75v10.5" />
      <path d="M12.9 4.75v10.5" />
    </svg>
  );
}

/** File metadata — document. */
export function FileIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M11.5 2.75H6.25a1 1 0 0 0-1 1v12.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V6z" />
      <path d="M11.25 2.85v3.4h3.4" />
    </svg>
  );
}

/** Open / choose a file — folder. */
export function FolderIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M2.75 6.1a1.35 1.35 0 0 1 1.35-1.35h3.05l1.5 1.7h5.25a1.35 1.35 0 0 1 1.35 1.35v6.2a1.35 1.35 0 0 1-1.35 1.35H4.1a1.35 1.35 0 0 1-1.35-1.35z" />
      <path d="M2.75 8.9h14.5" />
    </svg>
  );
}

/** Settings — sliders. */
export function SlidersIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M3.5 7.25h4.9" />
      <path d="M12.1 7.25h4.4" />
      <path d="M3.5 12.75h3.2" />
      <path d="M10.4 12.75h6.1" />
      <circle cx="10.25" cy="7.25" r="1.6" />
      <circle cx="8.5" cy="12.75" r="1.6" />
    </svg>
  );
}

/** Chevron for select controls. */
export function ChevronDownIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} width={12} height={12} {...props}>
      <path d="M5.6 8.1 10 12.5l4.4-4.4" />
    </svg>
  );
}

/** Start — play. */
export function PlayIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M7.1 4.9 15 10l-7.9 5.1z" />
    </svg>
  );
}

/** Cancel — dismiss. */
export function DismissIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M5.8 5.8l8.4 8.4" />
      <path d="M14.2 5.8l-8.4 8.4" />
    </svg>
  );
}

/** Copy — two sheets. */
export function CopyIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <rect x="7.4" y="7.4" width="9.1" height="9.1" rx="1.7" />
      <path d="M12.6 4.9a1.5 1.5 0 0 0-1.5-1.5H5.4a1.5 1.5 0 0 0-1.5 1.5v5.7" />
    </svg>
  );
}

/** Save — write to disk. */
export function SaveIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M10 3.4v8.1" />
      <path d="M6.7 8.3 10 11.6l3.3-3.3" />
      <path d="M3.9 15.1h12.2" />
    </svg>
  );
}

/** Clear — bin. */
export function DeleteIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M4.3 6.2h11.4" />
      <path d="M8.1 3.8h3.8" />
      <path d="M5.7 6.2l.6 9.1a1.3 1.3 0 0 0 1.3 1.2h4.8a1.3 1.3 0 0 0 1.3-1.2l.6-9.1" />
      <path d="M8.7 9v4.3" />
      <path d="M11.3 9v4.3" />
    </svg>
  );
}

/** Elapsed time — clock. */
export function ClockIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M10 6.35v3.85l2.55 1.5" />
    </svg>
  );
}

/** Error state — warning triangle. */
export function WarningIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M10 3.4 17 16H3z" />
      <path d="M10 8.1v3.3" />
      <path d="M10 13.9h.01" />
    </svg>
  );
}

/** Completed state — check. */
export function CheckIcon(props: IconProps) {
  return (
    <svg {...ICON_BASE} {...props}>
      <path d="M4.6 10.6 8.2 14l7.2-8" />
    </svg>
  );
}
