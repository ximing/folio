import { Bookplate } from '../../components/Bookplate.js';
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
import { Redirect, router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '../../components/Button.js';
import { toast } from '../../components/toast.js';
import { humanError } from '../../lib/errors.js';
import { useAuth } from '../../services/auth.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export function RegisterScreen() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const auth = useAuth();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (auth.ready && auth.user) {
    return <Redirect href="/(tabs)" />;
  }

  if (auth.oidcChecked && !auth.registrationEnabled) {
    return <Redirect href="/login" />;
  }

  const handleRegister = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      toast('请输入邮箱和密码');
      return;
    }
    if (password.length < 8) {
      toast('密码至少需要 8 位字符');
      return;
    }
    if (password !== confirmPassword) {
      toast('两次输入的密码不一致');
      return;
    }
    setSubmitting(true);
    try {
      await auth.register({
        email: cleanEmail,
        password,
        displayName: displayName.trim() || undefined,
      });
      toast('注册成功');
      router.replace('/(tabs)');
    } catch (err) {
      toast(humanError(err, '注册失败'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            <Bookplate />
            <Text style={styles.title}>创建账号</Text>
            <Text style={styles.subtitle}>服务器：{auth.serverUrl}</Text>

            <View style={styles.field}>
              <Text style={styles.label}>昵称（可选）</Text>
              <Field
                value={displayName}
                onChangeText={setDisplayName}
                placeholder="你的称呼"
                placeholderTextColor={t.fgTertiary}
                style={styles.input}
              />
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>邮箱</Text>
              <Field
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                placeholder="you@example.com"
                placeholderTextColor={t.fgTertiary}
                style={styles.input}
              />
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>密码（至少 8 位）</Text>
              <Field
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                placeholder="设置登录密码"
                placeholderTextColor={t.fgTertiary}
                style={styles.input}
              />
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>确认密码</Text>
              <Field
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                secureTextEntry
                placeholder="再次输入密码"
                placeholderTextColor={t.fgTertiary}
                style={styles.input}
                onSubmitEditing={() => void handleRegister()}
              />
            </View>

            <Button size="lg" loading={submitting} onPress={() => void handleRegister()}>
              注册并进入书库
            </Button>

            <View style={styles.footerRow}>
              <Text style={styles.muted}>已有账号？</Text>
              <Pressable onPress={() => router.replace('/login')}>
                <Text style={styles.link}>返回登录</Text>
              </Pressable>
            </View>
          </View>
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
      flexGrow: 1,
      justifyContent: 'center',
    },
    card: {
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[5],
      gap: t.space[4],
    },
    title: {
      fontSize: t.type.title.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    subtitle: {
      fontSize: t.type.caption.fontSize,
      color: t.fgTertiary,
      marginTop: -t.space[2],
    },
    field: {
      gap: 6,
    },
    label: {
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
    footerRow: {
      flexDirection: 'row',
      justifyContent: 'center',
      gap: 6,
    },
    muted: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
    link: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '600',
      color: t.accent,
    },
  });
