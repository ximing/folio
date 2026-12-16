import { Field } from '../../components/Field.js';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  BOOK_CATEGORIES,
  type BookCategory,
  type BookDetail,
  type BookSerialStatus,
  type UpdateBookInput,
} from '@folio/dto';
import { BottomSheet } from '../../components/BottomSheet.js';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { toast } from '../../components/toast.js';
import { parseTagInput } from '../../lib/format.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

const SERIAL_OPTIONS: readonly { value: BookSerialStatus; label: string }[] = [
  { value: 'ongoing', label: '连载中' },
  { value: 'completed', label: '已完结' },
  { value: 'unknown', label: '未知' },
];

export function EditBookSheet({
  visible,
  book,
  saving,
  onClose,
  onSave,
}: {
  visible: boolean;
  book: BookDetail;
  saving: boolean;
  onClose: () => void;
  onSave: (input: UpdateBookInput) => Promise<boolean>;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);

  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [description, setDescription] = useState(book.description ?? '');
  const [category, setCategory] = useState<BookCategory | null>(book.category);
  const [serialStatus, setSerialStatus] = useState<BookSerialStatus>(book.serialStatus);
  const [tags, setTags] = useState<string[]>(book.tags);
  const [tagInput, setTagInput] = useState('');

  useEffect(() => {
    if (visible) {
      setTitle(book.title);
      setAuthor(book.author);
      setDescription(book.description ?? '');
      setCategory(book.category);
      setSerialStatus(book.serialStatus);
      setTags(book.tags);
      setTagInput('');
    }
  }, [visible, book]);

  const handleAddTags = () => {
    if (!tagInput.trim()) return;
    setTags((prev) => parseTagInput(tagInput, prev));
    setTagInput('');
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      toast('书名不能为空');
      return;
    }
    const mergedTags = tagInput.trim() ? parseTagInput(tagInput, tags) : tags;
    const ok = await onSave({
      title: cleanTitle,
      author: author.trim(),
      description: description.trim() ? description.trim() : null,
      category,
      serialStatus,
      tags: mergedTags,
    });
    if (ok) onClose();
  };

  return (
    <BottomSheet visible={visible} title="编辑书籍信息" onClose={onClose}>
      <View style={styles.field}>
        <Text style={styles.label}>书名</Text>
        <Field
          value={title}
          onChangeText={setTitle}
          placeholder="输入书名"
          placeholderTextColor={t.fgTertiary}
          style={styles.input}
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>作者</Text>
        <Field
          value={author}
          onChangeText={setAuthor}
          placeholder="输入作者"
          placeholderTextColor={t.fgTertiary}
          style={styles.input}
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>连载状态</Text>
        <View style={styles.chipWrap}>
          {SERIAL_OPTIONS.map((opt) => (
            <Chip
              key={opt.value}
              label={opt.label}
              selected={serialStatus === opt.value}
              onPress={() => setSerialStatus(opt.value)}
            />
          ))}
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>分类</Text>
        <View style={styles.chipWrap}>
          <Chip label="未分类" selected={category === null} onPress={() => setCategory(null)} />
          {BOOK_CATEGORIES.map((cat) => (
            <Chip
              key={cat}
              label={cat}
              selected={category === cat}
              onPress={() => setCategory(category === cat ? null : cat)}
            />
          ))}
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>标签（点击已有标签移除）</Text>
        <View style={styles.tagRow}>
          <Field
            value={tagInput}
            onChangeText={setTagInput}
            placeholder="输入标签，逗号分隔"
            placeholderTextColor={t.fgTertiary}
            style={[styles.input, styles.tagInput]}
            onSubmitEditing={handleAddTags}
          />
          <Button variant="secondary" size="sm" onPress={handleAddTags}>
            添加
          </Button>
        </View>
        {tags.length > 0 ? (
          <View style={styles.chipWrap}>
            {tags.map((tag) => (
              <Chip
                key={tag}
                label={`${tag} ×`}
                tone="accent"
                onPress={() => setTags((prev) => prev.filter((item) => item !== tag))}
              />
            ))}
          </View>
        ) : null}
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>简介</Text>
        <Field
          value={description}
          onChangeText={setDescription}
          placeholder="书籍简介（可选）"
          placeholderTextColor={t.fgTertiary}
          multiline
          textAlignVertical="top"
          style={[styles.input, styles.textarea]}
        />
      </View>

      <View style={styles.actions}>
        <Button variant="secondary" style={styles.actionBtn} onPress={onClose} disabled={saving}>
          取消
        </Button>
        <Button style={styles.actionBtn} loading={saving} onPress={() => void handleSubmit()}>
          保存修改
        </Button>
      </View>
    </BottomSheet>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    field: {
      gap: 6,
    },
    label: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '600',
      color: t.fgSecondary,
    },
    input: {
      minHeight: 42,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.borderStrong,
      backgroundColor: t.bgCanvas,
      paddingHorizontal: t.space[3],
      paddingVertical: t.space[2],
      fontSize: t.type.meta.fontSize + 1,
      color: t.fgPrimary,
    },
    textarea: {
      minHeight: 100,
    },
    chipWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.space[2],
    },
    tagRow: {
      flexDirection: 'row',
      gap: t.space[2],
      alignItems: 'center',
    },
    tagInput: {
      flex: 1,
    },
    actions: {
      flexDirection: 'row',
      gap: t.space[3],
      marginTop: t.space[2],
    },
    actionBtn: {
      flex: 1,
    },
  });
