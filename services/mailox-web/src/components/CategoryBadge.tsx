export interface CategoryBadgeProps {
  category: string;
  subcategory?: string;
  confidence?: number;
  size?: "sm" | "md";
  className?: string;
}

interface CategoryTheme {
  pill: string;
  dot: string;
  divider: string;
}

const CATEGORY_THEMES: Record<string, CategoryTheme> = {
  work: {
    pill: "border-sky-200/90 bg-sky-50 text-sky-900",
    dot: "bg-sky-600",
    divider: "text-sky-400",
  },
  finance: {
    pill: "border-emerald-200/90 bg-emerald-50 text-emerald-900",
    dot: "bg-emerald-600",
    divider: "text-emerald-400",
  },
  purchases: {
    pill: "border-teal-200/90 bg-teal-50 text-teal-900",
    dot: "bg-teal-600",
    divider: "text-teal-400",
  },
  travel: {
    pill: "border-indigo-200/90 bg-indigo-50 text-indigo-900",
    dot: "bg-indigo-600",
    divider: "text-indigo-400",
  },
  education: {
    pill: "border-cyan-200/90 bg-cyan-50 text-cyan-900",
    dot: "bg-cyan-600",
    divider: "text-cyan-400",
  },
  security: {
    pill: "border-amber-200 bg-amber-50 text-amber-900",
    dot: "bg-amber-600",
    divider: "text-amber-400",
  },
  social: {
    pill: "border-blue-200/90 bg-blue-50 text-blue-900",
    dot: "bg-blue-600",
    divider: "text-blue-400",
  },
  promotions: {
    pill: "border-orange-200/90 bg-orange-50 text-orange-900",
    dot: "bg-orange-600",
    divider: "text-orange-400",
  },
  spam: {
    pill: "border-red-200/90 bg-red-50 text-red-900",
    dot: "bg-red-600",
    divider: "text-red-400",
  },
  personal: {
    pill: "border-stone-200 bg-stone-100 text-stone-800",
    dot: "bg-stone-500",
    divider: "text-stone-400",
  },
};

const DEFAULT_THEME: CategoryTheme = {
  pill: "border-zinc-200 bg-zinc-100 text-zinc-800",
  dot: "bg-zinc-500",
  divider: "text-zinc-400",
};

const SIZE_CLASSES = {
  sm: "px-2 py-0.5 text-[11px] gap-1.5",
  md: "px-2.5 py-1 text-xs gap-1.5",
} as const;

function formatConfidence(value: number): string {
  const normalized = value <= 1 ? value * 100 : value;
  const clamped = Math.max(0, Math.min(100, Math.round(normalized)));
  return `${clamped}%`;
}

export function CategoryBadge({
  category,
  subcategory,
  confidence,
  size = "md",
  className = "",
}: CategoryBadgeProps) {
  const theme = CATEGORY_THEMES[category.trim().toLowerCase()] ?? DEFAULT_THEME;
  const sizeClass = SIZE_CLASSES[size];

  return (
    <span
      className={`inline-flex max-w-full items-center rounded-full border font-medium whitespace-nowrap ${theme.pill} ${sizeClass} ${className}`}
    >
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${theme.dot}`}
        aria-hidden="true"
      />
      <span>{category}</span>
      {subcategory ? (
        <>
          <span className={theme.divider} aria-hidden="true">
            /
          </span>
          <span className="font-normal opacity-90">{subcategory}</span>
        </>
      ) : null}
      {typeof confidence === "number" && Number.isFinite(confidence) ? (
        <span className="ml-0.5 font-mono text-[10px] tabular-nums opacity-75">
          {formatConfidence(confidence)}
        </span>
      ) : null}
    </span>
  );
}
