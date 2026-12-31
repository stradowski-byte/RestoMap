export function redactSensitiveText(input: string): string {
  return input
    .replace(/AIza[0-9A-Za-z_-]{15,}/g, '[REDACTED_GOOGLE_KEY]')
    .replace(/ya29\.[0-9A-Za-z_-]+/g, '[REDACTED_OAUTH_TOKEN]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/(Authorization:\s*[^\r\n]+)/gi, 'Authorization: [REDACTED]')
    .replace(/((?:api[_-]?key|token|secret)=)[^&\s"'`]+/gi, '$1[REDACTED]');
}
