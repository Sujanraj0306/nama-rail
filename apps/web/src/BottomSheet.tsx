import { ReactNode, RefObject, useEffect, useId, useRef } from 'react';
import { Icon } from './Icon';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Pop-up as a bottom sheet (Figma "Ticket found"): grab handle, rounded top corners, dimmed page behind.
 * A modal <dialog> (showModal): the page behind is inert, Tab stays inside, Escape, a tap on the dim area,
 * the close button or dragging the handle down call onClose. Rendered where it is used (so tests can find it
 * inside its card); the top layer keeps it above everything. Nothing is rendered while closed.
 */
export function BottomSheet({ open, onClose, labelledBy, describedBy, label, role = 'dialog', className = '', closeLabel, initialFocus, children }: {
  open: boolean;
  onClose: () => void;
  /** id of the heading inside (preferred) */
  labelledBy?: string;
  describedBy?: string;
  /** accessible name when there is no heading id */
  label?: string;
  role?: 'dialog' | 'alertdialog';
  className?: string;
  /** shows an X button with this label in the top right */
  closeLabel?: string;
  /** element to focus first (default: the first focusable one) */
  initialFocus?: RefObject<HTMLElement>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement as HTMLElement | null;
    const d = ref.current;
    if (d && !d.open) { try { d.showModal(); } catch { d.setAttribute('open', ''); } }
    const first = initialFocus?.current ?? d?.querySelector('.sheet-body')?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
    first?.focus();
    return () => { const b = back.current; if (b && document.contains(b)) b.focus?.(); };
  }, [open]);

  if (!open) return null;

  function trap(e: React.KeyboardEvent) {
    if (e.key !== 'Tab' || !ref.current) return;
    const f = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  const move = (dy: number) => { if (inner.current) inner.current.style.transform = dy > 0 ? `translateY(${dy}px)` : ''; };

  return (
    <dialog ref={ref} className={`sheet ${className}`} role={role === 'alertdialog' ? 'alertdialog' : undefined}
      aria-labelledby={labelledBy} aria-describedby={describedBy} aria-label={labelledBy ? undefined : label} aria-modal="true"
      onKeyDown={trap} onCancel={(e) => { e.preventDefault(); closeRef.current(); }}
      onClick={(e) => { if (e.target === ref.current) closeRef.current(); }}>
      <div ref={inner} className="sheet-in">
        <div className="sheet-grab" aria-hidden="true"
          onPointerDown={(e) => { drag.current = { y: e.clientY, dy: 0 }; (e.target as Element).setPointerCapture?.(e.pointerId); }}
          onPointerMove={(e) => { if (!drag.current) return; drag.current.dy = e.clientY - drag.current.y; move(drag.current.dy); }}
          onPointerUp={() => { const dy = drag.current?.dy ?? 0; drag.current = null; move(0); if (dy > 80) closeRef.current(); }}
          onPointerCancel={() => { drag.current = null; move(0); }} />
        {closeLabel && <button type="button" className="sheet-x" aria-label={closeLabel} onClick={() => closeRef.current()}><Icon name="x" size={18} /></button>}
        <div className="sheet-body">{children}</div>
      </div>
    </dialog>
  );
}

/** Yes / No question in a bottom sheet (delete trip, delete my data, track with old times). */
export function ConfirmSheet({ open, title, text, yes, no, onYes, onNo, busy, danger, icon = 'warn', error }: {
  open: boolean; title: string; text?: string; yes: string; no: string;
  onYes: () => void; onNo: () => void; busy?: boolean; danger?: boolean; icon?: string; error?: string;
}) {
  const yesRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <BottomSheet open={open} onClose={() => { if (!busy) onNo(); }} role="alertdialog" labelledBy={`${id}-t`} describedBy={text ? `${id}-p` : undefined}
      className={danger ? 'danger' : ''} initialFocus={yesRef}>
      <h2 id={`${id}-t`}><Icon name={icon} size={22} />{title}</h2>
      {text && <p id={`${id}-p`} className="muted">{text}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="sheet-actions two">
        <button type="button" className="secondary" disabled={busy} onClick={onNo}>{no}</button>
        <button ref={yesRef} type="button" className={danger ? 'primary danger' : 'primary'} disabled={busy} onClick={onYes}>{yes}</button>
      </div>
    </BottomSheet>
  );
}
