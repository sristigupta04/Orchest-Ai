import type { ApiConfig } from '../config.js';
import { AppError, serviceUnavailable } from '../errors.js';
import { decryptSecret, encryptSecret, parseEncryptionKey, secretLast4 } from '@orchestai/shared/node';
import { AnthropicProvider, OpenAIProvider, type CompleteOptions } from '@orchestai/shared';

export interface ConnectionShape {
  id: string;
  provider: string;
  label: string;
  baseUrl: string | null;
  defaultModel: string | null;
  apiKeyLast4: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export function shapeConnection(connection: {
  id: string;
  provider: string;
  label: string;
  baseUrl: string | null;
  defaultModel: string | null;
  apiKeyLast4: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}): ConnectionShape {
  return {
    id: connection.id,
    provider: connection.provider,
    label: connection.label,
    baseUrl: connection.baseUrl,
    defaultModel: connection.defaultModel,
    apiKeyLast4: connection.apiKeyLast4,
    status: connection.status,
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
  };
}

export function requireEncryptionKey(config: ApiConfig): Buffer {
  if (!config.encryptionKey) {
    throw serviceUnavailable(
      'ENCRYPTION_KEY_MISSING',
      'CONNECTION_ENCRYPTION_KEY is not configured. Set a 32-byte base64 key in .env and restart the API.',
    );
  }
  try {
    return parseEncryptionKey(config.encryptionKey);
  } catch (error) {
    throw serviceUnavailable(
      'ENCRYPTION_KEY_INVALID',
      error instanceof Error ? error.message : 'CONNECTION_ENCRYPTION_KEY is invalid',
    );
  }
}

export function encryptConnectionSecret(secret: string, config: ApiConfig): string {
  return encryptSecret(secret, requireEncryptionKey(config));
}

export function decryptConnectionSecret(payload: string, config: ApiConfig): string {
  try {
    return decryptSecret(payload, requireEncryptionKey(config));
  } catch {
    throw new AppError(500, 'SECRET_DECRYPT_FAILED', 'Stored connection secret could not be decrypted. Reconnect the provider.');
  }
}

export function connectionKeyLast4(secret: string): string {
  return secretLast4(secret);
}

export function buildUserProvider(
  connection: { provider: string; baseUrl: string | null; defaultModel: string | null; apiKeyCiphertext: string },
  config: ApiConfig,
  fetchImpl: typeof fetch,
  timeoutMs?: number,
) {
  const apiKey = decryptConnectionSecret(connection.apiKeyCiphertext, config);
  if (connection.provider === 'anthropic') {
    return new AnthropicProvider({
      apiKey,
      ...(connection.baseUrl ? { baseUrl: connection.baseUrl } : {}),
      ...(connection.defaultModel ? { defaultModel: connection.defaultModel } : {}),
      timeoutMs,
      fetchImpl,
    });
  }
  if (connection.provider === 'openai') {
    return new OpenAIProvider({
      apiKey,
      ...(connection.baseUrl ? { baseUrl: connection.baseUrl } : {}),
      ...(connection.defaultModel ? { defaultModel: connection.defaultModel } : {}),
      timeoutMs,
      fetchImpl,
    });
  }
  throw new AppError(400, 'UNSUPPORTED_PROVIDER', `Provider "${connection.provider}" does not use an API connection.`);
}

export type { CompleteOptions };
