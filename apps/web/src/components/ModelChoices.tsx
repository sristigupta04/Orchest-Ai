'use client';

import { CLOUDFLARE_MODELS, CONNECTABLE_PROVIDERS, DEFAULT_PROVIDER, PROVIDER_CATALOG, type ModelChoice } from '@orchestai/shared/client';
import type { AiConnectionDto } from '@/lib/types';
import { Button, Input, Select } from './ui';

/** Edits an ordered list of models. The first one is tried first. */
export function ModelChoices({
  id,
  choices,
  onChange,
  connections,
  max,
  disabled = false,
  addLabel = 'Add model',
}: {
  id: string;
  choices: ModelChoice[];
  onChange: (choices: ModelChoice[]) => void;
  connections: AiConnectionDto[];
  max: number;
  disabled?: boolean;
  addLabel?: string;
}) {
  const update = (index: number, change: Partial<ModelChoice>) =>
    onChange(choices.map((choice, position) => (position === index ? { ...choice, ...change } : choice)));
  return (
    <div className="space-y-2">
      {choices.map((choice, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
          <span className="w-5 shrink-0 text-right text-xs text-slate-500">{index + 1}.</span>
          <Select
            aria-label={`Provider ${index + 1}`}
            value={choice.provider}
            disabled={disabled}
            onChange={(event) => update(index, { provider: event.target.value as ModelChoice['provider'] })}
            className="sm:w-56"
          >
            {CONNECTABLE_PROVIDERS.map((provider) => (
              <option key={provider} value={provider}>
                {PROVIDER_CATALOG[provider].label}
              </option>
            ))}
          </Select>
          <ModelInput
            id={`${id}-${index}`}
            label={`Model ${index + 1}`}
            provider={choice.provider}
            value={choice.model}
            disabled={disabled}
            onChange={(model) => update(index, { model })}
            connections={connections}
          />
          {!disabled && (
            <Button variant="ghost" size="sm" onClick={() => onChange(choices.filter((_, position) => position !== index))}>
              Remove
            </Button>
          )}
        </div>
      ))}
      {!disabled && choices.length < max && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onChange([...choices, { provider: connections[0]?.provider ?? DEFAULT_PROVIDER, model: '' }])}
        >
          {addLabel}
        </Button>
      )}
    </div>
  );
}

/** Model name with suggestions from the last successful connection test, or known free Cloudflare models. */
export function ModelInput({
  id,
  label,
  provider,
  value,
  onChange,
  connections,
  disabled,
}: {
  id: string;
  label?: string;
  provider: string;
  value: string;
  onChange: (model: string) => void;
  connections: AiConnectionDto[];
  disabled?: boolean;
}) {
  const tested = connections.find((connection) => connection.provider === provider)?.models ?? [];
  const models = tested.length === 0 && provider === 'cloudflare' ? CLOUDFLARE_MODELS : tested;
  return (
    <>
      <Input
        id={id}
        aria-label={label}
        list={`${id}-models`}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Model name"
        className="font-mono text-xs"
      />
      <datalist id={`${id}-models`}>
        {models.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
    </>
  );
}
