'use client';

import { useEffect, useState } from 'react';
import type { ProjectDto } from '@/lib/types';
import { useResource } from '@/lib/useResource';
import { Field, Input, Select } from './ui';

/** Waits until the person stops typing. */
export function SearchField({ id, label, onSearch }: { id: string; label: string; onSearch: (text: string) => void }) {
  const [text, setText] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => onSearch(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text, onSearch]);
  return (
    <Field label={label} htmlFor={id}>
      <Input id={id} type="search" value={text} maxLength={100} onChange={(event) => setText(event.target.value)} />
    </Field>
  );
}

export function ProjectField({ id, value, onChange }: { id: string; value: string; onChange: (id: string) => void }) {
  const { data } = useResource<{ projects: ProjectDto[] }>('/projects');
  return (
    <Field label="Project" htmlFor={id}>
      <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">All projects</option>
        {data?.projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Leaves out empty filters. */
export function query(values: Record<string, string | number>): string {
  return new URLSearchParams(Object.entries(values).flatMap(([key, value]) => (value === '' ? [] : [[key, String(value)]]))).toString();
}
