import type { ReactNode } from 'react';
import { Redirect } from 'expo-router';
import { useAuth } from '../services/auth.service';
import { Loading } from './Loading';

export function RequireAuth({ children }: { children: ReactNode }) {
  const auth = useAuth();
  if (!auth.ready) return <Loading label="正在加载..." />;
  if (!auth.user) return <Redirect href="/login" />;
  return <>{children}</>;
}
