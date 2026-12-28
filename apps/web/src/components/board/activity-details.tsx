import type { ActivityItem } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { activityDetails, readableDescription } from '@/lib/activity';

function HistoryValue({ value }: { value: string }) {
  const style = { whiteSpace:'pre-wrap', overflowWrap:'anywhere', maxHeight:'12rem', overflow:'auto' } as const;
  if (value.length > 240) return <details><summary>{value.slice(0,160)}… <span className="hint">Show full value</span></summary><div style={style}>{value}</div></details>;
  return <span style={style}>{value}</span>;
}

/** Text nodes keep historical values inert, including strings that look like HTML. */
function display(label: string, value: string) {
  if (label === 'Description') return readableDescription(value);
  if (label === 'Priority') return value.charAt(0).toUpperCase() + value.slice(1);
  if (label === 'Due date' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + 'T00:00:00Z');
    if (Number.isFinite(date.getTime())) return date.toLocaleDateString('en-GB', {
      timeZone: 'UTC', day: 'numeric', month: 'short',
      year: date.getUTCFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    });
  }
  return value;
}

export function ActivityDetails({ item }: { item: ActivityItem }) {
  const rows = activityDetails(item);
  if (!rows.length) return null;
  return <dl className="history-values" aria-label="Change details">{rows.map((row,index) => {
    const before = display(row.label, row.before ?? '');
    const after = display(row.label, row.after ?? '');
    const collapsible = row.label === 'Description' && (Math.max(before.length, after.length) > 60 ||
      /\n|^(Checked|Open): /m.test(before) || /\n|^(Checked|Open): /m.test(after));
    return <div key={row.label + index}>
      <dt className={rows.length === 1 && row.before !== undefined ? 'sr-only' : undefined}><strong>{row.label}</strong></dt>
      <dd>
        {row.value !== undefined ? <HistoryValue value={row.value} /> : collapsible ?
          <details><summary className="btn ghost sm"><span>Show change</span><span>Hide change</span></summary>
            <div><strong>Before</strong><p>{before}</p><strong>After</strong><p>{after}</p></div>
          </details> : <>
          <div className="history-before"><span className="sr-only">Before: </span><HistoryValue value={before} /></div>
          <Icon name="arrow-right" />
          <div className="history-after"><span className="sr-only">After: </span><HistoryValue value={after} /></div>
        </>}
      </dd>
    </div>;
  })}</dl>;
}
