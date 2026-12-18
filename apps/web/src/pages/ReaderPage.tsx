import { CharacterMark } from '../components/CharacterMark.js';
import { WordLayer } from '../components/WordCard.js';
import { splitTranslationParagraphs } from '@folio/dto';
import { readingPosition, restoreReadingPosition } from '../lib/reader-viewport.js';
import { useReaderTranslation } from '../lib/use-reader-translation.js';
import { TranslationMenu } from '../components/TranslationMenu.js';
import { ReadingParagraphs } from '../components/ReadingParagraphs.js';
import { Button, Input, Slider } from '../components/controls.js';
import type { Book, ChapterDetail, ChapterSummary, InBookSearchResponse, UpdateReadingProgressInput } from '@folio/dto';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  Focus,
  Languages,
  ListRestart,
  XCircle,
  ChevronLeft,
  ChevronRight,
  List,
  Loader2,
  RotateCcw,
  Search,
  Type,
  Users,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useAuth } from '../context/AuthContext.js';
import { ApiError, api } from '../lib/api.js';
import { rememberReadingPlace } from '../lib/reading-log.js';
import { useReadingActivity } from '../lib/use-reading-activity.js';
import { formatWordCount, splitHighlightSegments } from '../lib/format.js';
import {
  DEFAULT_READER_PREFS,
  READER_LIMITS,
  loadReaderPrefs,
  saveReaderPrefs,
  type ReaderPrefs,
  type ReaderTheme,
} from '../lib/reader-prefs.js';

const THEME_OPTIONS: Array<{ value: ReaderTheme; label: string; bg: string; fg: string }> = [
  { value: 'paper', label: '纸白', bg: '#ffffff', fg: '#203630' },
  { value: 'sepia', label: '暖纸', bg: '#f4ecd8', fg: '#382c1e' },
  { value: 'dark', label: '夜读', bg: '#1c2a28', fg: '#d8e2db' },
];

const TYPEFACE_KEY = 'folio.reader.typeface';
type Typeface = 'serif' | 'sans';

