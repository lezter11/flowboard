import { THEME_BOOT_SCRIPT } from '@/lib/theme';
import { RAIL_BOOT_SCRIPT } from '@/lib/rail-boot';
import { START_RETRY_SCRIPT } from '@/lib/start-retry';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Providers } from '@/components/providers';
import { SessionGate } from '@/components/shell/session-gate';
import { AppShell } from '@/components/shell/app-shell';
import { IconSprite } from '@/components/ui/icon';
import { ReleaseBanner } from '@/components/release-banner';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import './globals.css';

export const metadata: Metadata = {
  icons: { icon: [{ url: '/favicon.svg', type: 'image/svg+xml' }], apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }] },
  title: 'Flowboard - Project Portfolio Kanban',
  description:
    'Kanban boards with unified multi-board visibility, pastel green completion states, and private scoped assets.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `${START_RETRY_SCRIPT};${THEME_BOOT_SCRIPT};${RAIL_BOOT_SCRIPT}`,
          }}
        />
      </head>
      <body>
        <IconSprite />
        <ReleaseBanner />
        <Providers>
          <SessionGate />
          <Suspense fallback={<div role="status" className="state-note">Loading Flowboard…</div>}>
            <AppShell>{children}</AppShell>
          </Suspense>
        </Providers>
      </body>
    </html>
  );
}
