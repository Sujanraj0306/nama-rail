import { useEffect, useId, useRef, useState } from 'react';
import { api, Station } from './api';
import { pretty } from './flow';
import { pickerLabel } from './stay';

export const stationLabel = (s: Station) => `${pretty(s.name, s.code)} · ${s.code}`;

/** Station picker with suggestions from GET /api/stations (keyboard: up/down, Enter, Escape). */
export function StationInput({ label, value, onChange, placeholder, empty, name }: {
  label: string; value: Station | null; onChange: (s: Station | null) => void; placeholder: string; empty: string; name: string;
}) {
  const id = useId();
  const [q, setQ] = useState(value ? stationLabel(value) : '');
  const [list, setList] = useState<Station[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [asked, setAsked] = useState('');
  const seq = useRef(0);
  const typing = useRef(false);
  const picked = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  // keep the text in step when the value changes from outside (swap, restore), but not when typing cleared it
  useEffect(() => { if (value) setQ(stationLabel(value)); else if (!typing.current) setQ(''); typing.current = false; }, [value?.code]);

  useEffect(() => {
    const s = q.trim();
    if (!open || !s || (value && q === stationLabel(value))) return;
    const n = ++seq.current;
    const h = setTimeout(() => api.stations(s).then((r) => { if (n === seq.current) { setList(r.stations); setHi(0); setAsked(s); } }).catch(() => {}), 160);
    return () => clearTimeout(h);
  }, [q, open]);

  // after a pick the field lets go of focus (closes the phone keyboard); tapping it again selects the text to type over
  const pick = (s: Station) => { picked.current = true; onChange(s); setQ(stationLabel(s)); setOpen(false); setList([]); input.current?.blur(); };
  const showList = open && q.trim() && !(value && q === stationLabel(value));
  return (
    <label className="field station">
      <span className="field-label">{label}</span>
      <input
        ref={input} name={name} role="combobox" aria-expanded={!!showList} aria-controls={id + 'l'} aria-autocomplete="list" autoComplete="off" spellCheck={false}
        value={q} placeholder={placeholder}
        onChange={(e) => { picked.current = false; setQ(e.target.value); setOpen(true); if (value) { typing.current = true; onChange(null); } }}
        onFocus={(e) => { setOpen(true); if (value) e.target.select(); }}
        onBlur={() => setTimeout(() => {
          if (document.activeElement === input.current) return; // focused again meanwhile: the user is typing
          setOpen(false);
          // a typed station code counts as picked
          if (!picked.current && !value && list[0] && list[0].code === q.trim().toUpperCase()) pick(list[0]);
        }, 150)}
        onKeyDown={(e) => {
          if (!showList || !list.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((hi + 1) % list.length); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((hi - 1 + list.length) % list.length); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(list[hi]); }
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {showList && (list.length || asked === q.trim()) ? (
        <ul className="suggest" role="listbox" id={id + 'l'}>
          {list.length ? list.map((s, i) => (
            <li key={s.code} role="option" aria-selected={i === hi} className={i === hi ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); pick(s); }}>
              {/* the city under the name when the name does not say it (Yesvantpur · Bengaluru): typing 'Bangalore' shows them all */}
              <span className="st"><span>{pickerLabel(s).name}</span>{pickerLabel(s).city && <small>{pickerLabel(s).city}</small>}</span><b>{s.code}</b>
            </li>
          )) : <li className="none">{empty}</li>}
        </ul>
      ) : null}
    </label>
  );
}
