import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import { useTheme } from '../theme/use-theme.js';
import { Button } from './Button.js';

type Request = {
  title: string;
  message: string;
  action: string;
  onConfirm: () => void;
};

export function useConfirmDialog() {
  const t = useTheme();
  const [request, confirm] = useState<Request | null>(null);
  const close = () => confirm(null);
  const dialog = request && (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={[styles.backdrop, { backgroundColor: t.overlay }]}>
        <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
        <View accessibilityViewIsModal style={[styles.panel, { backgroundColor: t.bgCard }]}>
          <AlertTriangle color={t.danger} size={26} />
          <Text accessibilityRole="header" style={[t.type.title, { color: t.fgPrimary, fontWeight: '700' }]}>
            {request.title}
          </Text>
          <ScrollView style={{ flexShrink: 1 }}>
            <Text style={[t.type.body, { color: t.fgSecondary }]}>{request.message}</Text>
          </ScrollView>
          <View style={styles.actions}>
            <Button variant="secondary" style={styles.button} onPress={close}>取消</Button>
            <Button variant="danger" style={styles.button} onPress={() => {
              close();
              request.onConfirm();
            }}>{request.action}</Button>
          </View>
        </View>
      </View>
    </Modal>
  );
  return { dialog, confirm };
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  panel: { maxWidth: 396, width: '100%', maxHeight: '88%', padding: 22, borderRadius: 20, gap: 14 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  button: { flex: 1 },
});
