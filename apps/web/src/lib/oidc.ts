export type OidcErrorCode =
  | 'OIDC_STATE'
  | 'OIDC_DENIED'
  | 'OIDC_ACCESS_DENIED'
  | 'OIDC_UNAVAILABLE'
  | 'OIDC_SUBJECT'
  | 'OIDC_AUDIENCE'
  | 'OIDC_EMAIL_CONFLICT'
  | 'OIDC_EMAIL_INVALID'
  | 'OIDC_IDENTITY_TAKEN'
  | 'OIDC_IDENTITY_EXISTS'
  | 'OIDC_BIND_SESSION'
  | 'RATE_LIMITED';

export const OIDC_ERROR_MESSAGES: Record<OidcErrorCode, string> = {
  OIDC_STATE: '统一账号登录状态已失效，请重新发起登录。',
  OIDC_ACCESS_DENIED: '无权限，仅限已绑定的账号登录。',
  OIDC_DENIED: '已取消或被拒绝统一账号授权。',
  OIDC_UNAVAILABLE: '统一账号服务暂时不可用，请稍后再试。',
  OIDC_SUBJECT: '统一账号返回的身份标识异常，无法完成验证。',
  OIDC_AUDIENCE: '统一账号令牌受众校验失败，请联系管理员检查配置。',
  OIDC_EMAIL_CONFLICT: '该邮箱已在本地注册，请先用原邮箱密码登录后前往设置页绑定统一账号。',
  OIDC_EMAIL_INVALID: '统一账号返回的邮箱格式无效，无法完成登录。',
  OIDC_IDENTITY_TAKEN: '该统一账号已绑定到其他用户。',
  OIDC_IDENTITY_EXISTS: '当前账号已绑定过统一账号。',
  OIDC_BIND_SESSION: '绑定会话已过期，请重新登录后再绑定统一账号。',
  RATE_LIMITED: '登录请求过于频繁，请稍后再试。',
};

export function getOidcErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  const trimmed = code.trim();
  if (!trimmed) return null;
  if (trimmed in OIDC_ERROR_MESSAGES) {
    return OIDC_ERROR_MESSAGES[trimmed as OidcErrorCode];
  }
  return '统一账号登录未能完成，请稍后重试。';
}

export function sanitizeReturnPath(raw: string | null | undefined): string {
  if (!raw) return '/';
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 512 ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.startsWith('/api/auth/oidc')
  ) {
    return '/';
  }
  return trimmed;
}

export function buildOidcStartUrl(mode: 'login' | 'bind', returnTo?: string | null): string {
  const safeReturn = sanitizeReturnPath(returnTo ?? (mode === 'bind' ? '/settings' : '/'));
  const base = mode === 'bind' ? '/api/auth/oidc/bind/start' : '/api/auth/oidc/start';
  const params = new URLSearchParams({ return: safeReturn });
  return `${base}?${params.toString()}`;
}
