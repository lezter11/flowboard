import { selectedProjectAccess } from '@/lib/hosted-mcp-state';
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
  return <fieldset className="field" disabled={disabled}>
    <legend className="field-label">Choose projects</legend>
    {projects.length > 10 && <input type="search" className="input" aria-label="Search projects"
      placeholder="Search projects" value={search} onChange={event => setSearch(event.target.value)} />}
    <div className="connection-permission-checks" style={{maxHeight: '16rem', overflowY: 'auto', overflowWrap: 'anywhere'}}>
      {visible.map(project => {
        const checked = selected.includes(project.id);
        return <label key={project.id} className="connection-permission-check">
          <input type="checkbox" value={project.id} checked={checked}
            disabled={!checked && (selected.length >= 20 || project.role === 'unavailable')}
            onChange={() => onChange(checked ? selected.filter(id => id !== project.id) : [...selected, project.id])} />
          <span>{project.name} <small className="field-help">{project.role.charAt(0).toUpperCase() + project.role.slice(1)}</small></span>
        </label>;
      })}
      {!visible.length && search && <p className="field-help">No matching projects.</p>}
    </div>
    <p className="field-help" aria-live="polite">{selected.length} {selected.length === 1 ? 'project' : 'projects'} selected{selected.length >= 20 && ' (maximum)'}</p>
    {!!viewers.length && <p className="field-help">{viewers.length === selected.length
      ? 'Your Viewer role can read cards but cannot create or change them.'
      : `Read only: ${viewers.map(p => p.name).join(', ')}.`}</p>}
  </fieldset>;
}
