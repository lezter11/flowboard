export function workGroups<T extends { dueDate: string | null }>(items: T[], today: string) {
  // Date-only values already use the person's calendar. UTC arithmetic avoids DST shifts.
  const end = new Date(today + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() + (7 - end.getUTCDay()) % 7);
  const sunday = end.toISOString().slice(0, 10);
  const groups = ['Overdue', 'Today', 'This week', 'Later', 'No date'].map(label => ({
    label, cards: [] as T[],
  }));
  for (const card of items) {
    const due = card.dueDate;
    const index = !due ? 4 : due < today ? 0 : due === today ? 1 : due <= sunday ? 2 : 3;
    groups[index]!.cards.push(card);
  }
  return groups.filter(group => group.cards.length);
}