function ChapterProgress() {
  const [percent, setPercent] = useState(0);
  useEffect(() => {
    const measure = () => {
      const height = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = height <= 0 ? 1 : Math.max(0, Math.min(1, window.scrollY / height));
      setPercent(Math.round(ratio * 100));
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(document.body);
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);
  return (
    <div className="chapter-gauge" role="progressbar" aria-label="本章阅读进度" aria-valuenow={percent}>
      <span style={{ width: percent + '%' }} />
    </div>
  );
}

export function ReaderPage() {
  const { id } = useParams();
  return <BookReader key={id} />;
}

function BookReader() {
  const { id, chapterIndex: chapterParam } = useParams<{ id: string; chapterIndex?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const noteReading = useReadingActivity(user?.id ?? null);
  const paragraphRef = useRef(0);
  const appliedJump = useRef<string | null>(null);

  const highlightQuery = searchParams.get('q') ?? '';

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadReaderPrefs());
  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [chapter, setChapter] = useState<ChapterDetail | null>(null);
  const paragraphs = useMemo(
    () => chapter ? splitTranslationParagraphs(chapter.content, chapter.title) : [],
    [chapter],
  );
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [focused, setFocused] = useState(false);
  const [typeface, setTypeface] = useState<Typeface>(() => {
    try { return localStorage.getItem(TYPEFACE_KEY) === 'sans' ? 'sans' : 'serif'; }
    catch { return 'serif'; }
  });
  const chooseTypeface = (face: Typeface) => {
    setTypeface(face);
    try { localStorage.setItem(TYPEFACE_KEY, face); } catch { /* Session-only preference */ }
  };

  // Panels
  const [tocOpen, setTocOpen] = useState(false);
  const [tocFilter, setTocFilter] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [translationOpen, setTranslationOpen] = useState(false);

  // In-book search drawer
  const [searchInput, setSearchInput] = useState(highlightQuery);
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<InBookSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const article = useRef<HTMLDivElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const activeTocItemRef = useRef<HTMLButtonElement | null>(null);
  const pendingPosition = useRef<UpdateReadingProgressInput | null>(null);
  const pendingSave = useRef<(() => void) | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const lastSavedRef = useRef<UpdateReadingProgressInput | null>(null);
  const readerIdRef = useRef(user?.id ?? null);
  readerIdRef.current = user?.id ?? null;

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    setPrefs((prev) => saveReaderPrefs({ ...prev, ...patch }));
  }, []);

  // Save reading progress (debounced or immediate)
  const persistProgress = useCallback(
    ({ chapterIndex, scrollRatio, paragraphIndex, paragraphOffset }: UpdateReadingProgressInput, immediate = false) => {
      if (!id) return;
      const clampedRatio = Math.min(1, Math.max(0, Math.round(scrollRatio * 1000) / 1000));

      const ownerAtNote = readerIdRef.current;
      const flush = () => {
        pendingSave.current = null;
        progressTimerRef.current = null;
        const last = lastSavedRef.current;
        if (
          last &&
          last.chapterIndex === chapterIndex &&
          last.paragraphIndex === paragraphIndex && last.paragraphOffset === paragraphOffset &&
          Math.abs(last.scrollRatio - clampedRatio) < 0.001
        ) {
          return;
        }
        lastSavedRef.current = { chapterIndex, scrollRatio: clampedRatio, paragraphIndex, paragraphOffset };
        if (ownerAtNote && readerIdRef.current === ownerAtNote) {
          rememberReadingPlace(ownerAtNote, id, {
            chapterIndex,
            paragraphIndex: paragraphIndex ?? 0,
          });
        }
        void api.updateReadingProgress(id, lastSavedRef.current).catch(() => {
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
        pendingSave.current = flush;
        progressTimerRef.current = window.setTimeout(flush, 900);
      }
    },
    [id],
  );

  useEffect(() => {
    const flush = () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
        pendingSave.current?.();
      }
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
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
            pendingPosition.current = bookData.readingProgress;
          }
          setActiveIndex(clamped);
        } else if (bookData.readingProgress) {
          const savedIdx = Math.min(maxIdx, Math.max(0, bookData.readingProgress.chapterIndex));
          pendingPosition.current = bookData.readingProgress;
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
  }, [id, activeIndex]);

  // Position the source text before the first translation request can be made.
  useLayoutEffect(() => {
    if (!chapter || chapter.index !== activeIndex || loadingChapter) return;
    const body = article.current?.querySelector('.reading-paragraphs');
    if (!body) return;
    const saved = pendingPosition.current;
    pendingPosition.current = null;
    const paragraphJump = searchParams.get('p');
    const jumped = paragraphJump !== null && /^\d+$/.test(paragraphJump) ? Number(paragraphJump) : null;
    const jumpId = jumped === null ? null : `${chapter.index}:${jumped}`;
    if (jumpId && appliedJump.current !== jumpId && body.children.item(jumped!) instanceof HTMLElement) {
      body.children.item(jumped!)?.scrollIntoView({ block: 'center' });
      appliedJump.current = jumpId;
    } else if (!jumpId) {
      restoreReadingPosition(body, paragraphs,
        saved?.chapterIndex === chapter.index ? saved : { scrollRatio: 0 });
    }
    const position = readingPosition(body, paragraphs);
    paragraphRef.current = position.paragraphIndex ?? 0;
    if (id) noteReading.current(id, chapter.index, paragraphRef.current, book?.title);
    persistProgress({ chapterIndex: chapter.index, ...position }, true);
  }, [activeIndex, book?.title, chapter, id, loadingChapter, noteReading, paragraphs, persistProgress, searchParams]);

  // Search navigation also takes precedence over the initial translation window.
  useLayoutEffect(() => {
    if (!chapter || chapter.index !== activeIndex || !highlightQuery || loadingChapter) return;
    article.current?.querySelector('.matched-paragraph')?.scrollIntoView({ block: 'center' });
  }, [activeIndex, chapter, highlightQuery, loadingChapter]);

  useEffect(() => {
    if (activeIndex === null || loadingChapter || chapter?.index !== activeIndex) return;
    const onScroll = () => {
      const body = article.current?.querySelector('.reading-paragraphs');
      if (!body || !id) return;
      const position = readingPosition(body, paragraphs);
      paragraphRef.current = position.paragraphIndex ?? 0;
      noteReading.current(id, activeIndex, paragraphRef.current, book?.title);
      persistProgress({ chapterIndex: activeIndex, ...position });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [activeIndex, book?.title, chapter, id, loadingChapter, noteReading, paragraphs, persistProgress]);

  useEffect(() => {
    if (!id || activeIndex === null || loadingChapter || chapter?.index !== activeIndex) return;
    const ping = () => noteReading.current(id, activeIndex, paragraphRef.current, book?.title);
    ping();
    window.addEventListener('pointerdown', ping, { passive: true });
    window.addEventListener('keydown', ping);
    return () => {
      window.removeEventListener('pointerdown', ping);
      window.removeEventListener('keydown', ping);
    };
  }, [activeIndex, book?.title, chapter, id, loadingChapter, noteReading]);

  const goToChapter = useCallback(
    (index: number, queryToHighlight?: string) => {
      if (!id) return;
      pendingPosition.current = null;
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
      if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === 'Escape') {
        if (tocOpen) setTocOpen(false);
        else if (searchOpen) setSearchOpen(false);
        else if (translationOpen) setTranslationOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else setFocused(false);
        return;
      }
      if (tocOpen || searchOpen || settingsOpen || translationOpen || loadingChapter) return;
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
  }, [chapter, tocOpen, searchOpen, settingsOpen, translationOpen, loadingChapter, goToChapter]);

  // Prevent wheel / keyboard scrolling behind the modal panels.
  const drawerOpen = tocOpen || searchOpen;
  useEffect(() => {
    if (!drawerOpen) return;
    const trigger = drawerTrigger.current;
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = overflow;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [drawerOpen]);

  // Scroll active TOC item into view when TOC opens
  useEffect(() => {
    if (tocOpen) {
      const timer = window.setTimeout(() => {
        activeTocItemRef.current?.scrollIntoView({ block: 'center' });
      }, 40);
      return () => window.clearTimeout(timer);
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
    return chapters.filter((c) => c.title.toLowerCase().includes(q) || String(c.index + 1) === q);
  }, [chapters, tocFilter]);

  const translation = useReaderTranslation(
    id,
    !loadingInit && !loadingChapter && !error && chapter && chapter.bookId === id && chapter.index === activeIndex
      ? chapter
      : null,
    translationOpen,
    article,
  );

  return (
    <div className="reader-shell" data-theme={prefs.theme} data-focus={focused}>
      <header className="reader-topbar" inert={drawerOpen || focused}>
        {chapter && !loadingChapter && <ChapterProgress />}
        <div className="reader-topbar-left">
          <Link
            to={id ? `/books/${id}` : '/'}
            className="reader-btn"
            style={{ border: 'none', padding: '0 8px' }}
          >
            <ArrowLeft size={16} />
            <span>书籍详情</span>
          </Link>
          <div className="reader-topbar-title">
            <span className="reader-book-name">{book?.title ?? '阅读中'}</span>
            {chapter && <span className="reader-chapter-name"> /　{chapter.title}</span>}
          </div>
        </div>

        <div className="reader-topbar-actions">
          {highlightQuery && (
            <Button
              type="button"
              className="reader-btn"
              title="清除高亮关键词"
              onClick={() => {
                const next = new URLSearchParams(searchParams);
                next.delete('q');
                setSearchParams(next, { replace: true });
              }}
            >
              <span className="reader-keyword">{highlightQuery}</span>
              <X size={13} />
            </Button>
          )}
          <Button
            type="button"
            aria-expanded={tocOpen}
            className={`reader-btn ${tocOpen ? 'active' : ''}`}
            onClick={(event) => {
              drawerTrigger.current = event.currentTarget;
              setSettingsOpen(false);
              setTranslationOpen(false);
              setSearchOpen(false);
              setTocOpen((v) => !v);
            }}
          >
            <List size={15} />
            <span>目录</span>
          </Button>
          <Button
            type="button"
            className="reader-btn"
            onClick={() => {
              if (!id || activeIndex === null) return;
              const params = new URLSearchParams();
              params.set('chapter', String(activeIndex));
              params.set('paragraph', String(paragraphRef.current));
              navigate(`/books/${id}/people?${params.toString()}`);
            }}
          >
            <Users size={15} />
            <span>人物</span>
          </Button>
          <Button
            type="button"
            aria-expanded={searchOpen}
            className={`reader-btn ${searchOpen ? 'active' : ''}`}
            onClick={(event) => {
              drawerTrigger.current = event.currentTarget;
              setSettingsOpen(false);
              setTranslationOpen(false);
              setTocOpen(false);
              setSearchOpen((v) => !v);
            }}
          >
            <Search size={15} />
            <span>书内搜索</span>
          </Button>
          <Button
            type="button"
            aria-expanded={translationOpen}
            aria-label="阅读翻译"
            className={`reader-btn ${translationOpen || translation.mode !== 'original' ? 'active' : ''}`}
            onClick={() => {
              setTocOpen(false);
              setSearchOpen(false);
              setSettingsOpen(false);
              setTranslationOpen((v) => !v);
            }}
          >
            <Languages size={16} />
            <span>{translation.mode === 'original' ? '翻译' : translation.mode === 'bilingual' ? '双语' : '译文'}</span>
            {translation.working && <span role="status">正在翻译</span>}
            {translation.error && <AlertCircle size={15} />}
          </Button>
          <Button
            type="button"
            aria-expanded={settingsOpen}
            className={`reader-btn ${settingsOpen ? 'active' : ''}`}
            onClick={() => {
              setTocOpen(false);
              setSearchOpen(false);
              setTranslationOpen(false);
              setSettingsOpen((v) => !v);
            }}
          >
            <Type size={15} />
            <span>排版</span>
          </Button>
          <Button type="button" className="reader-btn" onClick={() => {
            setSettingsOpen(false);
            setTranslationOpen(false);
            setFocused(true);
          }}>
            <Focus size={16} /> 专注阅读
          </Button>
        </div>
      </header>
      {focused && (
        <Button className="reader-focus-exit reader-btn" type="button" title="退出专注阅读 (Esc)"
          aria-label="退出专注阅读" onClick={() => setFocused(false)}>
          <XCircle size={18} /> 退出专注
        </Button>
      )}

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
            <Button
              type="button"
              className="reader-btn"
              style={{ height: 26, padding: '0 8px', fontSize: 12 }}
              onClick={() => {
                setPrefs(saveReaderPrefs(DEFAULT_READER_PREFS));
                chooseTypeface('serif');
              }}
            >
              <RotateCcw size={12} />
              <span>恢复默认</span>
            </Button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--reader-muted)', marginBottom: 6 }}>阅读主题</div>
              <div className="theme-pills">
                {THEME_OPTIONS.map((opt) => (
                  <Button
                    key={opt.value}
                    type="button"
                    className={`theme-pill ${prefs.theme === opt.value ? 'active' : ''}`}
                    aria-pressed={prefs.theme === opt.value}
                    style={{ background: opt.bg, color: opt.fg }}
                    onClick={() => updatePrefs({ theme: opt.value })}
                  >
                    <b aria-hidden="true">文</b>
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="reader-typeface" role="group" aria-label="正文字体">
              <Button type="button" aria-pressed={typeface === 'serif'} onClick={() => chooseTypeface('serif')}>宋体</Button>
              <Button type="button" aria-pressed={typeface === 'sans'} onClick={() => chooseTypeface('sans')}>黑体</Button>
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
                <Button
                  type="button"
                  className="reader-btn"
                  disabled={prefs.fontSize <= READER_LIMITS.fontSize.min}
                  onClick={() => updatePrefs({ fontSize: prefs.fontSize - 1 })}
                >
                  A-
                </Button>
                <Slider
                  style={{ flex: 1 }}
                  aria-label="字号" min={READER_LIMITS.fontSize.min}
                  max={READER_LIMITS.fontSize.max}
                  step={1}
                  value={prefs.fontSize}
                  onChange={(e) => updatePrefs({ fontSize: Number(e.target.value) })}
                />
                <Button
                  type="button"
                  className="reader-btn"
                  disabled={prefs.fontSize >= READER_LIMITS.fontSize.max}
                  onClick={() => updatePrefs({ fontSize: prefs.fontSize + 1 })}
                >
                  A+
                </Button>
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
              <Slider
                style={{ width: '100%' }}
                aria-label="行距" min={READER_LIMITS.lineHeight.min}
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
              <Slider
                style={{ width: '100%' }}
                aria-label="版心宽度" min={READER_LIMITS.maxWidth.min}
                max={READER_LIMITS.maxWidth.max}
                step={40}
                value={prefs.maxWidth}
                onChange={(e) => updatePrefs({ maxWidth: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>
      )}

      {translationOpen && (
        <TranslationMenu
          reader={translation}
          close={() => setTranslationOpen(false)}
        />
      )}
      <main className="reader-stage" inert={drawerOpen} onClick={() => {
        setSettingsOpen(false);
        setTranslationOpen(false);
      }}>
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
            <header className="reading-title">
              <div className="reading-folio">
                <BookOpen size={15} /> {chapter.index + 1} / {chapter.totalChapters}
              </div>
              <h1 className="reader-chapter-heading">{chapter.title}</h1>
              <div className="reader-chapter-meta">
                <span>{book?.title}</span>
                {book?.author && <span>{book.author} 著</span>}
                <span>{formatWordCount(chapter.wordCount)}</span>
              </div>
            </header>

            {translation.error && (
              <div className="translation-problem" role="alert">
                <AlertCircle size={16} />
                {translation.error}
                <Button className="reader-btn" onClick={translation.retry}>重试翻译</Button>
                <Button className="reader-btn" onClick={() => void translation.apply('original', translation.pair)}>查看原文</Button>
                <Link to="/settings?section=translation">模型设置</Link>
              </div>
            )}
            <div
              className="reader-article" ref={article} data-typeface={typeface}
              style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
            >
              <WordLayer context={chapter.index + translation.mode + translation.pair.targetLanguage}>
                <ReadingParagraphs
                  paragraphs={paragraphs}
                  mode={translation.mode}
                  lines={translation.lines}
                  query={highlightQuery}
                  target={translation.pair.targetLanguage}
                  failed={Boolean(translation.error)}
                />
              </WordLayer>
              {id && (
                <CharacterMark
                  bookId={id}
                  chapterIndex={chapter.index}
                  paragraphs={paragraphs}
                  container={article}
                  onPrepare={async (paragraphIndex) => {
                    const body = article.current?.querySelector('.reading-paragraphs');
                    const position = body ? readingPosition(body, paragraphs) : { scrollRatio: 0 };
                    const saved = lastSavedRef.current;
                    const ahead = !saved
                      || chapter.index > saved.chapterIndex
                      || (chapter.index === saved.chapterIndex && paragraphIndex > (saved.paragraphIndex ?? 0));
                    if (!ahead) return;
                    const input = {
                      chapterIndex: chapter.index,
                      paragraphIndex,
                      scrollRatio: position.scrollRatio,
                    };
                    lastSavedRef.current = input;
                    await api.updateReadingProgress(id, input);
                  }}
                />
              )}
            </div>

            <nav className="reader-footer-nav" aria-label="章节切换">
              <Button
                type="button"
                className="reader-btn"
                disabled={chapter.prevIndex === null}
                onClick={() => chapter.prevIndex !== null && goToChapter(chapter.prevIndex)}
              >
                <ChevronLeft size={16} />
                <span>上一章</span>
              </Button>

              <Button
                type="button"
                className="reader-btn"
                onClick={(event) => {
                  drawerTrigger.current = event.currentTarget;
                  setSettingsOpen(false);
                  setTranslationOpen(false);
                  setTocOpen(true);
                }}
              >
                <List size={15} />
                <span>
                  目录（{chapter.index + 1}/{chapter.totalChapters}）
                </span>
              </Button>

              <Button
                type="button"
                className="reader-btn"
                disabled={chapter.nextIndex === null}
                onClick={() => chapter.nextIndex !== null && goToChapter(chapter.nextIndex)}
              >
                <span>下一章</span>
                <ChevronRight size={16} />
              </Button>
            </nav>
            <div
              style={{
                textAlign: 'center',
                marginTop: 14,
                fontSize: 12,
                color: 'var(--reader-muted)',
              }}
            >
              按 ← 或 → 切换章节
            </div>
          </article>
        ) : null}
      </main>

      {!focused && chapter && !loadingChapter && (
        <nav className="reader-shortcuts" inert={drawerOpen} aria-label="快捷翻章">
          <Button type="button" className="reader-btn" title="上一章 (←)" aria-label="上一章"
            disabled={chapter.prevIndex == null} onClick={() => chapter.prevIndex !== null && goToChapter(chapter.prevIndex)}>
            <ChevronLeft size={18} />
          </Button>
          <Button type="button" className="reader-btn" title="下一章 (→)" aria-label="下一章"
            disabled={chapter.nextIndex == null} onClick={() => chapter.nextIndex !== null && goToChapter(chapter.nextIndex)}>
            <ChevronRight size={18} />
          </Button>
          <Button type="button" className="reader-btn" title="回到章首" aria-label="回到章首" onClick={() => window.scrollTo(0, 0)}>
            <ArrowUp size={17} />
          </Button>
        </nav>
      )}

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
              <Button
                type="button"
                className="reader-btn"
                style={{ border: 'none', padding: 4 }}
                onClick={() => setTocOpen(false)}
                aria-label="关闭目录"
              >
                <X size={18} />
              </Button>
            </div>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--reader-border)' }}>
              <Input
                type="search"
                className="input input-sm"
                style={{
                  background: 'var(--reader-surface)',
                  color: 'var(--reader-text)',
                  borderColor: 'var(--reader-border)',
                }}
                placeholder="按章节名或序号查找"
                aria-label="筛选章节"
                autoFocus
                value={tocFilter}
                onChange={(e) => setTocFilter(e.target.value)}
              />
            </div>
            <div className="drawer-body" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {filteredToc.length === 0 && <p className="reader-no-chapter">没有匹配的章节。</p>}
              {filteredToc.map((ch) => {
                const isActive = ch.index === activeIndex;
                return (
                  <Button
                    key={ch.index}
                    ref={isActive ? activeTocItemRef : null}
                    aria-current={isActive ? 'location' : undefined}
                    className="reader-toc-row"
                    title={ch.title}
                    type="button"
                    onClick={() => {
                      setTocOpen(false);
                      goToChapter(ch.index);
                    }}
                  >
                    <span>{ch.index + 1}</span>
                    <span>{ch.title}</span>
                  </Button>
                );
              })}
            </div>
            <Button type="button" className="reader-locate" onClick={() => {
              setTocFilter('');
              requestAnimationFrame(() => activeTocItemRef.current?.scrollIntoView({ block: 'center' }));
            }}>
              <ListRestart size={16} /> 定位当前章节
            </Button>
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
              <Button
                type="button"
                className="reader-btn"
                style={{ border: 'none', padding: 4 }}
                onClick={() => setSearchOpen(false)}
                aria-label="关闭搜索"
              >
                <X size={18} />
              </Button>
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
              <Input
                type="search"
                className="input input-sm"
                style={{
                  flex: 1,
                  background: 'var(--reader-surface)',
                  color: 'var(--reader-text)',
                  borderColor: 'var(--reader-border)',
                }}
                aria-label="书内全文搜索" placeholder="输入人物、地名或台词"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                autoFocus
              />
              <Button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={searching || !searchInput.trim()}
              >
                {searching ? <Loader2 size={14} className="spinner" /> : '搜索'}
              </Button>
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
                      <Button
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
                      </Button>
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
