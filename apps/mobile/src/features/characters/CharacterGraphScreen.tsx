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
import { TranslationSheet } from '../settings/TranslationSheet.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { presentGraph } from './boundary.js';
import { CharacterGenerationError } from './generate.js';
import { GraphCanvas } from './GraphCanvas.js';
import {
  cachedCharacterGraph,
  fetchCharacterGraph,
  generateCharacterGraph,
  storeCharacterGraph,
} from './runtime.js';

type Mode = 'graph' | 'people';

const MODES: readonly { value: Mode; label: string }[] = [
  { value: 'graph', label: '关系图' },
  { value: 'people', label: '人物' },
];

function failureText(error: unknown): { message: string; offline: boolean; modelMissing: boolean; nothingRead: boolean } {
  if (error instanceof CharacterGenerationError) {
    return {
      message: error.message,
      offline: false,
      modelMissing: error.code === 'model_missing',
      nothingRead: error.code === 'nothing_read',
    };
  }
  if (error instanceof ApiError) {
    if (error.code === 'CHARACTER_MODEL_MISSING') {
      return { message: '请先在设置里保存翻译模型。生成使用这份已保存的模型。', offline: false, modelMissing: true, nothingRead: false };
    }
    if (error.code === 'CHARACTER_NOTHING_READ') {
      return { message: '还没有阅读进度。先读过一段，人物图才有边界。', offline: false, modelMissing: false, nothingRead: true };
    }
    if (error.code === 'CHARACTER_MODEL_FAILED') {
      return { message: error.message || '模型没有返回可用的人物结果', offline: false, modelMissing: false, nothingRead: false };
    }
  }
  return {
    message: humanError(error, '人物关系暂时不可用'),
    offline: isOfflineError(error),
    modelMissing: false,
    nothingRead: false,
  };
}

