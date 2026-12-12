import type { SourceInfo, SourceSearchResponse, SourceSearchResult, SyncJob } from '@folio/dto';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  DownloadCloud,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AppShell } from '../components/AppShell';
import { TagInput } from '../components/TagInput';
import { useToast } from '../components/Toast';
import { ApiError, api } from '../lib/api';
import { formatRelativeTime } from '../lib/format';

const STATUS_META: Record<SyncJob['status'], { label: string; badgeClass: string }> = {
  pending: { label: '排队中', badgeClass: 'badge-warning' },
  running: { label: '同步中', badgeClass: 'badge-accent' },
  completed: { label: '已完成', badgeClass: 'badge-success' },
  failed: { label: '失败', badgeClass: 'badge-danger' },
  cancelled: { label: '已取消', badgeClass: '' },
};

export function SourcesPage() {
  const { notify } = useToast();

  // Sources catalog
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState<string | null>(null);

  // Aggregated search
  const [keyword, setKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResponse, setSearchResponse] = useState<SourceSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [syncTags, setSyncTags] = useState<string[]>([]);
  const [syncingUrl, setSyncingUrl] = useState<string | null>(null);

  // Direct URL sync form
  const [showDirectForm, setShowDirectForm] = useState(false);
  const [directUrl, setDirectUrl] = useState('');
  const [directSourceId, setDirectSourceId] = useState('');
  const [directTitle, setDirectTitle] = useState('');
  const [directAuthor, setDirectAuthor] = useState('');
  const [directTags, setDirectTags] = useState<string[]>([]);
  const [directMaxChapters, setDirectMaxChapters] = useState('');
  const [directSubmitting, setDirectSubmitting] = useState(false);

  // Sync jobs queue
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const loadSources = useCallback(async () => {
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const list = await api.listSources();
      setSources(list);
      setSelectedSourceIds(list.filter((s) => s.enabled).map((s) => s.id));
    } catch (err) {
      setSourcesError(err instanceof ApiError ? err.message : '暂时无法加载书源列表。');
    } finally {
      setSourcesLoading(false);
    }
  }, []);

  const loadJobs = useCallback(async (silent = false) => {
    if (!silent) setJobsLoading(true);
    try {
      const list = await api.listSyncJobs();
      setJobs(list);
    } catch {
      // Keep previous list on transient poll failure
    } finally {
      if (!silent) setJobsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSources();
    void loadJobs();
  }, [loadSources, loadJobs]);

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.status === 'pending' || j.status === 'running'),
    [jobs],
  );

  // Auto-poll sync jobs every 2.5s while any job is pending/running
  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void loadJobs(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasActiveJobs, loadJobs]);

  const toggleSource = (id: string) => {
    setSelectedSourceIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!keyword.trim()) return;
    setSearching(true);
    setSearchError(null);
    setShowErrors(false);
    try {
      const res = await api.searchSources(
        keyword.trim(),
        selectedSourceIds.length > 0 ? selectedSourceIds : undefined,
      );
      setSearchResponse(res);
    } catch (err) {
      setSearchError(err instanceof ApiError ? err.message : '书源检索失败，请稍后重试。');
    } finally {
      setSearching(false);
    }
  };

  const handleSyncFromResult = async (result: SourceSearchResult) => {
    setSyncingUrl(result.url);
    try {
      const job = await api.createSyncJob({
        sourceId: result.sourceId,
        url: result.url,
        title: result.title,
        author: result.author || undefined,
        tags: syncTags.length > 0 ? syncTags : undefined,
      });
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      notify(`已开始同步《${result.title}》`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '发起同步任务失败', 'error');
    } finally {
      setSyncingUrl(null);
    }
  };

  const handleDirectSync = async (e: FormEvent) => {
    e.preventDefault();
    if (!directUrl.trim()) return;
    setDirectSubmitting(true);
    try {
      const maxChap = directMaxChapters.trim() ? Number(directMaxChapters.trim()) : undefined;
      const job = await api.createSyncJob({
        url: directUrl.trim(),
        sourceId: directSourceId || undefined,
        title: directTitle.trim() || undefined,
        author: directAuthor.trim() || undefined,
        tags: directTags.length > 0 ? directTags : undefined,
        maxChapters: Number.isFinite(maxChap) && maxChap && maxChap > 0 ? maxChap : undefined,
      });
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      setDirectUrl('');
      setDirectTitle('');
      setDirectAuthor('');
      setDirectTags([]);
      setDirectMaxChapters('');
      notify('已提交按网址同步任务', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '创建同步任务失败', 'error');
    } finally {
      setDirectSubmitting(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setCancellingId(jobId);
    try {
      const updated = await api.cancelSyncJob(jobId);
      setJobs((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      notify('已取消同步任务', 'info');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '取消任务失败', 'error');
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <AppShell>
      <div className="page-header">
        <div>
          <h1 className="page-title">书源检索与同步</h1>
          <p className="page-subtitle">
            聚合检索内置书源，将全本小说一键拉取并整理入你的私人书库。
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setShowDirectForm((v) => !v)}
        >
          <Link2 size={15} />
          <span>{showDirectForm ? '收起按网址同步' : '按网址直接同步'}</span>
        </button>
      </div>

      {showDirectForm && (
        <section className="card" style={{ marginBottom: 20 }}>
          <div className="card-body">
            <h2 className="section-title">按网址直接同步</h2>
            <form
              onSubmit={handleDirectSync}
              style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
                <div className="field">
                  <label className="field-label" htmlFor="direct-url">
                    书籍详情页网址 *
                  </label>
                  <input
                    id="direct-url"
                    type="url"
                    required
                    className="input"
                    placeholder="https://..."
                    value={directUrl}
                    onChange={(e) => setDirectUrl(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="direct-source">
                    指定书源（选填）
                  </label>
                  <select
                    id="direct-source"
                    className="select"
                    value={directSourceId}
                    onChange={(e) => setDirectSourceId(e.target.value)}
                  >
                    <option value="">自动匹配书源</option>
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px', gap: 12 }}>
                <div className="field">
                  <label className="field-label" htmlFor="direct-title">
                    覆盖书名（选填）
                  </label>
                  <input
                    id="direct-title"
                    className="input input-sm"
                    placeholder="留空则从页面解析"
                    value={directTitle}
                    onChange={(e) => setDirectTitle(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="direct-author">
                    覆盖作者（选填）
                  </label>
                  <input
                    id="direct-author"
                    className="input input-sm"
                    placeholder="留空则从页面解析"
                    value={directAuthor}
                    onChange={(e) => setDirectAuthor(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="direct-max">
                    最大章节数
                  </label>
                  <input
                    id="direct-max"
                    type="number"
                    min={1}
                    max={50000}
                    className="input input-sm"
                    placeholder="不限"
                    value={directMaxChapters}
                    onChange={(e) => setDirectMaxChapters(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label className="field-label">入库标签（选填）</label>
                <TagInput value={directTags} onChange={setDirectTags} />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowDirectForm(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={directSubmitting || !directUrl.trim()}
                >
                  {directSubmitting ? (
                    <Loader2 size={15} className="spinner" />
                  ) : (
                    <DownloadCloud size={15} />
                  )}
                  <span>开始同步</span>
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      <div className="sources-layout">
        {/* Left: Source Selection & Search */}
        <section className="card">
          <div className="card-body">
            <h2 className="section-title">聚合搜书</h2>

            {sourcesError && (
              <div className="alert alert-warning" style={{ marginBottom: 14 }}>
                <AlertTriangle size={16} />
                <span>{sourcesError}</span>
              </div>
            )}

            <div style={{ marginBottom: 14 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                  fontSize: 12.5,
                  color: 'var(--text-secondary)',
                }}
              >
                <span>
                  可用书源（已选 {selectedSourceIds.length} / {sources.length}）
                </span>
                {sources.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ height: 24, padding: '0 6px' }}
                    onClick={() =>
                      setSelectedSourceIds(
                        selectedSourceIds.length === sources.length
                          ? []
                          : sources.map((s) => s.id),
                      )
                    }
                  >
                    {selectedSourceIds.length === sources.length ? '清空选择' : '全选书源'}
                  </button>
                )}
              </div>

              {sourcesLoading ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)' }}>
                  <Loader2 size={14} className="spinner" />
                  <span style={{ fontSize: 13 }}>加载书源…</span>
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {sources.map((src) => {
                    const active = selectedSourceIds.includes(src.id);
                    return (
                      <button
                        key={src.id}
                        type="button"
                        className={`chip chip-clickable ${active ? 'chip-active' : ''}`}
                        onClick={() => toggleSource(src.id)}
                        title={src.homepage}
                      >
                        <span>{src.name}</span>
                        {!src.enabled && <span style={{ opacity: 0.6 }}>（已停用）</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <form onSubmit={handleSearch} style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
              <div className="search-input-wrap">
                <Search size={16} className="search-input-icon" />
                <input
                  type="search"
                  className="input"
                  placeholder="输入书名或作者名搜索在线书源…"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={searching || !keyword.trim()}
              >
                {searching ? <Loader2 size={15} className="spinner" /> : <Search size={15} />}
                <span>{searching ? '搜索中…' : '搜索'}</span>
              </button>
            </form>

            <div className="field" style={{ marginBottom: 16 }}>
              <label className="field-label" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                同步时自动附加的标签（选填）
              </label>
              <TagInput
                value={syncTags}
                onChange={setSyncTags}
                placeholder="例如：玄幻、连载（不填亦可直接同步）"
              />
            </div>

            {searchError && (
              <div className="alert alert-error" style={{ marginBottom: 14 }}>
                <AlertCircle size={16} />
                <span>{searchError}</span>
              </div>
            )}

            {searchResponse && (
              <div>
                {searchResponse.errors.length > 0 && (
                  <div className="alert alert-warning" style={{ marginBottom: 14, flexDirection: 'column' }}>
                    <button
                      type="button"
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        width: '100%',
                        color: 'inherit',
                        fontWeight: 500,
                      }}
                      onClick={() => setShowErrors((v) => !v)}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <AlertTriangle size={15} />
                        <span>{searchResponse.errors.length} 个书源响应超时或失败</span>
                      </span>
                      {showErrors ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </button>
                    {showErrors && (
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
                        {searchResponse.errors.map((item) => (
                          <li key={item.sourceId}>
                            <strong>{item.sourceName}</strong>：{item.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>
                  关键词「{searchResponse.keyword}」共返回 {searchResponse.results.length} 条结果
                </div>

                {searchResponse.results.length === 0 ? (
                  <div className="empty-state" style={{ padding: '32px 16px' }}>
                    <p>未从已选书源检索到匹配小说，可尝试更换关键词或切换书源。</p>
                  </div>
                ) : (
                  <div className="result-list">
                    {searchResponse.results.map((item) => {
                      const isSyncing = syncingUrl === item.url;
                      return (
                        <div key={`${item.sourceId}-${item.url}`} className="result-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 16 }}>
                                {item.title}
                              </strong>
                              <span className="badge">{item.sourceName}</span>
                            </div>
                            <div
                              style={{
                                fontSize: 12.5,
                                color: 'var(--text-secondary)',
                                marginTop: 4,
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: 10,
                              }}
                            >
                              <span>作者：{item.author || '佚名'}</span>
                              {item.latestChapter && <span>最新：{item.latestChapter}</span>}
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className="btn btn-ghost btn-sm"
                              title="在新标签页查看源站"
                            >
                              <ExternalLink size={14} />
                            </a>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={isSyncing}
                              onClick={() => void handleSyncFromResult(item)}
                            >
                              {isSyncing ? (
                                <Loader2 size={14} className="spinner" />
                              ) : (
                                <DownloadCloud size={14} />
                              )}
                              <span>一键同步到我的书库</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right: Sync Job Queue */}
        <aside className="card">
          <div className="card-body">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 14,
              }}
            >
              <h2 className="section-title" style={{ margin: 0 }}>
                同步任务队列
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void loadJobs()}
                title="刷新队列"
              >
                <RefreshCw size={14} className={hasActiveJobs ? 'spinner' : ''} />
                <span>刷新</span>
              </button>
            </div>

            {jobsLoading ? (
              <div style={{ textAlign: 'center', padding: '28px 0', color: 'var(--text-secondary)' }}>
                <Loader2 size={18} className="spinner" />
              </div>
            ) : jobs.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '32px 12px', color: 'var(--text-secondary)' }}>
                <p style={{ margin: 0, fontSize: 13 }}>暂无同步任务。</p>
                <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
                  在左侧搜书或点击「按网址直接同步」发起拉取。
                </p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {jobs.map((job) => {
                  const meta = STATUS_META[job.status];
                  const active = job.status === 'pending' || job.status === 'running';
                  const percent =
                    job.totalChapters > 0
                      ? Math.min(100, Math.round((job.fetchedChapters / job.totalChapters) * 100))
                      : job.status === 'completed'
                        ? 100
                        : 0;

                  return (
                    <div key={job.id} className="job-card">
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontFamily: 'var(--font-serif)',
                              fontWeight: 600,
                              fontSize: 15,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {job.title || job.sourceUrl}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                            {job.sourceName || job.sourceId || '自定义来源'}
                            {job.author ? ` · ${job.author}` : ''} · {formatRelativeTime(job.updatedAt)}
                          </div>
                        </div>
                        <span className={`badge ${meta.badgeClass}`}>{meta.label}</span>
                      </div>

                      <div>
                        <div className="progress-row">
                          <span>
                            {job.totalChapters > 0
                              ? `已拉取 ${job.fetchedChapters} / ${job.totalChapters} 章`
                              : active
                                ? '正在解析目录…'
                                : `已拉取 ${job.fetchedChapters} 章`}
                          </span>
                          {job.failedChapters > 0 && (
                            <span style={{ color: 'var(--danger)' }}>
                              失败 {job.failedChapters} 章
                            </span>
                          )}
                        </div>
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${percent}%` }} />
                        </div>
                      </div>

                      {job.errorMessage && (
                        <div style={{ fontSize: 12, color: 'var(--danger)', lineHeight: 1.5 }}>
                          {job.errorMessage}
                        </div>
                      )}

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                        {active && (
                          <button
                            type="button"
                            className="btn btn-danger-outline btn-sm"
                            disabled={cancellingId === job.id}
                            onClick={() => void handleCancelJob(job.id)}
                          >
                            <XCircle size={13} />
                            <span>取消任务</span>
                          </button>
                        )}
                        {job.status === 'completed' && job.bookId && (
                          <>
                            <Link to={`/books/${job.bookId}`} className="btn btn-secondary btn-sm">
                              查看详情
                            </Link>
                            <Link to={`/books/${job.bookId}/read`} className="btn btn-primary btn-sm">
                              <BookOpen size={13} />
                              <span>打开阅读</span>
                            </Link>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>
    </AppShell>
  );
}
