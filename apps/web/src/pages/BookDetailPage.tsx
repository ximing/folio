import { Button, FileInput, Input, Option, Select, TextArea } from '../components/controls.js';
import {
  BOOK_CATEGORIES,
  type BookCategory,
  type BookDetail,
  type BookSerialStatus,
  type ChapterSummary,
  type InBookSearchResponse,
  type SyncJob,
  type SyncJobChapterFailure,
} from '@folio/dto';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowDownUp,
  BookMarked,
  ChevronDown,
  ChevronUp,
  List,
  ListRestart,
  BookOpen,
  CalendarDays,
  Check,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Users,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AppShell } from '../components/AppShell.js';
import { isJobActive, jobMessage, repairRequest } from '../lib/sync-view.js';
import { BookCover } from '../components/BookCover.js';
import { TagInput } from '../components/TagInput.js';
import { useToast } from '../components/Toast.js';
import { ApiError, api } from '../lib/api.js';
import {
  formatDateTime,
  formatFileSize,
  formatWordCount,
  splitHighlightSegments,
} from '../lib/format.js';

type DetailTab = 'chapters' | 'search' | 'manage';

const SERIAL_STATUS_META: Record<BookSerialStatus, { label: string; badgeClass: string }> = {
  ongoing: { label: '连载', badgeClass: 'badge-accent' },
  completed: { label: '完结', badgeClass: 'badge-success' },
  unknown: { label: '未知状态', badgeClass: '' },
};

export function BookDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <BookDetailContent key={id} id={id} />;
}

