export function normalizeBasePath(value: string | undefined): string {
  const segments = (value ?? '').trim().split('/').filter(Boolean);

  if (segments.some((segment) => !/^[A-Za-z0-9._-]+$/.test(segment) || segment === '.' || segment === '..')) {
    throw new Error('VITE_BASE_PATH must be a pathname such as /WoldFlowr/.');
  }

  return segments.length === 0 ? '/' : `/${segments.join('/')}/`;
}
