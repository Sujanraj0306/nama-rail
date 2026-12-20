/** In-app loader: a pulse running along a thin rail track (the owner's design). `label` is read by screen readers. */
export function Loader({ label, inline }: { label: string; inline?: boolean }) {
  return (
    <div className={`nama-inline-loader${inline ? ' inline' : ''}`} role="status" aria-live="polite">
      <div className="nama-pulse-track" aria-hidden="true"><div className="nama-pulse-beam" /></div>
      <span className="sr-only">{label}</span>
    </div>
  );
}
