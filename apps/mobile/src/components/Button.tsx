import { useMemo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { ThemeTokens } from '../theme/palette';
import { useTheme } from '../theme/use-theme';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export function Button({
  children,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  icon,
  style,
}: {
  children: ReactNode;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const isDisabled = disabled || loading;

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.base,
        styles[variant],
        styles[size],
        pressed && !isDisabled ? styles.pressed : null,
        isDisabled ? styles.disabled : null,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          size="small"
          color={variant === 'primary' || variant === 'danger' ? t.fgOnAccent : t.accent}
        />
      ) : (
        icon
      )}
      <Text
        style={[
          styles.label,
          size === 'sm' ? styles.labelSm : null,
          variant === 'primary' || variant === 'danger'
            ? styles.labelOnSolid
            : variant === 'ghost'
              ? styles.labelGhost
              : styles.labelSecondary,
        ]}
        numberOfLines={1}
      >
        {children}
      </Text>
    </Pressable>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    base: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: t.space[2],
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    sm: {
      minHeight: 34,
      paddingHorizontal: t.space[3],
      paddingVertical: 6,
    },
    md: {
      minHeight: 42,
      paddingHorizontal: t.space[4],
      paddingVertical: 10,
    },
    lg: {
      minHeight: 48,
      paddingHorizontal: t.space[5],
      paddingVertical: 12,
    },
    primary: {
      backgroundColor: t.accent,
      borderColor: t.accent,
    },
    secondary: {
      backgroundColor: t.bgCard,
      borderColor: t.borderStrong,
    },
    ghost: {
      backgroundColor: 'transparent',
      borderColor: 'transparent',
    },
    danger: {
      backgroundColor: t.danger,
      borderColor: t.danger,
    },
    pressed: {
      opacity: 0.85,
    },
    disabled: {
      opacity: 0.5,
    },
    label: {
      fontSize: t.type.body.fontSize,
      fontWeight: '600',
    },
    labelSm: {
      fontSize: t.type.meta.fontSize,
    },
    labelOnSolid: {
      color: t.fgOnAccent,
    },
    labelSecondary: {
      color: t.fgPrimary,
    },
    labelGhost: {
      color: t.accent,
    },
  });
