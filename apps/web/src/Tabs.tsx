import { ReactNode, useRef } from 'react';

export type TabItem<K extends string> = { id: K; label: string };

/**
 * Segmented tabs (Figma trip screen: Overview / Map / Tickets / More). White pills, the active one blue-grey.
 * Accessible tablist: arrow keys, Home and End move between tabs. Pair with <TabPanel idBase id active>.
 */
export function Tabs<K extends string>({ items, value, onChange, label, idBase = 'tab' }: {
  items: TabItem<K>[]; value: K; onChange: (id: K) => void; label: string; idBase?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  function key(e: React.KeyboardEvent, i: number) {
    const n = items.length;
    const j = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (j < 0) return;
    e.preventDefault(); onChange(items[j].id); refs.current[j]?.focus();
  }
  return (
    <div className="seg-tabs" role="tablist" aria-label={label} style={{ gridTemplateColumns: `repeat(${items.length},1fr)` }}>
      {items.map((x, i) => (
        <button key={x.id} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`${idBase}-${x.id}`} aria-controls={`${idBase}-panel-${x.id}`}
          aria-selected={value === x.id} tabIndex={value === x.id ? 0 : -1} className={`seg-tab ${value === x.id ? 'on' : ''}`}
          onClick={() => onChange(x.id)} onKeyDown={(e) => key(e, i)}>{x.label}</button>
      ))}
    </div>
  );
}

/** The content of one tab; hidden (not unmounted) when another tab is active, so maps and timers keep their state. */
export function TabPanel({ idBase = 'tab', id, active, children, keepMounted = true }: { idBase?: string; id: string; active: boolean; children: ReactNode; keepMounted?: boolean }) {
  if (!active && !keepMounted) return null;
  return <div role="tabpanel" id={`${idBase}-panel-${id}`} aria-labelledby={`${idBase}-${id}`} hidden={!active} className="tab-panel">{children}</div>;
}
