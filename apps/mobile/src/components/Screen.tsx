import { useMemo, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ThemeTokens } from '../theme/palette';
import { useTheme } from '../theme/use-theme';

export function Screen({
  children,
  scroll = false,
  style,
  contentContainerStyle,
  edges = ['top'],
}: {
  children: ReactNode;
  scroll?: boolean;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  edges?: ('top' | 'bottom' | 'left' | 'right')[];
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  if (scroll) {
    return (
      <SafeAreaView style={[styles.flex, style]} edges={edges}>
        <ScrollView
          contentContainerStyle={[styles.scrollContent, contentContainerStyle]}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView style={[styles.flex, style]} edges={edges}>
      <View style={styles.flex}>{children}</View>
    </SafeAreaView>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    flex: {
      flex: 1,
      backgroundColor: t.bgCanvas,
    },
    scrollContent: {
      padding: t.space[4],
      gap: t.space[3],
    },
  });
