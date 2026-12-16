import { useMemo, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ThemeTokens } from '../theme/palette.js';
import { useTheme } from '../theme/use-theme.js';

export function BottomSheet({
  visible,
  title,
  onClose,
  children,
  scrollable = true,
}: {
  visible: boolean;
  title?: string;
  onClose: () => void;
  children: ReactNode;
  scrollable?: boolean;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(t), [t]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.root}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, t.space[4]) }]}>
          <View style={styles.handle} />
          {title ? (
            <View style={styles.header}>
              <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={onClose} hitSlop={8} style={styles.closeBtn}>
                <X size={20} color={t.fgSecondary} />
              </Pressable>
            </View>
          ) : null}
          {scrollable ? (
            <ScrollView
              contentContainerStyle={styles.body}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={styles.body}>{children}</View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    root: {
      flex: 1,
      justifyContent: 'flex-end',
    },
    backdrop: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: t.overlay,
    },
    sheet: {
      maxHeight: '86%',
      backgroundColor: t.bgCard,
      borderTopLeftRadius: t.radius.xl,
      borderTopRightRadius: t.radius.xl,
      borderTopWidth: 1,
      borderColor: t.border,
      paddingTop: t.space[2],
    },
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: t.borderStrong,
      marginBottom: t.space[2],
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: t.space[4],
      paddingBottom: t.space[3],
      borderBottomWidth: 1,
      borderBottomColor: t.border,
    },
    title: {
      flex: 1,
      fontSize: t.type.title.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    closeBtn: {
      padding: t.space[1],
    },
    body: {
      padding: t.space[4],
      gap: t.space[3],
    },
  });
