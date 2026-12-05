export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export function validateBaseUrl(value: string): { valid: boolean; message?: string; origin?: string } {
  const normalized = normalizeBaseUrl(value);
  if (!normalized) return { valid: false, message: 'Base URL is required.' };
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return { valid: false, message: 'Base URL must be a complete URL.' };
  }
  const localHttp =
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !localHttp) {
    return { valid: false, message: 'Use HTTPS, or HTTP only for localhost/127.0.0.1.' };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { valid: false, message: 'Base URL cannot contain credentials, query parameters, or fragments.' };
  }
  return { valid: true, origin: url.origin };
}

export function hostPermissionPattern(baseUrl: string): string {
  const url = new URL(normalizeBaseUrl(baseUrl));
  return `${url.protocol}//${url.host}/*`;
}
