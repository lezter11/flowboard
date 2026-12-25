/** Works out what a link points to from its address alone. Nothing is ever fetched. */
export type LinkIcon = 'pull' | 'issue' | 'commit' | 'branch' | 'repo' | 'design' | 'board' | 'doc' | 'sheet' | 'slides' | 'form' | 'folder' | 'file' | 'video' | 'task' | 'chat' | 'web';
export interface LinkKind {
  /** The tool, such as GitHub. Unknown sites use their host name. */
  tool: string;
  /** What it is, such as "Pull request". Empty when only the site is known. */
  what: string;
  /** Extra detail, such as acme/site. */
  detail: string;
  icon: LinkIcon;
  /** A ready-made name people can keep or change. */
  suggestedTitle: string;
}

const kind = (tool: string, what: string, detail: string, icon: LinkIcon, suggestedTitle = [tool, what].filter(Boolean).join(' ')): LinkKind =>
  ({ tool, what, detail, icon, suggestedTitle: suggestedTitle.slice(0, 100) });

function words(slug: string | undefined): string {
  if (!slug) return '';
  let text = slug;
  try { text = decodeURIComponent(slug); } catch { /* keep the raw text */ }
  return text.replace(/[-_+]+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim();
}
const at = (host: string, site: string) => host === site || host.endsWith('.' + site);
const number = (value: string | undefined) => (value && /^\d{1,10}$/.test(value) ? value : '');

function github(parts: string[]): LinkKind {
  const [owner, repo, section, item] = parts;
  if (!owner || !repo) return kind('GitHub', '', owner ?? '', 'repo');
  const where = `${owner}/${repo}`;
  if (section === 'pull' && number(item)) return kind('GitHub', `Pull request #${item}`, where, 'pull', `${repo} PR #${item}`);
  if (section === 'issues' && number(item)) return kind('GitHub', `Issue #${item}`, where, 'issue', `${repo} issue #${item}`);
  if (section === 'commit' && /^[0-9a-f]{7,64}$/i.test(item ?? '')) return kind('GitHub', `Commit ${item!.slice(0, 7)}`, where, 'commit', `${repo} commit ${item!.slice(0, 7)}`);
  if (section === 'tree' && item) { const name = words(parts.slice(3).join('/')) ; return kind('GitHub', 'Branch', where, 'branch', `${repo} branch ${name}`); }
  if (section === 'actions') return kind('GitHub', 'Actions', where, 'task', `${repo} Actions`);
  if (section === 'releases') return kind('GitHub', 'Release', where, 'file', `${repo} release`);
  if (section === 'discussions') return kind('GitHub', 'Discussion', where, 'chat', `${repo} discussion`);
  if (section === 'blob') return kind('GitHub', 'File', where, 'file', words(parts.at(-1)) || `${repo} file`);
  return kind('GitHub', 'Repository', where, 'repo', where);
}

function gitlab(parts: string[]): LinkKind {
  const split = parts.indexOf('-');
  const where = parts.slice(0, split < 0 ? undefined : split).join('/');
  const repo = where.split('/').at(-1) ?? '';
  const [section, item] = split < 0 ? [] : parts.slice(split + 1);
  if (section === 'merge_requests' && number(item)) return kind('GitLab', `Merge request !${item}`, where, 'pull', `${repo} MR !${item}`);
  if (section === 'issues' && number(item)) return kind('GitLab', `Issue #${item}`, where, 'issue', `${repo} issue #${item}`);
  return kind('GitLab', repo ? 'Repository' : '', where, 'repo', where || 'GitLab');
}

function google(host: string, parts: string[]): LinkKind {
  if (host === 'drive.google.com') return parts.includes('folders') ? kind('Google Drive', 'Folder', '', 'folder') : kind('Google Drive', 'File', '', 'file');
  if (parts[0] === 'spreadsheets') return kind('Google Sheets', '', '', 'sheet');
  if (parts[0] === 'presentation') return kind('Google Slides', '', '', 'slides');
  if (parts[0] === 'forms') return kind('Google Forms', '', '', 'form');
  return kind('Google Docs', '', '', 'doc');
}

export function describeLink(address: string): LinkKind {
  let url: URL;
  try { url = new URL(address); } catch { return kind('Link', '', '', 'web'); }
  const host = url.hostname.replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'github.com') return github(parts);
  if (host === 'gitlab.com') return gitlab(parts);
  if (host === 'bitbucket.org') {
    const where = parts.slice(0, 2).join('/');
    return parts[2] === 'pull-requests' && number(parts[3])
      ? kind('Bitbucket', `Pull request #${parts[3]}`, where, 'pull', `${parts[1]} PR #${parts[3]}`) : kind('Bitbucket', 'Repository', where, 'repo', where || 'Bitbucket');
  }
  if (host === 'docs.google.com' || host === 'drive.google.com') return google(host, parts);
  if (host === 'figma.com') {
    const names: Record<string, [string, LinkIcon]> = { design: ['Design', 'design'], file: ['Design', 'design'], proto: ['Prototype', 'design'], board: ['FigJam board', 'board'], slides: ['Slides', 'slides'], make: ['Make', 'design'] };
    const [what, icon] = names[parts[0] ?? ''] ?? ['', 'design'];
    return kind('Figma', what, '', icon, words(parts[2]) || ['Figma', what].filter(Boolean).join(' '));
  }
  if (host === 'canva.com') return kind('Canva', 'Design', '', 'design');
  if (host === 'miro.com') return kind('Miro', 'Board', '', 'board');
  if (at(host, 'notion.so') || at(host, 'notion.site') || host === 'notion.com') {
    return kind('Notion', 'Page', '', 'doc', words(parts.at(-1)?.replace(/-?[0-9a-f]{32}$/i, '')) || 'Notion page');
  }
  if (at(host, 'atlassian.net')) {
    const key = parts[0] === 'browse' && /^[A-Z][A-Z0-9_]+-\d+$/.test(parts[1] ?? '') ? parts[1]! : '';
    return key ? kind('Jira', key, '', 'task', key) : kind(parts[0] === 'wiki' ? 'Confluence' : 'Jira', '', '', parts[0] === 'wiki' ? 'doc' : 'task');
  }
  if (host === 'linear.app') {
    const key = parts[1] === 'issue' ? parts[2] ?? '' : '';
    return kind('Linear', key, '', 'task', [key, words(parts[3])].filter(Boolean).join(' ') || 'Linear');
  }
  if (host === 'youtube.com' || host === 'youtu.be') return kind('YouTube', 'Video', '', 'video');
  if (host === 'vimeo.com') return kind('Vimeo', 'Video', '', 'video');
  if (host === 'loom.com') return kind('Loom', 'Video', '', 'video');
  if (at(host, 'frame.io') || host === 'f.io') return kind('Frame.io', 'Review', '', 'video');
  if (host === 'dropbox.com') return kind('Dropbox', parts.includes('fo') || parts[0] === 'home' ? 'Folder' : 'File', '', 'file');
  if (at(host, 'sharepoint.com') || host === 'onedrive.live.com' || host === '1drv.ms') return kind(at(host, 'sharepoint.com') ? 'SharePoint' : 'OneDrive', 'File', '', 'file');
  if (at(host, 'slack.com')) return kind('Slack', 'Message', '', 'chat');
  if (host === 'trello.com') return kind('Trello', parts[0] === 'c' ? 'Card' : 'Board', '', 'board', words(parts[2]?.replace(/^\d+-/, '')) || 'Trello');
  return kind(host, '', '', 'web', host);
}

/** The small line under the link name. Always names the site, so the destination is never hidden. */
export function linkSummary(info: LinkKind): string {
  return [info.tool, info.what, info.detail].filter(Boolean).join(' · ');
}
