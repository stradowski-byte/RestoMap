const STORAGE_KEY = 'menumapa.google_maps_api_key';

export function getSavedMapsApiKey(): string {
  try {
    return (window.localStorage.getItem(STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function getEffectiveMapsApiKey(): string {
  return getSavedMapsApiKey();
}

export function saveMapsApiKey(rawKey: string): string {
  const cleaned = rawKey.trim();
  try {
    if (cleaned) {
      window.localStorage.setItem(STORAGE_KEY, cleaned);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // localStorage may be unavailable in restricted contexts
  }
  return cleaned;
}

export function clearMapsApiKey(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function validateMapsApiKeyInput(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) {
    return 'Wklej swój klucz API Google Maps.';
  }
  if (/\s/.test(cleaned)) {
    return 'Klucz API nie może zawierać spacji.';
  }
  if (cleaned.length < 20) {
    return 'Podany ciąg wygląda na zbyt krótki jak na klucz Google Maps API.';
  }
  return null;
}

export function maskApiKey(key: string): string {
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 6)}••••••${key.slice(-4)}`;
}
