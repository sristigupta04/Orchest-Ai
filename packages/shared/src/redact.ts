/** Secret redaction helpers used by loggers and error reporting. */

const SECRET_NAME_PATTERN = /(SECRET|PASSWORD|PASS|TOKEN|API_KEY|APIKEY|CREDENTIAL|PRIVATE)/i;
const URL_WITH_CREDENTIALS = /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+:[^/@\s]+@/i;

function isSecretEnvEntry(key: string, value: string): boolean {
  if (value.length < 6) return false;
  if (SECRET_NAME_PATTERN.test(key)) return true;
  return URL_WITH_CREDENTIALS.test(value);
}

export function redactSecrets(
  input: string,
  env: Record<string, string | undefined> = process.env,
  extraSecrets: string[] = [],
): string {
  let output = input;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string') continue;
    if (!isSecretEnvEntry(key, value)) continue;
    if (!output.includes(value)) continue;
    output = output.split(value).join('[REDACTED]');
  }
  output = output.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  output = output.replace(/((?:x-api-key|api[_-]?key)["'\s:=]+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  output = output.replace(/(tvly-[A-Za-z0-9_-]+)/g, '[REDACTED]');
  output = output.replace(/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]');
  output = output.replace(/\b(gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[REDACTED]');
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6 && output.includes(secret)) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  return output;
}

export function redactValue<T>(value: T, env: Record<string, string | undefined> = process.env): T {
  if (typeof value === 'string') return redactSecrets(value, env) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => redactValue(item, env)) as unknown as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_NAME_PATTERN.test(key) && typeof item === 'string') {
        output[key] = '[REDACTED]';
      } else {
        output[key] = redactValue(item, env);
      }
    }
    return output as T;
  }
  return value;
}
