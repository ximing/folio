import { Tabs } from 'expo-router';
import { NavigationTab } from '../../src/components/NavigationTab.js';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RequireAuth } from '../../src/components/RequireAuth.js';
import { useTheme } from '../../src/theme/use-theme.js';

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
            height: 60 + tabPad,
          },
          tabBarShowLabel: false,
          tabBarIconStyle: { width: '100%', height: 52 },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: '书库',
            tabBarAccessibilityLabel: '书库',
            tabBarIcon: ({ focused }) => <NavigationTab title="书库" focused={focused} />,
          }}
        />
        <Tabs.Screen
          name="discover"
          options={{
            title: '同步',
            tabBarAccessibilityLabel: '同步',
            tabBarIcon: ({ focused }) => <NavigationTab title="同步" focused={focused} />,
          }}
        />
        <Tabs.Screen
          name="me"
          options={{
            title: '设置',
            tabBarAccessibilityLabel: '设置',
            tabBarIcon: ({ focused }) => <NavigationTab title="设置" focused={focused} />,
          }}
        />
      </Tabs>
    </RequireAuth>
  );
}
