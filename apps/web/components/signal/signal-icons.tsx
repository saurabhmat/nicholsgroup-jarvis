// Two tiny icons of the Signal page, as inline SVG (no network, no image): the disappearing-message timer. Nothing here takes message content.
export function TimerIcon({ label, title }: { label: string; title?: string | undefined }) {
  return (
    <svg role="img" aria-label={label} viewBox="0 0 24 24" className="size-4 shrink-0 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" data-testid="signal-timer">
      {title ? <title>{title}</title> : null}
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.5 2M9.5 2.5h5" />
    </svg>
  );
}
