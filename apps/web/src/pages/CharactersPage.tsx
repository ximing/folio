import { CharacterGraphView, boundaryCopy } from '../components/CharacterGraphView.js';
import { AppShell } from '../components/AppShell.js';
import type { CharacterGraph } from '@folio/dto';
import { AlertCircle, ArrowLeft, Loader2, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ApiError, api } from '../lib/api.js';
import type { CreateCharacterLinkInput, UpdateCharacterCardInput } from '@folio/dto';
import {
  characterQueryFromParams,
  graphWithinCeiling,
  isNetworkFailure,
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
  const [busy, setBusy] = useState(false);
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

  const change = async (work: () => Promise<CharacterGraph>, done: string) => {
    const ownerId = userIdRef.current;
    if (!id || !ownerId || busy) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const next = await work();
      if (userIdRef.current !== ownerId) return;
      if (accept(next)) setNotice(done);
    } catch (err) {
      const network = isNetworkFailure(err) || (err instanceof ApiError && err.status >= 500);
      setOffline(network);
      setError(err instanceof ApiError ? err.message : '人物卡片没有保存。');
    } finally {
      setBusy(false);
    }
  };

  const saveCard = (cardId: string, input: UpdateCharacterCardInput) =>
    change(() => api.updateCharacterCard(id, cardId, input, query), '人物卡片已保存。');
  const removeCard = (cardId: string) =>
    change(() => api.deleteCharacterCard(id, cardId, query), '人物卡片已删除。');
  const removeExcerpt = (cardId: string, excerptId: string) =>
    change(() => api.deleteCharacterExcerpt(id, cardId, excerptId, query), '这句划线已去掉。');
  const addRelation = (input: CreateCharacterLinkInput) =>
    change(() => api.createCharacterLink(id, input, query), '关系已记下。');
  const removeRelation = (linkId: string) =>
    change(() => api.deleteCharacterLink(id, linkId, query), '关系已去掉。');

  const blocked = graph?.blocked ?? null;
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
                在正文里划选一句，记成人物卡片。关系由你自己连接。回看更早的章节时，晚于那个位置的划线会藏起来。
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
                {blocked === 'nothing_read' && <span>请先开始阅读。读过一句之后，才能把那句划成人物。</span>}
              </section>
              {graph.characters.length > 0 ? (
                <CharacterGraphView
                  graph={graph}
                  busy={busy}
                  onSaveCard={saveCard}
                  onDeleteCard={removeCard}
                  onDeleteExcerpt={removeExcerpt}
                  onCreateRelation={addRelation}
                  onDeleteRelation={removeRelation}
                />
              ) : blocked !== 'nothing_read' && (
                <div className="empty-state">
                  <div className="empty-state-title">这个进度还没有人物卡片</div>
                  <p>回到正文，划选一句，记成人物。</p>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </AppShell>
  );
}
