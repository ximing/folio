import type { Book, ChapterDetail, ChapterSummary, InBookSearchResponse } from '@folio/dto';
import {
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  List,
  Loader2,
  RotateCcw,
  Search,
  Type,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ApiError, api } from '../lib/api';
import { formatWordCount, splitHighlightSegments } from '../lib/format';
import {
  DEFAULT_READER_PREFS,
  READER_LIMITS,
  loadReaderPrefs,
  saveReaderPrefs,
  type ReaderPrefs,
  type ReaderTheme,
} from '../lib/reader-prefs';

function splitParagraphs(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const THEME_OPTIONS: Array<{ value: ReaderTheme; label: string; bg: string; fg: string }> = [
  { value: 'paper', label: '纸白', bg: '#ffffff', fg: '#1c1917' },
  { value: 'sepia', label: '羊皮纸', bg: '#f4ecd8', fg: '#382c1e' },
  { value: 'dark', label: '夜读', bg: '#18181b', fg: '#dad5cc' },
];

export function ReaderPage() {
  const { id, chapterIndex: chapterParam } = useParams<{ id: string; chapterIndex?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const highlightQuery = searchParams.get('q') ?? '';

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadReaderPrefs());
  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [chapter, setChapter] = useState<ChapterDetail | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Panels
  const [tocOpen, setTocOpen] = useState(false);
  const [tocFilter, setTocFilter] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // In-book search drawer
  const [searchInput, setSearchInput] = useState(highlightQuery);
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<InBookSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const activeTocItemRef = useRef<HTMLButtonElement | null>(null);
  const pendingScrollRatioRef = useRef<number | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const lastSavedRef = useRef<{ chapterIndex: number; scrollRatio: number } | null>(null);

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    setPrefs((prev) => saveReaderPrefs({ ...prev, ...patch }));
  }, []);

  // Save reading progress (debounced or immediate)
  const persistProgress = useCallback(
    (chapterIndex: number, scrollRatio: number, immediate = false) => {
      if (!id) return;
      const clampedRatio = Math.min(1, Math.max(0, Math.round(scrollRatio * 1000) / 1000));

      const flush = () => {
        const last = lastSavedRef.current;
        if (
          last &&
          last.chapterIndex === chapterIndex &&
          Math.abs(last.scrollRatio - clampedRatio) < 0.015
        ) {
          return;
        }
        lastSavedRef.current = { chapterIndex, scrollRatio: clampedRatio };
        void api.updateReadingProgress(id, { chapterIndex, scrollRatio: clampedRatio }).catch(() => {
          // Best-effort progress sync
        });
      };

      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }

      if (immediate) {
        flush();
      } else {
        progressTimerRef.current = window.setTimeout(flush, 900);
      }
    },
    [id],
  );

  useEffect(() => {
    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
    };
  }, []);

  // Initial load: book metadata + chapters list
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoadingInit(true);
    setError(null);

    void (async () => {
      try {
        const [bookData, chapterList] = await Promise.all([
          api.getBook(id),
          api.listBookChapters(id),
        ]);
        if (cancelled) return;
        setBook(bookData);
        setChapters(chapterList.chapters);

        const parsedParam =
          chapterParam !== undefined && /^\d+$/.test(chapterParam) ? Number(chapterParam) : null;
        const maxIdx = Math.max(0, chapterList.total - 1);

        if (parsedParam !== null) {
          const clamped = Math.min(maxIdx, Math.max(0, parsedParam));
          if (bookData.readingProgress?.chapterIndex === clamped) {
            pendingScrollRatioRef.current = bookData.readingProgress.scrollRatio;
          }
          setActiveIndex(clamped);
        } else if (bookData.readingProgress) {
          const savedIdx = Math.min(maxIdx, Math.max(0, bookData.readingProgress.chapterIndex));
          pendingScrollRatioRef.current = bookData.readingProgress.scrollRatio;
          setActiveIndex(savedIdx);
        } else {
          setActiveIndex(0);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : '加载书籍失败。');
        }
      } finally {
        if (!cancelled) setLoadingInit(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [id]);

  // Sync URL chapterParam changes when already loaded
  useEffect(() => {
    if (loadingInit || chapters.length === 0) return;
    if (chapterParam !== undefined && /^\d+$/.test(chapterParam)) {
      const next = Math.min(chapters.length - 1, Math.max(0, Number(chapterParam)));
      setActiveIndex((prev) => (prev === next ? prev : next));
    }
  }, [chapterParam, loadingInit, chapters.length]);

  // Load chapter detail whenever activeIndex changes
  useEffect(() => {
    if (!id || activeIndex === null) return;
    let cancelled = false;
    setLoadingChapter(true);
    setError(null);

    void (async () => {
      try {
        const detail = await api.getBookChapter(id, activeIndex);
        if (cancelled) return;
        setChapter(detail);

        const ratioToRestore = pendingScrollRatioRef.current;
        pendingScrollRatioRef.current = null;

        window.requestAnimationFrame(() => {
          if (ratioToRestore !== null && ratioToRestore > 0) {
            const scrollable = Math.max(
              0,
              document.documentElement.scrollHeight - window.innerHeight,
            );
            window.scrollTo({ top: Math.round(scrollable * ratioToRestore), behavior: 'instant' });
          } else {
            window.scrollTo({ top: 0, behavior: 'instant' });
          }
        });

        persistProgress(activeIndex, ratioToRestore ?? 0, true);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : '加载章节正文失败。');
        }
      } finally {
        if (!cancelled) setLoadingChapter(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [id, activeIndex, persistProgress]);

  // Track scroll progress
  useEffect(() => {
    if (activeIndex === null) return;
    const onScroll = () => {
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = scrollable > 0 ? window.scrollY / scrollable : 0;
      persistProgress(activeIndex, ratio, false);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [activeIndex, persistProgress]);

  const goToChapter = useCallback(
    (index: number, queryToHighlight?: string) => {
      if (!id) return;
      pendingScrollRatioRef.current = 0;
      setActiveIndex(index);
      const q = queryToHighlight !== undefined ? queryToHighlight : highlightQuery;
      const target = q
        ? `/books/${id}/read/${index}?q=${encodeURIComponent(q)}`
        : `/books/${id}/read/${index}`;
      navigate(target, { replace: false });
    },
    [id, highlightQuery, navigate],
  );

  // Keyboard ArrowLeft / ArrowRight navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (tocOpen || searchOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft' && chapter?.prevIndex !== null && chapter?.prevIndex !== undefined) {
        e.preventDefault();
        goToChapter(chapter.prevIndex);
      } else if (
        e.key === 'ArrowRight' &&
        chapter?.nextIndex !== null &&
        chapter?.nextIndex !== undefined
      ) {
        e.preventDefault();
        goToChapter(chapter.nextIndex);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [chapter, tocOpen, searchOpen, goToChapter]);

  // Scroll active TOC item into view when TOC opens
  useEffect(() => {
    if (tocOpen) {
      window.setTimeout(() => {
        activeTocItemRef.current?.scrollIntoView({ block: 'center' });
      }, 40);
    }
  }, [tocOpen]);

  const handleSearchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !searchInput.trim()) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await api.searchBookContent(id, searchInput.trim(), 80);
      setSearchResult(res);
    } catch (err) {
      setSearchError(err instanceof ApiError ? err.message : '书内搜索失败。');
    } finally {
      setSearching(false);
    }
  };

  const filteredToc = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((c) => c.title.toLowerCase().includes(q));
  }, [chapters, tocFilter]);

  const paragraphs = useMemo(() => {
    if (!chapter) return [];
    const lines = splitParagraphs(chapter.content);
    // Avoid duplicating the chapter title if the first line is identical to chapter.title
    if (lines.length > 1 && lines[0] === chapter.title.trim()) {
      return lines.slice(1);
    }
    return lines;
  }, [chapter]);

  return (
    <div className="reader-shell" data-theme={prefs.theme}>
      <header className="reader-topbar">
        <div className="reader-topbar-left">
          <Link
            to={id ? `/books/${id}` : '/'}
            className="reader-btn"
            style={{ border: 'none', padding: '0 8px' }}
          >
            <ArrowLeft size={16} />
            <span>返回</span>
          </Link>
          <div className="reader-topbar-title">
            <span className="reader-book-name">{book?.title ?? '阅读中'}</span>
            {chapter && <span className="reader-chapter-name">· {chapter.title}</span>}
          </div>
        </div>

        <div className="reader-topbar-actions">
          {highlightQuery && (
            <button
              type="button"
              className="reader-btn"
              title="清除高亮关键词"
              onClick={() => {
                const next = new URLSearchParams(searchParams);
                next.delete('q');
                setSearchParams(next, { replace: true });
              }}
            >
              <span>高亮：{highlightQuery}</span>
              <X size={13} />
            </button>
          )}
          <button
            type="button"
            className={`reader-btn ${tocOpen ? 'active' : ''}`}
            onClick={() => {
              setSettingsOpen(false);
              setSearchOpen(false);
              setTocOpen((v) => !v);
            }}
          >
            <List size={15} />
            <span>目录</span>
          </button>
          <button
            type="button"
            className={`reader-btn ${searchOpen ? 'active' : ''}`}
            onClick={() => {
              setSettingsOpen(false);
              setTocOpen(false);
              setSearchOpen((v) => !v);
            }}
          >
            <Search size={15} />
            <span>搜书</span>
          </button>
          <button
            type="button"
            className={`reader-btn ${settingsOpen ? 'active' : ''}`}
            onClick={() => {
              setTocOpen(false);
              setSearchOpen(false);
              setSettingsOpen((v) => !v);
            }}
          >
            <Type size={15} />
            <span>排版</span>
          </button>
        </div>
      </header>

      {settingsOpen && (
        <div className="reader-popover" role="dialog" aria-label="排版与主题设置">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 14,
            }}
          >
            <strong style={{ fontSize: 14 }}>排版与主题</strong>
            <button
              type="button"
              className="reader-btn"
              style={{ height: 26, padding: '0 8px', fontSize: 12 }}
              onClick={() => setPrefs(saveReaderPrefs(DEFAULT_READER_PREFS))}
            >
              <RotateCcw size={12} />
              <span>恢复默认</span>
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--reader-muted)', marginBottom: 6 }}>阅读主题</div>
              <div className="theme-pills">
                {THEME_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`theme-pill ${prefs.theme === opt.value ? 'active' : ''}`}
                    style={{ background: opt.bg, color: opt.fg }}
                    onClick={() => updatePrefs({ theme: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  color: 'var(--reader-muted)',
                  marginBottom: 6,
                }}
              >
                <span>字号</span>
                <span>{prefs.fontSize}px</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="reader-btn"
                  disabled={prefs.fontSize <= READER_LIMITS.fontSize.min}
                  onClick={() => updatePrefs({ fontSize: prefs.fontSize - 1 })}
                >
                  A-
                </button>
                <input
                  type="range"
                  style={{ flex: 1, accentColor: 'var(--accent)' }}
                  min={READER_LIMITS.fontSize.min}
                  max={READER_LIMITS.fontSize.max}
                  step={1}
                  value={prefs.fontSize}
                  onChange={(e) => updatePrefs({ fontSize: Number(e.target.value) })}
                />
                <button
                  type="button"
                  className="reader-btn"
                  disabled={prefs.fontSize >= READER_LIMITS.fontSize.max}
                  onClick={() => updatePrefs({ fontSize: prefs.fontSize + 1 })}
                >
                  A+
                </button>
              </div>
            </div>

            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  color: 'var(--reader-muted)',
                  marginBottom: 6,
                }}
              >
                <span>行距</span>
                <span>{prefs.lineHeight.toFixed(1)}</span>
              </div>
              <input
                type="range"
                style={{ width: '100%', accentColor: 'var(--accent)' }}
                min={READER_LIMITS.lineHeight.min}
                max={READER_LIMITS.lineHeight.max}
                step={0.1}
                value={prefs.lineHeight}
                onChange={(e) => updatePrefs({ lineHeight: Number(e.target.value) })}
              />
            </div>

            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  color: 'var(--reader-muted)',
                  marginBottom: 6,
                }}
              >
                <span>版心宽度</span>
                <span>{prefs.maxWidth}px</span>
              </div>
              <input
                type="range"
                style={{ width: '100%', accentColor: 'var(--accent)' }}
                min={READER_LIMITS.maxWidth.min}
                max={READER_LIMITS.maxWidth.max}
                step={40}
                value={prefs.maxWidth}
                onChange={(e) => updatePrefs({ maxWidth: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>
      )}

      <main className="reader-stage" onClick={() => settingsOpen && setSettingsOpen(false)}>
        {loadingInit || loadingChapter ? (
          <div className="empty-state" style={{ color: 'var(--reader-muted)' }}>
            <Loader2 size={24} className="spinner" />
            <p style={{ marginTop: 10 }}>正在展开章节…</p>
          </div>
        ) : error ? (
          <div style={{ maxWidth: 640, margin: '24px auto' }}>
            <div className="alert alert-error">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          </div>
        ) : chapter ? (
          <article className="reader-sheet" style={{ maxWidth: prefs.maxWidth }}>
            <h1 className="reader-chapter-heading">{chapter.title}</h1>
            <div className="reader-chapter-meta">
              <span>{book?.title}</span>
              {book?.author && <span>作者：{book.author}</span>}
              <span>
                第 {chapter.index + 1} / {chapter.totalChapters} 章
              </span>
              <span>本章约 {formatWordCount(chapter.wordCount)}</span>
            </div>

            <div
              className="reader-article"
              style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
            >
              {paragraphs.map((para, idx) => (
                <p key={idx}>
                  {highlightQuery
                    ? splitHighlightSegments(para, highlightQuery).map((seg, sIdx) =>
                        seg.matched ? (
                          <mark key={sIdx}>{seg.text}</mark>
                        ) : (
                          <span key={sIdx}>{seg.text}</span>
                        ),
                      )
                    : para}
                </p>
              ))}
            </div>

            <nav className="reader-footer-nav" aria-label="章节切换">
              <button
                type="button"
                className="reader-btn"
                disabled={chapter.prevIndex === null}
                onClick={() => chapter.prevIndex !== null && goToChapter(chapter.prevIndex)}
              >
                <ChevronLeft size={16} />
                <span>上一章</span>
              </button>

              <button
                type="button"
                className="reader-btn"
                onClick={() => setTocOpen(true)}
              >
                <List size={15} />
                <span>
                  目录（{chapter.index + 1}/{chapter.totalChapters}）
                </span>
              </button>

              <button
                type="button"
                className="reader-btn"
                disabled={chapter.nextIndex === null}
                onClick={() => chapter.nextIndex !== null && goToChapter(chapter.nextIndex)}
              >
                <span>下一章</span>
                <ChevronRight size={16} />
              </button>
            </nav>
            <div
              style={{
                textAlign: 'center',
                marginTop: 14,
                fontSize: 12,
                color: 'var(--reader-muted)',
              }}
            >
              支持键盘方向键 ← / → 翻页
            </div>
          </article>
        ) : null}
      </main>

      {/* TOC Drawer */}
      {tocOpen && (
        <div
          className="drawer-backdrop left"
          onClick={() => setTocOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="章节目录"
        >
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 16 }}>
                章节目录（{chapters.length}）
              </strong>
              <button
                type="button"
                className="reader-btn"
                style={{ border: 'none', padding: 4 }}
                onClick={() => setTocOpen(false)}
                aria-label="关闭目录"
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--reader-border)' }}>
              <input
                type="search"
                className="input input-sm"
                style={{
                  background: 'var(--reader-surface)',
                  color: 'var(--reader-text)',
                  borderColor: 'var(--reader-border)',
                }}
                placeholder="筛选章节…"
                value={tocFilter}
                onChange={(e) => setTocFilter(e.target.value)}
              />
            </div>
            <div className="drawer-body" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {filteredToc.map((ch) => {
                const isActive = ch.index === activeIndex;
                return (
                  <button
                    key={ch.index}
                    ref={isActive ? activeTocItemRef : null}
                    type="button"
                    onClick={() => {
                      setTocOpen(false);
                      goToChapter(ch.index);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      border: 'none',
                      textAlign: 'left',
                      fontSize: 13.5,
                      background: isActive ? 'var(--reader-surface)' : 'transparent',
                      color: isActive ? 'var(--accent)' : 'var(--reader-text)',
                      fontWeight: isActive ? 600 : 400,
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {ch.title}
                    </span>
                    <span style={{ fontSize: 11.5, color: 'var(--reader-muted)', flexShrink: 0 }}>
                      {ch.index + 1}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* In-Book Search Drawer */}
      {searchOpen && (
        <div
          className="drawer-backdrop"
          onClick={() => setSearchOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="书内全文搜索"
        >
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 16 }}>书内全文搜索</strong>
              <button
                type="button"
                className="reader-btn"
                style={{ border: 'none', padding: 4 }}
                onClick={() => setSearchOpen(false)}
                aria-label="关闭搜索"
              >
                <X size={18} />
              </button>
            </div>

            <form
              onSubmit={handleSearchSubmit}
              style={{
                display: 'flex',
                gap: 8,
                padding: '12px 14px',
                borderBottom: '1px solid var(--reader-border)',
              }}
            >
              <input
                type="search"
                className="input input-sm"
                style={{
                  flex: 1,
                  background: 'var(--reader-surface)',
                  color: 'var(--reader-text)',
                  borderColor: 'var(--reader-border)',
                }}
                placeholder="输入关键词…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                autoFocus
              />
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={searching || !searchInput.trim()}
              >
                {searching ? <Loader2 size={14} className="spinner" /> : '搜索'}
              </button>
            </form>

            <div className="drawer-body">
              {searchError && (
                <div className="alert alert-error" style={{ marginBottom: 12 }}>
                  <AlertCircle size={15} />
                  <span>{searchError}</span>
                </div>
              )}

              {!searchResult && !searching && (
                <p style={{ fontSize: 13, color: 'var(--reader-muted)', textAlign: 'center', marginTop: 28 }}>
                  输入关键词以检索全书章节正文。
                </p>
              )}

              {searchResult && (
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--reader-muted)', marginBottom: 12 }}>
                    找到 {searchResult.totalMatches} 处匹配（{searchResult.matches.length} 章
                    {searchResult.truncated ? '，已截断' : ''}）
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {searchResult.matches.map((match) => (
                      <button
                        key={match.chapterIndex}
                        type="button"
                        onClick={() => {
                          setSearchOpen(false);
                          goToChapter(match.chapterIndex, searchResult.query);
                        }}
                        style={{
                          textAlign: 'left',
                          padding: '10px 12px',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--reader-border)',
                          background: 'var(--reader-surface)',
                          color: 'var(--reader-text)',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: 8,
                            marginBottom: 4,
                            fontSize: 13,
                            fontWeight: 600,
                          }}
                        >
                          <span style={{ fontFamily: 'var(--font-serif)' }}>{match.chapterTitle}</span>
                          <span style={{ color: 'var(--accent)', fontSize: 11.5 }}>
                            {match.matchCount} 处
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--reader-muted)', lineHeight: 1.6 }}>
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
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
