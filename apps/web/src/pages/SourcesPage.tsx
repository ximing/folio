import { Button, Disclosure, Input, NumberField, Option, Select, TextArea } from '../components/controls.js';
import {
  BOOK_CATEGORIES,
  type BookCategory,
  type CatalogCrawlState,
  type CatalogSummary,
  type RetrySyncJobInput,
  type SourceInfo,
  type SourceSearchResponse,
  type SourceSearchResult,
  type SyncBatchDetail,
  type SyncBatchItemInput,
  type SyncDuplicatePolicy,
  type SyncJob,
  type SyncJobChapterFailure,
} from '@folio/dto';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Compass,
  DownloadCloud, ExternalLink,
  Layers,
  Link2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AppShell } from '../components/AppShell.js';
import { LibraryStorage } from '../components/LibraryStorage.js';
import { isJobActive, jobKind, jobLabel } from '../lib/sync-view.js';
import { TagInput } from '../components/TagInput.js';
import { useToast } from '../components/Toast.js';
import { ApiError, api } from '../lib/api.js';
import { formatDateTime, formatRelativeTime } from '../lib/format.js';

const JOBS_PAGE_SIZE = 20;

const STATUS_BADGE: Record<SyncJob['status'], string> = {
  pending: 'badge-warning', running: 'badge-accent', completed: 'badge-success',
  partial_completed: 'badge-warning', failed: 'badge-danger', cancelled: '', skipped: '',
};

const DUPLICATE_POLICY_OPTIONS: Array<{ value: SyncDuplicatePolicy; label: string }> = [
  { value: 'upgrade_if_better', label: '已有更全时跳过 / 新源更全则升级' },
  { value: 'skip_existing', label: '已有则跳过' },
  { value: 'keep_both', label: '强制另存' },
];

type JobFilterTab = 'all' | 'active' | 'partial_completed' | 'failed' | 'skipped';

const JOB_FILTER_TABS: Array<{ value: JobFilterTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '进行中' },
  { value: 'partial_completed', label: '部分缺章' },
  { value: 'failed', label: '失败归档' },
  { value: 'skipped', label: '已跳过' },
];

const CATALOG_TIER_OPTIONS: Array<{ value: 1 | 2 | 3; label: string }> = [
  { value: 1, label: '仅 Tier 1 热门完本榜' },
  { value: 2, label: 'Tier 1 + 2 全本库（推荐）' },
  { value: 3, label: '全部 Tier 1~3 全站书库' },
];

const CATALOG_FEED_STATUS_META: Record<
  CatalogCrawlState['status'],
  { label: string; badgeClass: string }
> = {
  active: { label: '巡航中', badgeClass: 'badge-accent' },
  paused: { label: '已暂停', badgeClass: '' },
  completed: { label: '已巡完', badgeClass: 'badge-success' },
  error: { label: '异常', badgeClass: 'badge-danger' },
};

function parseBatchTextToItems(rawText: string): SyncBatchItemInput[] {
  const items: SyncBatchItemInput[] = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (/^https?:\/\//i.test(line)) {
      items.push({ url: line });
      continue;
    }

    if (line.includes('\t')) {
      const [titlePart, ...rest] = line.split('\t');
      const title = titlePart?.trim() ?? '';
      const author = rest.join(' ').trim();
      if (title) {
        items.push(author ? { title, author } : { title });
      }
      continue;
    }

    const multiSpaceMatch = line.match(/^(.+?)\s{2,}(.+)$/);
    if (multiSpaceMatch) {
      const title = multiSpaceMatch[1]!.trim();
      const author = multiSpaceMatch[2]!.trim();
      if (title) {
        items.push(author ? { title, author } : { title });
      }
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length === 2 && parts[0] && parts[1]) {
      items.push({ title: parts[0], author: parts[1] });
    } else {
      items.push({ title: line });
    }
  }
  return items;
}

