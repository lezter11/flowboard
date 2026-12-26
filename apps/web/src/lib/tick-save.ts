import { useCallback, useRef, useState } from 'react';
import type { UpdateCardInput } from '@flowboard/contracts';
import type { cardDraftSessions } from './card-drafts.ts';

type Session = ReturnType<typeof cardDraftSessions.forCard>;
type Send = (input: UpdateCardInput, key: string) => Promise<{ data: { version?: number } }>;

/**
 * Ticking a checklist box saves at once, and saves the description alone: other unsaved fields stay unsaved and are not sent.
 * It goes through the card's own draft session, so the version check, the "someone else changed this" note, the kept request after a lost
 * answer and the leave-page warning are the same as for Save changes. When saving at once would not be safe (the description already has
 * unsaved text, a conflict is open, or another save is running) the tick is an ordinary unsaved change.
 * Quick ticks do not queue up one by one: whatever changed during a save goes out together in the next one.
 */
export function createTickSave(session: Session, send: Send, on: { pending: (now: boolean) => void; saved: () => void; failed: (error: unknown) => void }) {
  let running = false;
  /** The description this chain of ticks produced. Anything else in the draft was typed, and typed text is never saved by a tick. */
  let ticked: string | null = null;
  const clean = () => { const { draft, base } = session.get(); return draft.description === base.description; };
  const free = () => {
    const { conflict, movingTo, duplicatePending, fieldInput } = session.get();
    return !conflict && movingTo === null && !duplicatePending && fieldInput === null && !session.fields.unresolved() && !session.move.unresolved() && !session.duplicate.unresolved();
  };
  const run = async () => {
    running = true;
    on.pending(true);
    try {
      while (ticked !== null && !clean() && session.get().draft.description === ticked && free()) {
        const input: UpdateCardInput = { description: ticked, expectedVersion: session.get().version };
        session.intent({ fieldInput: input });
        const result = await session.fields.run(input, send);
        session.fieldsSaved(result.data.version);
        on.saved();
      }
    } catch (error) {
      if (!session.fields.unresolved()) session.intent({ fieldInput: null });
      on.failed(error);
    } finally { ticked = null; running = false; on.pending(false); }
  };
  return (description: string) => {
    const joins = running && ticked !== null && session.get().draft.description === ticked;
    const saves = joins || (!running && clean() && free());
    session.edit({ description });
    if (!saves) return;
    ticked = description;
    if (!running) void run();
  };
}

export function useTickSave(session: Session, send: Send, on: { saved: () => void; failed: (error: unknown) => void }) {
  const [pending, setPending] = useState(false);
  const latest = useRef({ send, ...on });
  latest.current = { send, ...on };
  const made = useRef<{ session: Session; tick: (description: string) => void } | null>(null);
  if (made.current?.session !== session) {
    made.current = { session, tick: createTickSave(session, (input, key) => latest.current.send(input, key), { pending: setPending, saved: () => latest.current.saved(), failed: (error) => latest.current.failed(error) }) };
  }
  return { tickPending: pending, tick: useCallback((description: string) => made.current!.tick(description), []) };
}
