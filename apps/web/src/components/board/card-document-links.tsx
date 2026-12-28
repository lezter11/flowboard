'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { cardDocumentLinkSchema, cardDocumentLinksSchema, isSafeLinkUrl, MAX_CARD_DOCUMENT_LINKS, type CardDocumentLink } from '@flowboard/contracts';
import { CheckSquare, CircleDot, FileText, FolderClosed, FolderGit2, GitBranch, GitCommitHorizontal, GitPullRequest, Globe, LayoutDashboard, MessageSquare, PenTool, Play, Presentation, Sheet, SquarePen, Paperclip, type LucideIcon } from 'lucide-react';
import { AddToCard } from './card-additions';
import { Icon } from '@/components/ui/icon';
import { describeLink, linkSummary, type LinkIcon } from '@/lib/link-kinds';
import { figmaEmbed } from '@/lib/figma-embed';
import { FigmaPreview } from './figma-preview';

interface Props {
  links: CardDocumentLink[];
  editable: boolean;
  disabled: boolean;
  onChange: (links: CardDocumentLink[]) => void;
}

const ICONS: Record<LinkIcon, LucideIcon> = {
  pull: GitPullRequest, issue: CircleDot, commit: GitCommitHorizontal, branch: GitBranch, repo: FolderGit2, design: PenTool,
  board: LayoutDashboard, doc: FileText, sheet: Sheet, slides: Presentation, form: SquarePen, folder: FolderClosed, file: Paperclip,
  video: Play, task: CheckSquare, chat: MessageSquare, web: Globe,
};

export function CardDocumentLinks({ links, editable, disabled, onChange }: Props) {
  const id = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const displayed = links.flatMap((link) => {
    const parsed = cardDocumentLinkSchema.safeParse(link);
    return parsed.success ? [parsed.data] : [];
  });
  // A recognised address offers a name, so a paste is usually enough.
  const suggestion = isSafeLinkUrl(url.trim()) ? describeLink(url.trim()) : null;
  const full = links.length >= MAX_CARD_DOCUMENT_LINKS;

  useEffect(() => {
    if (adding && editable) urlInput.current?.focus();
    if (!editable) {
      setAdding(false);
      setTitle('');
      setUrl('');
      setError('');
    }
  }, [adding, editable]);

  const closeForm = () => {
    setAdding(false);
    setTitle('');
    setUrl('');
    setError('');
    requestAnimationFrame(() => addButton.current?.focus());
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!editable || disabled || full) return;
    const entry = cardDocumentLinkSchema.safeParse({ title: title.trim() || suggestion?.suggestedTitle || '', url });
    if (!entry.success) {
      // The address problem comes first: without a valid address there is no name to suggest.
      const issue = entry.error.issues.find((item) => item.path[0] === 'url') ?? entry.error.issues[0];
      setError(issue?.message ?? 'Check the link and try again.');
      return;
    }
    const next = cardDocumentLinksSchema.safeParse([...links, entry.data]);
    if (!next.success) {
      setError(next.error.issues[0]?.message ?? 'Check the link and try again.');
      return;
    }
    onChange(next.data);
    closeForm();
  };

  if (!displayed.length && !adding) return editable ? (
    <AddToCard action="Link"><button ref={addButton} type="button" className="btn sm" disabled={disabled || full} onClick={() => setAdding(true)}><Icon name="link" />Link</button></AddToCard>
  ) : null;
  return (
    <section className="detail-section document-links" aria-labelledby={`${id}-heading`}>
      <div className="section-head">
        <h2 id={`${id}-heading`}>Links</h2>
        {editable && displayed.length > 0 && <button ref={addButton} type="button" className="btn sm" aria-expanded={adding} disabled={disabled || full} onClick={() => adding ? closeForm() : setAdding(true)}><Icon name="plus" />Add link</button>}
      </div>
      {displayed.length > 0 && <ul className="document-link-list">
        {displayed.map((link) => { const info = describeLink(link.url); const figma = figmaEmbed(link.url); const LinkGlyph = ICONS[info.icon]; return <li key={link.url} className="document-link-row">
          <a className="document-link" href={link.url} target="_blank" rel="noopener noreferrer" aria-label={`${link.title}, ${linkSummary(info)} (opens in a new tab)`}>
            <span className="document-link-icon"><LinkGlyph className="icon" aria-hidden="true" /></span>
            <span className="document-link-copy"><strong>{link.title}</strong><span>{linkSummary(info)}</span></span>
            <Icon name="external" className="document-link-external" />
          </a>
          {editable && <button type="button" className="icon-btn" disabled={disabled} aria-label={`Remove link ${link.title}`} onClick={() => onChange(links.filter((entry) => entry.url !== link.url))}><Icon name="x" /></button>}
          {figma && <FigmaPreview embed={figma} url={link.url} title={link.title} />}
        </li>; })}
      </ul>}
      {editable && full && <p className="hint">This card has {MAX_CARD_DOCUMENT_LINKS} links. Remove a link to add another.</p>}
      {editable && adding && !full && <form className="document-link-form" onSubmit={add} onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        event.preventDefault();
        closeForm();
      }}>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-url`}>Link</label>
          <input className="control" id={`${id}-url`} ref={urlInput} type="url" inputMode="url" autoComplete="off" placeholder="https://" value={url} maxLength={2000} required disabled={disabled} aria-describedby={`${id}-hint`} onChange={(event) => { setUrl(event.target.value); setError(''); }} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-title`}>Name</label>
          <input className="control" id={`${id}-title`} value={title} maxLength={100} disabled={disabled} placeholder={suggestion?.suggestedTitle ?? 'What is it?'} onChange={(event) => setTitle(event.target.value)} />
        </div>
        <p className="hint" id={`${id}-hint`} aria-live="polite">{suggestion ? linkSummary(suggestion) : 'Paste a link to a GitHub pull request, a Figma file, a document or any web page.'}</p>
        <p className="hint">People open links with their own accounts, so check that your team has access. Use Save changes to keep your links on the card.</p>
        {error && <p className="field-note" role="alert">{error}</p>}
        <div className="document-link-actions">
          <button type="button" className="btn sm ghost" onClick={closeForm}>Cancel</button>
          <button type="submit" className="btn sm primary" disabled={disabled}>Add to card</button>
        </div>
      </form>}
    </section>
  );
}