function boundaryText(graph: CharacterGraph | null, requested: TextPosition): string {
  const view = graph?.view;
  if (!view) return '还没有可读进度。人物和关系停在当前读到的位置。';
  const chapter = graph.chapters.find((item) => item.index === view.chapterIndex);
  const title = chapter?.title ? `「${chapter.title}」` : '';
  if (view.fullChapter) {
    return `正在回看第 ${view.chapterIndex + 1} 章${title}。这里是这一章和更早章节里已经读到的人物、关系和别名。`;
  }
  return `范围到第 ${view.chapterIndex + 1} 章${title}第 ${view.paragraphIndex + 1} 段。人物、关系和别名都来自这一位置之前的正文。`;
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
  const [modelMissing, setModelMissing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const generation = useRef(0);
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
    setModelMissing(false);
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
      setModelMissing(remote.modelConfigured === false);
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
      setModelMissing(described.modelMissing);
    }
  }, [apply, bookId, progress, requested, userId]);

  useEffect(() => {
    const token = ++requestSeq.current;
    generation.current += 1;
    setGraph(null);
    setSelectedId(null);
    void load(token);
    return () => {
      generation.current += 1;
    };
  }, [load]);

  const runGenerate = (refresh: boolean) => {
    if (!userId || generating) return;
    const token = ++generation.current;
    setGenerating(true);
    setMessage('');
    void generateCharacterGraph({
      bookId,
      requested,
      userTriggered: true,
      refresh,
      modelConfigured: graph?.modelConfigured === false ? false : undefined,
      shouldContinue: () => generation.current === token,
      onProgress: (next) => {
        if (generation.current !== token) return;
        if (apply(next)) void storeCharacterGraph(userId, next);
      },
    }).then((next) => {
      if (generation.current !== token) return;
      if (apply(next)) {
        setPhase('ready');
        setStale(false);
        setModelMissing(next.modelConfigured === false);
        return storeCharacterGraph(userId, next);
      }
      return undefined;
    }).catch((error: unknown) => {
      if (generation.current !== token) return;
      const described = failureText(error);
      setMessage(described.message);
      setModelMissing(described.modelMissing);
      if (!graph) setPhase(described.offline ? 'offline' : 'error');
    }).finally(() => {
      if (generation.current === token) setGenerating(false);
    });
  };

  const people = graph?.characters ?? [];
  const selected = people.find((person) => person.id === selectedId) ?? null;
  const graphWidth = Math.max(width - t.space[8], people.length * 84, 280);
  const graphHeight = height < 700 ? 210 : 280;
  const title = graph?.title || fallbackTitle || '人物关系';

  return (
    <Screen edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.heading} numberOfLines={2}>{title}</Text>
        <Text style={styles.lead}>{boundaryText(graph, requested)}</Text>
        {stale ? <Text style={styles.note}>网络不可用，显示的是这份阅读位置已缓存的人物。</Text> : null}
        {message ? <Text style={styles.note}>{message}</Text> : null}

        <View style={styles.actions}>
          {modelMissing ? (
            <Button onPress={() => setSettingsOpen(true)}>配置翻译模型</Button>
          ) : (
            <Button
              loading={generating}
              disabled={graph?.blocked === 'nothing_read'}
              onPress={() => runGenerate(false)}
            >
              {graph && graph.remainingChunks > 0 ? `继续整理已读内容（剩 ${graph.remainingChunks} 段）` : '根据已读内容生成'}
            </Button>
          )}
          {graph?.view && !modelMissing ? (
            <Button variant="secondary" disabled={generating} onPress={() => runGenerate(true)}>重算当前这一段</Button>
          ) : null}
          {generating ? (
            <Button variant="ghost" onPress={() => { generation.current += 1; setGenerating(false); }}>停止</Button>
          ) : null}
        </View>
        <Text style={styles.note}>打开页面读取已经生成的结果。按下按钮后，模型整理当前进度内的正文。</Text>

        {phase === 'loading' && !graph ? <Loading label="正在读取人物..." /> : null}
        {phase === 'offline' && !graph ? (
          <EmptyState title="离线，没有这份进度的人物缓存" description="连上服务器后，可以读取或生成当前进度内的人物。" action={<Button onPress={() => void load(++requestSeq.current)}>重试</Button>} />
        ) : null}
        {phase === 'error' && !graph ? (
          <EmptyState title="人物关系没有载入" description={message || '请稍后重试'} action={<Button onPress={() => void load(++requestSeq.current)}>重试</Button>} />
        ) : null}
        {graph?.blocked === 'nothing_read' ? (
          <EmptyState title="还没有可读的进度" description="先在正文里读过一段。人物图的边界就是你的阅读位置。" />
        ) : null}

        {graph && graph.blocked !== 'nothing_read' ? (
          <>
            <Segments label="人物浏览" options={MODES} value={mode} onChange={setMode} />
            {people.length === 0 ? (
              <EmptyState
                title="这个位置还没有人物"
                description={graph.remainingChunks > 0
                  ? '已读正文还有片段没整理。按下按钮后，继续整理当前进度内的正文。'
                  : '可以按已读内容生成。留下来的名字都带有已读出处。'}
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

            {selected ? <Profile styles={styles} person={selected} graph={graph} /> : people.length > 0 ? (
              <Text style={styles.note}>点一个人物，查看目前已经读到的记述和出处。</Text>
            ) : null}
          </>
        ) : null}
      </ScrollView>
      {settingsOpen ? <TranslationSheet onClose={() => { setSettingsOpen(false); void load(++requestSeq.current); }} /> : null}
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

function Profile({ styles, person, graph }: { styles: ReturnType<typeof createStyles>; person: CharacterProfile; graph: CharacterGraph }) {
  const relations = graph.relations.filter((edge) => edge.fromId === person.id || edge.toId === person.id);
  return (
    <View style={styles.card}>
      <Text style={styles.profileName}>{person.name}</Text>
      {person.aliases.length > 0 ? (
        <View style={styles.chips}>
          {person.aliases.map((alias) => <Chip key={alias} label={alias} tone="accent" />)}
        </View>
      ) : <Text style={styles.cardSub}>目前没有其他叫法。</Text>}
      <Text style={styles.cardSub}>
        首次出现在{placeLabel(graph.chapters, person.firstChapterIndex, person.firstParagraphIndex)}
      </Text>
      {person.summaries.length === 0 ? <Text style={styles.cardSub}>还没有不超前的记述。</Text> : person.summaries.map((summary, index) => (
        <Text key={`${summary.chapterIndex}-${summary.paragraphIndex}-${index}`} style={styles.body}>{summary.text}</Text>
      ))}
      {person.excerpts.length > 0 ? <Text style={styles.cardTitle}>已读出处</Text> : null}
      {person.excerpts.map((excerpt, index) => (
        <View key={`${excerpt.chapterIndex}-${excerpt.paragraphIndex}-${index}`} style={styles.excerpt}>
          <Text style={styles.cardSub}>{placeLabel(graph.chapters, excerpt.chapterIndex, excerpt.paragraphIndex)}</Text>
          <Text style={styles.body}>{excerpt.text}</Text>
        </View>
      ))}
      {relations.length > 0 ? <Text style={styles.cardTitle}>和此人有关</Text> : null}
      {relations.map((edge) => (
        <View key={edge.id} style={styles.excerpt}>
          <Text style={styles.relationText}>{edge.fromName} · {edge.label} · {edge.toName}</Text>
          {edge.descriptions.map((item, index) => (
            <View key={`${item.chapterIndex}-${item.paragraphIndex}-${index}`}>
              <Text style={styles.cardSub}>{placeLabel(graph.chapters, item.chapterIndex, item.paragraphIndex)}</Text>
              {item.text ? <Text style={styles.body}>{item.text}</Text> : null}
              {item.excerpt ? <Text style={styles.body}>{item.excerpt}</Text> : null}
            </View>
          ))}
        </View>
      ))}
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
