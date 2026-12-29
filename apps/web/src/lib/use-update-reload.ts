import { useEffect, useState } from 'react';
import { updateReloadWait } from './update-reload';

/** True while the page waits for the new version and loads it. */
export function useUpdateReload(error: Error): boolean {
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    let store: Storage | null = null;
    try { store = window.sessionStorage; } catch { /* blocked storage: show the error page */ }
    const wait = updateReloadWait(error, store);
    setReloading(wait !== null);
    if (wait === null) return;
    const timer = window.setTimeout(() => window.location.reload(), wait);
    return () => window.clearTimeout(timer);
  }, [error]);
  return reloading;
}
