import type {
  Book,
  BookCategory,
  BookSerialStatus,
  BookSort,
  CategoryCount,
  TagCount,
} from '@folio/dto';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Compass,
  Download,
  FileEdit,
  Loader2,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AppShell } from '../components/AppShell';
import { BookCover } from '../components/BookCover';
import { ApiError, api } from '../lib/api';
import { formatRelativeTime, formatWordCount } from '../lib/format';

const PAGE_SIZE = 24;

const SORT_OPTIONS: Array<{ value: BookSort; label: string }> = [
  { value: 'updated_desc', label: '最近更新' },
  { value: 'last_read_desc', label: '最近阅读' },
  { value: 'created_desc', label: '最新入库' },
  { value: 'title_asc', label: '书名排序' },
];

const SERIAL_STATUS_OPTIONS: Array<{ value: '' | BookSerialStatus; label: string }> = [
  { value: '', label: '全部状态' },
  { value: 'ongoing', label: '连载' },
  { value: 'completed', label: '完结' },
];

type CategoryFilterValue = '' | BookCategory | 'uncategorized';

export function ShelfPage() {
  const [books, setBooks] = useState<Book[]>([]);
  const [total, setTotal] = useState(0);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [categories, setCategories] = useState<CategoryCount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filter inputs (draft vs committed for smooth search)
  const [qInput, setQInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [authorInput, setAuthorInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Active query params
  const [queryQ, setQueryQ] = useState('');
  const [queryTitle, setQueryTitle] = useState('');
  const [queryAuthor, setQueryAuthor] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilterValue>('');
  const [serialStatus, setSerialStatus] = useState<'' | BookSerialStatus>('');
  const [searchParams, setSearchParams] = useSearchParams();
  const onlyMissingChapters = searchParams.get('missing') === '1';
  const setOnlyMissingChapters = (enabled: boolean) => {
    const params = new URLSearchParams(searchParams);
    if (enabled) params.set('missing', '1');
    else params.delete('missing');
    setSearchParams(params, { replace: true });
  };
  const [sort, setSort] = useState<BookSort>('updated_desc');
  const [offset, setOffset] = useState(0);

  const [uploadOpen, setUploadOpen] = useState(false);

  const hasActiveFilters = Boolean(
    queryQ ||
      queryTitle ||
      queryAuthor ||
      selectedTags.length > 0 ||
      selectedCategory ||
      serialStatus ||
      onlyMissingChapters,
  );

  const loadTags = useCallback(async () => {
    try {
      const list = await api.listBookTags();
      setTags(list);
    } catch {
      // Non-fatal
    }
  }, []);

  const loadCategories = useCallback(async () => {
    try {
      const list = await api.listCategories();
      setCategories(list);
    } catch {
      // Non-fatal
    }
  }, []);

  const loadBooks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listBooks({
        q: queryQ || undefined,
        title: queryTitle || undefined,
        author: queryAuthor || undefined,
        tags: selectedTags.length > 0 ? selectedTags : undefined,
        category: selectedCategory || undefined,
        serialStatus: serialStatus || undefined,
        hasMissingChapters: onlyMissingChapters ? true : undefined,
        sort,
        limit: PAGE_SIZE,
        offset,
      });
      setBooks(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载书库失败，请稍后重试。');
    } finally {
      setLoading(false);
    }
  }, [
    queryQ,
    queryTitle,
    queryAuthor,
    selectedTags,
    selectedCategory,
    serialStatus,
    onlyMissingChapters,
    sort,
    offset,
  ]);

  useEffect(() => {
    void loadTags();
    void loadCategories();
  }, [loadTags, loadCategories]);

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  const applySearch = (e?: FormEvent) => {
    e?.preventDefault();
    setOffset(0);
    setQueryQ(qInput.trim());
    setQueryTitle(titleInput.trim());
    setQueryAuthor(authorInput.trim());
  };

  const resetFilters = () => {
    setQInput('');
    setTitleInput('');
    setAuthorInput('');
    setQueryQ('');
    setQueryTitle('');
    setQueryAuthor('');
    setSelectedTags([]);
    setSelectedCategory('');
    setSerialStatus('');
    setOnlyMissingChapters(false);
    setOffset(0);
  };

  const toggleTag = (tagName: string) => {
    setOffset(0);
    setSelectedTags((prev) =>
      prev.includes(tagName) ? prev.filter((t) => t !== tagName) : [...prev, tagName],
    );
  };

  const selectCategory = (cat: CategoryFilterValue) => {
    setOffset(0);
    setSelectedCategory((prev) => (prev === cat ? '' : cat));
  };

  const handleBookUploaded = () => {
    setOffset(0);
    void loadBooks();
    void loadTags();
    void loadCategories();
  };

  const { activeCategories, uncategorizedEntry } = useMemo(() => {
    const named: CategoryCount[] = [];
    let uncat: CategoryCount | null = null;
    for (const item of categories) {
      if (item.count <= 0) continue;
      if (item.category === 'uncategorized') {
        uncat = item;
      } else {
        named.push(item);
      }
    }
    return { activeCategories: named, uncategorizedEntry: uncat };
  }, [categories]);

  const existingTagNames = useMemo(() => tags.map((t) => t.name), [tags]);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <AppShell
      onBookUploaded={handleBookUploaded}
      existingTags={existingTagNames}
      uploadModalOpen={uploadOpen}
      onUploadModalChange={setUploadOpen}
    >
      <div className="page-header">
        <div>
          <h1 className="page-title">我的书库</h1>
          <p className="page-subtitle">
            按书名、作者或标签检阅藏书，随时从上次读到的位置继续。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <Link to="/sources" className="btn btn-secondary">
            <Compass size={15} />
            <span>书源搜书</span>
          </Link>
          <button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
            <Upload size={15} />
            <span>上传小说</span>
          </button>
        </div>
      </div>

      <section className="search-panel" aria-label="书库检索">
        <form onSubmit={applySearch}>
          <div className="search-row">
            <div className="search-input-wrap">
              <Search size={16} className="search-input-icon" />
              <input
                type="search"
                className="input"
                placeholder="综合检索书名、作者或简介…"
                value={qInput}
                onChange={(e) => setQInput(e.target.value)}
              />
            </div>

            <button
              type="button"
              className={`btn btn-secondary ${showAdvanced ? 'chip-active' : ''}`}
              onClick={() => setShowAdvanced((v) => !v)}
            >
              <SlidersHorizontal size={15} />
              <span>高级筛选</span>
            </button>

            <select
              aria-label="排序方式"
              className="select"
              style={{ width: 'auto', minWidth: 132 }}
              value={sort}
              onChange={(e) => {
                setOffset(0);
                setSort(e.target.value as BookSort);
              }}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <button type="submit" className="btn btn-primary">
              检索
            </button>

            {hasActiveFilters && (
              <button type="button" className="btn btn-ghost" onClick={resetFilters}>
                <RotateCcw size={14} />
                <span>重置</span>
              </button>
            )}
          </div>

          {showAdvanced && (
            <div className="advanced-filters">
              <div className="field">
                <label className="field-label" htmlFor="filter-title">
                  书名包含
                </label>
                <input
                  id="filter-title"
                  className="input input-sm"
                  placeholder="精确筛选书名"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="filter-author">
                  作者包含
                </label>
                <input
                  id="filter-author"
                  className="input input-sm"
                  placeholder="精确筛选作者"
                  value={authorInput}
                  onChange={(e) => setAuthorInput(e.target.value)}
                />
              </div>
            </div>
          )}
        </form>

        {tags.length > 0 && (
          <div className="tag-cloud" aria-label="标签筛选">
            <span className="tag-cloud-label">标签：</span>
            {tags.map((item) => {
              const active = selectedTags.includes(item.name);
              return (
                <button
                  key={item.name}
                  type="button"
                  className={`chip chip-clickable ${active ? 'chip-active' : ''}`}
                  onClick={() => toggleTag(item.name)}
                >
                  <span>{item.name}</span>
                  <span style={{ opacity: 0.65 }}>{item.count}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="shelf-filter-strip" aria-label="分类与状态筛选">
        <div className="category-bar" role="tablist" aria-label="书籍分类">
          <button
            type="button"
            role="tab"
            aria-selected={selectedCategory === ''}
            className={`chip chip-clickable ${selectedCategory === '' ? 'chip-active' : ''}`}
            onClick={() => {
              setOffset(0);
              setSelectedCategory('');
            }}
          >
            全部
          </button>
          {activeCategories.map((item) => {
            const catValue = item.category as BookCategory;
            const active = selectedCategory === catValue;
            return (
              <button
                key={item.category}
                type="button"
                role="tab"
                aria-selected={active}
                className={`chip chip-clickable ${active ? 'chip-active' : ''}`}
                onClick={() => selectCategory(catValue)}
              >
                <span>{item.category}</span>
                <span style={{ opacity: 0.65 }}>{item.count}</span>
              </button>
            );
          })}
          {uncategorizedEntry && (
            <button
              type="button"
              role="tab"
              aria-selected={selectedCategory === 'uncategorized'}
              className={`chip chip-clickable ${selectedCategory === 'uncategorized' ? 'chip-active' : ''}`}
              onClick={() => selectCategory('uncategorized')}
            >
              <span>未分类</span>
              <span style={{ opacity: 0.65 }}>{uncategorizedEntry.count}</span>
            </button>
          )}
        </div>

        <div className="shelf-status-controls">
          <div className="segmented-pills" role="group" aria-label="连载状态">
            {SERIAL_STATUS_OPTIONS.map((opt) => {
              const active = serialStatus === opt.value;
              return (
                <button
                  key={opt.value || 'all'}
                  type="button"
                  className={`segmented-pill ${active ? 'active' : ''}`}
                  onClick={() => {
                    setOffset(0);
                    setSerialStatus(opt.value);
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className={`chip chip-clickable ${onlyMissingChapters ? 'chip-warning-active' : ''}`}
            aria-pressed={onlyMissingChapters}
            onClick={() => {
              setOffset(0);
              setOnlyMissingChapters(!onlyMissingChapters);
            }}
          >
            <AlertTriangle size={12} />
            <span>仅看缺章</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="alert alert-error" style={{ marginBottom: 18 }}>
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="shelf-meta-bar">
        <span>
          {loading ? '正在检索书库…' : `共收录 ${total} 部作品`}
          {hasActiveFilters && !loading ? '（已应用筛选）' : ''}
        </span>
        {totalPages > 1 && (
          <span>
            第 {currentPage} / {totalPages} 页
          </span>
        )}
      </div>

      {loading ? (
        <div className="empty-state card">
          <Loader2 size={24} className="spinner" color="var(--accent)" />
          <p style={{ marginTop: 10 }}>正在整理书架…</p>
        </div>
      ) : books.length === 0 ? (
        <div className="empty-state card">
          <BookOpen size={34} color="var(--text-tertiary)" />
          <h2 className="empty-state-title">
            {hasActiveFilters ? '未找到符合条件的作品' : '书架尚且空着'}
          </h2>
          <p style={{ margin: '0 0 18px', fontSize: 13.5 }}>
            {hasActiveFilters
              ? '试着放宽关键词或清空标签筛选。'
              : '上传本地 TXT 小说，或从书源检索并一键同步到你的私人书库。'}
          </p>
          <div style={{ display: 'inline-flex', gap: 10 }}>
            {hasActiveFilters ? (
              <button type="button" className="btn btn-secondary" onClick={resetFilters}>
                清除全部筛选
              </button>
            ) : (
              <>
                <button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
                  <Upload size={15} />
                  <span>上传第一本书</span>
                </button>
                <Link to="/sources" className="btn btn-secondary">
                  <Compass size={15} />
                  <span>去书源找书</span>
                </Link>
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="book-grid">
            {books.map((book) => {
              const progress = book.readingProgress;
              const chapterTotal = Math.max(book.chapterCount, 1);
              const readChapter = progress ? progress.chapterIndex + 1 : 0;
              const percent = progress
                ? Math.min(100, Math.max(1, Math.round((readChapter / chapterTotal) * 100)))
                : 0;
              const readPath = progress
                ? `/books/${book.id}/read/${progress.chapterIndex}`
                : `/books/${book.id}/read`;

              return (
                <article key={book.id} className="book-card">
                  <div className="book-card-top">
                    <Link to={`/books/${book.id}`} aria-label={`查看 ${book.title}`}>
                      <BookCover
                        title={book.title}
                        author={book.author}
                        coverUrl={book.coverUrl}
                        size="sm"
                      />
                    </Link>

                    <div className="book-card-info">
                      <Link to={`/books/${book.id}`} className="book-card-title">
                        {book.title}
                      </Link>
                      <div className="book-card-author">{book.author || '佚名'}</div>

                      {(book.category ||
                        book.serialStatus === 'ongoing' ||
                        book.serialStatus === 'completed' ||
                        book.missingChapterCount > 0) && (
                        <div className="book-card-badges">
                          {book.category && (
                            <button
                              type="button"
                              className={`badge badge-clickable ${selectedCategory === book.category ? 'badge-accent' : ''}`}
                              onClick={() => selectCategory(book.category!)}
                              title={`筛选分类：${book.category}`}
                            >
                              {book.category}
                            </button>
                          )}
                          {book.serialStatus === 'completed' && (
                            <span className="badge badge-success">完结</span>
                          )}
                          {book.serialStatus === 'ongoing' && (
                            <span className="badge badge-accent">连载</span>
                          )}
                          {book.missingChapterCount > 0 && (
                            <span className="badge badge-warning">
                              缺 {book.missingChapterCount} 章
                            </span>
                          )}
                        </div>
                      )}

                      <div className="book-card-stats">
                        <span>{formatWordCount(book.wordCount)}</span>
                        <span>·</span>
                        <span>{book.chapterCount} 章</span>
                        <span>·</span>
                        <span>{formatRelativeTime(book.updatedAt)}</span>
                      </div>

                      {book.tags.length > 0 && (
                        <div className="book-card-tags">
                          {book.tags.slice(0, 4).map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              className={`chip chip-clickable ${selectedTags.includes(tag) ? 'chip-active' : ''}`}
                              onClick={() => toggleTag(tag)}
                            >
                              {tag}
                            </button>
                          ))}
                          {book.tags.length > 4 && (
                            <span className="chip">+{book.tags.length - 4}</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="progress-wrap">
                    <div className="progress-row">
                      <span>
                        {progress ? `读至第 ${readChapter} 章` : '尚未开始阅读'}
                      </span>
                      <span>{progress ? `${percent}%` : ''}</span>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${percent}%` }} />
                    </div>
                  </div>

                  <div className="book-card-actions">
                    <Link to={readPath} className="btn btn-primary btn-sm" style={{ flex: 1 }}>
                      <BookOpen size={14} />
                      <span>{progress ? '继续阅读' : '开始阅读'}</span>
                    </Link>
                    <Link to={`/books/${book.id}`} className="btn btn-secondary btn-sm">
                      <FileEdit size={13} />
                      <span>详情</span>
                    </Link>
                    <a
                      href={api.getBookDownloadUrl(book.id)}
                      className="btn btn-ghost btn-sm"
                      title="下载原 TXT"
                      aria-label={`下载 ${book.title} TXT`}
                    >
                      <Download size={14} />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>

          {totalPages > 1 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                marginTop: 28,
              }}
            >
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={offset <= 0}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
              >
                上一页
              </button>
              <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                第 {currentPage} / {totalPages} 页
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}
