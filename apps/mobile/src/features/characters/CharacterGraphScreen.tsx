import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ApiError } from '@folio/api-client';
import type { CharacterGraph, CharacterProfile, TextPosition } from '@folio/dto';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { EmptyState } from '../../components/EmptyState.js';
import { Loading } from '../../components/Loading.js';
import { Screen } from '../../components/Screen.js';
import { Segments } from '../../components/Segments.js';
import { humanError, isOfflineError } from '../../lib/errors.js';
import { useAuth } from '../../services/auth.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { client } from '../../lib/api.js';
import { Field } from '../../components/Field.js';
import { presentGraph } from './boundary.js';
import { GraphCanvas } from './GraphCanvas.js';
import {
  cachedCharacterGraph,
  fetchCharacterGraph,
  storeCharacterGraph,
} from './runtime.js';

type Mode = 'graph' | 'people';

const MODES: readonly { value: Mode; label: string }[] = [
  { value: 'graph', label: '关系图' },
  { value: 'people', label: '人物' },
];

function failureText(error: unknown): { message: string; offline: boolean; nothingRead: boolean } {
  if (error instanceof ApiError && error.code === 'CHARACTER_NOTHING_READ') {
    return { message: '还没有阅读进度。先读过一段，再把句子记成人物。', offline: false, nothingRead: true };
  }
  return {
    message: humanError(error, '人物关系暂时不可用'),
    offline: isOfflineError(error),
    nothingRead: false,
  };
}

function boundaryText(graph: CharacterGraph | null): string {
  const view = graph?.view;
  if (!view) return '还没有可读进度。先读过一段，划线记下的人物才会出现。';
  const chapter = graph.chapters.find((item) => item.index === view.chapterIndex);
  const title = chapter?.title ? `「${chapter.title}」` : '';
  if (view.fullChapter) {
    return `正在回看第 ${view.chapterIndex + 1} 章${title}。这里只显示到这一章为止记下的人物和关系。`;
  }
  return `范围到第 ${view.chapterIndex + 1} 章${title}第 ${view.paragraphIndex + 1} 段。更晚的划线和关系先藏起来。`;
}

function placeLabel(chapters: CharacterGraph['chapters'], chapterIndex: number, paragraphIndex: number): string {
  const chapter = chapters.find((item) => item.index === chapterIndex);
  const title = chapter?.title ? ` ${chapter.title}` : '';
  return `第 ${chapterIndex + 1} 章${title} · 第 ${paragraphIndex + 1} 段`;
}

