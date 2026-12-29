import { descriptionParts } from './checklist.ts';
import type { ActivityItem, PersonDisplay } from '@flowboard/contracts';
import { ROLE_META } from './roles.ts';
import { formatPersonName } from './person-name.ts';

export interface ActivityView { icon: string; text: string; category: string }

const FIELD_LABELS: Record<string, string> = {
  title: 'the title', description: 'the description', priority: 'the priority', dueDate: 'the due date', repeat: 'the repeat schedule', assigneeIds: 'the assignees', assignees: 'the assignees', documentLinks: 'the links',
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** Quoted name for a sentence; the API only sends names, never emails or tokens. */
const named = (v: unknown): string => { const n = str(v); return n ? ` “${n.length > 60 ? `${n.slice(0, 59)}…` : n}”` : ''; };
const roleLabel = (v: unknown): string | null => { const r = str(v); return r ? (ROLE_META as Record<string, { label: string }>)[r]?.label.toLowerCase() ?? r.replace(/_/g, ' ') : null; };
const asRole = (v: unknown): string => { const r = roleLabel(v); return r ? ` as ${/^[aeiou]/.test(r) ? 'an' : 'a'} ${r}` : ''; };

const pullRequest = (v: unknown): string => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? `pull request #${v}` : 'a pull request');

type Attributed = { action: string; safeChanges?: unknown };
/** Pull request events and the moves they cause come from GitHub. The stored person only set it up, so naming them would be wrong. */
export const isGithubEvent = ({ action, safeChanges }: Attributed): boolean => action.startsWith('pull_request_')
  || (safeChanges as { source?: { type?: unknown } } | null | undefined)?.source?.type === 'github';
export const activityActor = (item: Attributed, name: string): string => (isGithubEvent(item) ? 'GitHub' : name);

/** Turns an activity record (action code + safe changes) into a sentence in the prototype's wording. */
export function describeActivity(item: Pick<ActivityItem, 'action' | 'safeChanges'>, subject: 'this card' | 'a card' = 'this card'): ActivityView {
  return activitySentence(item, subject, false);
}

function activitySentence(item: Pick<ActivityItem, 'action' | 'safeChanges'>, subject: string, timeline: boolean): ActivityView {
  const raw = (item.safeChanges ?? {}) as Record<string, unknown>;
  const c = raw.purged === true || raw.redacted === true ? {} : raw;
  const view = describeAction(item.action, c, subject, timeline);
  const source = c.source as { type?: unknown } | undefined;
  if (source?.type === 'schedule') return { ...view, text: view.text + ' on a repeat schedule' };
  if (source?.type === 'mcp_oauth') return { ...view, text: view.text + ' through Claude' };
  if (source?.type === 'personal_access_token') return { ...view, text: view.text + ' through an access token' };
  return view;
}

// The timeline already shows the two columns as chips. Keep the source
// attribution, including automated moves and redacted records.
export function describeCardActivity(item: Pick<ActivityItem, 'action' | 'safeChanges'>): ActivityView {
  return activitySentence(item, 'this card', true);
}

/** Only neighbouring edits on the same local day can share a heading and actor. */
export function groupCardActivity(items: readonly ActivityItem[]) {
  const groups: ActivityItem[][] = [];
  for (const item of items) {
    const group = groups.at(-1);
    const first = group?.[0];
    const date = new Date(item.createdAt);
    if (group && first && item.action === 'card_updated' && first.action === item.action &&
        item.actorId && first.actorId === item.actorId && new Date(first.createdAt).toDateString() === date.toDateString() &&
        Math.abs(Date.parse(first.createdAt) - date.getTime()) <= 5 * 60_000) group.push(item);
    else groups.push([item]);
  }
  return groups;
}

