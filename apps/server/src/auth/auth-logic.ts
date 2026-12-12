export type AuthMode = 'cookie' | 'bearer';

export function authModeFromOrigin(origin: string | undefined, webOrigin: string): AuthMode {
  if (!origin) return 'bearer';
  return origin.replace(/\/$/, '') === webOrigin.replace(/\/$/, '') ? 'cookie' : 'bearer';
}
