import { useMemo } from 'react';
import { Pressable, View, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import type { ThemeTokens } from '../theme/palette.js';
import { useTheme } from '../theme/use-theme.js';

export function Chip({
  label,
  selected = false,
  tone = 'default',
  onPress,
  style,
}: {
  label: string;
  selected?: boolean;
  tone?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);

  const content = (
    <Text
      style={[
        styles.label,
        selected ? styles.labelSelected : null,
        !selected && tone === 'accent' ? styles.labelAccent : null,
        !selected && tone === 'success' ? styles.labelSuccess : null,
        !selected && tone === 'warning' ? styles.labelWarning : null,
        !selected && tone === 'danger' ? styles.labelDanger : null,
      ]}
      numberOfLines={1}
    >
      {label}
    </Text>
  );

  const boxStyle = [
    styles.base,
    selected ? styles.selected : null,
    !selected && tone === 'accent' ? styles.accent : null,
    !selected && tone === 'success' ? styles.success : null,
    !selected && tone === 'warning' ? styles.warning : null,
    !selected && tone === 'danger' ? styles.danger : null,
    style,
  ];

  if (!onPress) {
    return (
      <View style={boxStyle}>
        {content}
      </View>
    );
  }

  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} hitSlop={3} onPress={onPress} style={({ pressed }) => [boxStyle, pressed ? styles.pressed : null]}>
      {content}
    </Pressable>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    base: {
      paddingHorizontal: t.space[3],
      paddingVertical: 6,
      borderRadius: t.radius.sm + 2,
      backgroundColor: t.bgSubtle,
      borderWidth: 1,
      borderColor: t.border,
      alignSelf: 'flex-start',
    },
    selected: {
      backgroundColor: t.accent,
      borderColor: t.accent,
    },
    accent: {
      backgroundColor: t.accentSoft,
      borderColor: t.accentBorder,
    },
    success: {
      backgroundColor: t.successSoft,
      borderColor: t.successBorder,
    },
    warning: {
      backgroundColor: t.warningSoft,
      borderColor: t.warningBorder,
    },
    danger: {
      backgroundColor: t.dangerSoft,
      borderColor: t.dangerBorder,
    },
    pressed: {
      opacity: 0.78,
    },
    label: {
      fontSize: t.type.caption.fontSize + 1,
      fontWeight: '500',
      color: t.fgSecondary,
    },
    labelSelected: {
      color: t.fgOnAccent,
      fontWeight: '600',
    },
    labelAccent: {
      color: t.accent,
    },
    labelSuccess: {
      color: t.success,
    },
    labelWarning: {
      color: t.warning,
    },
    labelDanger: {
      color: t.danger,
    },
  });