export function CharacterGraphScreen({
  bookId,
  requested,
  progress,
  fallbackTitle,
}: {
  bookId: string;
  requested: TextPosition;
  progress: TextPosition | null;
  fallbackTitle?: string;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const { width, height } = useWindowDimensions();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [mode, setMode] = useState<Mode>('graph');
  const [graph, setGraph] = useState<CharacterGraph | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'offline'>('loading');
  const [stale, setStale] = useState(false);
  const [message, setMessage] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [otherId, setOtherId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestSeq = useRef(0);

  const apply = useCallback((next: CharacterGraph | null) => {
    const shown = next ? presentGraph(next, requested) : null;
    if (next && !shown) {
      setGraph(null);
      setPhase('error');
      setMessage('结果和当前阅读位置对不上，已先收起。');
      return false;
    }
    setGraph(shown);
    setSelectedId((current) => (
      shown && current && shown.characters.some((item) => item.id === current) ? current : null
    ));
    return true;
  }, [requested]);

  const load = useCallback(async (token: number) => {
    if (!userId) return;
    setPhase('loading');
    setMessage('');
    const cached = await cachedCharacterGraph(userId, bookId, progress, requested);
    if (requestSeq.current !== token) return;
    if (cached) {
      apply(cached);
      setPhase('ready');
      setStale(true);
    } else {
      setGraph(null);
    }
    try {
      const remote = await fetchCharacterGraph(bookId, requested);
      if (requestSeq.current !== token) return;
      if (!apply(remote)) return;
      setPhase('ready');
      setStale(false);
      await storeCharacterGraph(userId, remote);
    } catch (error) {
      if (requestSeq.current !== token) return;
      const described = failureText(error);
      if (!cached) {
        setPhase(described.offline ? 'offline' : 'error');
        setGraph(null);
      } else {
        setPhase('ready');
        setStale(true);
      }
      setMessage(described.message);
    }
  }, [apply, bookId, progress, requested, userId]);

  useEffect(() => {
    const token = ++requestSeq.current;
    setGraph(null);
    setSelectedId(null);
    void load(token);
  }, [load]);

  const people = graph?.characters ?? [];
  const selected = people.find((person) => person.id === selectedId) ?? null;
  const graphWidth = Math.max(width - t.space[8], people.length * 84, 280);
  const graphHeight = height < 700 ? 210 : 280;
  const title = graph?.title || fallbackTitle || '人物关系';

  return (
    <Screen edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.heading} numberOfLines={2}>{title}</Text>
        <Text style={styles.lead}>{boundaryText(graph)}</Text>
        {stale ? <Text style={styles.note}>网络不可用，显示的是这份阅读位置已缓存的人物。</Text> : null}
        {message ? <Text style={styles.note}>{message}</Text> : null}

        <Text style={styles.note}>在正文里长按一段，把那句原文记成人物。关系在这里亲手连接。</Text>

        {phase === 'loading' && !graph ? <Loading label="正在读取人物..." /> : null}
        {phase === 'offline' && !graph ? (
          <EmptyState title="离线，没有这份进度的人物缓存" description="连上服务器后，可以读取当前进度里记下的人物。" action={<Button onPress={() => void load(++requestSeq.current)}>重试</Button>} />
        ) : null}
        {phase === 'error' && !graph ? (
          <EmptyState title="人物关系没有载入" description={message || '请稍后重试'} action={<Button onPress={() => void load(++requestSeq.current)}>重试</Button>} />
        ) : null}
        {graph?.blocked === 'nothing_read' ? (
          <EmptyState title="还没有可读的进度" description="先在正文里读过一段，再长按句子，记成人物。" />
        ) : null}

        {graph && graph.blocked !== 'nothing_read' ? (
          <>
            <Segments label="人物浏览" options={MODES} value={mode} onChange={setMode} />
            {people.length === 0 ? (
              <EmptyState
                title="这个位置还没有人物"
                description="回到正文，长按一段，把那句原文记成人物卡片。"
              />
            ) : mode === 'graph' ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.canvasWrap}>
                <GraphCanvas
                  characters={people}
                  relations={graph.relations}
                  width={graphWidth}
                  height={graphHeight}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                />
              </ScrollView>
            ) : (
              <View style={styles.list}>
                {people.map((person) => (
                  <PersonRow
                    key={person.id}
                    person={person}
                    selected={person.id === selectedId}
                    onPress={() => setSelectedId(person.id)}
                  />
                ))}
              </View>
            )}

            {mode === 'graph' && graph.relations.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>关系</Text>
                {graph.relations.map((edge) => (
                  <Pressable
                    key={edge.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${edge.fromName} 与 ${edge.toName}，${edge.label}`}
                    onPress={() => setSelectedId(edge.fromId)}
                    style={styles.relationRow}
                  >
                    <Text style={styles.relationText} numberOfLines={2}>
                      {edge.fromName} · {edge.label} · {edge.toName}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {selected ? (
              <Profile
                styles={styles}
                person={selected}
                graph={graph}
                label={label}
                otherId={otherId}
                others={people.filter((person) => person.id !== selected.id)}
                saving={saving}
                onLabel={setLabel}
                onOther={setOtherId}
                onLink={() => {
                  if (!otherId || !label.trim() || saving) return;
                  setSaving(true);
                  void client.createCharacterLink(bookId, {
                    fromId: selected.id,
                    toId: otherId,
                    label: label.trim(),
                  }, {
                    chapterIndex: graph.view?.chapterIndex ?? requested.chapterIndex,
                    paragraphIndex: graph.view?.paragraphIndex ?? requested.paragraphIndex,
                  }).then(async (next) => {
                    if (apply(next) && userId) await storeCharacterGraph(userId, next);
                    setLabel('');
                    setMessage('关系已记下。');
                  }).catch((error: unknown) => {
                    setMessage(humanError(error, '关系没有记下。'));
                  }).finally(() => setSaving(false));
                }}
                onDelete={() => {
                  if (saving) return;
                  setSaving(true);
                  void client.deleteCharacterCard(bookId, selected.id, {
                    chapterIndex: requested.chapterIndex,
                    paragraphIndex: requested.paragraphIndex,
                  }).then(async (next) => {
                    if (apply(next) && userId) await storeCharacterGraph(userId, next);
                    setMessage('人物卡片已删除。');
                  }).catch((error: unknown) => {
                    setMessage(humanError(error, '人物卡片没有删除。'));
                  }).finally(() => setSaving(false));
                }}
              />
            ) : people.length > 0 ? (
              <Text style={styles.note}>点一个人物，查看划线和关系。</Text>
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

function PersonRow({ person, selected, onPress }: { person: CharacterProfile; selected: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        minHeight: 48,
        justifyContent: 'center',
        paddingHorizontal: t.space[3],
        paddingVertical: t.space[2],
        borderRadius: t.radius.md,
        backgroundColor: selected ? t.accentSoft : t.bgCard,
        borderWidth: 1,
        borderColor: selected ? t.accent : t.border,
      }}
    >
      <Text style={{ ...t.type.body, fontWeight: '700', color: t.fgPrimary }} numberOfLines={1}>{person.name}</Text>
      {person.aliases.length > 0 ? (
        <Text style={{ ...t.type.caption, color: t.fgSecondary }} numberOfLines={1}>又称 {person.aliases.join('、')}</Text>
      ) : null}
    </Pressable>
  );
}

function Profile({
  styles,
  person,
  graph,
  label,
  otherId,
  others,
  saving,
  onLabel,
  onOther,
  onLink,
  onDelete,
}: {
  styles: ReturnType<typeof createStyles>;
  person: CharacterProfile;
  graph: CharacterGraph;
  label: string;
  otherId: string | null;
  others: readonly CharacterProfile[];
  saving: boolean;
  onLabel: (value: string) => void;
  onOther: (id: string) => void;
  onLink: () => void;
  onDelete: () => void;
}) {
  const relations = graph.relations.filter((edge) => edge.fromId === person.id || edge.toId === person.id);
  return (
    <View style={styles.card}>
      <Text style={styles.profileName}>{person.name}</Text>
      {person.aliases.length > 0 ? (
        <View style={styles.chips}>
          {person.aliases.map((alias) => <Chip key={alias} label={alias} tone="accent" />)}
        </View>
      ) : <Text style={styles.cardSub}>还没有别名。</Text>}
      <Text style={styles.cardSub}>
        首次划线在{placeLabel(graph.chapters, person.firstChapterIndex, person.firstParagraphIndex)}
      </Text>
      {person.note ? <Text style={styles.body}>{person.note}</Text> : <Text style={styles.cardSub}>还没有笔记。</Text>}
      {person.excerpts.length > 0 ? <Text style={styles.cardTitle}>划线</Text> : null}
      {person.excerpts.map((excerpt) => (
        <View key={excerpt.id} style={styles.excerpt}>
          <Text style={styles.cardSub}>{placeLabel(graph.chapters, excerpt.chapterIndex, excerpt.paragraphIndex)}</Text>
          <Text style={styles.body}>{excerpt.text}</Text>
        </View>
      ))}
      {relations.length > 0 ? <Text style={styles.cardTitle}>和此人有关</Text> : null}
      {relations.map((edge) => (
        <View key={edge.id} style={styles.excerpt}>
          <Text style={styles.relationText}>{edge.fromName} · {edge.label} · {edge.toName}</Text>
          {edge.note ? <Text style={styles.body}>{edge.note}</Text> : null}
        </View>
      ))}
      {others.length > 0 ? (
        <View style={styles.excerpt}>
          <Text style={styles.cardTitle}>连一条关系</Text>
          <Field value={label} onChangeText={onLabel} placeholder="例如：同路、师徒" maxLength={40} />
          <View style={styles.chips}>
            {others.map((other) => (
              <Chip key={other.id} label={other.name} selected={other.id === otherId} onPress={() => onOther(other.id)} />
            ))}
          </View>
          <Button disabled={saving || !label.trim() || !otherId} onPress={onLink}>记下关系</Button>
        </View>
      ) : null}
      <Button variant="ghost" disabled={saving} onPress={onDelete}>删除这张卡片</Button>
    </View>
  );
}

const createStyles = (t: ThemeTokens) => StyleSheet.create({
  content: { padding: t.space[4], gap: t.space[3], paddingBottom: t.space[8] },
  heading: {
    fontFamily: 'serif',
    fontSize: t.type.heading.fontSize,
    fontWeight: '700',
    color: t.fgPrimary,
  },
  lead: { ...t.type.meta, color: t.fgSecondary },
  note: { ...t.type.meta, color: t.fgSecondary },
  actions: { gap: t.space[2] },
  canvasWrap: {
    backgroundColor: t.bgCard,
    borderRadius: t.radius.lg,
    borderWidth: 1,
    borderColor: t.border,
    paddingVertical: t.space[2],
  },
  list: { gap: t.space[2] },
  card: {
    backgroundColor: t.bgCard,
    borderRadius: t.radius.lg,
    borderWidth: 1,
    borderColor: t.border,
    padding: t.space[3],
    gap: t.space[2],
  },
  cardTitle: { ...t.type.body, fontWeight: '700', color: t.fgPrimary },
  cardSub: { ...t.type.caption, color: t.fgSecondary },
  profileName: { fontFamily: 'serif', ...t.type.title, fontWeight: '700', color: t.fgPrimary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: t.space[2] },
  body: { ...t.type.body, color: t.fgPrimary },
  excerpt: {
    gap: 4,
    paddingTop: t.space[2],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: t.border,
  },
  relationRow: { minHeight: 40, justifyContent: 'center' },
  relationText: { ...t.type.meta, color: t.fgPrimary, fontWeight: '600' },
});
