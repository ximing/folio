import { Button, Input, Option, Select } from '../components/controls.js';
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
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  List,
  ArrowRight,
  Bookmark,
  BookOpen,
  Compass,
  Download,
  X,
  Loader2,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AppShell } from '../components/AppShell.js';
import { BookCover } from '../components/BookCover.js';
import { ApiError, api } from '../lib/api.js';
import { formatRelativeTime, formatWordCount } from '../lib/format.js';
import { parseShelfPage, shelfColumns, shelfPage } from '../lib/shelf-pagination.js';

function subscribeToResize(onResize: () => void) {
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}

const getColumns = () => shelfColumns(window.innerWidth);

const SORT_OPTIONS: Array<{ value: BookSort; label: string }> = [
  { value: 'updated_desc', label: '最近更新' },
  { value: 'last_read_desc', label: '最近阅读' },
  { value: 'created_desc', label: '最新入库' },
  { value: 'title_asc', label: '书名排序' },
];

const SERIAL_STATUS_OPTIONS: Array<{ value: '' | BookSerialStatus; label: string }> = [
  { value: '', label: '全部' },
  { value: 'ongoing', label: '连载中' },
  { value: 'completed', label: '已完结' },
];

type CategoryFilterValue = '' | BookCategory | 'uncategorized';

export function ShelfPage() {
  const [params] = useSearchParams();
  // A navigation from the sidebar starts a new collection and clears the previous query.
  return <Collection key={params.get('missing') === '1' ? 'missing' : (params.get('sort') ?? 'all')} />;
}

