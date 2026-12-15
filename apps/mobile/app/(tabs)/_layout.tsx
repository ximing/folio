import { Tabs } from 'expo-router';
import { BookOpen, Compass, Settings } from 'lucide-react-native';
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
          tabBarInactiveTintColor: t.fgSecondary,
          tabBarLabelStyle: {
            fontSize: t.type.caption.fontSize,
            fontWeight: '600',
          },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: '书库',
            tabBarIcon: ({ color, size }) => <BookOpen size={size ?? 21} color={color} />,
          }}
        />
        <Tabs.Screen
          name="discover"
          options={{
            title: '同步',
            tabBarIcon: ({ color, size }) => <Compass size={size ?? 21} color={color} />,
          }}
        />
        <Tabs.Screen
          name="me"
          options={{
            title: '设置',
            tabBarIcon: ({ color, size }) => <Settings size={size ?? 21} color={color} />,
          }}
        />
      </Tabs>
    </RequireAuth>
  );
}
