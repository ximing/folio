import { ApiError } from '@folio/api-client';

export function isOfflineError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 0 || err.code === 'NETWORK_ERROR');
}

export function humanError(err: unknown, fallback = '操作失败，请稍后重试'): string {
  if (err instanceof ApiError) {
    if (err.status === 0 || err.code === 'NETWORK_ERROR') {
      return '无法连接服务器，请检查网络或服务器地址';
    }
    if (err.status === 401) {
      return err.message || '登录已过期，请重新登录';
    }
    return err.message || fallback;
  }
  if (err instanceof Error && err.message.trim() !== '') {
    return err.message;
  }
  return fallback;
}