function Collection() {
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
  const [tagSearch, setTagSearch] = useState('');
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
  const requested = SORT_OPTIONS.find((item) => item.value === searchParams.get('sort'))?.value;
  const recent = requested === 'last_read_desc';
  const [sort, setSort] = useState<BookSort>(requested ?? 'updated_desc');
  const [layout, setLayout] = useState<'grid' | 'list'>(() => {
    try {
      if (localStorage.getItem('folio:shelf-view') === 'list') return 'list';
    } catch {
      /* optional */
    }
    return 'grid';
  });
  const [reading, setReading] = useState<Book[]>([]);
  useEffect(() => {
    if (onlyMissingChapters || recent) return;
    let alive = true;
    void api
      .listBooks({ sort: 'last_read_desc', limit: 6 })
      .then(({ items }) => {
        if (alive) setReading(items.filter((item) => item.readingProgress && item.chapterCount));
      })
      .catch(() => {
        /* The hero can also use the first title in the library. */
      });
    return () => {
      alive = false;
    };
  }, [onlyMissingChapters, recent]);
  const columns = useSyncExternalStore(subscribeToResize, getColumns, () => 6);
  const [anchor, setAnchor] = useState(0);
  const { pageSize, offset, currentPage } = shelfPage(layout, columns, anchor);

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

  const bookRequest = useRef(0);
  const loadBooks = useCallback(async () => {
    const request = ++bookRequest.current;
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
        limit: pageSize,
        offset,
      });
      if (request !== bookRequest.current) return;
      if (offset > 0 && offset >= res.total) {
        // A concurrent deletion can remove the last page.
        setAnchor(Math.max(0, res.total - 1));
        return;
      }
      setBooks(res.items);
      setTotal(res.total);
    } catch (err) {
      if (request !== bookRequest.current) return;
      setError(err instanceof ApiError ? err.message : '加载书库失败，请稍后重试。');
    } finally {
      if (request === bookRequest.current) setLoading(false);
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
    pageSize,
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
    setAnchor(0);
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
    setTagSearch('');
    setSelectedTags([]);
    setSelectedCategory('');
    setSerialStatus('');
    if (onlyMissingChapters) setSearchParams({}, { replace: true });
    setAnchor(0);
  };

  const toggleTag = (tagName: string) => {
    setAnchor(0);
    setSelectedTags((prev) =>
      prev.includes(tagName) ? prev.filter((t) => t !== tagName) : [...prev, tagName],
    );
  };

  const selectCategory = (cat: CategoryFilterValue) => {
    setAnchor(0);
    setSelectedCategory((prev) => (prev === cat ? '' : cat));
  };

  const handleBookUploaded = () => {
    setAnchor(0);
    if (offset === 0) void loadBooks();
    void loadTags();
    void loadCategories();
  };

  const tagQuery = tagSearch.trim().toLowerCase();
  const visibleTags = tagQuery ? tags.filter(({ name }) => name.toLowerCase().includes(tagQuery)) : tags;
  const advancedCount = selectedTags.length + Number(Boolean(queryTitle)) + Number(Boolean(queryAuthor));
  const existingTagNames = useMemo(() => tags.map((t) => t.name), [tags]);
  const totalPages = Math.ceil(total / pageSize);
  const changePage = (page: number) => {
    setAnchor((page - 1) * pageSize);
    window.scrollTo(0, 0);
  };

  return (
    <AppShell
      onBookUploaded={handleBookUploaded}
      existingTags={existingTagNames}
      uploadModalOpen={uploadOpen}
      onUploadModalChange={setUploadOpen}
    >
      <form onSubmit={applySearch} className="shelf-tools" role="search">
        <div className="workspace-heading">
          <div className="shelf-heading">
            <h1 className="page-title">
              {onlyMissingChapters ? '缺章书籍' : recent ? '最近阅读' : '我的书架'}
            </h1>
            <span role="status">{loading ? '检索中…' : `${total.toLocaleString()} 本`}</span>
          </div>
          <div className="search-input-wrap">
            <Button type="submit" aria-label="搜索" className="search-input-icon">
              <Search size={18} />
            </Button>
            <Input
              type="search"
              className="input"
              aria-label="搜索书库"
              placeholder="搜索书名、作者或简介"
              value={qInput}
              onChange={(e) => {
                setQInput(e.target.value);
                if (!e.target.value && queryQ) {
                  setQueryQ('');
                  setAnchor(0);
                }
              }}
            />
          </div>
        </div>
        {!hasActiveFilters && !recent && !offset && (reading.length > 0 || books[0]?.chapterCount) ? (
          <ReadingSpotlight books={reading.length ? reading : books.slice(0, 1)} />
        ) : null}
        <div className="shelf-filter-strip">
          <div className="shelf-status-controls">
            <div className="segmented-pills" role="group" aria-label="连载状态">
              {SERIAL_STATUS_OPTIONS.map((opt) => {
                const active = serialStatus === opt.value;
                return (
                  <Button
                    key={opt.value || 'all'}
                    type="button"
                    aria-pressed={active}
                    className={`segmented-pill ${active ? 'active' : ''}`}
                    onClick={() => {
                      setAnchor(0);
                      setSerialStatus(opt.value);
                    }}
                  >
                    {opt.label}
                  </Button>
                );
              })}
            </div>
          </div>
          <div className="shelf-options">
            <Select
              className="select category-select"
              aria-label="书籍分类"
              value={selectedCategory}
              onValueChange={(value) => {
                setAnchor(0);
                setSelectedCategory(value as CategoryFilterValue);
              }}
            >
              <Option value="">全部分类</Option>
              {categories
                .filter((item) => item.count > 0)
                .map(({ category, count }) => (
                  <Option key={category} value={category}>
                    {category === 'uncategorized' ? '未分类' : category}（{count}）
                  </Option>
                ))}
            </Select>
            <Button
              type="button"
              className={`btn btn-secondary ${showAdvanced ? 'chip-active' : ''}`}
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((v) => !v)}
            >
              <SlidersHorizontal size={15} />
              <span>筛选{advancedCount > 0 && ` · ${advancedCount}`}</span>
            </Button>

            {hasActiveFilters && (
              <Button type="button" className="btn btn-ghost reset-filters" onClick={resetFilters}>
                <RotateCcw size={14} />
                <span>重置</span>
              </Button>
            )}
            <Select
              aria-label="排序方式"
              className="select"
              value={sort}
              onValueChange={(value) => {
                setAnchor(0);
                if (recent) setSearchParams({ sort: value }, { replace: true });
                else setSort(value as BookSort);
              }}
            >
              {SORT_OPTIONS.map((opt) => (
                <Option key={opt.value} value={opt.value}>
                  {opt.label}
                </Option>
              ))}
            </Select>
            <div className="layout-switch" role="group" aria-label="书架视图">
              {(['grid', 'list'] as const).map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  aria-pressed={layout === mode}
                  aria-label={mode === 'grid' ? '封面视图' : '列表视图'}
                  title={mode === 'grid' ? '封面视图' : '列表视图'}
                  onClick={() => {
                    setLayout(mode);
                    try {
                      localStorage.setItem('folio:shelf-view', mode);
                    } catch {
                      /* optional */
                    }
                  }}
                >
                  {mode === 'grid' ? <LayoutGrid size={17} /> : <List size={19} />}
                </Button>
              ))}
            </div>
          </div>
        </div>
        {showAdvanced && (
          <div className="advanced-filters">
            <div className="field">
              <label className="field-label" htmlFor="filter-title">
                书名包含
              </label>
              <Input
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
              <Input
                id="filter-author"
                className="input input-sm"
                placeholder="精确筛选作者"
                value={authorInput}
                onChange={(e) => setAuthorInput(e.target.value)}
              />
            </div>
            <Button type="submit" className="btn btn-primary">
              应用筛选
            </Button>
          </div>
        )}

        {showAdvanced && tags.length > 0 && (
          <div className="tag-picker">
            <Input
              className="input input-sm"
              type="search"
              aria-label="查找标签"
              placeholder={`查找标签（共 ${tags.length} 个）`}
              value={tagSearch}
              onChange={(e) => setTagSearch(e.target.value)}
            />
            <div className="tag-cloud" role="group" aria-label="标签筛选">
              {!visibleTags.length && <span className="field-hint">没有匹配的标签</span>}
              {visibleTags.map((item) => {
                const active = selectedTags.includes(item.name);
                return (
                  <Button
                    key={item.name}
                    type="button"
                    className={`chip chip-clickable ${active ? 'chip-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => toggleTag(item.name)}
                  >
                    <span>{item.name}</span>
                    <span style={{ opacity: 0.65 }}>{item.count}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        )}

        {selectedTags.length > 0 && (
          <div className="selected-tags">
            {selectedTags.map((name) => (
              <Button
                type="button"
                key={name}
                className="chip chip-active"
                aria-label={`移除标签 ${name}`}
                onClick={() => toggleTag(name)}
              >
                {name} <X size={12} />
              </Button>
            ))}
          </div>
        )}
      </form>
      {error && (
        <div className="alert alert-error" style={{ marginBottom: 18 }}>
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}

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
              <Button type="button" className="btn btn-secondary" onClick={resetFilters}>
                清除全部筛选
              </Button>
            ) : (
              <>
                <Button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
                  <Upload size={15} />
                  <span>上传第一本书</span>
                </Button>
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
          <div
            className={`book-grid view-${layout}`}
            style={layout === 'grid' ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
          >
            {books.map((book) => {
              const progress = book.readingProgress;
              const readChapter = progress ? progress.chapterIndex + 1 : 0;
              const percent = progress ? readingPercent(book) : 0;
              const readPath = progress
                ? `/books/${book.id}/read/${progress.chapterIndex}`
                : `/books/${book.id}/read`;

              return (
                <article key={book.id} className="book-card">
                  <div className="book-card-top">
                    <Link
                      className="cover-target"
                      to={layout === 'grid' ? readPath : `/books/${book.id}`}
                      aria-label={`${layout === 'grid' ? '阅读' : '查看'} ${book.title}`}
                    >
                      {book.missingChapterCount > 0 && (
                        <span className="gap-label">缺 {book.missingChapterCount} 章</span>
                      )}
                      <BookCover
                        title={book.title}
                        author={book.author}
                        coverUrl={book.coverUrl}
                        size="sm"
                      />
                    </Link>

                    <div className="book-card-info">
                      <Link to={`/books/${book.id}`} className="book-card-title" title={book.title}>
                        {book.title}
                      </Link>
                      <div className="book-card-author">
                        {book.author || '佚名'}
                        {layout === 'grid' && book.category && (
                          <Button
                            type="button"
                            className="category-link"
                            onClick={() => selectCategory(book.category!)}
                          >
                            {book.category}
                          </Button>
                        )}
                      </div>

                      {(book.category ||
                        book.serialStatus === 'ongoing' ||
                        book.serialStatus === 'completed' ||
                        book.missingChapterCount > 0) && (
                        <div className="book-card-badges">
                          {book.category && (
                            <Button
                              type="button"
                              className={`badge badge-clickable ${selectedCategory === book.category ? 'badge-accent' : ''}`}
                              onClick={() => selectCategory(book.category!)}
                              title={`筛选分类：${book.category}`}
                            >
                              {book.category}
                            </Button>
                          )}
                          {book.serialStatus === 'completed' && (
                            <span className="badge badge-success">完结</span>
                          )}
                          {book.serialStatus === 'ongoing' && (
                            <span className="badge badge-accent">连载</span>
                          )}
                          {book.missingChapterCount > 0 && (
                            <span className="badge badge-warning">缺 {book.missingChapterCount} 章</span>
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
                          {book.tags.slice(0, 2).map((tag) => (
                            <Button
                              key={tag}
                              type="button"
                              className={`chip chip-clickable ${selectedTags.includes(tag) ? 'chip-active' : ''}`}
                              onClick={() => toggleTag(tag)}
                            >
                              {tag}
                            </Button>
                          ))}
                          {book.tags.length > 2 && <span className="chip">+{book.tags.length - 2}</span>}
                        </div>
                      )}
                    </div>
                  </div>

                  {progress && (
                    <div className="progress-wrap">
                      <div className="progress-row">
                        <span>读至第 {readChapter} 章</span>
                        <span>{percent}%</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${percent}%` }} />
                      </div>
                    </div>
                  )}

                  <div className="book-card-actions">
                    <Link to={readPath} className="btn btn-sm btn-primary">
                      <BookOpen size={15} />
                      <span>{progress ? '继续阅读' : '开始阅读'}</span>
                    </Link>
                    <Link to={`/books/${book.id}`} className="btn btn-ghost btn-sm">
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
            <ShelfPagination currentPage={currentPage} totalPages={totalPages} onPage={changePage} />
          )}
        </>
      )}
    </AppShell>
  );
}

