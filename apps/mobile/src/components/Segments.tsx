import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/use-theme.js';

export function Segments<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const t = useTheme();
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label}
      style={[styles.track, { backgroundColor: t.bgSubtle }]}>
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [
              styles.item, selected && { backgroundColor: t.accent }, pressed && { opacity: 0.8 },
            ]}
          >
            <Text style={[t.type.meta, {
              color: selected ? t.fgOnAccent : t.fgSecondary, fontWeight: selected ? '700' : '500',
            }]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', padding: 4, gap: 4, borderRadius: 12 },
  item: { flex: 1, minHeight: 42, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
