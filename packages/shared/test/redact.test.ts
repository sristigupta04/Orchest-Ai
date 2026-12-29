import { describe, expect, it } from 'vitest';
import { redactSecrets, redactValue } from '../src/index.js';

const env = {
  ANTHROPIC_API_KEY: 'sk-ant-super-secret-value',
  TAVILY_API_KEY: 'tvly-abcdef123456',
  DATABASE_URL: 'postgresql://user:supersecret@127.0.0.1:5432/db',
  PUBLIC_NAME: 'orchestai',
  SHORT_TOKEN: 'abc',
};

describe('secret redaction', () => {
  it('redacts secret env values in strings', () => {
    const text = 'Failed with key sk-ant-super-secret-value and tvly-abcdef123456';
    const result = redactSecrets(text, env);
    expect(result).not.toContain('sk-ant-super-secret-value');
    expect(result).not.toContain('tvly-abcdef123456');
    expect(result).toContain('[REDACTED]');
  });

  it('redacts credential URLs and bearer tokens', () => {
    const result = redactSecrets(
      'connect postgresql://user:supersecret@127.0.0.1:5432/db with Bearer abcdefghijklmnop and x-api-key=1234567890',
      env,
    );
    expect(result).not.toContain('supersecret@');
    expect(result).not.toContain('abcdefghijklmnop');
    expect(result).not.toContain('1234567890');
  });

  it('leaves public values untouched', () => {
    expect(redactSecrets('service orchestai is ok, token abc', env)).toBe('service orchestai is ok, token abc');
  });

  it('redacts nested objects and secret-named keys', () => {
    const result = redactValue(
      {
        headers: { authorization: 'Bearer abcdefghijklmnop', other: 'ok' },
        apiKey: 'raw-value',
        nested: [{ text: 'key sk-ant-super-secret-value' }],
        count: 3,
      },
      env,
    );
    expect(result.headers.authorization).toBe('Bearer [REDACTED]');
    expect(result.headers.other).toBe('ok');
    expect(result.apiKey).toBe('[REDACTED]');
    expect(result.nested[0].text).not.toContain('sk-ant-super-secret-value');
    expect(result.count).toBe(3);
  });
});
