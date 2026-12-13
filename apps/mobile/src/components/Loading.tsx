import { useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { ThemeTokens } from '../theme/palette';
import { useTheme } from '../theme/use-theme';

export function Loading({ label }: { label?: string }) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  return (
    <View style={styles.wrap}>
      <ActivityIndicator size="small" color={t.accent} />
      {label ? <Text style={styles.label}>{label}</Text> : null}
    </View>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    wrap: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: t.bgCanvas,
      gap: t.space[2],
      padding: t.space[6],
    },
    label: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
  });
