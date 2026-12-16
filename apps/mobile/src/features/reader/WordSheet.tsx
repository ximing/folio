import { dictionaryLicense, lookupEnglishWord, type WordLookup } from '@folio/api-client';
import * as Speech from 'expo-speech';
import { Volume2 } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { BottomSheet } from '../../components/BottomSheet.js';
import { Button } from '../../components/Button.js';
import { useTheme } from '../../theme/use-theme.js';

export function WordSheet({ word, onClose }: { word: string; onClose: () => void }) {
  const t = useTheme();
  const [result, setResult] = useState<WordLookup | null>();
  const [showLicense, setShowLicense] = useState(false);
  const [soundError, setSoundError] = useState(false);
  const playback = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void lookupEnglishWord(word).then(value => { if (live) setResult(value); },
      () => { if (live) setResult(null); });
    return () => {
      live = false;
      clearTimeout(timer.current);
      if (playback.current) {
        playback.current++;
        void Speech.stop().catch(() => {});
      }
    };
  }, [word]);

  async function speak(rate: number) {
    const id = ++playback.current;
    setSoundError(false);
    const failed = () => {
      if (playback.current !== id) return;
      clearTimeout(timer.current);
      playback.current++;
      setSoundError(true);
    };
    // Some devices have no TTS engine and never report initialization.
    clearTimeout(timer.current);
    timer.current = setTimeout(failed, 6000);
    try {
      await Speech.stop();
      const voices = await Speech.getAvailableVoicesAsync();
      if (playback.current !== id) return;
      const english = voices.filter(v => /^en([-_]|$)/i.test(v.language));
      const local = english.filter(v => !/network/i.test(v.identifier));
      const voice = local.find(v => /^en[-_]us$/i.test(v.language)) ?? local[0] ?? english[0];
      if (!voice && voices.length) return failed();
      Speech.speak(word, {
        language: 'en', voice: voice?.identifier, rate, onError: failed,
        onStart: () => { if (playback.current === id) clearTimeout(timer.current); },
      });
    } catch {
      failed();
    }
  }

  const { entry, lemma } = result ?? {};
  return (
    <BottomSheet visible title="英汉词典" onClose={onClose}>
      <View style={styles.content}>
        <View style={styles.row}>
          <Text selectable style={[styles.head, { color: t.fgPrimary }]}>{word}</Text>
          {entry?.phonetic && <Text style={{ color: t.fgSecondary }}>/{entry.phonetic}/</Text>}
        </View>
        <View style={styles.row}>
          <Button size="sm" variant="secondary" icon={<Volume2 size={16} color={t.accent} />}
            onPress={() => void speak(1)}>发音</Button>
          <Button size="sm" variant="secondary" onPress={() => void speak(0.7)}>慢速</Button>
        </View>
        {soundError && <Text style={{ color: t.fgSecondary }}>无法发音，请在系统中安装或启用英语语音包。</Text>}
        {(entry?.meaning || !lemma) && (
          <Text selectable style={[styles.meaning, { color: t.fgPrimary }]}>
            {entry?.meaning || (result === undefined ? '正在查词…'
              : result === null ? '词库加载失败，请重试。' : '暂未收录这个词，仍可尝试发音。')}
          </Text>
        )}
        {lemma && (
          <View style={[styles.lemma, { borderTopColor: t.accentBorder }]}>
            <View style={styles.row}>
              <Text style={{ color: t.fgSecondary }}>原形</Text>
              <Text style={[styles.base, { color: t.accent }]}>{lemma.word}</Text>
              {lemma.phonetic && <Text style={{ color: t.fgSecondary }}>/{lemma.phonetic}/</Text>}
            </View>
            <Text selectable style={[styles.meaning, { color: t.fgPrimary }]}>{lemma.meaning}</Text>
          </View>
        )}
        <Text accessibilityRole="button" accessibilityState={{ expanded: showLicense }}
          onPress={() => setShowLicense(v => !v)}
          style={{ color: t.fgSecondary, fontSize: 12 }}>离线词典 · ECDICT · 许可说明</Text>
        {showLicense && <Text style={{ color: t.fgSecondary, fontSize: 12 }}>{dictionaryLicense}</Text>}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: 14 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 },
  head: { fontSize: 26, fontWeight: '600', fontFamily: 'serif' },
  meaning: { fontSize: 16, lineHeight: 26 },
  lemma: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 6 },
  base: { fontSize: 18, fontWeight: '600' },
});
