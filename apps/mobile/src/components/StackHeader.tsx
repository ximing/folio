import { router } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '../theme/use-theme.js';

export function StackHeader({ title, guest }: { title: string; guest: boolean }) {
  const t = useTheme();
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(guest ? '/login' : '/(tabs)');
  };
  return (
    <SafeAreaView edges={['top']} style={{ backgroundColor: t.bgCanvas }}>
      <View style={styles.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={goBack}
          style={({ pressed }) => [styles.back, pressed && { backgroundColor: t.bgHover }]}>
          <ChevronLeft size={24} color={t.accent} />
        </Pressable>
        <Text numberOfLines={1} accessibilityRole="header"
          style={[styles.title, t.type.title, { color: t.fgPrimary }]}>
          {title}
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: 'center', flexDirection: 'row', minHeight: 54, paddingHorizontal: 8 },
  title: { flex: 1, marginRight: 44, textAlign: 'center', fontFamily: 'serif', fontWeight: '700' },
  back: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
