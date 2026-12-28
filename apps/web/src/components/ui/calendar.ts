// Use local calendar parts so a time zone or daylight-saving change cannot shift a due date.
export function dateKey(date: Date) {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function moveDay(day: Date, key: string) {
  const next = new Date(day);
  const offset = (day.getDay() + 6) % 7;
  const steps: Record<string, number> = {
    ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -offset, End: 6 - offset,
  };
  if (key === 'PageUp' || key === 'PageDown') {
    next.setDate(1);
    next.setMonth(day.getMonth() + (key === 'PageUp' ? -1 : 1));
    const last = new Date(next.getFullYear(), next.getMonth() + 1, 0);
    next.setDate(Math.min(day.getDate(), last.getDate()));
  } else if (Object.hasOwn(steps, key)) {
    next.setDate(day.getDate() + steps[key]!);
  } else return null;
  return next;
}

export function monthDays(day: Date) {
  const first = new Date(day.getFullYear(), day.getMonth(), 1);
  const start = moveDay(first, 'Home')!;
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}
