'use client';

import { writeClipboard } from '@/lib/write-clipboard';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/icon';
import { integrationPrompt, pullRequestPrompt, quotePromptName, type githubPromptBlock } from '@/lib/integration-prompt';

type PromptId = 'read' | 'create' | 'build';

type PromptProps = {
  id: PromptId;
  title: string;
  help: string;
  prompt: string;
  preview?: string;
  block?: ReturnType<typeof githubPromptBlock>;
  copiedId: PromptId | null;
  blockedId: PromptId | null;
  onCopy: (id: PromptId, value: string) => Promise<void>;
};

function PromptCard({ id, title, help, prompt, preview, block, copiedId, blockedId, onCopy }: PromptProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const blocked = blockedId === id;
  const copied = copiedId === id;
  useEffect(() => {
    if (blocked) {
      field.current?.focus();
      field.current?.select();
    }
  }, [blocked]);

  return (
    <article className="pref-prompt-card">
      <h5>{title}</h5>
      <p>{help}</p>
      {prompt && (blocked ? (
        <textarea
          className="control"
          id={id === 'create' ? 'cardPrompt' : id + 'Prompt'}
          ref={field}
          aria-label={title + ' prompt'}
          rows={id === 'read' ? 3 : 6}
          value={prompt}
          readOnly
          spellCheck={false}
        />
      ) : (
        <div className="pref-prompt-preview">
          <span>{preview ?? prompt}</span>
        </div>
      ))}
      <div className="pref-prompt-actions">
        {prompt ? (
          <button className="btn" type="button" aria-label={'Copy prompt: ' + title} onClick={() => void onCopy(id, prompt)}>
            <Icon name={copied ? 'check' : 'copy'} />
            {copied ? 'Copied' : 'Copy'}
          </button>
        ) : (
          block?.link ? <a className="btn" href="#github">{block.text}</a> : <span className="field-help">{block?.text}</span>
        )}
      </div>
    </article>
  );
}

export function McpPromptHelp({ githubBlock, ...destination }: Parameters<typeof integrationPrompt>[0] & {
  githubBlock: ReturnType<typeof githubPromptBlock>;
}) {
  const cardPrompt = integrationPrompt(destination);
  const readPrompt =
    'List my cards in ' +
    quotePromptName(destination.projectName, '[project]') +
    ' that are due today. Open each card to check its due date. Include links to the cards.';
  const cardPreview = cardPrompt
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' ');
  const [notice, setNotice] = useState('');
  const [copiedId, setCopiedId] = useState<PromptId | null>(null);
  const [blockedId, setBlockedId] = useState<PromptId | null>(null);
  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const copyPrompt = async (id: PromptId, value: string) => {
    try {
      await writeClipboard(value);
      setBlockedId(null);
      setCopiedId(id);
      setNotice(id === 'build' ? 'Prompt copied. Replace [describe the work] before sending it to Claude.' :
        'Prompt copied. Replace the bracketed details before sending it to your AI app.');
    } catch {
      setCopiedId(null);
      setBlockedId(id);
      setNotice('Copy was blocked. The prompt is selected; copy it manually.');
    }
  };

  const copy = { copiedId, blockedId, onCopy: copyPrompt };
  const buildPrompt = githubBlock ? '' : pullRequestPrompt(destination);

  return (
    <section className="pref-prompts" aria-labelledby="tryPromptTitle">
      <h4 id="tryPromptTitle">Try a prompt</h4>
      <div className="pref-prompt-grid">
        <PromptCard
          {...copy}
          id="read"
          title="Find my work due today"
          help="Ask Claude which of your cards are due today."
          prompt={readPrompt}
        />
        <PromptCard
          {...copy}
          id="create"
          title="Create a card"
          help="Replace the bracketed details before sending."
          prompt={cardPrompt}
          preview={cardPreview}
        />
        <PromptCard
          {...copy}
          id="build"
          title="Build it and open a pull request"
          help="Claude makes the card, names the branch and opens the pull request."
          prompt={buildPrompt}
          block={githubBlock}
          preview={buildPrompt.split('\n')[0]}
        />
      </div>
      <p className="field-help">
        The pull request prompt needs a Claude that can work on your code, such as Claude Code,
        and GitHub connected to this project. Cards move by themselves once
        you turn it on in Board options, Pull request moves.
      </p>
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
