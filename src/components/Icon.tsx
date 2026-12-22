import type { SVGProps } from 'react';

export type IconName =
  | 'home'
  | 'book'
  | 'gear'
  | 'search'
  | 'chevronLeft'
  | 'chevronRight'
  | 'chevronDown'
  | 'plus'
  | 'speaker'
  | 'check'
  | 'close'
  | 'trash'
  | 'edit'
  | 'copy'
  | 'move'
  | 'file'
  | 'more'
  | 'warning'
  | 'info'
  | 'refresh'
  | 'note'
  | 'play'
  | 'clock'
  | 'sliders'
  | 'eye'
  | 'layers'
  | 'rotateCcw'
  | 'download';

export interface IconProps extends SVGProps<SVGSVGElement> {
  name: IconName;
  size?: number;
}

function renderGlyph(name: IconName) {
  switch (name) {
    case 'home':
      return (
        <>
          <path d="M4 10.5 12 4l8 6.5" />
          <path d="M6.5 9.5V19a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V9.5" />
          <path d="M10 20v-5.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V20" />
        </>
      );
    case 'book':
      return (
        <>
          <path d="M5.5 4.5A2 2 0 0 1 7.5 2.5h11v17h-11a2 2 0 0 0-2 2z" />
          <path d="M5.5 17.5h13" />
          <path d="M9 7.5h6" />
          <path d="M9 11h4" />
        </>
      );
    case 'gear':
      return (
        <>
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18" />
          <circle cx="12" cy="12" r="6.8" strokeDasharray="3 3.2" />
        </>
      );
    case 'search':
      return (
        <>
          <circle cx="10.8" cy="10.8" r="6.3" />
          <path d="m15.6 15.6 4.4 4.4" />
        </>
      );
    case 'chevronLeft':
      return <path d="M14.5 5.5 8 12l6.5 6.5" />;
    case 'chevronRight':
      return <path d="M9.5 5.5 16 12l-6.5 6.5" />;
    case 'chevronDown':
      return <path d="M5.5 9.5 12 16l6.5-6.5" />;
    case 'plus':
      return <path d="M12 5v14M5 12h14" />;
    case 'speaker':
      return (
        <>
          <path d="M4.5 9.5h3.2L12.5 5.5v13l-4.8-4H4.5z" />
          <path d="M15.8 9.2a4 4 0 0 1 0 5.6" />
          <path d="M18.3 6.8a7.4 7.4 0 0 1 0 10.4" />
        </>
      );
    case 'check':
      return <path d="m5 12.5 4.5 4.5L19 7.5" />;
    case 'close':
      return <path d="M6 6l12 12M18 6 6 18" />;
    case 'trash':
      return (
        <>
          <path d="M4.5 6.5h15" />
          <path d="M9.5 4h5" />
          <path d="M6.8 6.5 7.6 19a1.5 1.5 0 0 0 1.5 1.4h5.8a1.5 1.5 0 0 0 1.5-1.4l.8-12.5" />
          <path d="M10.2 10.5v6M13.8 10.5v6" />
        </>
      );
    case 'edit':
      return (
        <>
          <path d="M4.5 19.5h4l10-10a1.8 1.8 0 0 0-2.5-2.5l-10 10z" />
          <path d="m14 9 2.5 2.5" />
        </>
      );
    case 'copy':
      return (
        <>
          <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
          <path d="M5.5 15.5h-1a1.5 1.5 0 0 1-1.5-1.5V5.5A1.5 1.5 0 0 1 4.5 4H13a1.5 1.5 0 0 1 1.5 1.5v1" />
        </>
      );
    case 'move':
      return (
        <>
          <path d="M4.5 12h14.5" />
          <path d="M13.5 6.5 19 12l-5.5 5.5" />
          <path d="M4.5 6.5v11" />
        </>
      );
    case 'file':
      return (
        <>
          <path d="M6.5 3.5h7.5L18.5 8v12.5h-12z" />
          <path d="M14 3.5V8h4.5" />
          <path d="M9 12.5h6M9 16h4.5" />
        </>
      );
    case 'more':
      return (
        <>
          <circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none" />
        </>
      );
    case 'warning':
      return (
        <>
          <path d="M12 4 3.5 19.2h17z" />
          <path d="M12 9.5v4.5" />
          <circle cx="12" cy="16.6" r="0.9" fill="currentColor" stroke="none" />
        </>
      );
    case 'info':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 11v5" />
          <circle cx="12" cy="8.2" r="0.9" fill="currentColor" stroke="none" />
        </>
      );
    case 'refresh':
      return (
        <>
          <path d="M19 12a7 7 0 1 1-2-4.9" />
          <path d="M19 4.5v3.8h-3.8" />
        </>
      );
    case 'note':
      return (
        <>
          <rect x="4.5" y="4" width="15" height="16" rx="2.2" />
          <path d="M8 9h8M8 13h8M8 17h5" />
        </>
      );
    case 'play':
      return <path d="M7.5 5.5 18.5 12l-11 6.5z" />;
    case 'clock':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3.2 2" />
        </>
      );
    case 'sliders':
      return (
        <>
          <path d="M4 7h16M4 12h16M4 17h16" />
          <circle cx="9" cy="7" r="2" fill="var(--surface)" />
          <circle cx="15" cy="12" r="2" fill="var(--surface)" />
          <circle cx="10" cy="17" r="2" fill="var(--surface)" />
        </>
      );
    case 'eye':
      return (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.8" />
        </>
      );
    case 'layers':
      return (
        <>
          <path d="m12 4 8.5 4.5L12 13 3.5 8.5z" />
          <path d="m3.5 12.5 8.5 4.5 8.5-4.5" />
          <path d="m3.5 16.5 8.5 4.5 8.5-4.5" />
        </>
      );
    case 'rotateCcw':
      return (
        <>
          <path d="M5 12a7 7 0 1 0 2-4.9" />
          <path d="M5 4.5v3.8h3.8" />
        </>
      );
    case 'download':
      return (
        <>
          <path d="M12 4.5v10.5" />
          <path d="m7.5 11.5 4.5 4.5 4.5-4.5" />
          <path d="M4.5 19.5h15" />
        </>
      );
  }
}

export function Icon({ name, size = 20, className, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      {renderGlyph(name)}
    </svg>
  );
}
