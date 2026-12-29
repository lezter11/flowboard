'use client';

import { writeClipboard } from '@/lib/write-clipboard';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/icon';
import { integrationPrompt } from '@/lib/integration-prompt';

type PromptId = 'read' | 'create';

export function McpPromptHelp(destination: Parameters<typeof integrationPrompt>[0]) {
  const cardPrompt = integrationPrompt(destination);
  const readPrompt =
    'List the cards due today in ' +
    JSON.stringify(destination.projectName || '[project]') +
    ' that I can open. Include links to the cards.';
  const cardPreview = cardPrompt
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' ');
  const [notice, setNotice] = useState('');
  const [copiedId, setCopiedId] = useState<PromptId | null>(null);
  const [blockedId, setBlockedId] = useState<PromptId | null>(null);
  const readField = useRef<HTMLTextAreaElement>(null);
  const cardField = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  useEffect(() => {
    if (blockedId === 'read') {
      readField.current?.focus();
      readField.current?.select();
    } else if (blockedId === 'create') {
      cardField.current?.focus();
      cardField.current?.select();
    }
  }, [blockedId]);

  const copyPrompt = async (id: PromptId, value: string) => {
    try {
      await writeClipboard(value);
      setBlockedId(null);
      setCopiedId(id);
      setNotice('Prompt copied. Replace the bracketed details before sending it to your AI app.');
    } catch {
      setCopiedId(null);
      setBlockedId(id);
      setNotice('Copy was blocked. The prompt is selected; copy it manually.');
    }
  };

  return (
    <section className="pref-prompts" aria-labelledby="tryPromptTitle">
      <h4 id="tryPromptTitle">Try a prompt</h4>
      <div className="pref-prompt-grid">
        <article className="pref-prompt-card">
          <h5>Find work due today</h5>
          <p>Ask Claude for cards due today in your project.</p>
          {blockedId === 'read' ? (
            <textarea
              className="control"
              id="readPrompt"
              ref={readField}
              aria-label="Find work due today prompt"
              rows={3}
              value={readPrompt}
              readOnly
            />
          ) : (
            <div className="pref-prompt-preview">
              <span>{readPrompt}</span>
            </div>
          )}
          <div className="pref-prompt-actions">
            <button
              className="btn"
              type="button"
              aria-label="Copy prompt: Find work due today"
              onClick={() => void copyPrompt('read', readPrompt)}
            >
              <Icon name={copiedId === 'read' ? 'check' : 'copy'} />
              {copiedId === 'read' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </article>
        <article className="pref-prompt-card">
          <h5>Create a card</h5>
          <p>Replace the bracketed details before sending.</p>
          {blockedId === 'create' ? (
            <textarea
              className="control"
              id="cardPrompt"
              ref={cardField}
              aria-label="Create a card prompt"
              rows={6}
              value={cardPrompt}
              readOnly
              spellCheck={false}
            />
          ) : (
            <div className="pref-prompt-preview">
              <span>{cardPreview}</span>
            </div>
          )}
          <div className="pref-prompt-actions">
            <button
              className="btn"
              type="button"
              aria-label="Copy prompt: Create a card"
              onClick={() => void copyPrompt('create', cardPrompt)}
            >
              <Icon name={copiedId === 'create' ? 'check' : 'copy'} />
              {copiedId === 'create' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </article>
      </div>
      <details className="pref-tips">
        <summary className="btn ghost">
          <Icon name="chevron-right" />
          <span>Prompt tips</span>
        </summary>
        <ul className="pref-tips-list">
          <li>
            Check that Claude has permission to create cards in this project. Paste the prompt into Claude,
            replace the bracketed details and remove optional lines you do not need.
          </li>
          <li>
            <strong>Required:</strong> a title and a clear board and column/status in your approved project.
            Include the project name to avoid confusion. The AI looks up the IDs for you.
          </li>
          <li>
            <strong>Optional:</strong> description, priority (None, Low, Medium, High or Urgent) and due date
            (YYYY-MM-DD). Without them, the card has an empty description, no priority and no due date.
          </li>
          <li>
            <strong>Assignment:</strong> card creation leaves cards unassigned. With{' '}
            <strong>Allow moving, commenting and assigning</strong> turned on, Claude can assign one confirmed
            person ID afterward using the new card version.
          </li>
        </ul>
      </details>
      <p className="field-help" role="status" aria-live="polite">
        {notice}
      </p>
    </section>
  );
}
