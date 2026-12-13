import { Tabs } from 'expo-router';
import { BookOpen, Compass, User } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RequireAuth } from '../../src/components/RequireAuth';
import { useTheme } from '../../src/theme/use-theme';

export default function TabsLayout() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const tabPad = Math.max(insets.bottom, t.space[3]);

  return (
    <RequireAuth>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarHideOnKeyboard: true,
          tabBarStyle: {
            backgroundColor: t.bgCard,
            borderTopColor: t.border,
            paddingTop: t.space[1],
            paddingBottom: tabPad,
            height: 52 + tabPad,
          },
          tabBarActiveTintColor: t.accent,
          tabBarInactiveTintColor: t.fgTertiary,
          tabBarLabelStyle: {
            fontSize: t.type.caption.fontSize,
            fontWeight: '600',
          },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: '书架',
            tabBarIcon: ({ color, size }) => <BookOpen size={size ?? 21} color={color} />,
          }}
        />
        <Tabs.Screen
          name="discover"
          options={{
            title: '书源',
            tabBarIcon: ({ color, size }) => <Compass size={size ?? 21} color={color} />,
          }}
        />
        <Tabs.Screen
          name="me"
          options={{
            title: '我的',
            tabBarIcon: ({ color, size }) => <User size={size ?? 21} color={color} />,
          }}
        />
      </Tabs>
    </RequireAuth>
  );
}
