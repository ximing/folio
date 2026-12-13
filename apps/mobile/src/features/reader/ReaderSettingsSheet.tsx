import { useMemo } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { BottomSheet } from '../../components/BottomSheet';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Chip';
import {
  DEFAULT_READER_PREFS,
  READER_PREFS_BOUNDS,
  type ReaderPrefs,
} from '../../lib/reader-prefs';
import type { ReaderThemeId, ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';

const READER_THEME_IDS: readonly ReaderThemeId[] = ['paper', 'sepia', 'dark'];

export interface ReaderSettingsSheetProps {
  visible: boolean;
  prefs: ReaderPrefs;
  onUpdatePrefs: (patch: Partial<ReaderPrefs>) => void;
  onResetPrefs: () => void;
  onClose: () => void;
}

export function ReaderSettingsSheet({
  visible,
  prefs,
  onUpdatePrefs,
  onResetPrefs,
  onClose,
}: ReaderSettingsSheetProps) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const previewTheme = t.readerThemes[prefs.theme];

  return (
    <BottomSheet visible={visible} title="阅读排版设置" onClose={onClose}>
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
          {'\u3000\u3000'}山风过林，竹影斜照。翻卷而读，字句清朗如泉。
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>阅读模式</Text>
        <View style={styles.row}>
          <Chip
            label="上下滚动"
            selected={prefs.mode === 'scroll'}
            onPress={() => onUpdatePrefs({ mode: 'scroll' })}
          />
          <Chip
            label="左右翻页"
            selected={prefs.mode === 'page'}
            onPress={() => onUpdatePrefs({ mode: 'page' })}
          />
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>主题配色</Text>
        <View style={styles.row}>
          {READER_THEME_IDS.map((id) => (
            <Chip
              key={id}
              label={t.readerThemes[id].label}
              selected={prefs.theme === id}
              onPress={() => onUpdatePrefs({ theme: id })}
            />
          ))}
        </View>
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
        <Switch
          value={prefs.keepAwake}
          onValueChange={(value) => onUpdatePrefs({ keepAwake: value })}
          trackColor={{ false: t.borderStrong, true: t.accent }}
          thumbColor={t.bgCard}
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
          disabled={!canDec}
          onPress={onDec}
          style={[styles.stepBtn, !canDec ? styles.stepBtnDisabled : null]}
        >
          <Text style={styles.stepBtnText}>−</Text>
        </Pressable>
        <Text style={styles.stepValue}>{value}</Text>
        <Pressable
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
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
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
      width: 34,
      height: 34,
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
