'use client';

import { useId, useState } from 'react';
import { Icon } from '@/components/ui/icon';
import type { FigmaEmbed } from '@/lib/figma-embed';

/**
 * Nothing is asked of Figma until the person clicks Show preview. The frame is sandboxed: it can run Figma's viewer and open Figma in a
 * new tab, but it cannot move this page or open its own dialogs. Same-origin here means Figma's origin, which its sign-in needs.
 */
export function FigmaPreview({ embed, url, title }: { embed: FigmaEmbed; url: string; title: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="figma-preview">
      <div className="figma-preview-actions">
        <button className="btn sm" type="button" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${open ? 'Hide' : 'Show'} preview of ${title}`} onClick={() => setOpen((now) => !now)}><Icon name={open ? 'chevron-up' : 'eye'} />{open ? 'Hide preview' : 'Show preview'}</button>
        {open && <a className="btn ghost sm" href={url} target="_blank" rel="noopener noreferrer">Open in Figma<Icon name="external" /></a>}
      </div>
      {open && <div id={id}>
        <iframe className="figma-frame" src={embed.src} title={`Figma ${embed.what}: ${title}`} allowFullScreen referrerPolicy="strict-origin"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-storage-access-by-user-activation" />
        <p className="hint">The preview comes from Figma. Private files ask you to sign in to Figma, and only show if you have access there. If it stays empty, use Open in Figma.</p>
      </div>}
    </div>
  );
}
