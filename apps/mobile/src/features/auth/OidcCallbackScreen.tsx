import { Spinner } from '../../components/Spinner.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Button } from '../../components/Button.js';
import { humanError } from '../../lib/errors.js';
import { authService } from '../../services/auth.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export function OidcCallbackScreen() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const params = useLocalSearchParams<{ code?: string; oidc_error?: string }>();
  const [error, setError] = useState<string | null>(null);
  const handledRef = useRef(false);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    const oidcError = typeof params.oidc_error === 'string' ? params.oidc_error : undefined;
    if (oidcError) {
      setError(`统一账号授权失败：${oidcError}`);
      return;
    }
    const code = typeof params.code === 'string' ? params.code : undefined;
    if (!code) {
      setError('回调参数缺少授权码');
      return;
    }
    void authService()
      .exchangeOidcCode(code)
      .then(() => {
        router.replace('/(tabs)');
      })
      .catch((err) => {
        setError(humanError(err, '统一账号登录失败'));
      });
  }, [params.code, params.oidc_error]);

  return (
    <View style={styles.wrap}>
      {error ? (
        <>
          <Text style={styles.title}>登录未能完成</Text>
          <Text style={styles.message}>{error}</Text>
          <Button onPress={() => router.replace('/login')}>返回登录页</Button>
        </>
      ) : (
        <>
          <Spinner color={t.accent} />
          <Text style={styles.message}>正在完成统一账号登录...</Text>
        </>
      )}
    </View>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    wrap: {
      flex: 1,
      backgroundColor: t.bgCanvas,
      alignItems: 'center',
      justifyContent: 'center',
      padding: t.space[6],
      gap: t.space[4],
    },
    title: {
      fontSize: t.type.title.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    message: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
      textAlign: 'center',
    },
  });