function describeAction(action: ActivityItem['action'], c: Record<string, unknown>, subject: string, timeline: boolean): ActivityView {
  switch (action) {
    case 'card_created': return { icon: 'plus', category: 'Cards', text: `created ${subject}` };
    case 'card_moved': {
      if (typeof c.pullRequestNumber === 'number') return { icon: 'move', category: 'Moves', text: `moved ${subject} for pull request #${c.pullRequestNumber}` };
      const from = typeof c.fromColumnTitle === 'string' ? c.fromColumnTitle : null;
      const to = typeof c.toColumnTitle === 'string' ? c.toColumnTitle : null;
      return { icon: 'move', category: 'Moves', text: !timeline && from && to ? `moved ${subject} from ${from} to ${to}` : `moved ${subject}` };
    }
    case 'card_updated': {
      if (c.approval === 'pending') return { icon: 'edit', category: 'Cards', text: 'asked for approval on ' + subject };
      if (c.approval === 'approved') return { icon: 'edit', category: 'Cards', text: 'approved ' + subject };
      if (c.approval === 'changes') return { icon: 'edit', category: 'Cards', text: 'asked for changes on ' + subject };
      const fields = Object.keys(c).map((key) => FIELD_LABELS[key]).filter(Boolean) as string[];
      if (!fields.length) return { icon: 'edit', category: 'Cards', text: `updated ${subject}` };
      if (timeline) {
        const names = fields.map(field => field.replace(/^the /, ''));
        const changes = new Intl.ListFormat('en-GB').format(names);
        const description = record(c.description);
        const summary = fields.length === 1 && description && describeDescription(description.old, description.new);
        const text = summary || 'changed ' + (changes === 'priority' ? '' : 'the ') + changes;
        return { icon: 'edit', category: 'Cards', text };
      }
      const changes = new Intl.ListFormat('en-GB').format(fields.map((field, index) => index ? field.replace(/^the /, '') : field));
      return { icon: 'edit', category: 'Cards', text: `changed ${changes} on ${subject}` };
    }
    case 'card_marked_duplicate': return { icon: 'copy', category: 'Cards', text: `marked ${subject} as duplicate` };
    case 'card_duplicate_reopened': return { icon: 'restore', category: 'Cards', text: `reopened ${subject} from duplicates` };
    case 'card_trashed': return { icon: 'trash', category: 'Trash', text: `moved ${subject} to the trash` };
    case 'card_restored': return { icon: 'undo', category: 'Trash', text: `restored ${subject} from the trash` };
    case 'comment_created': return { icon: 'comment', category: 'Comments', text: `commented on ${subject}` };
    case 'comment_updated': return { icon: 'comment', category: 'Comments', text: `edited a comment on ${subject}` };
    case 'comment_deleted': return { icon: 'comment', category: 'Comments', text: `deleted a comment on ${subject}` };
    case 'card_purged': return { icon: 'trash', category: 'Trash', text: `permanently deleted ${subject}` };
    case 'card_import_committed': return { icon: 'upload', category: 'Cards', text: 'imported cards from a spreadsheet' };
    case 'image_attached': return { icon: 'image', category: 'Cards', text: `added an image to ${subject}` };
    case 'image_removed': return { icon: 'image', category: 'Cards', text: `removed an image from ${subject}` };
    case 'board_access_granted': return { icon: 'user-check', category: 'People', text: 'gave someone access to a board' };
    case 'board_access_revoked': return { icon: 'user-check', category: 'People', text: 'removed someone’s access to a board' };
    // Boards
    case 'board_created': return { icon: 'board', category: 'Boards', text: `created a board${named(c.name)}` };
    case 'board_renamed': return { icon: 'edit', category: 'Boards', text: `renamed a board${c.name ? ' to' : ''}${named(c.name)}` };
    case 'board_described': return { icon: 'edit', category: 'Boards', text: c.cleared === true ? 'cleared a board description' : 'changed a board description' };
    case 'board_archived': return { icon: 'archive', category: 'Boards', text: `archived a board${named(c.name)}` };
    case 'board_reopened': return { icon: 'restore', category: 'Boards', text: `reopened a board${named(c.name)}` };
    case 'default_board_changed': return { icon: 'board', category: 'Boards', text: 'changed the default board' };
    // Columns
    case 'column_added': return { icon: 'columns', category: 'Columns', text: `added a column${named(c.name)}` };
    case 'column_renamed': return { icon: 'columns', category: 'Columns', text: `renamed a column${c.name ? ' to' : ''}${named(c.name)}` };
    case 'column_recoloured': return { icon: 'palette', category: 'Columns', text: 'recoloured a column' };
    case 'column_recategorised': return { icon: 'columns', category: 'Columns', text: `changed a column’s category${str(c.category) ? ` to ${str(c.category)!.replace(/_/g, ' ')}` : ''}` };
    case 'columns_reordered': return { icon: 'columns', category: 'Columns', text: 'reordered columns' };
    case 'column_deleted': return { icon: 'trash', category: 'Columns', text: `deleted a column${named(c.name)}` };
    // Project settings
    case 'project_brief_updated': return { icon: 'edit', category: 'Project', text: c.cleared === true ? 'cleared the project brief' : 'edited the project brief' };
    case 'project_links_updated': return { icon: 'link', category: 'Project', text: 'edited project links' };
    // Invitations (role only; the API never sends the email or token)
    case 'invitation_sent': return { icon: 'mail', category: 'People', text: `sent an invitation${asRole(c.role)}` };
    case 'invitation_resent': return { icon: 'mail', category: 'People', text: `resent an invitation${asRole(c.role)}` };
    case 'invitation_revoked': return { icon: 'x-circle', category: 'People', text: `revoked an invitation${asRole(c.role)}` };
    case 'invitation_accepted': return { icon: 'user-plus', category: 'People', text: `accepted an invitation${asRole(c.role)}` };
    // Members
    case 'member_role_changed': {
      const from = roleLabel(c.fromRole); const to = roleLabel(c.toRole);
      return { icon: 'user-check', category: 'People', text: from && to ? `changed a member’s role from ${from} to ${to}` : 'changed a member’s role' };
    }
    case 'member_removed': return { icon: 'users', category: 'People', text: `removed a member${roleLabel(c.role) ? ` (${roleLabel(c.role)})` : ''}` };
    case 'member_reinstated': return { icon: 'user-plus', category: 'People', text: `reinstated a member${roleLabel(c.role) ? ` (${roleLabel(c.role)})` : ''}` };
    case 'member_left': return { icon: 'users', category: 'People', text: 'left the project' };
    // GitHub (the person connects the project; GitHub itself reports pull requests, see activityActor)
    case 'github_connected': return { icon: 'link', category: 'Project', text: 'connected this project to GitHub' };
    case 'github_secret_replaced': return { icon: 'link', category: 'Project', text: 'made a new secret for GitHub' };
    case 'github_disconnected': return { icon: 'link', category: 'Project', text: 'disconnected this project from GitHub' };
    case 'pull_request_opened': return { icon: 'link', category: 'GitHub', text: `opened ${pullRequest(c.number)} for ${subject}` };
    case 'pull_request_linked': return { icon: 'link', category: 'GitHub', text: `linked ${pullRequest(c.number)} to ${subject}` };
    case 'pull_request_merged': return { icon: 'check', category: 'GitHub', text: `merged ${pullRequest(c.number)} for ${subject}` };
    case 'pull_request_closed': return { icon: 'x-circle', category: 'GitHub', text: `closed ${pullRequest(c.number)} for ${subject} without merging` };
    case 'pull_request_reopened': return { icon: 'restore', category: 'GitHub', text: `reopened ${pullRequest(c.number)} for ${subject}` };
    // Unknown future actions: readable text, never a crash.
    default: return { icon: 'activity', category: 'Other', text: action.replace(/[_-]+/g, ' ').trim() || 'made a change' };
  }
}

