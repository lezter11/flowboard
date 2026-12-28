'use client';

import { useRef, useState } from 'react';

import { integrationPrompt } from '@/lib/integration-prompt';

export function McpPromptHelp(destination: Parameters<typeof integrationPrompt>[0]) {
  const cardPrompt = integrationPrompt(destination);
  const [notice, setNotice] = useState('');
  const prompt = useRef<HTMLTextAreaElement>(null);
  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(cardPrompt);
      setNotice('Prompt copied. Replace the bracketed details before sending it to your AI app.');
    } catch {
      prompt.current?.focus();
      prompt.current?.select();
      setNotice('Copy was blocked. The prompt is selected; copy it manually.');
    }
  };

  return <details className="connection-prompt">
    <summary>Try a prompt</summary>
    <p className="field-help" id="cardPromptHelp">Check that Claude has permission to create cards in this project. Paste the prompt into Claude. Replace the bracketed details and remove optional lines you do not need.</p>
    <p className="field-help"><strong>Required:</strong> a title and a clear board and column/status in your approved project. Include the project name to avoid confusion. The AI looks up the IDs for you.</p>
    <p className="field-help"><strong>Optional:</strong> description, priority (None, Low, Medium, High or Urgent) and due date (YYYY-MM-DD). Without them, the card has an empty description, no priority and no due date.</p>
    <p className="field-help"><strong>Assignment:</strong> card creation leaves cards unassigned. With <strong>Allow moving, commenting and assigning</strong> turned on, Claude can assign one confirmed person ID afterward using the new card version.</p>
    <div className="field"><label className="field-label" htmlFor="cardPrompt">Sample card prompt</label><textarea className="control connection-prompt-text" id="cardPrompt" ref={prompt} readOnly value={cardPrompt} aria-describedby="cardPromptHelp" rows={13} spellCheck={false} /></div>
    <button className="btn" type="button" onClick={() => void copyPrompt()}>Copy sample prompt</button>
    <p className="field-help" role="status" aria-live="polite">{notice}</p>
  </details>;
}
