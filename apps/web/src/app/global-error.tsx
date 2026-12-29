'use client';

import { useUpdateReload } from '@/lib/use-update-reload';

/** The last resort, when even the frame around the pages breaks. It cannot rely on any of the app's own styles. */
export default function AppError({ error }: { error: Error }) {
  const reloading = useUpdateReload(error);
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 420, margin: '15vh auto', padding: 20, lineHeight: 1.5 }}>
        <h1 style={{ fontSize: 22 }}>{reloading ? 'Flowboard was updated' : 'Flowboard stopped working'}</h1>
        <p>{reloading ? 'Loading the new version…' : 'Your saved work is safe. Reload the page to carry on.'}</p>
        <button type="button" onClick={() => window.location.reload()} style={{ font: 'inherit', padding: '10px 18px' }}>Reload</button>
      </body>
    </html>
  );
}
