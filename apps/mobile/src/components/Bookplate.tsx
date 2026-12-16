import { BookOpen } from 'lucide-react-native';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/use-theme.js';

export function Bookplate({ large = false }: { large?: boolean }) {
  const t = useTheme();
  return (
    <View style={styles.mark} accessible accessibilityLabel="Folio" accessibilityRole="header">
      <BookOpen size={large ? 33 : 25} strokeWidth={1.7} color={t.accent} />
      <Text style={[styles.wordmark, { color: t.fgPrimary, fontSize: large ? 37 : 28 }]}>Folio</Text>
    </View>
  );
}

export function RiverWash() {
  const t = useTheme();
  return (
    <Image
      accessible={false}
      source={require('../../assets/river.webp')}
      resizeMode="cover"
      style={[styles.river, { opacity: t.scheme === 'dark' ? 0.12 : 0.64 }]}
    />
  );
}

const styles = StyleSheet.create({
  mark: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  wordmark: { fontFamily: 'serif', fontWeight: '700', letterSpacing: 0.4 },
  river: { position: 'absolute', right: 0, bottom: 0, width: '100%', height: '100%' },
});
