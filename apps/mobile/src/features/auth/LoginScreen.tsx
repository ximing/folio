import { Bookplate, RiverWash } from '../../components/Bookplate.js';
import { Field } from '../../components/Field.js';
import { useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Linking from 'expo-linking';
import { Redirect, router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { ChevronDown, ChevronUp, KeyRound, ShieldCheck } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '../../components/Button.js';
import { toast } from '../../components/toast.js';
import { client } from '../../lib/api.js';
import { humanError } from '../../lib/errors.js';
import { useAuth } from '../../services/auth.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { ServerUrlSection } from './ServerUrlSection.js';

WebBrowser.maybeCompleteAuthSession();

const OIDC_REDIRECT_URI = 'folio://auth/callback';

export function LoginScreen() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const auth = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [oidcLoading, setOidcLoading] = useState(false);

  const [showPat, setShowPat] = useState(false);
  const [patToken, setPatToken] = useState('');
  const [patSubmitting, setPatSubmitting] = useState(false);

  if (auth.ready && auth.user) {
    return <Redirect href="/(tabs)" />;
  }

  const handleLogin = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      toast('请输入邮箱和密码');
      return;
    }
    setSubmitting(true);
    try {
      await auth.login({ email: cleanEmail, password });
      router.replace('/(tabs)');
    } catch (err) {
      toast(humanError(err, '登录失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOidcLogin = async () => {
    setOidcLoading(true);
    try {
      const startUrl = client.getOidcMobileStartUrl();
      const result = await WebBrowser.openAuthSessionAsync(startUrl, OIDC_REDIRECT_URI);
      if (result.type !== 'success' || !result.url) {
        return;
      }
      const parsed = Linking.parse(result.url);
      const oidcError =
        typeof parsed.queryParams?.oidc_error === 'string'
          ? parsed.queryParams.oidc_error
          : undefined;
      if (oidcError) {
        toast(`统一账号登录失败：${oidcError}`);
        return;
      }
      const code =
        typeof parsed.queryParams?.code === 'string' ? parsed.queryParams.code : undefined;
      if (!code) {
        toast('未获取到授权码，请重试');
        return;
      }
      await auth.exchangeOidcCode(code);
      router.replace('/(tabs)');
    } catch (err) {
      toast(humanError(err, '统一账号登录失败'));
    } finally {
      setOidcLoading(false);
    }
  };

  const handlePatLogin = async () => {
    const token = patToken.trim();
    if (!token) {
      toast('请输入访问令牌');
      return;
    }
    setPatSubmitting(true);
    try {
      await auth.loginWithPat(token);
      router.replace('/(tabs)');
    } catch (err) {
      toast(humanError(err, '令牌验证失败'));
    } finally {
      setPatSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.brand}>
            <RiverWash />
            <Bookplate large />
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>登录书库</Text>
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>邮箱</Text>
              <Field
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                placeholder="you@example.com"
                placeholderTextColor={t.fgTertiary}
                style={styles.input}
                returnKeyType="next"
              />
            </View>
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>密码</Text>
              <Field
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                placeholder="输入登录密码"
                placeholderTextColor={t.fgTertiary}
                style={styles.input}
                returnKeyType="done"
                onSubmitEditing={() => void handleLogin()}
              />
            </View>

            <Button size="lg" loading={submitting} onPress={() => void handleLogin()}>
              登录
            </Button>

            {auth.oidcEnabled ? (
              <>
                <View style={styles.dividerRow}>
                  <View style={styles.dividerLine} />
                  <Text style={styles.dividerText}>或</Text>
                  <View style={styles.dividerLine} />
                </View>
                <Button
                  variant="secondary"
                  size="lg"
                  loading={oidcLoading}
                  icon={<ShieldCheck size={18} color={t.accent} />}
                  onPress={() => void handleOidcLogin()}
                >
                  统一账号登录
                </Button>
              </>
            ) : null}

            {auth.registrationEnabled && (
              <View style={styles.registerRow}>
                <Text style={styles.mutedText}>还没有账号？</Text>
                <Pressable onPress={() => router.push('/register')}>
                  <Text style={styles.linkText}>注册新账号</Text>
                </Pressable>
              </View>
            )}
          </View>

          <View style={styles.patCard}>
            <Pressable onPress={() => setShowPat((v) => !v)} style={styles.patHeader}>
              <View style={styles.patHeaderLeft}>
                <KeyRound size={16} color={t.fgSecondary} />
                <Text style={styles.patTitle}>使用个人访问令牌</Text>
              </View>
              {showPat ? (
                <ChevronUp size={18} color={t.fgSecondary} />
              ) : (
                <ChevronDown size={18} color={t.fgSecondary} />
              )}
            </Pressable>
            {showPat ? (
              <View style={styles.patBody}>
                <Field
                  value={patToken}
                  onChangeText={setPatToken}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  placeholder="flo_..."
                  placeholderTextColor={t.fgTertiary}
                  style={styles.input}
                />
                <Button
                  variant="secondary"
                  loading={patSubmitting}
                  onPress={() => void handlePatLogin()}
                >
                  使用令牌登录
                </Button>
              </View>
            ) : null}
          </View>

          <ServerUrlSection />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    safe: {
      flex: 1,
      backgroundColor: t.bgCanvas,
    },
    flex: {
      flex: 1,
    },
    content: {
      padding: t.space[5],
      gap: t.space[4],
      justifyContent: 'center',
      flexGrow: 1,
    },
    brand: {
      minHeight: 122,
      borderRadius: t.radius.lg,
      backgroundColor: t.accentSoft,
      justifyContent: 'center',
      overflow: 'hidden',
      padding: t.space[5],
    },
    card: {
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[5],
      gap: t.space[4],
    },
    cardTitle: {
      fontSize: t.type.title.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    field: {
      gap: 6,
    },
    fieldLabel: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '500',
      color: t.fgSecondary,
    },
    input: {
      height: 44,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.borderStrong,
      backgroundColor: t.bgCanvas,
      paddingHorizontal: t.space[3],
      fontSize: t.type.body.fontSize,
      color: t.fgPrimary,
    },
    dividerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[3],
    },
    dividerLine: {
      flex: 1,
      height: 1,
      backgroundColor: t.border,
    },
    dividerText: {
      fontSize: t.type.caption.fontSize,
      color: t.fgTertiary,
    },
    registerRow: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 6,
    },
    mutedText: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
    linkText: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '600',
      color: t.accent,
    },
    patCard: {
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      overflow: 'hidden',
    },
    patHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: t.space[4],
      paddingVertical: t.space[3],
    },
    patHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
    },
    patTitle: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '500',
      color: t.fgPrimary,
    },
    patBody: {
      paddingHorizontal: t.space[4],
      paddingBottom: t.space[4],
      paddingTop: t.space[3],
      gap: t.space[3],
      borderTopWidth: 1,
      borderTopColor: t.border,
    },
  });
