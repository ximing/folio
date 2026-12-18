import { StackHeader } from '../src/components/StackHeader.js';
import { useEffect } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import * as NavigationBar from 'expo-navigation-bar';
import { Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { RSRoot } from '@rabjs/react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ToastHost } from '../src/components/ToastHost.js';
import { UpdateHost } from '../src/features/settings/UpdateHost.js';
import { appUpdateService } from '../src/services/app-update.service.js';
import { authService } from '../src/services/auth.service.js';
import { registerMobileServices } from '../src/services/register.js';
import { themeService } from '../src/theme/theme.service.js';
import { useTheme } from '../src/theme/use-theme.js';

registerMobileServices();

function RootShell() {
  const t = useTheme();
  const pathname = usePathname();
  useEffect(() => {
    if (Platform.OS === 'android' && !pathname.startsWith('/reader/')) {
      void NavigationBar.setButtonStyleAsync(t.scheme === 'dark' ? 'light' : 'dark').catch(() => {});
    }
  }, [pathname, t.scheme]);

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
            header: ({ route, options }) => (
              <StackHeader title={options.title || 'Folio'} guest={route.name === 'register'} />
            ),
            contentStyle: { backgroundColor: t.bgCanvas },
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="login" options={{ headerShown: false }} />
          <Stack.Screen name="register" options={{ title: '注册账号' }} />
          <Stack.Screen name="auth/callback" options={{ headerShown: false }} />
          <Stack.Screen name="book/[id]" options={{ title: '书籍详情' }} />
          <Stack.Screen name="reading/index" options={{ title: '我的阅读' }} />
          <Stack.Screen name="characters/[bookId]" options={{ title: '人物关系' }} />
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
