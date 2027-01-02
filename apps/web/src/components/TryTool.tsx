'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { useAction } from '@/lib/useResource';
import { Button, ErrorBanner, Field, JsonBlock, Modal, Textarea } from './ui';

interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  default?: unknown;
}

function example(schema: JsonSchema): unknown {
  if (schema.default !== undefined) return schema.default;
  if (schema.type === 'object' || schema.properties) {
    const keys = schema.required ?? [];
    return Object.fromEntries(keys.map((key) => [key, example(schema.properties?.[key] ?? {})]));
  }
  if (schema.type === 'number' || schema.type === 'integer') return 1;
  if (schema.type === 'boolean') return false;
  if (schema.type === 'array') return [];
  return '';
}

/** Runs one tool by hand, with real effects. */
export function TryTool({ name, access, inputSchema, onClose }: { name: string; access: 'read' | 'write'; inputSchema: Record<string, unknown>; onClose: () => void }) {
  const [text, setText] = useState(() => JSON.stringify(example(inputSchema as JsonSchema), null, 2));
  const [result, setResult] = useState<{ output: unknown; summary: string } | null>(null);
  const { busy, error, run } = useAction();

  const start = () =>
    void run(async () => {
      setResult(null);
      let input: unknown;
      try {
        input = JSON.parse(text);
      } catch {
        throw new Error('The input is not valid JSON.');
      }
      setResult(await api(`/tools/${name}/try`, { method: 'POST', body: { input } }));
    });

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Try ${name}`}
      description={access === 'write' ? 'This tool can change things outside OrchestAI. It runs as soon as you press the button.' : 'This tool only reads.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button onClick={start} loading={busy}>
            Run the tool
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Input (JSON)" htmlFor="try-input">
          <Textarea id="try-input" rows={6} className="font-mono text-xs" value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} />
        </Field>
        {error && <ErrorBanner message={error} />}
        {result && (
          <div role="status">
            <p className="mb-1 text-sm font-medium text-emerald-700">{result.summary}</p>
            <JsonBlock value={result.output} />
          </div>
        )}
      </div>
    </Modal>
  );
}
