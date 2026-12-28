'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const actions = ['Description', 'Checklist', 'Image', 'Link', 'Approval'] as const;
type Action = typeof actions[number];
const Slots = createContext<Partial<Record<Action, HTMLSpanElement | null>>>({});

// Each section owns its permissions and draft. Stable slots keep keyboard order even after cancellation.
export function CardExtras({ children }: { children: ReactNode }) {
  const [slots, setSlots] = useState<Partial<Record<Action, HTMLSpanElement | null>>>({});
  const [refs] = useState(() => actions.map(action => (element: HTMLSpanElement | null) => {
    setSlots(current => ({ ...current, [action]: element }));
  }));
  return <Slots.Provider value={slots}>
    <div className="detail-extras">{children}</div>
    <div className="card-add-row" role="group" aria-label="Add to card">
      <span>Add to card</span>
      {actions.map((name, index) => <span key={name} ref={refs[index]} />)}
    </div>
  </Slots.Provider>;
}

export function AddToCard({ action, children }: { action: Action; children: ReactNode }) {
  const slot = useContext(Slots)[action];
  return slot ? createPortal(children, slot) : null;
}
