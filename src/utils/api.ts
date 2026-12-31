import { getCloudflareSettings, isPreviewOrLocalHost } from './cloudflareSettings';

export function getApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const { workerUrl } = getCloudflareSettings();
  if (workerUrl) {
    return `${workerUrl}${normalizedPath}`;
  }
  return normalizedPath;
}

export function buildParserHeaders(json = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  const { workerUrl, authToken } = getCloudflareSettings();
  if (workerUrl && authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  return headers;
}

export function hasConfiguredParserBackend(): boolean {
  const { workerUrl } = getCloudflareSettings();
  return Boolean(workerUrl) || isPreviewOrLocalHost();
}

export function isJsonResponse(res: Response): boolean {
  const contentType = res.headers.get('content-type') || '';
  return contentType.includes('application/json');
}