export interface ActivityDetail { label: string; before?: string; after?: string; value?: string }
type DetailedActivity = Pick<ActivityItem, 'action' | 'safeChanges'> & { referencedPeople?: PersonDisplay[] };
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const historyValue = (value: unknown): string | undefined => value === null ? 'None' : typeof value === 'string' ? (value.length > 20000 ? `${value.slice(0,20000)}…` : value || 'Empty') : undefined;

/** Render only the documented safe field deltas. Never recover history from a card,
 * a full people directory, or arbitrary JSON keys (including comment body copies). */
export function activityDetails(item: DetailedActivity): ActivityDetail[] {
  const changes = item.safeChanges ?? {};
  if (changes.purged === true || changes.redacted === true) return [];
  if (item.action === 'card_moved') {
    const before = historyValue(changes.fromColumnTitle), after = historyValue(changes.toColumnTitle);
    return before !== undefined && after !== undefined ? [{ label:'Column',before,after }] : [];
  }
  if (item.action !== 'card_updated') return [];
  const rows: ActivityDetail[] = [];
  for (const [field,label] of [['title','Title'],['description','Description'],['priority','Priority'],['dueDate','Due date']] as const) {
    const delta = record(changes[field]); if (!delta) continue;
    const before = historyValue(delta.old), after = historyValue(delta.new);
    if (before !== undefined && after !== undefined) rows.push({label,before,after});
  }
  // Only the event's additive, server-scoped identity projection can name an
  // assignee. Historical unresolved IDs deliberately stay generic.
  const people = new Map((item.referencedPeople ?? []).map(person => [person.id,person]));
  const assignees = (value: unknown): string | undefined => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(0,20).map(id => formatPersonName(people.get(id),'Former project member')).join(', ') || 'None' : undefined;
  const delta = record(changes.assignees);
  if (delta) {
    for (const [field,label] of [['added','Assigned'],['removed','Unassigned']] as const) {
      const ids = delta[field]; const value = assignees(ids);
      if (Array.isArray(ids) && ids.length && value !== undefined) rows.push({label,value});
    }
  } else {
    if (Array.isArray(changes.assigneeIds)) rows.push({label:'Assignees',value:assignees(changes.assigneeIds)!});
    else {
      const legacy = record(changes.assigneeIds);
      if (legacy) { const before=assignees(legacy.old),after=assignees(legacy.new); if(before!==undefined&&after!==undefined)rows.push({label:'Assignees',before,after}); }
    }
  }
  return rows;
}


