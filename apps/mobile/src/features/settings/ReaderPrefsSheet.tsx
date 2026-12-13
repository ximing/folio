import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { BottomSheet } from '../../components/BottomSheet';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Chip';
import { toast } from '../../components/toast';
import {
  DEFAULT_READER_PREFS,
  loadReaderPrefs,
  mergeReaderPrefs,
  READER_PREFS_BOUNDS,
  saveReaderPrefs,
  type ReaderPrefs,
} from '../../lib/reader-prefs';
import { readerThemes, type ReaderThemeId, type ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';

const READER_THEME_IDS: readonly ReaderThemeId[] = ['paper', 'sepia', 'dark'];

export function ReaderPrefsSheet({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const [prefs, setPrefs] = useState<ReaderPrefs>(DEFAULT_READER_PREFS);

  useEffect(() => {
    if (visible) {
      void loadReaderPrefs().then(setPrefs);
    }
  }, [visible]);

  const update = (patch: Partial<ReaderPrefs>) => {
    const next = mergeReaderPrefs(prefs, patch);
    setPrefs(next);
    void saveReaderPrefs(next);
  };

  const previewTheme = readerThemes[prefs.theme];

  return (
    <BottomSheet visible={visible} title="默认阅读排版" onClose={onClose}>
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
          夜雨敲窗，灯影摇曳。合卷之际，字句如温茶入喉，令人心境澄明。
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>阅读主题</Text>
        <View style={styles.row}>
          {READER_THEME_IDS.map((id) => (
            <Chip
              key={id}
              label={readerThemes[id].label}
              selected={prefs.theme === id}
              onPress={() => update({ theme: id })}
            />
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>默认翻页模式</Text>
        <View style={styles.row}>
          <Chip
            label="上下滚动"
            selected={prefs.mode === 'scroll'}
            onPress={() => update({ mode: 'scroll' })}
          />
          <Chip
            label="左右翻页"
            selected={prefs.mode === 'page'}
            onPress={() => update({ mode: 'page' })}
          />
        </View>
      </View>

      <StepperRow
        label="字号"
        value={`${prefs.fontSize} px`}
        onDec={() => update({ fontSize: prefs.fontSize - READER_PREFS_BOUNDS.fontSize.step })}
        onInc={() => update({ fontSize: prefs.fontSize + READER_PREFS_BOUNDS.fontSize.step })}
      />

      <StepperRow
        label="行高"
        value={prefs.lineHeight.toFixed(1)}
        onDec={() => update({ lineHeight: prefs.lineHeight - READER_PREFS_BOUNDS.lineHeight.step })}
        onInc={() => update({ lineHeight: prefs.lineHeight + READER_PREFS_BOUNDS.lineHeight.step })}
      />

      <StepperRow
        label="段间距"
        value={`${prefs.paragraphSpacing} px`}
        onDec={() =>
          update({
            paragraphSpacing: prefs.paragraphSpacing - READER_PREFS_BOUNDS.paragraphSpacing.step,
          })
        }
        onInc={() =>
          update({
            paragraphSpacing: prefs.paragraphSpacing + READER_PREFS_BOUNDS.paragraphSpacing.step,
          })
        }
      />

      <StepperRow
        label="左右留白"
        value={`${prefs.horizontalPadding} px`}
        onDec={() =>
          update({
            horizontalPadding:
              prefs.horizontalPadding - READER_PREFS_BOUNDS.horizontalPadding.step,
          })
        }
        onInc={() =>
          update({
            horizontalPadding:
              prefs.horizontalPadding + READER_PREFS_BOUNDS.horizontalPadding.step,
          })
        }
      />

      <View style={styles.switchRow}>
        <Text style={styles.label}>阅读时保持屏幕常亮</Text>
        <Switch
          value={prefs.keepAwake}
          onValueChange={(value) => update({ keepAwake: value })}
          trackColor={{ false: t.borderStrong, true: t.accent }}
          thumbColor={t.bgCard}
        />
      </View>

      <View style={styles.footer}>
        <Button
          variant="secondary"
          style={styles.footerBtn}
          onPress={() => {
            setPrefs({ ...DEFAULT_READER_PREFS });
            void saveReaderPrefs(DEFAULT_READER_PREFS);
            toast('已恢复默认排版');
          }}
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
  onDec,
  onInc,
}: {
  label: string;
  value: string;
  onDec: () => void;
  onInc: () => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  return (
    <View style={styles.stepperRow}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.stepperControls}>
        <Pressable onPress={onDec} style={styles.stepBtn}>
          <Text style={styles.stepBtnText}>−</Text>
        </Pressable>
        <Text style={styles.stepValue}>{value}</Text>
        <Pressable onPress={onInc} style={styles.stepBtn}>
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
      paddingVertical: t.space[4],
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
    stepBtnText: {
      fontSize: 18,
      fontWeight: '600',
      color: t.fgPrimary,
    },
    stepValue: {
      minWidth: 56,
      textAlign: 'center',
      fontSize: t.type.meta.fontSize + 1,
      fontWeight: '600',
      color: t.fgPrimary,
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
