import { Sparkles } from "lucide-react";

export interface CategoryBadgeProps {
  category: string;
  subcategory?: string | null;
  confidence?: number | null;
  source?: "ai" | "rule" | "user" | string;
  variant?: "category" | "ai";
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

const AI_CHIP: CategoryTheme = {
  chip: "border-accent/25 bg-accent-soft/70 text-accent",
  dot: "bg-[#0f766e]",
  category: "font-medium text-accent",
  divider: "text-accent/60",
  subcategory: "font-normal text-accent/90",
  confidence: "text-accent/80",
};

const SECURITY_THEME: CategoryTheme = {
  chip: "border-amber-700/20 bg-amber-50/70 text-amber-900",
  dot: "bg-amber-700",
  category: "font-medium text-amber-950",
  divider: "text-amber-700/60",
  subcategory: "font-normal text-amber-900/90",
  confidence: "text-amber-800/80",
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
  security: "bg-amber-700",
  purchases: "bg-[#5a7257]",
  travel: "bg-[#5c6b73]",
  education: "bg-[#6b705c]",
  social: "bg-[#7a6c5d]",
  promotions: "bg-[#9a7342]",
  personal: "bg-[#6f665b]",
  all: "bg-[#0f766e]",
};

const DEFAULT_DOT = "bg-[#6f665b]";

const SIZE_CLASSES = {
  sm: "px-2 py-0.5 text-xs gap-1.5",
  md: "px-2.5 py-1 text-xs gap-1.5",
} as const;

function getTheme(category: string, variant: "category" | "ai"): CategoryTheme {
  if (variant === "ai") {
    return AI_CHIP;
  }

  const key = category.trim().toLowerCase();
  if (key === "spam") {
    return SPAM_THEME;
  }
  if (key === "security") {
    return SECURITY_THEME;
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
  source,
  variant = "category",
  size = "md",
  className = "",
}: CategoryBadgeProps) {
  const label = category?.trim() || "Uncategorized";
  const theme = getTheme(label, variant);
  const sizeClass = SIZE_CLASSES[size];
  const showSparkle = variant === "ai" || source === "ai";

  return (
    <span
      className={`inline-flex max-w-full items-center rounded-md border whitespace-nowrap ${theme.chip} ${sizeClass} ${className}`}
    >
      {showSparkle ? (
        <Sparkles
          className="text-accent h-3 w-3 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      ) : (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${theme.dot}`}
          aria-hidden="true"
        />
      )}
      <span className={`truncate ${theme.category}`}>{label}</span>
      {subcategory ? (
        <>
          <span className={theme.divider} aria-hidden="true">
            /
          </span>
          <span className={`truncate ${theme.subcategory}`}>{subcategory}</span>
        </>
      ) : null}
      {typeof confidence === "number" && Number.isFinite(confidence) ? (
        <span
          className={`ml-0.5 shrink-0 font-mono text-xs tabular-nums ${theme.confidence}`}
        >
          {formatConfidence(confidence)}
        </span>
      ) : null}
    </span>
  );
}