function ShelfPagination({
  currentPage, totalPages, onPage,
}: {
  currentPage: number;
  totalPages: number;
  onPage: (page: number) => void;
}) {
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);

  const jump = (event: FormEvent) => {
    event.preventDefault();
    const page = parseShelfPage(draft, totalPages);
    if (page === null) {
      setInvalid(true);
      return;
    }
    setDraft('');
    onPage(page);
  };

  return (
    <nav className="shelf-pagination" aria-label="书架分页">
      <Button
        className="btn btn-secondary btn-sm"
        disabled={currentPage === 1}
        onClick={() => onPage(currentPage - 1)}
      >
        <ChevronLeft size={14} /> 上一页
      </Button>
      <span aria-current="page">第 {currentPage} / {totalPages} 页</span>
      <Button
        className="btn btn-secondary btn-sm"
        disabled={currentPage === totalPages}
        onClick={() => onPage(currentPage + 1)}
      >
        下一页 <ChevronRight size={14} />
      </Button>
      <form onSubmit={jump}>
        <Input
          aria-label="跳转页码"
          aria-invalid={invalid}
          aria-describedby={invalid ? 'page-error' : undefined}
          inputMode="numeric"
          enterKeyHint="go"
          placeholder="页码"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
        />
        <Button type="submit" className="btn btn-primary btn-sm">跳转</Button>
        {invalid && (
          <span id="page-error" role="alert">请输入 1 至 {totalPages} 之间的整数</span>
        )}
      </form>
    </nav>
  );
}

