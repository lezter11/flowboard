import { useEffect, useState } from 'react';
import { shouldReloadForUpdate } from './update-reload';

/** True while the page loads the new version. */
export function useUpdateReload(error: Error): boolean {
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    let store: Storage | null = null;
    try { store = window.sessionStorage; } catch { /* blocked storage: show the error page */ }
    if (!shouldReloadForUpdate(error, store)) return;
    setReloading(true);
    window.location.reload();
  }, [error]);
  return reloading;
}
