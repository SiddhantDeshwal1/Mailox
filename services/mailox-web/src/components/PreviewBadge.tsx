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
      className={`inline-flex items-center rounded border border-stone-200 bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wider text-stone-600 uppercase ${className}`}
    >
      {label}
    </span>
  );
}
