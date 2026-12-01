export interface BrandLogoProps {
  size?: "sm" | "md" | "lg";
  showTagline?: boolean;
  className?: string;
}

const SIZE_CONFIG = {
  sm: {
    iconSize: 24,
    textClass: "text-base",
    taglineClass: "text-[11px]",
    gapClass: "gap-2",
  },
  md: {
    iconSize: 28,
    textClass: "text-lg",
    taglineClass: "text-xs",
    gapClass: "gap-2.5",
  },
  lg: {
    iconSize: 36,
    textClass: "text-2xl",
    taglineClass: "text-xs",
    gapClass: "gap-3",
  },
} as const;

export function BrandLogo({
  size = "md",
  showTagline = false,
  className = "",
}: BrandLogoProps) {
  const config = SIZE_CONFIG[size];

  return (
    <span
      className={`inline-flex items-center ${config.gapClass} ${className}`}
    >
      <svg
        width={config.iconSize}
        height={config.iconSize}
        viewBox="0 0 32 32"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect x="2" y="2" width="28" height="28" rx="7" fill="#0f766e" />
        <rect
          x="7"
          y="9.5"
          width="18"
          height="13"
          rx="2"
          stroke="#fafaf9"
          strokeWidth="1.75"
        />
        <path
          d="M8.5 11L16 16.75L23.5 11"
          stroke="#fafaf9"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M16 16.75V22"
          stroke="#99f6e4"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
      <span className="flex flex-col leading-none">
        <span
          className={`font-semibold tracking-tight text-zinc-900 ${config.textClass}`}
        >
          Mailox
        </span>
        {showTagline ? (
          <span
            className={`mt-1 font-normal tracking-normal text-zinc-500 ${config.taglineClass}`}
          >
            Intelligent Email Workspace
          </span>
        ) : null}
      </span>
    </span>
  );
}