export function readableDescription(text: string) {
  return descriptionParts(text).map(part => part.kind === 'text' ? part.text :
    part.items.map(item => (item.done ? 'Checked: ' : 'Open: ') + item.text).join('\n')).join('\n') || 'Empty';
}

function describeDescription(oldValue: unknown, newValue: unknown) {
  const before = historyValue(oldValue), after = historyValue(newValue);
  if (!before || !after) return null;
  const split = (text: string) => {
    const parts = descriptionParts(text);
    return {
      prose: parts.filter(part => part.kind === 'text').map(part => part.text).join('\n'),
      items: parts.flatMap(part => part.kind === 'items' ? part.items : []),
    };
  };
  const old = split(oldValue === null || oldValue === '' ? '' : before);
  const next = split(newValue === null || newValue === '' ? '' : after);
  if (old.prose !== next.prose) return 'Edited the description';
  const flipped = next.items.filter((item, i) => item.done !== old.items[i]?.done);
  if (old.items.length === next.items.length && flipped.length === 1 &&
      next.items.every((item, i) => item.text === old.items[i]?.text)) {
    const item = flipped[0]!;
    return (item.done ? 'checked' : 'unchecked') + named(item.text);
  }
  const count = next.items.length - old.items.length;
  if (count) {
    const longer = count > 0 ? next.items : old.items;
    const shorter = count > 0 ? old.items : next.items;
    let index = 0;
    for (const item of longer) {
      if (item.text === shorter[index]?.text && item.done === shorter[index]?.done) index++;
    }
    if (index === shorter.length) return (count > 0 ? 'added ' : 'removed ') + Math.abs(count) + (Math.abs(count) === 1 ? ' item' : ' items');
  }
  return old.items.length || next.items.length ? 'edited the checklist' : 'Edited the description';
}
