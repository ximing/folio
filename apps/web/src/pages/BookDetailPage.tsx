import type { Book, ChapterSummary, InBookSearchResponse, SyncJob } from '@folio/dto';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  Download,
  Image as ImageIcon,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AppShell } from '../components/AppShell';
import { BookCover } from '../components/BookCover';
import { TagInput } from '../components/TagInput';
import { useToast } from '../components/Toast';
import { ApiError, api } from '../lib/api';
import {
  formatDateTime,
  formatFileSize,
  formatWordCount,
  splitHighlightSegments,
} from '../lib/format';

type DetailTab = 'chapters' | 'search';

export function BookDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { notify } = useToast();
  const coverInputRef = useRef<HTMLInputElement>(null);

  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit metadata
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editAuthor, setEditAuthor] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTags, setEditTags] = useState<string[]>([]);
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
  const [chapterFilter, setChapterFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<InBookSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const loadBook = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const [bookData, chapterData, tagData] = await Promise.all([
        api.getBook(id),
        api.listBookChapters(id),
        api.listBookTags().catch(() => []),
      ]);
      setBook(bookData);
      setChapters(chapterData.chapters);
      setAllTags(tagData.map((t) => t.name));
      setEditTitle(bookData.title);
      setEditAuthor(bookData.author);
      setEditDescription(bookData.description ?? '');
      setEditTags(bookData.tags);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载书籍详情失败。');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadBook();
  }, [loadBook]);

  const startEditing = () => {
    if (!book) return;
    setEditTitle(book.title);
    setEditAuthor(book.author);
    setEditDescription(book.description ?? '');
    setEditTags(book.tags);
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
      });
      setBook(updated);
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
      setBook(updated);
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
      setBook(updated);
      notify('已移除封面', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '移除封面失败', 'error');
    } finally {
      setCoverBusy(false);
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
    if (!q) return chapters;
    return chapters.filter((ch) => ch.title.toLowerCase().includes(q));
  }, [chapters, chapterFilter]);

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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          <section className="card">
            <div className="detail-hero">
              <div className="detail-cover-col">
                <BookCover
                  title={book.title}
                  author={book.author}
                  coverUrl={book.coverUrl}
                  size="lg"
                />
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleCoverUpload(e.target.files?.[0])}
                />
                <div className="detail-cover-btns">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={coverBusy}
                    onClick={() => coverInputRef.current?.click()}
                  >
                    {coverBusy ? <Loader2 size={13} className="spinner" /> : <ImageIcon size={13} />}
                    <span>更换封面</span>
                  </button>
                  {book.coverUrl && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={coverBusy}
                      onClick={() => void handleRemoveCover()}
                    >
                      移除封面
                    </button>
                  )}
                </div>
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
                        <input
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
                        <input
                          id="edit-book-author"
                          className="input"
                          maxLength={120}
                          value={editAuthor}
                          onChange={(e) => setEditAuthor(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor="edit-book-desc">
                        简介
                      </label>
                      <textarea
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
                      <button type="submit" className="btn btn-primary" disabled={savingMeta}>
                        {savingMeta ? <Loader2 size={15} className="spinner" /> : <Check size={15} />}
                        <span>保存修改</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={savingMeta}
                        onClick={() => setEditing(false)}
                      >
                        <X size={15} />
                        <span>取消</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                      <div>
                        <h1 className="detail-title">{book.title}</h1>
                        <div className="detail-author">{book.author || '佚名'}</div>
                      </div>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={startEditing}>
                        <Pencil size={13} />
                        <span>编辑信息</span>
                      </button>
                    </div>

                    <div className="detail-stats">
                      <span>字数：{formatWordCount(book.wordCount)}</span>
                      <span>章节：{book.chapterCount} 章</span>
                      <span>体积：{formatFileSize(book.fileSizeBytes)}</span>
                      <span>入库：{formatDateTime(book.createdAt)}</span>
                      {book.lastSyncedAt && <span>上次同步：{formatDateTime(book.lastSyncedAt)}</span>}
                    </div>

                    {book.tags.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                        {book.tags.map((tag) => (
                          <span key={tag} className="chip chip-active">
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {book.description ? (
                      <p className="detail-desc">{book.description}</p>
                    ) : (
                      <p style={{ color: 'var(--text-tertiary)', margin: '10px 0 14px' }}>
                        暂无作品简介，可点击「编辑信息」补充。
                      </p>
                    )}

                    {book.readingProgress && (
                      <div style={{ marginBottom: 12 }}>
                        <span className="badge badge-accent">
                          上次读至第 {book.readingProgress.chapterIndex + 1} 章 ·{' '}
                          {formatDateTime(book.readingProgress.updatedAt)}
                        </span>
                      </div>
                    )}

                    <div className="detail-actions">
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

                      <a href={api.getBookDownloadUrl(book.id)} className="btn btn-secondary">
                        <Download size={15} />
                        <span>下载原 TXT</span>
                      </a>

                      {book.sourceUrl && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={syncing}
                          onClick={() => void handleSyncUpdate()}
                        >
                          {syncing ? (
                            <Loader2 size={15} className="spinner" />
                          ) : (
                            <RefreshCw size={15} />
                          )}
                          <span>追更同步</span>
                        </button>
                      )}

                      {!confirmDelete ? (
                        <button
                          type="button"
                          className="btn btn-danger-outline"
                          onClick={() => setConfirmDelete(true)}
                        >
                          <Trash2 size={15} />
                          <span>删除小说</span>
                        </button>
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
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={deleting}
                            onClick={() => void handleDelete()}
                          >
                            {deleting ? '删除中…' : '确认删除'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={deleting}
                            onClick={() => setConfirmDelete(false)}
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>

                    {lastSyncJob && (
                      <div className="alert alert-info" style={{ marginTop: 14 }}>
                        <RefreshCw size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>
                          已提交追更任务（状态：{lastSyncJob.status}）。前往{' '}
                          <Link to="/sources" style={{ textDecoration: 'underline', fontWeight: 500 }}>
                            书源同步页
                          </Link>{' '}
                          查看实时进度。
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </section>

          <section className="card">
            <div className="subtabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'chapters'}
                className={`subtab-btn ${activeTab === 'chapters' ? 'active' : ''}`}
                onClick={() => setActiveTab('chapters')}
              >
                章节目录（{chapters.length}）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'search'}
                className={`subtab-btn ${activeTab === 'search' ? 'active' : ''}`}
                onClick={() => setActiveTab('search')}
              >
                书内全文搜索
              </button>
            </div>

            <div className="card-body">
              {activeTab === 'chapters' ? (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                    <div className="search-input-wrap" style={{ maxWidth: 340 }}>
                      <Search size={15} className="search-input-icon" />
                      <input
                        type="search"
                        className="input input-sm"
                        placeholder="按章节名筛选…"
                        value={chapterFilter}
                        onChange={(e) => setChapterFilter(e.target.value)}
                      />
                    </div>
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      显示 {filteredChapters.length} / {chapters.length} 章
                    </span>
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
                            to={`/books/${book.id}/read/${ch.index}`}
                            className={`chapter-item ${isCurrent ? 'current' : ''}`}
                          >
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
                      <input
                        type="search"
                        className="input"
                        placeholder="输入人物、地名或台词检索全书…"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                    </div>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={searching || !searchQuery.trim()}
                    >
                      {searching ? <Loader2 size={15} className="spinner" /> : '搜索'}
                    </button>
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
