import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { CharacterProfile } from '@folio/dto';
import { BottomSheet } from '../../components/BottomSheet.js';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { Field } from '../../components/Field.js';
import { client } from '../../lib/api.js';
import { humanError } from '../../lib/errors.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

const EXCERPT_MAX = 200;

export function CharacterMarkSheet({
  bookId,
  chapterIndex,
  paragraphIndex,
  paragraph,
  onPrepare,
  onClose,
  onSaved,
}: {
  bookId: string;
  chapterIndex: number;
  paragraphIndex: number;
  paragraph: string;
  onPrepare: () => Promise<void>;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const initial = paragraph.trim().slice(0, EXCERPT_MAX);
  const [excerpt, setExcerpt] = useState(initial);
  const [name, setName] = useState(initial.length <= 20 ? initial : '');
  const [note, setNote] = useState('');
  const [cardId, setCardId] = useState('');
  const [cards, setCards] = useState<CharacterProfile[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void client.getCharacterGraph(bookId, { chapterIndex, paragraphIndex }).then((graph) => {
      if (!cancelled) setCards(graph.characters);
    }, () => {
      if (!cancelled) setCards([]);
    });
    return () => {
      cancelled = true;
    };
  }, [bookId, chapterIndex, paragraphIndex]);

  const save = () => {
    const quote = excerpt.trim();
    if (!paragraph.includes(quote) || quote.length < 1 || quote.length > EXCERPT_MAX) {
      setMessage('划线必须是这一段原文里的连续文字，最多 200 字。');
      return;
    }
    setBusy(true);
    setMessage('');
    void (async () => {
      try {
        await onPrepare();
        const query = { chapterIndex, paragraphIndex };
        if (cardId) {
          await client.addCharacterExcerpt(bookId, cardId, {
            chapterIndex,
            paragraphIndex,
            excerpt: quote,
          }, query);
          onSaved(cards.find((card) => card.id === cardId)?.name ?? '人物');
        } else {
          await client.createCharacterCard(bookId, {
            name: name.trim(),
            note: note.trim(),
            chapterIndex,
            paragraphIndex,
            excerpt: quote,
          }, query);
          onSaved(name.trim());
        }
      } catch (error) {
        setMessage(humanError(error, '这句没有记下来。'));
        setBusy(false);
      }
    })();
  };

  return (
    <BottomSheet visible title="记成人物" onClose={onClose}>
      <Text style={styles.lead}>改到你想留下的那一句。它必须还在这一段原文里。</Text>
      <Field value={excerpt} onChangeText={setExcerpt} multiline maxLength={EXCERPT_MAX} style={styles.excerpt} />
      <Text style={styles.label}>记到</Text>
      <View style={styles.chips}>
        <Chip label="新的人物" selected={cardId === ''} onPress={() => setCardId('')} />
        {cards.map((card) => (
          <Chip key={card.id} label={card.name} selected={card.id === cardId} onPress={() => setCardId(card.id)} />
        ))}
      </View>
      {cardId === '' ? (
        <>
          <Field value={name} onChangeText={setName} placeholder="人物名字" maxLength={40} />
          <Field value={note} onChangeText={setNote} placeholder="笔记，可留空" maxLength={240} />
        </>
      ) : null}
      {message ? <Text style={styles.error}>{message}</Text> : null}
      <Button disabled={busy || (cardId === '' && !name.trim())} onPress={save}>记下</Button>
    </BottomSheet>
  );
}

const createStyles = (t: ThemeTokens) => StyleSheet.create({
  lead: { ...t.type.meta, color: t.fgSecondary },
  label: { ...t.type.caption, color: t.fgSecondary },
  excerpt: { minHeight: 72, textAlignVertical: 'top' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: t.space[2] },
  error: { ...t.type.meta, color: t.danger },
});
