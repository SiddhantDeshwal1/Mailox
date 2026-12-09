export interface CategoryBadgeProps {
  category: string;
  subcategory?: string;
  confidence?: number;
  size?: "sm" | "md";
  className?: string;
}

interface CategoryTheme {
  chip: string;
  dot: string;
  category: string;
  divider: string;
  subcategory: string;
  confidence: string;
}

const STANDARD_CHIP: Omit<CategoryTheme, "dot"> = {
  chip: "border-hairline bg-paper text-ink-secondary",
  category: "font-medium text-ink",
  divider: "text-ink-muted",
  subcategory: "font-normal text-ink-secondary",
  confidence: "text-ink-muted",
};

const SPAM_THEME: CategoryTheme = {
  chip: "border-negative/25 bg-negative/5 text-negative",
  dot: "bg-[#dc2626]",
  category: "font-medium text-negative",
  divider: "text-negative/60",
  subcategory: "font-normal text-negative/85",
  confidence: "text-negative/80",
};

const CATEGORY_DOTS: Record<string, string> = {
  work: "bg-[#0f766e]",
  finance: "bg-[#0f766e]",
  security: "bg-[#0f766e]",
  purchases: "bg-[#5a7257]",
  travel: "bg-[#5c6b73]",
  education: "bg-[#6b705c]",
  social: "bg-[#7a6c5d]",
  promotions: "bg-[#9a7342]",
  personal: "bg-[#6f665b]",
};

const DEFAULT_DOT = "bg-[#6f665b]";

const SIZE_CLASSES = {
  sm: "px-2 py-0.5 text-xs gap-1.5",
  md: "px-2.5 py-1 text-xs gap-1.5",
} as const;

function getTheme(category: string): CategoryTheme {
  const key = category.trim().toLowerCase();
  if (key === "spam") {
    return SPAM_THEME;
  }

  return {
    ...STANDARD_CHIP,
    dot: CATEGORY_DOTS[key] ?? DEFAULT_DOT,
  };
}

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
  const theme = getTheme(category);
  const sizeClass = SIZE_CLASSES[size];

  return (
    <span
      className={`inline-flex max-w-full items-center rounded-md border whitespace-nowrap ${theme.chip} ${sizeClass} ${className}`}
    >
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${theme.dot}`}
        aria-hidden="true"
      />
      <span className={theme.category}>{category}</span>
      {subcategory ? (
        <>
          <span className={theme.divider} aria-hidden="true">
            /
          </span>
          <span className={theme.subcategory}>{subcategory}</span>
        </>
      ) : null}
      {typeof confidence === "number" && Number.isFinite(confidence) ? (
        <span
          className={`ml-0.5 font-mono text-xs tabular-nums ${theme.confidence}`}
        >
          {formatConfidence(confidence)}
        </span>
      ) : null}
    </span>
  );
}
