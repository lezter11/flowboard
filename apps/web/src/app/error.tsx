'use client';

import { useUpdateReload } from '@/lib/use-update-reload';

/** Shown inside the app when a page breaks while drawing. The rest of Flowboard keeps working. */
export default function PageError({ error, reset }: { error: Error; reset: () => void }) {
  if (useUpdateReload(error)) return <p role="status" className="state-note">Flowboard was updated. Loading the new version…</p>;
  return (
    <section role="alert" className="state-note" aria-labelledby="pageErrorTitle">
      <h2 id="pageErrorTitle">This page stopped working</h2>
      <p>Your saved work is safe. Try again, or reload the page if it happens twice.</p>
      <button type="button" className="btn primary" onClick={reset}>Try again</button>
      <button type="button" className="btn" onClick={() => window.location.reload()}>Reload</button>
    </section>
  );
}
