'use client';

import { formatBytes } from '@/lib/format';
import { useEffect, useState } from 'react';
import { errorMessage, fileUrl } from '@/lib/api';
import { Card, CardHeader } from './ui';

export interface RunFileDto {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

function RunFile({ path, file }: { path: string; file: RunFileDto }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current: string | null = null;
    let gone = false;
    fileUrl(path)
      .then((value) => {
        current = value;
        if (gone) URL.revokeObjectURL(value);
        else setUrl(value);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
    return () => {
      gone = true;
      if (current) URL.revokeObjectURL(current);
    };
  }, [path]);
  return (
    <li className="p-5">
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {url && (
        <a href={url} download={file.name} className="text-sm font-medium text-ocean-700 underline">
          {file.mimeType.startsWith('image/') && (
            <img src={url} alt={`Screenshot of ${file.name.replace(/\.jpg$/, '')}`} className="mb-2 max-h-96 rounded-lg border border-slate-200" />
          )}
          Download {file.name} ({formatBytes(file.size)})
        </a>
      )}
    </li>
  );
}

/** Files that tools made during a run. */
export function RunFiles({ runId, files }: { runId: string; files: RunFileDto[] }) {
  return (
    <Card>
      <CardHeader title="Files" />
      <ul className="divide-y divide-slate-100">
        {files.map((file) => (
          <RunFile key={file.id} path={`/runs/${runId}/files/${file.id}`} file={file} />
        ))}
      </ul>
    </Card>
  );
}
