export interface PreviewBadgeProps {
  label?: string;
  className?: string;
}

export function PreviewBadge({
  label = "Preview",
  className = "",
}: PreviewBadgeProps) {
  return (
    <span
      className={`border-hairline bg-paper text-ink-muted inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-xs font-normal ${className}`}
    >
      {label}
    </span>
  );
}
