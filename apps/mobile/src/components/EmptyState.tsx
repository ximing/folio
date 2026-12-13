import { useMemo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ThemeTokens } from '../theme/palette';
import { useTheme } from '../theme/use-theme';

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  return (
    <View style={styles.wrap}>
      {icon ? <View style={styles.icon}>{icon}</View> : null}
      <Text style={styles.title}>{title}</Text>
      {description ? <Text style={styles.description}>{description}</Text> : null}
      {action ? <View style={styles.action}>{action}</View> : null}
    </View>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    wrap: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: t.space[12],
      paddingHorizontal: t.space[6],
      gap: t.space[2],
    },
    icon: {
      marginBottom: t.space[2],
    },
    title: {
      fontSize: t.type.body.fontSize + 1,
      fontWeight: '600',
      color: t.fgPrimary,
      textAlign: 'center',
    },
    description: {
      fontSize: t.type.meta.fontSize,
      lineHeight: t.type.meta.lineHeight,
      color: t.fgSecondary,
      textAlign: 'center',
    },
    action: {
      marginTop: t.space[3],
    },
  });
