import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { readerThemes, type ReaderThemeId } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

const papers: readonly ReaderThemeId[] = ['paper', 'sepia', 'dark'];

export function PaperChoices({ value, onSelect, compact = false }: {
  value: ReaderThemeId;
  onSelect: (next: ReaderThemeId) => void;
  compact?: boolean;
}) {
  const t = useTheme();
  const accent = compact ? readerThemes[value].accent : t.accent;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="阅读主题" style={styles.row}>
      {papers.map((id) => {
        const paper = readerThemes[id];
        const active = id === value;
        return (
          <Pressable
            key={id}
            accessibilityRole="radio"
            accessibilityState={{ checked: active }}
            accessibilityLabel={paper.label}
            onPress={() => onSelect(id)}
            style={[styles.option, compact ? styles.circle : styles.tile,
              { borderColor: active ? accent : paper.border, backgroundColor: paper.sheetBg }]}
          >
            {active && <Check size={16} color={paper.text} />}
            {!compact && (
              <Text style={[t.type.meta, { color: paper.text, fontWeight: active ? '700' : '400' }]}>
                {paper.label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  option: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 2 },
  circle: { width: 38, height: 38, borderRadius: 19 },
  tile: { flex: 1, minHeight: 48, paddingVertical: 6, borderRadius: 10 },
});
