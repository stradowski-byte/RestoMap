const RAW_API_BASE = (import.meta.env.VITE_PARSER_API_BASE || '').trim();
const API_BASE = RAW_API_BASE.replace(/\/+$/, '');

export function getApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE ? `${API_BASE}${normalizedPath}` : normalizedPath;
}

export function hasExternalParserApi(): boolean {
  return API_BASE.length > 0;
}

export function isJsonResponse(res: Response): boolean {
  const contentType = res.headers.get('content-type') || '';
  return contentType.includes('application/json');
}
