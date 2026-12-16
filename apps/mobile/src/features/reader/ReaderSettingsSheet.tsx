import { PaperChoices } from './PaperChoices.js';
import { Toggle } from '../../components/Toggle.js';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BottomSheet } from '../../components/BottomSheet.js';
import { Button } from '../../components/Button.js';
import { Segments } from '../../components/Segments.js';
import {
  DEFAULT_READER_PREFS,
  READER_PREFS_BOUNDS,
  type ReaderPrefs,
} from '../../lib/reader-prefs.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export interface ReaderSettingsSheetProps {
  title?: string;
  visible: boolean;
  prefs: ReaderPrefs;
  onUpdatePrefs: (patch: Partial<ReaderPrefs>) => void;
  onResetPrefs: () => void;
  onClose: () => void;
}

export function ReaderSettingsSheet({
  visible,
  title = '阅读排版',
  prefs,
  onUpdatePrefs,
  onResetPrefs,
  onClose,
}: ReaderSettingsSheetProps) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const previewTheme = t.readerThemes[prefs.theme];

  return (
    <BottomSheet visible={visible} title={title} onClose={onClose}>
      <View
        style={[
          styles.previewBox,
          {
            backgroundColor: previewTheme.sheetBg,
            borderColor: previewTheme.border,
            paddingHorizontal: prefs.horizontalPadding,
          },
        ]}
      >
        <Text
          style={{
            color: previewTheme.text,
            fontSize: prefs.fontSize,
            lineHeight: Math.round(prefs.fontSize * prefs.lineHeight),
          }}
        >
          {'\u3000\u3000'}山风过林，竹影斜照。
        </Text>
        <Text style={{
          color: previewTheme.text,
          fontSize: prefs.fontSize,
          lineHeight: Math.round(prefs.fontSize * prefs.lineHeight),
          marginTop: prefs.paragraphSpacing,
        }}>
          {'\u3000\u3000'}江上晚舟归来，远山渐沉入暮色。
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>阅读模式</Text>
        <Segments
          label="阅读模式"
          value={prefs.mode}
          options={[{ value: 'scroll', label: '上下滚动' }, { value: 'page', label: '左右翻页' }]}
          onChange={(mode) => onUpdatePrefs({ mode })}
        />
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>主题配色</Text>
        <PaperChoices value={prefs.theme} onSelect={(theme) => onUpdatePrefs({ theme })} />
      </View>

      <StepperRow
        label="字号"
        value={`${prefs.fontSize} px`}
        canDec={prefs.fontSize > READER_PREFS_BOUNDS.fontSize.min}
        canInc={prefs.fontSize < READER_PREFS_BOUNDS.fontSize.max}
        onDec={() =>
          onUpdatePrefs({ fontSize: prefs.fontSize - READER_PREFS_BOUNDS.fontSize.step })
        }
        onInc={() =>
          onUpdatePrefs({ fontSize: prefs.fontSize + READER_PREFS_BOUNDS.fontSize.step })
        }
      />

      <StepperRow
        label="行距"
        value={prefs.lineHeight.toFixed(1)}
        canDec={prefs.lineHeight > READER_PREFS_BOUNDS.lineHeight.min}
        canInc={prefs.lineHeight < READER_PREFS_BOUNDS.lineHeight.max}
        onDec={() =>
          onUpdatePrefs({ lineHeight: prefs.lineHeight - READER_PREFS_BOUNDS.lineHeight.step })
        }
        onInc={() =>
          onUpdatePrefs({ lineHeight: prefs.lineHeight + READER_PREFS_BOUNDS.lineHeight.step })
        }
      />

      <StepperRow
        label="段间距"
        value={`${prefs.paragraphSpacing} px`}
        canDec={prefs.paragraphSpacing > READER_PREFS_BOUNDS.paragraphSpacing.min}
        canInc={prefs.paragraphSpacing < READER_PREFS_BOUNDS.paragraphSpacing.max}
        onDec={() =>
          onUpdatePrefs({
            paragraphSpacing: prefs.paragraphSpacing - READER_PREFS_BOUNDS.paragraphSpacing.step,
          })
        }
        onInc={() =>
          onUpdatePrefs({
            paragraphSpacing: prefs.paragraphSpacing + READER_PREFS_BOUNDS.paragraphSpacing.step,
          })
        }
      />

      <StepperRow
        label="页边距"
        value={`${prefs.horizontalPadding} px`}
        canDec={prefs.horizontalPadding > READER_PREFS_BOUNDS.horizontalPadding.min}
        canInc={prefs.horizontalPadding < READER_PREFS_BOUNDS.horizontalPadding.max}
        onDec={() =>
          onUpdatePrefs({
            horizontalPadding:
              prefs.horizontalPadding - READER_PREFS_BOUNDS.horizontalPadding.step,
          })
        }
        onInc={() =>
          onUpdatePrefs({
            horizontalPadding:
              prefs.horizontalPadding + READER_PREFS_BOUNDS.horizontalPadding.step,
          })
        }
      />

      <View style={styles.switchRow}>
        <Text style={styles.label}>阅读时保持屏幕常亮</Text>
        <Toggle
          label="阅读时保持屏幕常亮"
          value={prefs.keepAwake}
          onValueChange={(value) => onUpdatePrefs({ keepAwake: value })}
        />
      </View>

      <View style={styles.footer}>
        <Button
          variant="secondary"
          style={styles.footerBtn}
          disabled={
            prefs.theme === DEFAULT_READER_PREFS.theme &&
            prefs.mode === DEFAULT_READER_PREFS.mode &&
            prefs.fontSize === DEFAULT_READER_PREFS.fontSize &&
            prefs.lineHeight === DEFAULT_READER_PREFS.lineHeight &&
            prefs.paragraphSpacing === DEFAULT_READER_PREFS.paragraphSpacing &&
            prefs.horizontalPadding === DEFAULT_READER_PREFS.horizontalPadding &&
            prefs.keepAwake === DEFAULT_READER_PREFS.keepAwake
          }
          onPress={onResetPrefs}
        >
          恢复默认
        </Button>
        <Button style={styles.footerBtn} onPress={onClose}>
          完成
        </Button>
      </View>
    </BottomSheet>
  );
}