export function SourcesPage() {
  const { notify } = useToast();

  const [params] = useSearchParams();
  const view = params.get('view');
  const showJobs = view === 'jobs';
  const showCatalog = view === 'catalog';
  const creating = !showJobs && !showCatalog;
  const [method, setMethod] = useState<'search' | 'direct' | 'batch'>('search');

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
  const [searchDuplicatePolicy, setSearchDuplicatePolicy] =
    useState<SyncDuplicatePolicy>('upgrade_if_better');
  const [syncingUrl, setSyncingUrl] = useState<string | null>(null);

  // Direct URL sync form
  const [directUrl, setDirectUrl] = useState('');
  const [directSourceId, setDirectSourceId] = useState('');
  const [directTitle, setDirectTitle] = useState('');
  const [directAuthor, setDirectAuthor] = useState('');
  const [directTags, setDirectTags] = useState<string[]>([]);
  const [directCategory, setDirectCategory] = useState<BookCategory | ''>('');
  const [directDuplicatePolicy, setDirectDuplicatePolicy] =
    useState<SyncDuplicatePolicy>('upgrade_if_better');
  const [directMaxChapters, setDirectMaxChapters] = useState('');
  const [directSubmitting, setDirectSubmitting] = useState(false);

  // Batch sync panel
  const [batchName, setBatchName] = useState('');
  const [batchText, setBatchText] = useState('');
  const [batchTags, setBatchTags] = useState<string[]>([]);
  const [batchDuplicatePolicy, setBatchDuplicatePolicy] =
    useState<SyncDuplicatePolicy>('upgrade_if_better');
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchResult, setBatchResult] = useState<SyncBatchDetail | null>(null);

  // Sync jobs queue & archive
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [jobsTotal, setJobsTotal] = useState(0);
  const [queueFilter, setJobTab] = useState<JobFilterTab>('all');
  const [queuePage, setJobPage] = useState(1);
  const jobTab = showJobs ? queueFilter : 'all';
  const jobPage = showJobs ? queuePage : 1;
  const [jobsError, setJobsError] = useState(false);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [retryingKey, setRetryingKey] = useState<string | null>(null);

  // Inline failure drawer state per job
  const [expandedFailures, setExpandedFailures] = useState<Record<string, boolean>>({});
  const [jobFailuresMap, setJobFailuresMap] = useState<Record<string, SyncJobChapterFailure[]>>({});
  const [loadingFailuresMap, setLoadingFailuresMap] = useState<Record<string, boolean>>({});

  // Site-wide catalog crawl & dedup pool
  const [catalogSummary, setCatalogSummary] = useState<CatalogSummary | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogFeedsExpanded, setCatalogFeedsExpanded] = useState(false);
  const [catalogTier, setCatalogTier] = useState<1 | 2 | 3>(2);
  const [catalogStarting, setCatalogStarting] = useState(false);
  const [catalogPausingAll, setCatalogPausingAll] = useState(false);
  const [togglingFeedId, setTogglingFeedId] = useState<string | null>(null);

  const hasEnabledSources = sources.some((source) => source.enabled);
  const searchableEnabledSources = useMemo(
    () => sources.filter((s) => s.enabled && s.searchable),
    [sources],
  );
  const nonSearchableOrDisabledSources = useMemo(
    () => sources.filter((s) => !s.enabled || !s.searchable),
    [sources],
  );

  const loadSources = useCallback(async () => {
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const list = await api.listSources();
      setSources(list);
      setSelectedSourceIds(list.filter((s) => s.enabled && s.searchable).map((s) => s.id));
    } catch (err) {
      setSourcesError(err instanceof ApiError ? err.message : '暂时无法加载书源列表。');
    } finally {
      setSourcesLoading(false);
    }
  }, []);

  const jobRequest = useRef(0);
  const summaryRequest = useRef(0);

  const loadJobs = useCallback(
    async (silent = false) => {
      const request = ++jobRequest.current;
      if (!silent) setJobsLoading(true);
      try {
        if (jobTab === 'active') {
          const [runningRes, pendingRes] = await Promise.all([
            api.listSyncJobs({ status: 'running', page: 1, pageSize: JOBS_PAGE_SIZE }),
            api.listSyncJobs({ status: 'pending', page: 1, pageSize: JOBS_PAGE_SIZE }),
          ]);
          if (request !== jobRequest.current) return;
          const seen = new Set<string>();
          const merged: SyncJob[] = [];
          for (const item of [...runningRes.items, ...pendingRes.items]) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            merged.push(item);
          }
          merged.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          setJobs(merged);
          setJobsTotal(runningRes.total + pendingRes.total);
        } else {
          const res = await api.listSyncJobs({
            status: jobTab === 'all' ? undefined : jobTab,
            page: jobPage,
            pageSize: JOBS_PAGE_SIZE,
          });
          if (request !== jobRequest.current) return;
          setJobs(res.items);
          setJobsTotal(res.total);
        }
        setJobsError(false);
      } catch {
        if (request === jobRequest.current && !silent) setJobsError(true);
      } finally {
        if (request === jobRequest.current) setJobsLoading(false);
      }
    },
    [jobTab, jobPage],
  );

  const loadCatalogSummary = useCallback(async (silent = false) => {
    const request = ++summaryRequest.current;
    if (!silent) setCatalogLoading(true);
    try {
      const summary = await api.getCatalogSummary();
      if (request !== summaryRequest.current) return;
      setCatalogSummary(summary);
      setCatalogError(null);
    } catch (err) {
      if (!silent && request === summaryRequest.current) {
        setCatalogError(err instanceof ApiError ? err.message : '暂时无法加载全站书库巡航状态。');
      }
    } finally {
      if (request === summaryRequest.current) setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  useEffect(() => {
    void loadCatalogSummary();
  }, [loadCatalogSummary]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const hasActiveJobs = jobs.some(isJobActive);
  const busy = hasActiveJobs || Boolean(catalogSummary?.activeFeeds ||
    catalogSummary?.activeRepairs || catalogSummary?.activeRefreshes);
  const refresh = useCallback(() => {
    void loadJobs(true);
    void loadCatalogSummary(true);
  }, [loadJobs, loadCatalogSummary]);

  // Background maintenance can start while the catalog is idle. Refresh on return to this tab.
  useEffect(() => {
    const refreshVisible = () => { if (!document.hidden) refresh(); };
    const timer = window.setInterval(refreshVisible, busy ? 2500 : 30000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [busy, refresh]);

  const toggleSource = (id: string) => {
    setSelectedSourceIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!keyword.trim() || !selectedSourceIds.length) return;
    setSearching(true);
    setSearchError(null);
    setShowErrors(false);
    try {
      const res = await api.searchSources(keyword.trim(), selectedSourceIds);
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
        duplicatePolicy: searchDuplicatePolicy,
      });
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      setJobTab('all');
      setJobPage(1);
      void loadJobs(true);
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
        category: directCategory || undefined,
        duplicatePolicy: directDuplicatePolicy,
        maxChapters: Number.isFinite(maxChap) && maxChap && maxChap > 0 ? maxChap : undefined,
      });
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      void loadJobs(true);
      setJobTab('all');
      setJobPage(1);
      setDirectUrl('');
      setDirectTitle('');
      setDirectAuthor('');
      setDirectTags([]);
      setDirectCategory('');
      setDirectMaxChapters('');
      notify('已提交按网址同步任务', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '创建同步任务失败', 'error');
    } finally {
      setDirectSubmitting(false);
    }
  };

  const handleBatchSync = async (e: FormEvent) => {
    e.preventDefault();
    const items = parseBatchTextToItems(batchText);
    if (items.length === 0) {
      notify('请至少输入一行网址或书名', 'error');
      return;
    }
    setBatchSubmitting(true);
    setBatchResult(null);
    try {
      const detail = await api.createSyncBatch({
        name: batchName.trim() || undefined,
        items,
        duplicatePolicy: batchDuplicatePolicy,
        tags: batchTags.length > 0 ? batchTags : undefined,
        preferredSourceIds: selectedSourceIds.length > 0 ? selectedSourceIds : undefined,
      });
      setBatchResult(detail);
      setJobTab('all');
      setJobPage(1);
      void loadJobs();
      notify(
        `批量提交完成：已入队 ${detail.queuedCount} 项，未解析 ${detail.unresolvedItems.length} 项`,
        detail.queuedCount > 0 ? 'success' : 'info',
      );
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '批量同步提交失败', 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setCancellingId(jobId);
    try {
      const updated = await api.cancelSyncJob(jobId);
      setJobs((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      refresh();
      notify('已取消同步任务', 'info');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '取消任务失败', 'error');
    } finally {
      setCancellingId(null);
    }
  };

  const handleRetryJob = async (jobId: string, mode: RetrySyncJobInput['mode']) => {
    const key = `${jobId}:${mode}`;
    setRetryingKey(key);
    try {
      const updated = await api.retrySyncJob(jobId, { mode });
      setJobs((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setExpandedFailures((prev) => ({ ...prev, [jobId]: false }));
      refresh();
      const label =
        mode === 'failed_chapters_only'
          ? '缺章补抓任务'
          : mode === 'full'
            ? '重头抓取任务'
            : '断点续传任务';
      notify(`已提交${label}`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '重试同步任务失败', 'error');
    } finally {
      setRetryingKey(null);
    }
  };

  const handleToggleFailures = async (job: SyncJob) => {
    const jobId = job.id;
    const nextOpen = !expandedFailures[jobId];
    setExpandedFailures((prev) => ({ ...prev, [jobId]: nextOpen }));
    if (nextOpen) {
      setLoadingFailuresMap((prev) => ({ ...prev, [jobId]: true }));
      try {
        // Repair jobs resolve gaps recorded by earlier jobs on the same book.
        const items = job.repairMissing && job.bookId
          ? await api.listBookMissingChapters(job.bookId)
          : await api.listSyncJobFailures(jobId);
        setJobFailuresMap((prev) => ({ ...prev, [jobId]: items.filter((f) => !f.resolvedAt) }));
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '加载缺章明细失败', 'error');
      } finally {
        setLoadingFailuresMap((prev) => ({ ...prev, [jobId]: false }));
      }
    }
  };

  const handleStartCatalogCrawl = async () => {
    ++summaryRequest.current;
    setCatalogStarting(true);
    try {
      const summary = await api.startCatalogCrawls({
        maxTier: catalogTier,
        autoEnqueue: true,
      });
      setCatalogSummary(summary);
      setCatalogError(null);
      if (summary.feeds.length > 0) {
        setCatalogFeedsExpanded(true);
      }
      void loadJobs(true);
      notify(`已开启全站巡航同步（Tier 1~${catalogTier}，活跃通道 ${summary.activeFeeds} 个）`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '开启全站巡航同步失败', 'error');
    } finally {
      setCatalogStarting(false);
    }
  };

  const handlePauseAllCatalogCrawls = async () => {
    ++summaryRequest.current;
    setCatalogPausingAll(true);
    try {
      const summary = await api.pauseAllCatalogCrawls();
      setCatalogSummary(summary);
      setCatalogError(null);
      notify('已暂停全部书库巡航通道', 'info');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '暂停巡航失败', 'error');
    } finally {
      setCatalogPausingAll(false);
    }
  };

  const handleToggleCatalogFeed = async (feed: CatalogCrawlState) => {
    setTogglingFeedId(feed.id);
    const nextStatus: 'active' | 'paused' = feed.status === 'active' ? 'paused' : 'active';
    try {
      const updated = await api.updateCatalogCrawl(feed.id, {
        status: nextStatus,
        ...(feed.status === 'completed' ? { resetCursor: true } : {}),
      });
      setCatalogSummary((prev) => {
        if (!prev) return prev;
        const nextFeeds = prev.feeds.map((item) => (item.id === updated.id ? updated : item));
        return {
          ...prev,
          activeFeeds: nextFeeds.filter((item) => item.status === 'active').length,
          feeds: nextFeeds,
        };
      });
      void loadCatalogSummary(true);
      notify(
        nextStatus === 'active'
          ? `已恢复巡航「${feed.label}」`
          : `已暂停巡航「${feed.label}」`,
        'info',
      );
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '更新巡航通道状态失败', 'error');
    } finally {
      setTogglingFeedId(null);
    }
  };

  const changeJobPage = (next: number) => {
    setJobPage(next);
    window.scrollTo(0, 0);
  };

  const showLatestJobs = () => {
    setJobTab('all');
    changeJobPage(1);
  };

  const parsedBatchCount = useMemo(() => parseBatchTextToItems(batchText).length, [batchText]);
  const totalJobPages = Math.max(1, Math.ceil(jobsTotal / JOBS_PAGE_SIZE));

  return (
    <AppShell>
      <div className="workspace-heading">
        <h1 className="page-title">{showJobs ? '任务队列' : showCatalog ? '巡航与存储' : '找书与导入'}</h1>
        {!showCatalog && catalogSummary && (
          <Link to="?view=catalog" className="crawl-indicator">
            <Compass size={15} />
            {catalogSummary.storageBudgetPaused || catalogSummary.diskSafetyPaused
              ? '自动入库已暂停'
              : catalogSummary.activeFeeds ? `${catalogSummary.activeFeeds} 个巡航通道已启用` : '巡航未运行'}
          </Link>
        )}
      </div>
      {(creating || showCatalog) && (
        <Disclosure
          className="source-notice"
          summary="书源与免责声明 · 本项目不提供书源，请自行获取并配置合法书源"
        >
          <p>
            Folio 不提供小说资源或第三方站点的访问授权。书源由所连接的服务器管理，请仅同步有权保存的作品。
            请遵守来源站点的使用条款，未经授权请勿抓取或传播作品。第三方内容的完整性和可用性可能发生变化。
          </p>
        </Disclosure>
      )}
      {(creating || showCatalog) && !sourcesLoading && !sourcesError && !hasEnabledSources && (
        <div className="alert alert-info" role="status">
          当前服务器没有启用书源。请联系管理员配置书源，或通过「上传小说」导入自己的 TXT 文件。
        </div>
      )}
      {showCatalog && (
        <section className="card catalog-card">
          <div className="card-body">
            <div className="catalog-card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h2
                  className="section-title"
                  style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}
                >
                  <Compass size={17} />
                  <span>书库概览</span>
                </h2>
                {catalogSummary && (
                  <>
                    <span
                      className={`badge ${catalogSummary.activeFeeds > 0 ? 'badge-accent' : ''}`}
                    >
                      {catalogSummary.activeFeeds > 0
                        ? `已启用 ${catalogSummary.activeFeeds} 个通道`
                        : '未运行'}
                    </span>
                    {catalogSummary.storageBudgetPaused && (
                      <span className="badge badge-danger">OSS 达到上限，暂停自动入库</span>
                    )}
                    {catalogSummary.diskSafetyPaused && (
                      <span className="badge badge-danger">磁盘空间不足，暂停自动入库</span>
                    )}
                  </>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => { void loadCatalogSummary(); void loadJobs(true); }}
                  title="刷新巡航状态"
                >
                  <RefreshCw size={14} className={catalogLoading ? 'spinner' : ''} />
                  <span>刷新</span>
                </Button>
              </div>
            </div>

            <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {catalogError && (
                <div className="alert alert-warning">
                  <AlertTriangle size={15} />
                  <span>{catalogError}</span>
                </div>
              )}

              {catalogLoading && !catalogSummary ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    color: 'var(--text-secondary)',
                    fontSize: 13,
                  }}
                >
                  <Loader2 size={14} className="spinner" />
                  <span>正在加载全站巡航状态…</span>
                </div>
              ) : (
                catalogSummary && (
                  <>
                    <LibraryStorage summary={catalogSummary} />
                    <div className="catalog-metrics-grid">
                      <div className="catalog-metric">
                        <span className="catalog-metric-label">已发现源条目</span>
                        <strong className="catalog-metric-value">
                          {catalogSummary.totalEntries.toLocaleString('zh-CN')}
                        </strong>
                      </div>
                      <div className="catalog-metric">
                        <span className="catalog-metric-label">去重后独立书目</span>
                        <strong className="catalog-metric-value">
                          {catalogSummary.uniqueBooks.toLocaleString('zh-CN')}
                        </strong>
                      </div>
                      <div className="catalog-metric catalog-metric-wide">
                        <span className="catalog-metric-label">同步进度与去重池</span>
                        <div className="catalog-status-breakdown">
                          <span className="badge badge-success">
                            已入库 {catalogSummary.syncedCount.toLocaleString('zh-CN')}
                          </span>
                          <span className="badge badge-accent">
                            排队中 {catalogSummary.queuedCount.toLocaleString('zh-CN')}
                          </span>
                          <span className="badge">
                            跨源去重跳过 {catalogSummary.duplicateSkippedCount.toLocaleString('zh-CN')}
                          </span>
                          <span className="badge badge-warning">
                            待入队 {catalogSummary.discoveredCount.toLocaleString('zh-CN')}
                          </span>
                          {catalogSummary.failedCount > 0 && (
                            <span className="badge badge-danger">
                              失败 {catalogSummary.failedCount.toLocaleString('zh-CN')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="catalog-controls">
                      <div className="catalog-controls-left">
                        <label
                          htmlFor="catalog-tier-select"
                          style={{ fontSize: 12.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}
                        >
                          巡航层级
                        </label>
                        <Select
                          id="catalog-tier-select"
                          className="select select-sm"
                          style={{ width: 'auto', maxWidth: '100%' }}
                          value={catalogTier}
                          onValueChange={(value) => setCatalogTier(Number(value) as 1 | 2 | 3)}
                        >
                          {CATALOG_TIER_OPTIONS.map((opt) => (
                            <Option key={opt.value} value={opt.value}>
                              {opt.label}
                            </Option>
                          ))}
                        </Select>
                      </div>
                      <div className="catalog-controls-actions">
                        <Button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={catalogStarting || !hasEnabledSources}
                          onClick={() => void handleStartCatalogCrawl()}
                        >
                          {catalogStarting ? (
                            <Loader2 size={14} className="spinner" />
                          ) : (
                            <Play size={14} />
                          )}
                          <span>开启全站巡航同步</span>
                        </Button>
                        <Button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={catalogPausingAll || catalogSummary.activeFeeds === 0}
                          onClick={() => void handlePauseAllCatalogCrawls()}
                        >
                          {catalogPausingAll ? (
                            <Loader2 size={14} className="spinner" />
                          ) : (
                            <Pause size={14} />
                          )}
                          <span>全部暂停</span>
                        </Button>
                      </div>
                    </div>

                    <div className="catalog-feeds-section">
                      <Button
                        type="button"
                        className="catalog-feeds-toggle"
                        onClick={() => setCatalogFeedsExpanded((v) => !v)}
                      >
                        <span>
                          已配置巡航通道（运行中 {catalogSummary.activeFeeds} / 共{' '}
                          {catalogSummary.feeds.length} 个）
                        </span>
                        {catalogFeedsExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </Button>

                      {catalogFeedsExpanded && (
                        <div className="catalog-feeds-list">
                          {catalogSummary.feeds.length === 0 ? (
                            <div
                              style={{
                                fontSize: 12.5,
                                color: 'var(--text-tertiary)',
                                padding: '8px 4px',
                              }}
                            >
                              {hasEnabledSources
                                ? '选择巡航层级，点击「开启全站巡航同步」即可自动发现与去重入库。'
                                : '配置并启用带巡航通道的书源后，即可开始巡航。'}
                            </div>
                          ) : (
                            catalogSummary.feeds.map((feed) => {
                              const statusMeta = CATALOG_FEED_STATUS_META[feed.status];
                              const isActive = feed.status === 'active';
                              const isUpdating = togglingFeedId === feed.id;
                              return (
                                <div key={feed.id} className="catalog-feed-row">
                                  <div className="catalog-feed-info">
                                    <span className="badge catalog-tier-badge">T{feed.tier}</span>
                                    <strong style={{ fontSize: 13 }}>
                                      {feed.sourceName || feed.sourceId}
                                    </strong>
                                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                                      {feed.label}
                                    </span>
                                    <span className={`badge ${statusMeta.badgeClass}`}>
                                      {statusMeta.label}
                                    </span>
                                    {feed.lastError && (
                                      <span
                                        style={{ fontSize: 11.5, color: 'var(--danger)' }}
                                        title={feed.lastError}
                                      >
                                        · {feed.lastError}
                                      </span>
                                    )}
                                  </div>
                                  <div className="catalog-feed-right">
                                    <span className="catalog-feed-stats">
                                      {feed.pagesCrawled} 页 · {feed.entriesDiscovered} 条
                                    </span>
                                    <Button
                                      type="button"
                                      className={`btn btn-sm ${isActive ? 'btn-secondary' : 'btn-primary'}`}
                                      disabled={isUpdating}
                                      onClick={() => void handleToggleCatalogFeed(feed)}
                                    >
                                      {isUpdating ? (
                                        <Loader2 size={12} className="spinner" />
                                      ) : isActive ? (
                                        <Pause size={12} />
                                      ) : (
                                        <Play size={12} />
                                      )}
                                      <span>
                                        {isActive
                                          ? '暂停'
                                          : feed.status === 'completed'
                                            ? '重新巡航'
                                            : '继续'}
                                      </span>
                                    </Button>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )
              )}
            </div>
          </div>
        </section>
      )}

      {creating && (
        <div className="sources-layout">
          <section className="card">
            <div className="card-body">
              <div className="method-picker" role="group" aria-label="同步方式">
                <Button aria-pressed={method === 'search'} onClick={() => setMethod('search')}>
                  <Search size={16} />搜书
                </Button>
                <Button aria-pressed={method === 'direct'} onClick={() => setMethod('direct')}>
                  <Link2 size={16} />网址导入
                </Button>
                <Button aria-pressed={method === 'batch'} onClick={() => setMethod('batch')}>
                  <Layers size={16} />批量导入
                </Button>
              </div>
              {method === 'batch' && (
                <>
                  <form
                    onSubmit={handleBatchSync}
                    style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
                  >
                    <div className="field-grid">
                      <div className="field">
                        <label className="field-label" htmlFor="batch-name">
                          批次名称（选填）
                        </label>
                        <Input
                          id="batch-name"
                          className="input input-sm"
                          maxLength={120}
                          placeholder="例如：周末书单"
                          value={batchName}
                          onChange={(e) => setBatchName(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="batch-dup-policy">
                          去重策略
                        </label>
                        <Select
                          id="batch-dup-policy"
                          className="select select-sm"
                          value={batchDuplicatePolicy}
                          onValueChange={(value) =>
                            setBatchDuplicatePolicy(value as SyncDuplicatePolicy)
                          }
                        >
                          {DUPLICATE_POLICY_OPTIONS.map((opt) => (
                            <Option key={opt.value} value={opt.value}>
                              {opt.label}
                            </Option>
                          ))}
                        </Select>
                      </div>
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor="batch-lines">
                        书单内容（每行一条，支持书籍网址或「书名 作者」，以 # 开头的行会被忽略）
                      </label>
                      <TextArea
                        id="batch-lines"
                        className="textarea"
                        rows={5}
                        placeholder={
                          'https://example.com/book/12345\n诡秘之主 爱潜水的乌贼\n凡人修仙传\t忘语'
                        }
                        value={batchText}
                        onChange={(e) => setBatchText(e.target.value)}
                      />
                      <span className="field-hint">当前已识别 {parsedBatchCount} 条待同步项</span>
                    </div>

                    <div className="field">
                      <label className="field-label">批量附加标签（选填）</label>
                      <TagInput value={batchTags} onChange={setBatchTags} />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                      <Button
                        type="submit"
                        className="btn btn-primary"
                        disabled={!hasEnabledSources || batchSubmitting || parsedBatchCount === 0}
                      >
                        {batchSubmitting ? (
                          <Loader2 size={15} className="spinner" />
                        ) : (
                          <Layers size={15} />
                        )}
                        <span>提交批量同步（{parsedBatchCount}）</span>
                      </Button>
                    </div>
                  </form>

                  {batchResult && (
                    <div
                      className={`alert ${batchResult.unresolvedItems.length > 0 ? 'alert-warning' : 'alert-success'}`}
                      style={{ marginTop: 14, flexDirection: 'column', gap: 8 }}
                    >
                      <div style={{ fontWeight: 500 }}>
                        批次「{batchResult.name || batchResult.id.slice(0, 8)}」已提交：共{' '}
                        {batchResult.totalItems} 项，成功入队 {batchResult.queuedCount} 项，未解析{' '}
                        {batchResult.unresolvedItems.length} 项。
                      </div>
                      {batchResult.unresolvedItems.length > 0 && (
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                          {batchResult.unresolvedItems.map((item, idx) => (
                            <li key={`${item.title}-${idx}`}>
                              <strong>{item.title}</strong>
                              {item.author ? `（${item.author}）` : ''}：{item.reason}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </>
              )}

              {method === 'direct' && (
                <>
                  <form
                    onSubmit={handleDirectSync}
                    style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
                  >
                    <div className="field-grid">
                      <div className="field">
                        <label className="field-label" htmlFor="direct-url">
                          书籍详情页网址 *
                        </label>
                        <Input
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
                        <Select
                          id="direct-source"
                          className="select"
                          value={directSourceId}
                          onValueChange={(value) => setDirectSourceId(value)}
                        >
                          <Option value="">自动匹配书源</Option>
                          {sources.map((s) => (
                            <Option key={s.id} value={s.id}>
                              {s.name}
                              {!s.enabled ? '（已停用）' : !s.searchable ? '（仅网址）' : ''}
                            </Option>
                          ))}
                        </Select>
                      </div>
                    </div>

                    <div className="field-grid">
                      <div className="field">
                        <label className="field-label" htmlFor="direct-title">
                          覆盖书名（选填）
                        </label>
                        <Input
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
                        <Input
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
                        <NumberField
                          id="direct-max"
                          min={1}
                          max={50000}
                          className="input input-sm"
                          placeholder="不限"
                          value={directMaxChapters}
                          onChange={(e) => setDirectMaxChapters(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="field-grid">
                      <div className="field">
                        <label className="field-label" htmlFor="direct-dup-policy">
                          去重策略
                        </label>
                        <Select
                          id="direct-dup-policy"
                          className="select select-sm"
                          value={directDuplicatePolicy}
                          onValueChange={(value) =>
                            setDirectDuplicatePolicy(value as SyncDuplicatePolicy)
                          }
                        >
                          {DUPLICATE_POLICY_OPTIONS.map((opt) => (
                            <Option key={opt.value} value={opt.value}>
                              {opt.label}
                            </Option>
                          ))}
                        </Select>
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="direct-category">
                          指定分类（选填）
                        </label>
                        <Select
                          id="direct-category"
                          className="select select-sm"
                          value={directCategory}
                          onValueChange={(value) => setDirectCategory(value as BookCategory | '')}
                        >
                          <Option value="">自动识别分类</Option>
                          {BOOK_CATEGORIES.map((cat) => (
                            <Option key={cat} value={cat}>
                              {cat}
                            </Option>
                          ))}
                        </Select>
                      </div>
                    </div>

                    <div className="field">
                      <label className="field-label">入库标签（选填）</label>
                      <TagInput value={directTags} onChange={setDirectTags} />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                      <Button
                        type="submit"
                        className="btn btn-primary"
                        disabled={!hasEnabledSources || directSubmitting || !directUrl.trim()}
                      >
                        {directSubmitting ? (
                          <Loader2 size={15} className="spinner" />
                        ) : (
                          <DownloadCloud size={15} />
                        )}
                        <span>开始同步</span>
                      </Button>
                    </div>
                  </form>
                </>
              )}

              {method === 'search' && (
                <>
                  <form onSubmit={handleSearch} style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
                    <div className="search-input-wrap">
                      <Search size={16} className="search-input-icon" />
                      <Input
                        type="search"
                        aria-label="搜索在线书源"
                        className="input"
                        placeholder="搜索书名或作者"
                        value={keyword}
                        onChange={(e) => setKeyword(e.target.value)}
                      />
                    </div>
                    <Button
                      type="submit"
                      className="btn btn-primary"
                      disabled={searching || !keyword.trim() || !selectedSourceIds.length}
                    >
                      {searching ? <Loader2 size={15} className="spinner" /> : <Search size={15} />}
                      <span>{searching ? '搜索中…' : '搜索'}</span>
                    </Button>
                  </form>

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
                        可搜书源（已选 {selectedSourceIds.length} / {searchableEnabledSources.length}）
                      </span>
                      {searchableEnabledSources.length > 0 && (
                        <Button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 24, padding: '0 6px' }}
                          onClick={() =>
                            setSelectedSourceIds(
                              selectedSourceIds.length === searchableEnabledSources.length
                                ? []
                                : searchableEnabledSources.map((s) => s.id),
                            )
                          }
                        >
                          {selectedSourceIds.length === searchableEnabledSources.length
                            ? '清空选择'
                            : '全选可搜书源'}
                        </Button>
                      )}
                    </div>

                    {sourcesLoading ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)' }}>
                        <Loader2 size={14} className="spinner" />
                        <span style={{ fontSize: 13 }}>加载书源…</span>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {searchableEnabledSources.map((src) => {
                            const active = selectedSourceIds.includes(src.id);
                            return (
                              <Button
                                key={src.id}
                                type="button"
                                className={`chip chip-clickable ${active ? 'chip-active' : ''}`}
                                aria-pressed={active}
                                onClick={() => toggleSource(src.id)}
                                title={src.homepage}
                              >
                                <span>{src.name}</span>
                                {src.proxyRequired && (
                                  <span style={{ opacity: 0.7, fontSize: 11 }}>·代理</span>
                                )}
                              </Button>
                            );
                          })}
                          {hasEnabledSources && searchableEnabledSources.length === 0 && (
                            <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                              当前暂无支持在线搜索的已启用书源，可使用「网址导入」。
                            </span>
                          )}
                        </div>

                        {nonSearchableOrDisabledSources.length > 0 && (
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                              不可搜书源：
                            </span>
                            {nonSearchableOrDisabledSources.map((src) => {
                              const reason = !src.enabled ? '已停用' : '仅网址同步';
                              return (
                                <span
                                  key={src.id}
                                  className="chip chip-disabled"
                                  title={
                                    !src.enabled
                                      ? `${src.name} 已停用`
                                      : `${src.name} 不支持在线搜索，请粘贴书籍 URL 通过「网址导入」拉取`
                                  }
                                >
                                  <span>{src.name}</span>
                                  <span style={{ opacity: 0.75 }}>（{reason}）</span>
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <Disclosure className="sync-options" summary={<>
                      入库选项 · {DUPLICATE_POLICY_OPTIONS.find((option) => option.value === searchDuplicatePolicy)?.label}
                      {syncTags.length > 0 && ` · ${syncTags.length} 个标签`}
                    </>}>
                    <div className="field-grid">
                      <div className="field">
                        <label className="field-label" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                          同步时自动附加的标签（选填）
                        </label>
                        <TagInput
                          value={syncTags}
                          onChange={setSyncTags}
                          placeholder="例如：玄幻、连载"
                        />
                      </div>
                      <div className="field">
                        <label
                          className="field-label"
                          htmlFor="search-dup-policy"
                          style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}
                        >
                          同名书去重策略
                        </label>
                        <Select
                          id="search-dup-policy"
                          className="select"
                          value={searchDuplicatePolicy}
                          onValueChange={(value) =>
                            setSearchDuplicatePolicy(value as SyncDuplicatePolicy)
                          }
                        >
                          {DUPLICATE_POLICY_OPTIONS.map((opt) => (
                            <Option key={opt.value} value={opt.value}>
                              {opt.label}
                            </Option>
                          ))}
                        </Select>
                      </div>
                    </div>
                  </Disclosure>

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
                          <Button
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
                          </Button>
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
                                  <Button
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
                                    <span>同步入库</span>
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
          <aside className="card">
            <div className="card-body">
              <div className="recent-heading">
                <h2 className="section-title">最近任务</h2>
                <Link to="?view=jobs" onClick={showLatestJobs}>
                  查看全部 →
                </Link>
              </div>
              {jobsLoading ? <Loader2 size={16} className="spinner" /> : jobsError ? (
                <Button className="btn btn-ghost" onClick={() => void loadJobs()}>任务加载失败，点击重试</Button>
              ) : jobs.length === 0 ? (
                <p className="field-hint">提交同步后，可在这里查看进度。</p>
              ) : jobs.slice(0, 4).map((job) => (
                <Link key={job.id} className="recent-job" to="?view=jobs"
                  onClick={showLatestJobs}>
                  <strong>{job.title || job.sourceUrl}</strong>
                  <span className={`badge ${STATUS_BADGE[job.status]}`}>{jobLabel(job)}</span>
                  <small>
                    {job.sourceName || jobKind(job)} · {formatRelativeTime(job.updatedAt)}
                    {isJobActive(job) && job.totalChapters > 0 &&
                      ` · ${job.fetchedChapters} / ${job.totalChapters} 章`}
                  </small>
                </Link>
              ))}
            </div>
          </aside>
        </div>
      )}

      {showJobs && (
        <section className="card jobs-panel">
          <div className="card-body">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 12,
              }}
            >
              <div>
                <h2 className="section-title" style={{ margin: 0 }}>
                  同步记录
                </h2>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                  {jobsLoading ? '正在加载…' : jobsError ? '加载失败' : `共 ${jobsTotal.toLocaleString()} 条记录`}
                </div>
              </div>
              <Button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => { void loadJobs(); void loadCatalogSummary(true); }}
                title="刷新队列"
              >
                <RefreshCw size={14} className={jobsLoading ? 'spinner' : ''} />
                <span>刷新</span>
              </Button>
            </div>

            <div className="job-filter-tabs" role="tablist" aria-label="任务状态筛选">
              {JOB_FILTER_TABS.map((tab) => {
                const active = jobTab === tab.value;
                return (
                  <Button
                    key={tab.value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`chip chip-clickable ${active ? 'chip-active' : ''}`}
                    onClick={() => {
                      setJobTab(tab.value);
                      setJobPage(1);
                    }}
                  >
                    {tab.label}
                  </Button>
                );
              })}
            </div>

            {jobsLoading ? (
              <div style={{ textAlign: 'center', padding: '28px 0', color: 'var(--text-secondary)' }}>
                <Loader2 size={18} className="spinner" />
              </div>
            ) : jobsError ? (
              <div className="alert alert-error">任务加载失败，请刷新队列。</div>
            ) : jobs.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '32px 12px', color: 'var(--text-secondary)' }}>
                <p style={{ margin: 0, fontSize: 13 }}>当前筛选下暂无同步任务。</p>
                <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
                  前往「新建同步」搜书或导入书单。
                </p>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {jobs.map((job) => {
                    const active = isJobActive(job);
                    const percent =
                      job.totalChapters > 0
                        ? Math.min(100, Math.round((job.fetchedChapters / job.totalChapters) * 100))
                        : job.status === 'completed'
                          ? 100
                          : 0;
                    const failuresExpanded = Boolean(expandedFailures[job.id]);
                    const failuresLoading = Boolean(loadingFailuresMap[job.id]);
                    const failures = jobFailuresMap[job.id] ?? [];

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
                              title={job.title || job.sourceUrl}
                            >
                              {job.title || job.sourceUrl}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                              {(job.repairMissing || job.autoRefresh) && (
                                <span className="badge badge-accent" style={{ marginRight: 6 }}>{jobKind(job)}</span>
                              )}
                              {job.sourceName || job.sourceId || '自定义来源'}
                              {job.author ? ` · ${job.author}` : ''} · {formatRelativeTime(job.updatedAt)}
                            </div>
                          </div>
                          <span className={`badge ${STATUS_BADGE[job.status]}`} style={{ flexShrink: 0 }}>
                            {jobLabel(job)}
                          </span>
                        </div>

                        {job.status !== 'skipped' && (
                          <div className="job-progress">
                            <div className="progress-row">
                              <span>
                                {job.totalChapters > 0
                                  ? `${job.repairMissing ? '已补' : '已拉取'} ${job.fetchedChapters} / ${job.totalChapters} 章`
                                  : active
                                    ? job.status === 'pending' ? '等待执行' : '正在解析目录…'
                                    : `已拉取 ${job.fetchedChapters} 章`}
                              </span>
                              {job.failedChapters > 0 && (
                                <span style={{ color: 'var(--danger)' }}>
                                  {job.repairMissing ? '仍缺' : '失败'} {job.failedChapters} 章
                                </span>
                              )}
                            </div>
                            <div className="progress-track">
                              <div className="progress-fill" style={{ width: `${percent}%` }} />
                            </div>
                          </div>
                        )}

                        {(job.attemptCount > 0 || job.errorCode || job.nextRetryAt) && (
                          <div className="job-meta-row">
                            {job.attemptCount > 0 && (
                              <span>
                                重试 {job.attemptCount}/{job.maxRetries}
                              </span>
                            )}
                            {job.errorCode && (
                              <span className="badge badge-danger" style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                                {job.errorCode}
                              </span>
                            )}
                            {job.status === 'pending' && job.nextRetryAt && (
                              <span>自动重试时间 {formatDateTime(job.nextRetryAt)}</span>
                            )}
                          </div>
                        )}

                        {job.skippedReason && (
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                            跳过原因：{job.skippedReason}
                          </div>
                        )}

                        {job.errorMessage && (
                          <div style={{ fontSize: 12, color: 'var(--danger)', lineHeight: 1.5 }}>
                            {job.errorMessage}
                          </div>
                        )}

                        <div className="job-actions">
                          {active && (
                            <Button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              disabled={cancellingId === job.id}
                              onClick={() => void handleCancelJob(job.id)}
                            >
                              <XCircle size={13} />
                              <span>取消任务</span>
                            </Button>
                          )}

                          {job.status === 'partial_completed' && (
                            <>
                              <Button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => void handleToggleFailures(job)}
                              >
                                {failuresExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                <span>{failuresExpanded ? '收起缺章' : '查看缺章'}</span>
                              </Button>
                              <Button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={retryingKey === `${job.id}:failed_chapters_only`}
                                onClick={() => void handleRetryJob(job.id, 'failed_chapters_only')}
                              >
                                {retryingKey === `${job.id}:failed_chapters_only` ? (
                                  <Loader2 size={13} className="spinner" />
                                ) : (
                                  <RefreshCw size={13} />
                                )}
                                <span>{job.repairMissing ? '重试补章' : '补抓缺章'}</span>
                              </Button>
                              {job.bookId && (
                                <Link to={`/books/${job.bookId}`} className="btn btn-ghost btn-sm">
                                  查看详情
                                </Link>
                              )}
                            </>
                          )}

                          {(job.status === 'failed' || job.status === 'cancelled') && (
                            <>
                              <Button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={retryingKey === `${job.id}:resume`}
                                onClick={() => void handleRetryJob(job.id, 'resume')}
                              >
                                {retryingKey === `${job.id}:resume` ? (
                                  <Loader2 size={13} className="spinner" />
                                ) : (
                                  <RefreshCw size={13} />
                                )}
                                <span>{job.repairMissing ? '重试补章' : '断点续传'}</span>
                              </Button>
                              <Button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={retryingKey === `${job.id}:full`}
                                onClick={() => void handleRetryJob(job.id, 'full')}
                              >
                                {retryingKey === `${job.id}:full` ? (
                                  <Loader2 size={13} className="spinner" />
                                ) : (
                                  <RotateCcw size={13} />
                                )}
                                <span>{job.repairMissing ? '重新补章' : '重头再抓'}</span>
                              </Button>
                            </>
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

                          {job.status === 'skipped' && job.bookId && (
                            <Link to={`/books/${job.bookId}`} className="btn btn-secondary btn-sm">
                              查看已有书籍
                            </Link>
                          )}
                        </div>

                        {failuresExpanded && job.status === 'partial_completed' && (
                          <div className="failure-drawer">
                            {failuresLoading ? (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                                <Loader2 size={13} className="spinner" />
                                <span>正在加载缺章列表…</span>
                              </div>
                            ) : failures.length === 0 ? (
                              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                暂无未解决的缺章记录。
                              </div>
                            ) : (
                              <ul className="failure-list">
                                {failures.map((f) => (
                                  <li key={f.id} className="failure-item">
                                    <span className="failure-item-title">
                                      第 {f.chapterIndex + 1} 章 · {f.chapterTitle}
                                    </span>
                                    <span className="failure-item-err">
                                      {f.errorMessage}（{f.attempts}次）
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {jobTab !== 'active' && totalJobPages > 1 && (
                  <div className="job-pagination">
                    <Button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={jobPage <= 1}
                      onClick={() => changeJobPage(jobPage - 1)}
                    >
                      上一页
                    </Button>
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      第 {jobPage} / {totalJobPages} 页（共 {jobsTotal} 条）
                    </span>
                    <Button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={jobPage >= totalJobPages}
                      onClick={() => changeJobPage(jobPage + 1)}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </AppShell>
  );
}