function readingPercent(book: Book) {
  const p = book.readingProgress;
  return p
    ? Math.min(
        100,
        Math.max(
          0,
          Math.round(((p.chapterIndex + (p.scrollRatio ?? 0)) * 100) / Math.max(1, book.chapterCount)),
        ),
      )
    : 0;
}

function ReadingSpotlight({ books }: { books: Book[] }) {
  const [cursor, setCursor] = useState(0);
  const book = books[cursor % books.length]!;
  const progress = book.readingProgress;
  const percent = readingPercent(book);
  const link = `/books/${book.id}`;
  return (
    <section className="spotlight" aria-label="阅读书签">
      <Link className="featured-cover" to={link} aria-label={`查看 ${book.title} 详情`}>
        <BookCover {...book} size="lg" />
      </Link>
      <div className="spotlight-copy" aria-live="polite">
        <div className="spotlight-note">
          <Bookmark size={14} fill="currentColor" />
          {progress ? '上次读到' : '书架选读'}
          {progress?.updatedAt && <span>{formatRelativeTime(progress.updatedAt)}</span>}
        </div>
        <h2>
          <Link to={link} title={book.title}>
            {book.title}
          </Link>
        </h2>
        <div className="spotlight-byline">
          {book.author || '佚名'}　·　
          {progress
            ? `第 ${progress.chapterIndex + 1} 章 / 共 ${book.chapterCount} 章`
            : formatWordCount(book.wordCount)}
        </div>
        <div className="spotlight-actions">
          <Link
            className="btn btn-primary"
            to={progress ? `${link}/read/${progress.chapterIndex}` : `${link}/read`}
          >
            {progress ? '继续阅读' : '开始阅读'}
            <ArrowRight size={16} />
          </Link>
          {progress && (
            <>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: percent + '%' }} />
              </div>
              {percent}%
            </>
          )}
        </div>
      </div>
      {books.length > 1 && (
        <div className="spotlight-steps">
          <Button
            type="button"
            aria-label="上一本"
            onClick={() => setCursor((i) => (i + books.length - 1) % books.length)}
          >
            <ChevronLeft size={17} />
          </Button>
          <Button
            type="button"
            aria-label="下一本"
            onClick={() => setCursor((i) => (i + 1) % books.length)}
          >
            <ChevronRight size={17} />
          </Button>
        </div>
      )}
    </section>
  );
}