function StepperRow({
  label,
  value,
  canDec,
  canInc,
  onDec,
  onInc,
}: {
  label: string;
  value: string;
  canDec: boolean;
  canInc: boolean;
  onDec: () => void;
  onInc: () => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  return (
    <View style={styles.stepperRow}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.stepperControls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"减小" + label}
          disabled={!canDec}
          onPress={onDec}
          style={[styles.stepBtn, !canDec ? styles.stepBtnDisabled : null]}
        >
          <Text style={styles.stepBtnText}>−</Text>
        </Pressable>
        <Text style={styles.stepValue}>{value}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"增大" + label}
          disabled={!canInc}
          onPress={onInc}
          style={[styles.stepBtn, !canInc ? styles.stepBtnDisabled : null]}
        >
          <Text style={styles.stepBtnText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    previewBox: {
      borderRadius: t.radius.md,
      borderWidth: 1,
      paddingVertical: t.space[3],
    },
    section: {
      gap: t.space[2],
    },
    label: {
      fontSize: t.type.meta.fontSize + 1,
      fontWeight: '600',
      color: t.fgPrimary,
    },
    stepperRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    stepperControls: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
    },
    stepBtn: {
      width: 44,
      height: 40,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.borderStrong,
      backgroundColor: t.bgSubtle,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepBtnDisabled: {
      opacity: 0.35,
    },
    stepBtnText: {
      fontSize: 18,
      fontWeight: '600',
      color: t.fgPrimary,
    },
    stepValue: {
      minWidth: 58,
      textAlign: 'center',
      fontSize: t.type.meta.fontSize + 1,
      fontWeight: '600',
      color: t.fgPrimary,
      fontVariant: ['tabular-nums'],
    },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: t.space[1],
    },
    footer: {
      flexDirection: 'row',
      gap: t.space[3],
      marginTop: t.space[2],
    },
    footerBtn: {
      flex: 1,
    },
  });
