import { Button } from '../components/controls.js';
import { CharacterGraphView, boundaryCopy } from '../components/CharacterGraphView.js';
import { AppShell } from '../components/AppShell.js';
import type { CharacterGraph } from '@folio/dto';
import { AlertCircle, ArrowLeft, Loader2, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ApiError, api } from '../lib/api.js';
import {
  characterQueryFromParams,
  extractInput,
  graphWithinCeiling,
  isNetworkFailure,
  isServiceOutage,
  loadCharacterGraph,
  saveCharacterGraph,
} from '../lib/character-view.js';
import { readingPlace, rememberReadingPlace } from '../lib/reading-log.js';
import { memoryStore, type KeyValueStore } from '../lib/reading-log.js';
import { useAuth } from '../context/AuthContext.js';

function storeForBrowser(): KeyValueStore {
  try {
    return localStorage;
  } catch {
    return memoryStore();
  }
}

export function CharactersPage() {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const query = useMemo(() => characterQueryFromParams(searchParams), [searchParams]);
  const [graph, setGraph] = useState<CharacterGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const store = useMemo(storeForBrowser, []);
  const userId = user?.id ?? null;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const [seenUserId, setSeenUserId] = useState(userId);
  if (seenUserId !== userId) {
    setSeenUserId(userId);
    setGraph(null);
    setOffline(false);
    setError(null);
    setNotice(null);
  }

  const accept = useCallback((next: CharacterGraph) => {
    const safe = graphWithinCeiling(next);
    if (!safe) {
      setGraph(null);
      setError('返回的人物超出当前阅读位置，已整份隐藏。');
      return false;
    }
    if (user) {
      if (safe.progress) rememberReadingPlace(user.id, id, safe.progress, store);
      saveCharacterGraph(user.id, id, query, safe, store);
    }
    setGraph(safe);
    setError(null);
    return true;
  }, [id, query, store, user]);

  useEffect(() => {
    if (!id || !user) {
      setGraph(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setGraph(null);
    setLoading(true);
    setOffline(false);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        const next = await api.getCharacterGraph(id, query);
        if (cancelled) return;
        accept(next);
      } catch (err) {
        if (cancelled) return;
        const cached = loadCharacterGraph(user.id, id, query, store, readingPlace(user.id, id, store));
        const network = isNetworkFailure(err) || (err instanceof ApiError && err.status >= 500);
        if (cached && network) {
          setGraph(cached);
          setOffline(true);
          setError(null);
        } else {
          setGraph(null);
          setOffline(network);
          setError(err instanceof ApiError ? err.message : '人物关系暂时无法加载。');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accept, id, query, store, user]);

  const generate = async (refresh: boolean) => {
    const ownerId = userIdRef.current;
    if (!id || !ownerId || generating) return;
    setGenerating(true);
    setNotice(null);
    setError(null);
    try {
      const next = await api.extractCharacters(id, extractInput(query, refresh));
      if (userIdRef.current !== ownerId) return;
      if (accept(next)) {
        setNotice(next.generatedChunks > 0
          ? `这次整理了 ${next.generatedChunks} 段已读内容。`
          : '当前进度没有新的片段需要整理。');
      }
    } catch (err) {
      const network = isServiceOutage(err);
      setOffline(network);
      setError(err instanceof ApiError ? err.message : '人物整理失败。');
    } finally {
      setGenerating(false);
    }
  };

  const blocked = graph?.blocked ?? null;
  const canGenerate = Boolean(graph && !blocked && graph.modelConfigured);
  const title = graph?.title || '人物关系';

  return (
    <AppShell>
      <main className="page-main">
        <div className="container insights-page">
          <div className="insights-head">
            <div>
              <Link to={id ? `/books/${id}` : '/'} className="btn btn-ghost btn-sm">
                <ArrowLeft size={14} /> 返回书籍
              </Link>
              <h1 className="page-title" style={{ marginTop: 12 }}>{title}</h1>
              <p className="insights-note">
                人物和关系只从你已经读到的位置生成。需要先在设置里保存翻译模型，再由你点击开始。页面不会自动调用模型，也不会把后面的章节送出去。
              </p>
            </div>
            <Users size={28} color="var(--accent)" />
          </div>

          {loading && !graph && (
            <div className="empty-state" role="status">
              <Loader2 className="spinner" />
              <div className="empty-state-title">正在读取当前进度的人物</div>
            </div>
          )}

          {offline && (
            <div className="alert" role="status">
              网络不可用。只显示与当前阅读位置完全对应的缓存；更晚的人物、关系和别名不会拿出来。
            </div>
          )}
          {error && (
            <div className="alert alert-error" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}
          {notice && <div className="alert" role="status">{notice}</div>}

          {graph && (
            <>
              <section className="card card-body">
                <p className="insights-note" style={{ marginTop: 0 }}>{boundaryCopy(graph)}</p>
                <p className="insights-note">
                  已整理 {graph.coveredChunks} 段，还剩 {graph.remainingChunks} 段已读内容。
                  {graph.modelConfigured ? '将使用你已保存的翻译模型。' : '还没有可用的翻译模型。'}
                </p>
                <div className="insights-actions">
                  {blocked === 'nothing_read' && <span>请先开始阅读。读过的位置会被记下来，然后才能整理人物。</span>}
                  {!graph.modelConfigured && (
                    <Link to="/settings?section=translation" className="btn btn-secondary">去配置翻译模型</Link>
                  )}
                  {canGenerate && graph.remainingChunks > 0 && (
                    <Button type="button" className="btn btn-primary" disabled={generating} onClick={() => void generate(false)}>
                      {generating ? <Loader2 size={15} className="spinner" /> : null}
                      从已读内容生成
                    </Button>
                  )}
                  {canGenerate && graph.coveredChunks > 0 && (
                    <Button type="button" className="btn btn-secondary" disabled={generating} onClick={() => void generate(true)}>
                      重新整理正在看的片段
                    </Button>
                  )}
                  {canGenerate && graph.remainingChunks === 0 && graph.coveredChunks === 0 && (
                    <span>当前进度没有可整理的正文。</span>
                  )}
                </div>
              </section>
              {graph.characters.length > 0 ? (
                <CharacterGraphView graph={graph} />
              ) : blocked !== 'nothing_read' && (
                <div className="empty-state">
                  <div className="empty-state-title">这个进度还没有人物档案</div>
                  <p>生成之后，这里会列出已经读到的人物、关系和出处。</p>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </AppShell>
  );
}
