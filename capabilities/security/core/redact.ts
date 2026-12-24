export const REDACTED = '[redacted]';

const TOKEN_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[\w-]{16,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bxox[abeoprs]-[\w-]{10,}/g,
  /\bAIza[\w-]{30,}/g,
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)[-_][\w-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
];
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi;
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi;
const ASSIGNMENT = /\b([\w-]*(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)(?!\[redacted\])[^\s"',;&]{4,}/gi;

function redactTokens(text: string): string {
  return TOKEN_PATTERNS.reduce((out, pattern) => out.replace(pattern, REDACTED), text)
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`);
}

export function redactText(text: string): string {
  return redactTokens(text).replace(ASSIGNMENT, `$1${REDACTED}`);
}

/** Last gate before a file is written: true when a known credential shape is still in the text. */
export function holdsSecret(text: string): boolean {
  return TOKEN_PATTERNS.some(pattern => new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text));
}
