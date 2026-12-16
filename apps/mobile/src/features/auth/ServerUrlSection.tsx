import { Field } from '../../components/Field.js';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronUp, Server } from 'lucide-react-native';
import { Button } from '../../components/Button.js';
import { toast } from '../../components/toast.js';
import { humanError } from '../../lib/errors.js';
import { useAuth } from '../../services/auth.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export function ServerUrlSection() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const auth = useAuth();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(auth.serverUrl);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const next = await auth.updateServerUrl(draft);
      setDraft(next);
      toast(`已切换到 ${next}`);
      setExpanded(false);
    } catch (err) {
      toast(humanError(err, '服务器地址无效'));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      const def = await auth.resetToDefaultServerUrl();
      setDraft(def);
      toast(`已恢复默认服务器：${def}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.card}>
      <Pressable
        onPress={() => {
          setDraft(auth.serverUrl);
          setExpanded((v) => !v);
        }}
        style={styles.header}
      >
        <View style={styles.headerLeft}>
          <Server size={16} color={t.fgSecondary} />
          <View style={styles.headerText}>
            <Text style={styles.label}>服务器地址</Text>
            <Text style={styles.value} numberOfLines={1}>
              {auth.serverUrl}
            </Text>
          </View>
        </View>
        {expanded ? (
          <ChevronUp size={18} color={t.fgSecondary} />
        ) : (
          <ChevronDown size={18} color={t.fgSecondary} />
        )}
      </Pressable>

      {expanded ? (
        <View style={styles.body}>
          <Field
            value={draft}
            onChangeText={setDraft}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://folio.aimo.plus"
            placeholderTextColor={t.fgTertiary}
            style={styles.input}
          />
          <View style={styles.actions}>
            <Button variant="ghost" size="sm" onPress={() => void handleReset()} disabled={saving}>
              恢复默认
            </Button>
            <Button size="sm" loading={saving} onPress={() => void handleSave()}>
              保存地址
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    card: {
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: t.space[4],
      paddingVertical: t.space[3],
      gap: t.space[2],
    },
    headerLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[3],
      minWidth: 0,
    },
    headerText: {
      flex: 1,
      minWidth: 0,
    },
    label: {
      fontSize: t.type.caption.fontSize,
      color: t.fgTertiary,
    },
    value: {
      fontSize: t.type.meta.fontSize,
      color: t.fgPrimary,
      fontWeight: '500',
    },
    body: {
      paddingHorizontal: t.space[4],
      paddingBottom: t.space[4],
      gap: t.space[3],
      borderTopWidth: 1,
      borderTopColor: t.border,
      paddingTop: t.space[3],
    },
    input: {
      height: 42,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.borderStrong,
      backgroundColor: t.bgCanvas,
      paddingHorizontal: t.space[3],
      fontSize: t.type.meta.fontSize,
      color: t.fgPrimary,
    },
    actions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: t.space[2],
    },
  });
