import { Spinner } from './Spinner.js';
import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ThemeTokens } from '../theme/palette.js';
import { useTheme } from '../theme/use-theme.js';

export function Loading({ label }: { label?: string }) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  return (
    <View style={styles.wrap}>
      <Spinner color={t.accent} />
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
