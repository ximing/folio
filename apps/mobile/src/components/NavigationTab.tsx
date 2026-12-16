import { BookOpen, Compass, Settings } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/use-theme.js';

const icons = { 书库: BookOpen, 同步: Compass, 设置: Settings };

export function NavigationTab({ title, focused }: { title: keyof typeof icons; focused: boolean }) {
  const t = useTheme();
  const Icon = icons[title];
  const color = focused ? t.accent : t.fgSecondary;
  return (
    <View style={styles.container}>
      <View style={[styles.icon, focused && { backgroundColor: t.accentSoft }]}>
        <Icon size={21} strokeWidth={focused ? 2 : 1.6} color={color} />
      </View>
      <Text style={[t.type.caption, { fontWeight: focused ? '700' : '500', color }]}>{title}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', gap: 2 },
  icon: { width: 50, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
});
