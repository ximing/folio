import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { RSRoot } from '@rabjs/react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ToastHost } from '../src/components/ToastHost';
import { UpdateHost } from '../src/features/settings/UpdateHost';
import { appUpdateService } from '../src/services/app-update.service';
import { authService } from '../src/services/auth.service';
import { registerMobileServices } from '../src/services/register';
import { themeService } from '../src/theme/theme.service';
import { useTheme } from '../src/theme/use-theme';

registerMobileServices();

function RootShell() {
  const t = useTheme();

  useEffect(() => {
    themeService().start();
    authService().start();
    appUpdateService().start();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style={t.scheme === 'dark' ? 'light' : 'dark'} />
      <View style={[styles.root, { backgroundColor: t.bgCanvas }]}>
        <Stack
          screenOptions={{
            headerBackTitle: '返回',
            headerStyle: { backgroundColor: t.bgCanvas },
            headerTintColor: t.fgPrimary,
            headerShadowVisible: false,
            headerTitleStyle: { color: t.fgPrimary, fontWeight: '600' },
            contentStyle: { backgroundColor: t.bgCanvas },
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="login" options={{ headerShown: false }} />
          <Stack.Screen name="register" options={{ title: '注册账号' }} />
          <Stack.Screen name="auth/callback" options={{ headerShown: false }} />
          <Stack.Screen name="book/[id]" options={{ title: '书籍详情' }} />
          <Stack.Screen
            name="reader/[id]"
            options={{ headerShown: false, animation: 'fade' }}
          />
        </Stack>
        <UpdateHost />
        <ToastHost />
      </View>
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <RSRoot>
        <RootShell />
      </RSRoot>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
