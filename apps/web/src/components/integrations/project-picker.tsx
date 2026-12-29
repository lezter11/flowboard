import { selectedProjectAccess } from '@/lib/hosted-mcp-state';
import { Icon } from '@/components/ui/icon';
import { ROLE_META } from '@/lib/roles';
import { useState } from 'react';

type Choice = { id: string; name: string; role: string };

export function ProjectPicker({ projects, selected, onChange, disabled }: {
  projects: Choice[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const [search, setSearch] = useState('');
  const visible = projects.filter(p => p.name.toLowerCase().includes(search.trim().toLowerCase()));
  const { viewers } = selectedProjectAccess(projects,selected);
  return <fieldset className="project-picker" disabled={disabled}>
    <legend className="sr-only">Choose projects</legend>
    <div className="project-picker-head"><strong aria-hidden="true">Choose projects</strong>
      <span aria-live="polite">{selected.length} {selected.length === 1 ? 'project' : 'projects'} selected{selected.length >= 20 && ' (maximum)'}</span></div>
    <div className="project-picker-box">
      {projects.length > 10 && <label className="project-picker-search"><Icon name="search" />
        <input type="search" aria-label="Search projects" placeholder="Search projects" value={search} onChange={event => setSearch(event.target.value)} /></label>}
      <div className="project-picker-list">
        {visible.map(project => {
          const checked = selected.includes(project.id);
          return <label key={project.id} className="project-picker-row">
            <input type="checkbox" value={project.id} checked={checked}
              disabled={!checked && (selected.length >= 20 || project.role === 'unavailable')}
              onChange={() => onChange(checked ? selected.filter(id => id !== project.id) : [...selected, project.id])} />
            <span className="project-picker-name">{project.name}</span>
            <small>{ROLE_META[project.role as keyof typeof ROLE_META]?.label ?? 'Unavailable'}</small>
          </label>;
        })}
        {!visible.length && search && <p className="project-picker-none">No matching projects.</p>}
      </div>
    </div>
    {!!viewers.length && <p className="field-help">{viewers.length === selected.length
      ? 'Your Viewer role can read cards but cannot create or change them.'
      : `Read only: ${viewers.map(p => p.name).join(', ')}.`}</p>}
  </fieldset>;
}