function BookDetailContent({ id }: { id?: string }) {
  const navigate = useNavigate();
  const { notify } = useToast();
  const coverInputRef = useRef<HTMLInputElement>(null);

  const [book, setBook] = useState<BookDetail | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [missingChapters, setMissingChapters] = useState<SyncJobChapterFailure[]>([]);
  const [missingLoading, setMissingLoading] = useState(false);
  const [retryingMissing, setRetryingMissing] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [pollError, setPollError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit metadata
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editAuthor, setEditAuthor] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTags, setEditTags] = useState<string[]>([]);
  const [editCategory, setEditCategory] = useState<BookCategory | ''>('');
  const [editSerialStatus, setEditSerialStatus] = useState<BookSerialStatus>('unknown');
  const [savingMeta, setSavingMeta] = useState(false);

  // Cover ops
  const [coverBusy, setCoverBusy] = useState(false);

  // Delete inline confirmation
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Source incremental sync
  const [syncing, setSyncing] = useState(false);
  const [lastSyncJob, setLastSyncJob] = useState<SyncJob | null>(null);

  // Lower tabs: chapters & in-book search
  const [activeTab, setActiveTab] = useState<DetailTab>('chapters');
  const [expanded, setExpanded] = useState(false);
  const [descending, setDescending] = useState(false);
  const [showHoles, setShowHoles] = useState(false);
  const currentChapter = useRef<HTMLAnchorElement>(null);
  const [chapterFilter, setChapterFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<InBookSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const loadVersion = useRef(0);
  const loadBook = useCallback(async (silent = false) => {
    if (!id) return;
    const version = ++loadVersion.current;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [bookData, chapterData, tagData] = await Promise.all([
        api.getBook(id),
        api.listBookChapters(id),
        api.listBookTags().catch(() => []),
      ]);
      if (version !== loadVersion.current) return;
      setBook(bookData);
      setChapters(chapterData.chapters);
      setAllTags(tagData.map((t) => t.name));
      setSearchResult(null);
      setMissingChapters([]);
      setMissingLoading(bookData.missingChapterCount > 0);
      if (bookData.missingChapterCount > 0) {
        void api.listBookMissingChapters(bookData.id)
          .then((items) => {
            if (version === loadVersion.current) setMissingChapters(items.filter((item) => !item.resolvedAt));
          })
          .catch(() => undefined)
          .finally(() => {
            if (version === loadVersion.current) setMissingLoading(false);
          });
      }
    } catch (err) {
      if (version !== loadVersion.current) return;
      if (silent) notify('同步状态已更新，书籍信息刷新失败，请重新加载。', 'error');
      else setError(err instanceof ApiError ? err.message : '加载书籍详情失败。');
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [id, notify]);

  useEffect(() => {
    void loadBook();
  }, [loadBook]);

  const repair = book && repairRequest(book);
  const activeJob = lastSyncJob && isJobActive(lastSyncJob) ? lastSyncJob.id : null;
  const syncBusy = repairing || retryingMissing || syncing || Boolean(activeJob);

  // Resume tracking a submitted task when the user reloads this detail page.
  const trackedJobKey = `folio:sync:${id}`;
  useEffect(() => {
    let current = true;
    let savedId: string | null;
    try { savedId = sessionStorage.getItem(trackedJobKey); } catch { return; }
    if (!savedId) return;
    void api.getSyncJob(savedId).then((job) => {
      if (current && job.bookId === id) setLastSyncJob((prev) => prev ?? job);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [id, trackedJobKey]);

  useEffect(() => {
    if (!lastSyncJob) return;
    try {
      if (activeJob) sessionStorage.setItem(trackedJobKey, activeJob);
      else sessionStorage.removeItem(trackedJobKey);
    } catch { /* Storage is optional. */ }
  }, [lastSyncJob, activeJob, trackedJobKey]);

  useEffect(() => {
    if (!activeJob) return;
    let current = true;
    let timer: number;
    let retryAt: string | null = null;
    const poll = async () => {
      try {
        const job = await api.getSyncJob(activeJob);
        if (!current) return;
        setPollError(false);
        setLastSyncJob(job);
        if (!isJobActive(job) || (job.nextRetryAt && job.nextRetryAt !== retryAt)) {
          await loadBook(true);
          retryAt = job.nextRetryAt;
        }
        if (!isJobActive(job)) return;
      } catch {
        if (current) setPollError(true);
      }
      if (current) timer = window.setTimeout(poll, 3000);
    };
    timer = window.setTimeout(poll, 1500);
    return () => { current = false; window.clearTimeout(timer); };
  }, [activeJob, loadBook]);

  const startRepair = async () => {
    if (!repair || syncBusy) return;
    setRepairing(true);
    try {
      const job = await api.createSyncJob(repair);
      setLastSyncJob(job);
      notify(jobMessage(job), 'info');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '提交智能补章任务失败', 'error');
    } finally {
      setRepairing(false);
    }
  };

  const startEditing = () => {
    if (!book) return;
    setEditTitle(book.title);
    setEditAuthor(book.author);
    setEditDescription(book.description ?? '');
    setEditTags(book.tags);
    setEditCategory(book.category ?? '');
    setEditSerialStatus(book.serialStatus);
    setEditing(true);
  };

  const handleSaveMetadata = async (e: FormEvent) => {
    e.preventDefault();
    if (!book) return;
    if (!editTitle.trim()) {
      notify('书名不能为空', 'error');
      return;
    }
    setSavingMeta(true);
    try {
      const updated = await api.updateBook(book.id, {
        title: editTitle.trim(),
        author: editAuthor.trim(),
        description: editDescription.trim() || null,
        tags: editTags,
        category: editCategory || null,
        serialStatus: editSerialStatus,
      });
      setBook((prev) => ({
        ...updated,
        sources: updated.sources ?? prev?.sources ?? [],
      }));
      setEditing(false);
      notify('书籍信息已保存', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '保存失败', 'error');
    } finally {
      setSavingMeta(false);
    }
  };

  const handleCoverUpload = async (file: File | null | undefined) => {
    if (!book || !file) return;
    setCoverBusy(true);
    try {
      const updated = await api.uploadBookCover(book.id, file);
      setBook((prev) => ({
        ...updated,
        sources: updated.sources ?? prev?.sources ?? [],
      }));
      notify('封面已更新', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '封面上传失败', 'error');
    } finally {
      setCoverBusy(false);
      if (coverInputRef.current) coverInputRef.current.value = '';
    }
  };

  const handleRemoveCover = async () => {
    if (!book) return;
    setCoverBusy(true);
    try {
      const updated = await api.deleteBookCover(book.id);
      setBook((prev) => ({
        ...updated,
        sources: updated.sources ?? prev?.sources ?? [],
      }));
      notify('已移除封面', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '移除封面失败', 'error');
    } finally {
      setCoverBusy(false);
    }
  };

  const handleRetryMissingChapters = async () => {
    const jobId = missingChapters[0]?.jobId;
    if (!jobId || syncBusy) return;
    setRetryingMissing(true);
    try {
      const job = await api.retrySyncJob(jobId, { mode: 'failed_chapters_only' });
      setLastSyncJob(job);
      notify('已提交缺章补抓任务', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '发起补抓缺章失败', 'error');
    } finally {
      setRetryingMissing(false);
    }
  };

  const handleSyncUpdate = async () => {
    if (!book?.sourceUrl) return;
    setSyncing(true);
    try {
      const job = await api.createSyncJob({
        bookId: book.id,
        url: book.sourceUrl,
        sourceId: book.sourceId ?? undefined,
        title: book.title,
        author: book.author || undefined,
        tags: book.tags,
      });
      setLastSyncJob(job);
      notify('已创建追更同步任务', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '发起追更同步失败', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleDelete = async () => {
    if (!book) return;
    setDeleting(true);
    try {
      await api.deleteBook(book.id);
      notify(`已删除《${book.title}》`, 'success');
      navigate('/', { replace: true });
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '删除失败', 'error');
      setDeleting(false);
    }
  };

  const handleInBookSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!book || !searchQuery.trim()) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await api.searchBookContent(book.id, searchQuery.trim(), 80);
      setSearchResult(res);
    } catch (err) {
      setSearchError(err instanceof ApiError ? err.message : '书内检索失败。');
    } finally {
      setSearching(false);
    }
  };

  const filteredChapters = useMemo(() => {
    const q = chapterFilter.trim().toLowerCase();
    const rows = q
      ? chapters.filter((ch) => ch.title.toLowerCase().includes(q) || String(ch.index + 1) === q)
      : chapters;
    return descending ? rows.slice().reverse() : rows;
  }, [chapters, chapterFilter, descending]);

  const progress = book?.readingProgress;
  const percent = progress
    ? Math.min(100, Math.max(0, Math.round((progress.chapterIndex + (progress.scrollRatio ?? 0)) / Math.max(1, book?.chapterCount ?? 0) * 100)))
    : 0;
  const description = Array.from(book?.description ?? '');
  const resume = progress ? chapters[progress.chapterIndex] : chapters[0];

  return (
    <AppShell existingTags={allTags}>
      <div style={{ marginBottom: 16 }}>
        <Link to="/" className="btn btn-ghost btn-sm" style={{ paddingLeft: 6 }}>
          <ArrowLeft size={15} />
          <span>返回书库</span>
        </Link>
      </div>

      {loading ? (
        <div className="empty-state card">
          <Loader2 size={24} className="spinner" color="var(--accent)" />
          <p style={{ marginTop: 10 }}>正在加载书籍信息…</p>
        </div>
      ) : error || !book ? (
        <div className="alert alert-error">
          <AlertCircle size={16} />
          <span>{error ?? '未找到该书籍。'}</span>
        </div>
      ) : (
        <div className="book-entry">
          <section className="book-presentation">
            <div className="detail-hero">
              <div className="detail-cover-col">
                <BookCover
                  title={book.title}
                  author={book.author}
                  coverUrl={book.coverUrl}
                  size="lg"
                />
                <FileInput
                  ref={coverInputRef}
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleCoverUpload(e.target.files?.[0])}
                />
                {editing && <div className="detail-cover-btns">
                  <Button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={coverBusy}
                    onClick={() => coverInputRef.current?.click()}
                  >
                    {coverBusy ? <Loader2 size={13} className="spinner" /> : <ImageIcon size={13} />}
                    <span>更换封面</span>
                  </Button>
                  {book.coverUrl && (
                    <Button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={coverBusy}
                      onClick={() => void handleRemoveCover()}
                    >
                      移除封面
                    </Button>
                  )}
                </div>}
              </div>

              <div className="detail-meta-col">
                {editing ? (
                  <form
                    onSubmit={handleSaveMetadata}
                    style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
                  >
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div className="field">
                        <label className="field-label" htmlFor="edit-book-title">
                          书名 *
                        </label>
                        <Input
                          id="edit-book-title"
                          className="input"
                          required
                          maxLength={200}
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="edit-book-author">
                          作者
                        </label>
                        <Input
                          id="edit-book-author"
                          className="input"
                          maxLength={120}
                          value={editAuthor}
                          onChange={(e) => setEditAuthor(e.target.value)}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div className="field">
                        <label className="field-label" htmlFor="edit-book-category">
                          分类
                        </label>
                        <Select
                          id="edit-book-category"
                          className="select"
                          value={editCategory}
                          onValueChange={(value) => setEditCategory(value as BookCategory | '')}
                        >
                          <Option value="">未分类</Option>
                          {BOOK_CATEGORIES.map((cat) => (
                            <Option key={cat} value={cat}>
                              {cat}
                            </Option>
                          ))}
                        </Select>
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="edit-book-serial">
                          连载状态
                        </label>
                        <Select
                          id="edit-book-serial"
                          className="select"
                          value={editSerialStatus}
                          onValueChange={(value) => setEditSerialStatus(value as BookSerialStatus)}
                        >
                          <Option value="ongoing">连载</Option>
                          <Option value="completed">完结</Option>
                          <Option value="unknown">未知</Option>
                        </Select>
                      </div>
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor="edit-book-desc">
                        简介
                      </label>
                      <TextArea
                        id="edit-book-desc"
                        className="textarea"
                        maxLength={4000}
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                      />
                    </div>

                    <div className="field">
                      <label className="field-label">标签</label>
                      <TagInput value={editTags} onChange={setEditTags} suggestions={allTags} />
                    </div>

                    <div style={{ display: 'flex', gap: 10 }}>
                      <Button type="submit" className="btn btn-primary" disabled={savingMeta}>
                        {savingMeta ? <Loader2 size={15} className="spinner" /> : <Check size={15} />}
                        <span>保存修改</span>
                      </Button>
                      <Button
                        type="button"
                        className="btn btn-secondary"
                        disabled={savingMeta}
                        onClick={() => setEditing(false)}
                      >
                        <X size={15} />
                        <span>取消</span>
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                      <div>
                        <h1 className="detail-title">{book.title}</h1>
                        <div className="detail-author" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                          <span>{book.author || '佚名'}</span>
                          <span
                            className={`badge ${book.category ? 'badge-accent' : ''}`}
                            title={
                              book.rawCategory && book.rawCategory !== book.category
                                ? `源站原始分类：${book.rawCategory}`
                                : undefined
                            }
                          >
                            {book.category ?? '未分类'}
                          </span>
                          <span className={`badge ${SERIAL_STATUS_META[book.serialStatus].badgeClass}`}>
                            {SERIAL_STATUS_META[book.serialStatus].label}
                          </span>
                          {book.missingChapterCount > 0 && (
                            <span className="badge badge-warning">
                              缺 {book.missingChapterCount} 章
                            </span>
                          )}
                        </div>
                      </div>
                      <Button type="button" className="btn btn-ghost btn-sm" aria-label="编辑信息与封面" onClick={startEditing}>
                        <Pencil size={13} />
                        <span>编辑</span>
                      </Button>
                    </div>

                    <div className="detail-stats">
                      <span>{formatWordCount(book.wordCount)}</span>
                      <span>共 {book.chapterCount.toLocaleString('zh-CN')} 章</span>
                      {book.lastSyncedAt && <span>{formatDateTime(book.lastSyncedAt)} 同步</span>}
                    </div>

                    {book.tags.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                        {book.tags.map((tag) => (
                          <span key={tag} className="book-subject">
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {book.description ? (
                      <p className="detail-desc">
                        {expanded || description.length <= 112 ? book.description : description.slice(0, 112).join('') + '…'}
                        {description.length > 112 && (
                          <Button className="book-desc-more" type="button" aria-expanded={expanded}
                            onClick={() => setExpanded((value) => !value)}>
                            {expanded ? '收起' : '展开简介'}
                          </Button>
                        )}
                      </p>
                    ) : (
                      <p style={{ color: 'var(--text-tertiary)', margin: '10px 0 14px' }}>
                        暂无作品简介
                      </p>
                    )}

                    <div className="detail-actions">
                      <a href={api.getBookDownloadUrl(book.id)} className="btn btn-secondary">
                        <Download size={15} />
                        <span>下载原 TXT</span>
                      </a>

                      {book.sourceUrl && (
                        <Button
                          type="button"
                          className="btn btn-secondary"
                          disabled={syncBusy}
                          onClick={() => void handleSyncUpdate()}
                        >
                          {syncing ? (
                            <Loader2 size={15} className="spinner" />
                          ) : (
                            <RefreshCw size={15} />
                          )}
                          <span>追更同步</span>
                        </Button>
                      )}
                    </div>

                  </>
                )}
              </div>
              {!editing && (
                <aside className="reading-place" aria-label="阅读进度">
                  <div className="reading-place-caption">
                    <BookMarked size={16} />
                    {progress ? '上次读到' : '从这里开始'}
                  </div>
                  <strong>{resume?.title ?? '正文'}</strong>
                  {progress && (
                    <>
                      <div className="reading-record">
                        <span>第 {progress.chapterIndex + 1} / {book.chapterCount} 章</span>
                        <span>{percent}%</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: percent + '%' }} />
                      </div>
                      <time dateTime={progress.updatedAt}>{formatDateTime(progress.updatedAt)}</time>
                    </>
                  )}
                  <Link
                    to={
                      book.readingProgress
                        ? `/books/${book.id}/read/${book.readingProgress.chapterIndex}`
                        : `/books/${book.id}/read`
                    }
                    className="btn btn-primary"
                  >
                    <BookOpen size={15} />
                    <span>{book.readingProgress ? '继续阅读' : '开始阅读'}</span>
                  </Link>
                  <Link to={`/books/${book.id}/people`} className="btn btn-secondary">
                    <Users size={15} />
                    <span>人物关系</span>
                  </Link>
                  <Link to="/reading" className="btn btn-secondary">
                    <CalendarDays size={15} />
                    <span>阅读统计</span>
                  </Link>

                </aside>
              )}
            </div>
            {book.missingChapterCount > 0 && (
              <div className="missing-chapters-box" style={{ marginTop: 14 }}>
                <div className="missing-chapters-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <AlertTriangle size={15} />
                    <Button type="button" className="book-show-holes" aria-expanded={showHoles}
                      onClick={() => setShowHoles((value) => !value)}>
                      缺少 {book.missingChapterCount} 章
                      {showHoles ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </Button>
                  </div>
                  <div className="repair-actions">
                    <Button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!repair || syncBusy}
                      onClick={() => void startRepair()}
                    >
                      {repairing ? <Loader2 size={13} className="spinner" /> : <Wrench size={13} />}
                      智能补章
                    </Button>
                    {missingChapters[0]?.jobId && (
                      <Button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={syncBusy}
                        onClick={() => void handleRetryMissingChapters()}
                      >
                        {retryingMissing ? <Loader2 size={13} className="spinner" /> : <RefreshCw size={13} />}
                        重试原任务
                      </Button>
                    )}
                    <Link to="/sources?view=jobs" className="btn btn-ghost btn-sm">查看同步任务</Link>
                  </div>
                </div>
                {showHoles && (
                  <>
                    <div style={{ fontSize: 12.5, paddingTop: 6 }}>
                      {repair
                        ? '优先从主源补抓，再尝试其他书源。只补能确认匹配的缺章。'
                        : '缺少主书源信息，无法智能补章。请前往「找书与导入」查找可用书源。'}
                    </div>

                    {missingLoading ? (
                      <div style={{ fontSize: 12.5, paddingTop: 6, opacity: 0.85 }}>
                        正在加载缺章明细…
                      </div>
                    ) : missingChapters.length > 0 ? (
                      <ul className="failure-list">
                        {missingChapters.slice(0, 12).map((item) => (
                          <li key={item.id} className="failure-item">
                            <span className="failure-item-title">
                              第 {item.chapterIndex + 1} 章 · {item.chapterTitle}
                            </span>
                            <span className="failure-item-err">
                              {item.errorMessage}（已试 {item.attempts} 次）
                            </span>
                          </li>
                        ))}
                        {missingChapters.length > 12 && (
                          <li className="failure-item" style={{ color: 'var(--text-secondary)' }}>
                            其余 {missingChapters.length - 12} 章请前往「任务队列」查看完整明细。
                          </li>
                        )}
                      </ul>
                    ) : (
                      <div style={{ fontSize: 12.5, paddingTop: 6, opacity: 0.85 }}>
                        暂无缺章明细，请前往「任务队列」查看任务记录。
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {lastSyncJob && (
              <div
                role="status"
                className={`sync-feedback alert ${lastSyncJob.status === 'failed' ? 'alert-error'
                  : lastSyncJob.status === 'partial_completed' || pollError ? 'alert-warning' : 'alert-info'}`}
                style={{ marginTop: 14 }}
              >
                <RefreshCw size={15} className={activeJob ? 'spinner' : ''} style={{ flexShrink: 0 }} />
                <span>
                  {jobMessage(lastSyncJob)}
                  {pollError && ' · 刷新失败，正在重试'}
                  {' · '}<Link to="/sources?view=jobs" style={{ textDecoration: 'underline' }}>查看同步任务</Link>
                </span>
              </div>
            )}
          </section>

          <section className="card book-navigation">
            <div className="subtabs" role="tablist" aria-label="书籍内容">
              <Button
                type="button"
                role="tab"
                aria-selected={activeTab === 'chapters'}
                className={`subtab-btn ${activeTab === 'chapters' ? 'active' : ''}`}
                onClick={() => setActiveTab('chapters')}
              >
                <List size={16} /> 章节目录
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeTab === 'search'}
                className={`subtab-btn ${activeTab === 'search' ? 'active' : ''}`}
                onClick={() => setActiveTab('search')}
              >
                <Search size={15} /> 书内搜索
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeTab === 'manage'}
                className={`subtab-btn ${activeTab === 'manage' ? 'active' : ''}`}
                onClick={() => setActiveTab('manage')}
              >
                <Link2 size={15} /> 书源与管理
              </Button>
            </div>

            <div className="card-body">
              {activeTab === 'manage' ? (
                <div className="book-management">
                  <div className="detail-stats">
                    <span>原文大小 {formatFileSize(book.fileSizeBytes)}</span>
                    <span>{formatDateTime(book.createdAt)} 入库</span>
                    {!book.sources?.length && <span>暂无关联书源</span>}
                  </div>
                  {book.sources && book.sources.length > 0 && (
                    <div className="source-link-list">
                      <span className="source-link-label">
                        <Link2 size={13} />
                        <span>关联书源：</span>
                      </span>
                      {book.sources.map((src) => (
                        <a
                          key={src.id}
                          href={src.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className={`source-link-item ${src.isPrimary ? 'primary' : ''}`}
                          title={src.sourceUrl}
                        >
                          <span>{src.sourceName || src.sourceId || '自定义来源'}</span>
                          {src.isPrimary && <span className="source-primary-tag">主源</span>}
                          {src.lastChapterCount !== null && (
                            <span style={{ opacity: 0.7 }}>{src.lastChapterCount}章</span>
                          )}
                          <ExternalLink size={11} />
                        </a>
                      ))}
                    </div>
                  )}

                  <div className="detail-actions">
                    <Button type="button" className="btn btn-secondary" onClick={() => {
                      startEditing();
                      window.scrollTo(0, 0);
                    }}>
                      <Pencil size={15} /> 编辑信息与封面
                    </Button>
                    {!confirmDelete ? (
                      <Button
                        type="button"
                        className="btn btn-danger-outline"
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 size={15} />
                        <span>删除小说</span>
                      </Button>
                    ) : (
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '4px 10px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--danger-soft)',
                          border: '1px solid var(--danger-border)',
                        }}
                      >
                        <span style={{ fontSize: 12.5, color: 'var(--danger)' }}>
                          确认永久删除？
                        </span>
                        <Button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={deleting}
                          onClick={() => void handleDelete()}
                        >
                          {deleting ? '删除中…' : '确认删除'}
                        </Button>
                        <Button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={deleting}
                          onClick={() => setConfirmDelete(false)}
                        >
                          取消
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              ) : activeTab === 'chapters' ? (
                <div>
                  <div className="book-chapter-tools">
                    <div className="search-input-wrap" style={{ maxWidth: 340 }}>
                      <Search size={15} className="search-input-icon" />
                      <Input
                        type="search"
                        className="input input-sm"
                        aria-label="按章节名或序号筛选" placeholder="按章节名或序号筛选"
                        value={chapterFilter}
                        onChange={(e) => setChapterFilter(e.target.value)}
                      />
                    </div>
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      {chapterFilter.trim() ? `匹配 ${filteredChapters.length} 章` : `共 ${chapters.length} 章`}
                    </span>
                    {progress && (
                      <Button className="btn btn-sm btn-ghost" type="button" onClick={() => {
                        setChapterFilter('');
                        requestAnimationFrame(() => {
                          currentChapter.current?.focus({ preventScroll: true });
                          currentChapter.current?.scrollIntoView({ block: 'center' });
                        });
                      }}>
                        <ListRestart size={15} /> 定位上次阅读
                      </Button>
                    )}
                    <Button type="button" className="btn btn-secondary btn-sm" aria-pressed={descending}
                      onClick={() => setDescending((value) => !value)}>
                      <ArrowDownUp size={14} /> {descending ? '最新在前' : '最早在前'}
                    </Button>
                  </div>

                  {filteredChapters.length === 0 ? (
                    <div style={{ padding: '24px 0', color: 'var(--text-secondary)', textAlign: 'center' }}>
                      没有匹配的章节标题。
                    </div>
                  ) : (
                    <div className="chapter-grid">
                      {filteredChapters.map((ch) => {
                        const isCurrent = book.readingProgress?.chapterIndex === ch.index;
                        return (
                          <Link
                            key={ch.index}
                            ref={isCurrent ? currentChapter : undefined}
                            aria-current={isCurrent ? 'location' : undefined}
                            title={ch.title}
                            to={`/books/${book.id}/read/${ch.index}`}
                            className={`chapter-item ${isCurrent ? 'current' : ''}`}
                          >
                            {isCurrent && <BookMarked size={14} aria-label="上次阅读" />}
                            <span className="chapter-item-title">{ch.title}</span>
                            <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                              {formatWordCount(ch.wordCount)}
                            </span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <form
                    onSubmit={handleInBookSearch}
                    style={{ display: 'flex', gap: 10, maxWidth: 520, marginBottom: 16 }}
                  >
                    <div className="search-input-wrap">
                      <Search size={15} className="search-input-icon" />
                      <Input
                        type="search"
                        className="input"
                        aria-label="书内搜索" placeholder="输入人物、地名或台词检索全书…"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                    </div>
                    <Button
                      type="submit"
                      className="btn btn-primary"
                      disabled={searching || !searchQuery.trim()}
                    >
                      {searching ? <Loader2 size={15} className="spinner" /> : '搜索'}
                    </Button>
                  </form>

                  {searchError && (
                    <div className="alert alert-error" style={{ marginBottom: 14 }}>
                      <AlertCircle size={15} />
                      <span>{searchError}</span>
                    </div>
                  )}

                  {searchResult && (
                    <div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>
                        在全书中找到 <strong>{searchResult.totalMatches}</strong> 处匹配（共{' '}
                        {searchResult.matches.length} 个章节
                        {searchResult.truncated ? '，已截断显示前部结果' : ''}）
                      </div>

                      {searchResult.matches.length === 0 ? (
                        <div style={{ padding: '20px 0', color: 'var(--text-secondary)' }}>
                          未在正文中找到「{searchResult.query}」。
                        </div>
                      ) : (
                        <div className="result-list">
                          {searchResult.matches.map((match) => (
                            <Link
                              key={match.chapterIndex}
                              to={`/books/${book.id}/read/${match.chapterIndex}?q=${encodeURIComponent(searchResult.query)}`}
                              className="result-row"
                              style={{ display: 'block' }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  marginBottom: 6,
                                }}
                              >
                                <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 15 }}>
                                  {match.chapterTitle}
                                </strong>
                                <span className="badge badge-accent">{match.matchCount} 处</span>
                              </div>
                              <div style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                                {splitHighlightSegments(match.snippet, searchResult.query).map((seg, i) =>
                                  seg.matched ? (
                                    <mark key={i} className="search-mark">
                                      {seg.text}
                                    </mark>
                                  ) : (
                                    <span key={i}>{seg.text}</span>
                                  ),
                                )}
                              </div>
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </AppShell>
  );
}
