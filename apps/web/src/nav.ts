import { useEffect, useState } from 'react';

/** Tiny router: push a path and tell the app. */
export function navigate(to: string) { history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); scrollTo(0, 0); }
export function usePath() {
  const [p, setP] = useState(location.pathname);
  useEffect(() => { const f = () => setP(location.pathname); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  return p;
}
/** Link props for an in-app anchor: a real href (open in new tab works) with client-side navigation on click. */
export const linkTo = (to: string) => ({ href: to, onClick: (e: { preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean }) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate(to); } });
