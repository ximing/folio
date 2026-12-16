import { Pressable, View } from 'react-native';
import { useTheme } from '../theme/use-theme.js';

export function Toggle({ label, value, onValueChange }: {
  label: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      style={({ pressed }) => ({ paddingVertical: 10, opacity: pressed ? 0.75 : 1 })}
    >
      <View style={{
        width: 46, padding: 3, borderRadius: 14,
        backgroundColor: value ? t.accent : t.borderStrong,
        alignItems: value ? 'flex-end' : 'flex-start',
      }}>
        <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: value ? t.fgOnAccent : t.bgCard }} />
      </View>
    </Pressable>
  );
}
