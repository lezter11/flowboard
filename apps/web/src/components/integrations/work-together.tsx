'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { setupPrompt, type githubPromptBlock } from '@/lib/integration-prompt';
import { writeClipboard } from '@/lib/write-clipboard';
import { PrMovesDialog } from '@/components/board/pr-moves-dialog';
import { Icon } from '@/components/ui/icon';
import { SelectMenu } from '@/components/ui/select-menu';
import { SettingsGroup } from '../settings/parts';

export type PromptBoard = { id: string; name: string };

function Ready({ done, children }: { done: boolean; children: ReactNode }) {
  return (
    <li data-done={done || undefined}>
      <Icon name={done ? 'check-circle' : 'clock'} />
      <span>
        <span className="sr-only">{done ? 'Done: ' : 'To do: '}</span>
        {children}
      </span>
    </li>
  );
}

/** One prompt, given to Claude once, that links Claude, GitHub and this board. */
export function WorkTogether({ actorId, projectName, boards, boardId, claude, canManage, githubKnown, githubBlock }: {
  actorId: string;
  projectName: string;
  boards: readonly PromptBoard[];
  boardId?: string;
  /** What the person's Claude connection can do here: nothing yet, read only, or create cards. */
  claude: 'none' | 'read' | 'create';
  canManage: boolean;
  /** GitHub's setting has been read. Without it nothing is claimed about GitHub. */
  githubKnown: boolean;
  githubBlock: ReturnType<typeof githubPromptBlock>;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [notice, setNotice] = useState<'' | 'copied' | 'blocked'>('');
  const [open, setOpen] = useState(false);
  const [moves, setMoves] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const board = boards.find((item) => item.id === (chosen ?? boardId)) ?? boards[0];
  const rules = useQuery({
    queryKey: ['pr-moves', board?.id, actorId, 'summary'],
    queryFn: () => api.prMoves(board!.id),
    enabled: canManage && githubKnown && !githubBlock && !!board,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const moving = !!(rules.data?.data?.opened || rules.data?.data?.merged);
  const prompt = setupPrompt({ projectName, boardName: board?.name });
  const ready = claude === 'create' && (!canManage || githubKnown) && !githubBlock && !!board;
  useEffect(() => setNotice(''), [prompt]);
  useEffect(() => {
    if (notice !== 'blocked') return;
    field.current?.focus();
    field.current?.select();
  }, [notice]);

  const copy = async () => {
    try {
      await writeClipboard(prompt);
      setNotice('copied');
    } catch {
      setOpen(true);
      setNotice('blocked');
    }
  };

  return (
    <div id="together">
      <SettingsGroup
        title="Claude, GitHub and Flowboard together"
        help="Give Claude this prompt once in each repository. It saves rules there, so later sessions know to find or make a card for each pull request."
      >
        <div className="pref-pad together">
          <ul className="together-list">
            <Ready done={claude === 'create'}>
              {claude === 'create' ? 'Claude can create cards in this project'
                : claude === 'read' ? <><a href="#connections">Reconnect Claude</a> and allow it to create cards</>
                  : <><a href="#connections">Connect Claude</a> to this project</>}
            </Ready>
            <Ready done={canManage && githubKnown && !githubBlock}>
              {githubBlock ? (githubBlock.link ? <a href="#github">{githubBlock.text}</a> : githubBlock.text)
                : !canManage ? 'Ask an Owner or Manager if GitHub is connected to this project'
                  : githubKnown ? 'GitHub is connected to this project' : 'GitHub’s connection hasn’t been checked yet'}
            </Ready>
            {canManage && githubKnown && !githubBlock && board && (
              <Ready done={moving}>
                {rules.isPending ? 'Checking if cards move by themselves…'
                  : rules.isError ? 'Couldn’t check if cards move by themselves'
                    : moving ? 'Cards move when a pull request opens or merges'
                      : <>Cards don’t move by themselves yet. <button className="together-link" type="button" onClick={() => setMoves(true)}>Choose the columns</button></>}
              </Ready>
            )}
          </ul>
          {boards.length > 1 && board && (
            <div className="field">
              <span className="field-label" aria-hidden="true">Board for new cards</span>
              <SelectMenu variant="field" label="Board for new cards" value={board.id} onChange={setChosen}
                options={boards.map((item) => ({ value: item.id, label: item.name }))} />
            </div>
          )}
          <div className="together-actions">
            <button className={ready ? 'btn primary' : 'btn'} type="button" disabled={!board} onClick={() => void copy()}>
              <Icon name={notice === 'copied' ? 'check' : 'copy'} />
              {notice === 'copied' ? 'Setup prompt copied' : 'Copy setup prompt'}
            </button>
            <button className="btn ghost" type="button" aria-expanded={open} aria-controls="setupPrompt" onClick={() => setOpen(!open)}>
              {open ? 'Hide the prompt' : 'Read the prompt'}
            </button>
          </div>
          {open && (
            <textarea className="control" id="setupPrompt" ref={field} aria-label="Setup prompt" rows={14} value={prompt} readOnly spellCheck={false} />
          )}
          <p className="field-help">
            Use it in Claude Code, opened in your repository and signed in with the same Claude account. Claude shows you the
            rules it saves before it commits them.
          </p>
          <p className="field-help" role="status" aria-live="polite">
            {notice === 'copied' ? 'Copied. Paste it into Claude Code in your repository.'
              : notice === 'blocked' ? 'Copy was blocked. The prompt is selected; copy it manually.' : ''}
          </p>
        </div>
      </SettingsGroup>
      {moves && board && <PrMovesDialog boardId={board.id} actorId={actorId} close={() => { setMoves(false); void rules.refetch(); }} />}
    </div>
  );
}
