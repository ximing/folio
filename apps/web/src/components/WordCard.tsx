import { dictionaryLicense, lookupEnglishWord, wordRuns, type WordLookup } from '@folio/api-client';
import { Volume2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './controls.js';

export function wordText(text: string, query = '') {
  if (!/[a-z]/i.test(text) && !query) return text;
  return wordRuns(text, query).map(({ token, word, parts }, index) => {
    const content = parts.map(({ text: part, marked }, i) => marked
      ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>);
    return word ? (
      <span key={index} role="button" tabIndex={0} className="reader-word" data-word={token}
        aria-haspopup="dialog">{query ? content : token}</span>
    ) : query ? content : token;
  });
}

export function WordLayer({ children, context }: { children: ReactNode; context: string }) {
  const [anchor, select] = useState<HTMLElement | null>(null);
  useEffect(() => select(null), [context]);
  return (
    <div onClick={event => {
      const el = (event.target as HTMLElement).closest<HTMLElement>('[data-word]');
      if (el && window.getSelection()?.isCollapsed !== false) select(el);
    }} onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const el = event.target as HTMLElement;
      if (!el.dataset.word) return;
      event.preventDefault();
      select(el);
    }}>
      {children}
      {anchor && <WordCard anchor={anchor} key={anchor.dataset.word} close={() => select(null)} />}
    </div>
  );
}

function WordCard({ anchor, close }: { anchor: HTMLElement; close: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const word = anchor.dataset.word!;
  const [result, setResult] = useState<WordLookup | null>();
  const [showLicense, setShowLicense] = useState(false);
  const [soundError, setSoundError] = useState(false);

  useEffect(() => {
    let live = true;
    void lookupEnglishWord(word).then(value => { if (live) setResult(value); },
      () => { if (live) setResult(null); });
    return () => {
      live = false;
      if (utterance.current) {
        utterance.current = null;
        window.speechSynthesis.cancel();
      }
    };
  }, [word]);

  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => {
      const box = anchor.getBoundingClientRect();
      if (!anchor.isConnected || box.bottom < 0 || box.top >= window.innerHeight) return close();
      const x = box.left + (box.width - el.offsetWidth) / 2;
      const y = box.bottom + 8 + el.offsetHeight <= window.innerHeight - 12
        ? box.bottom + 8 : box.top - el.offsetHeight - 8;
      el.style.left = Math.max(12, Math.min(window.innerWidth - 12 - el.offsetWidth, x)) + 'px';
      el.style.top = Math.max(12, y) + 'px';
    };
    place();
    anchor.classList.add('word-selected');
    const observer = new ResizeObserver(place);
    observer.observe(el);
    const outside = (event: Event) => {
      if (!el.contains(event.target as Node) && !anchor.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      anchor.focus({ preventScroll: true });
      close();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape, true);
    return () => {
      anchor.classList.remove('word-selected');
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape, true);
    };
  }, [anchor, close]);

  const pronounce = (rate: number) => {
    setSoundError(false);
    try {
      const synth = window.speechSynthesis;
      const speech = new SpeechSynthesisUtterance(word);
      const voices = synth.getVoices().filter(v => /^en(-|$)/i.test(v.lang) && v.localService);
      speech.voice = voices.find(v => v.lang === 'en-US') ?? voices[0] ?? null;
      speech.lang = speech.voice?.lang ?? 'en-US';
      speech.rate = rate;
      utterance.current = speech;
      speech.onerror = () => { if (utterance.current === speech) setSoundError(true); };
      speech.onend = () => { if (utterance.current === speech) utterance.current = null; };
      synth.cancel();
      synth.speak(speech);
    } catch {
      setSoundError(true);
    }
  };
  const { entry, lemma } = result ?? {};
  return (
    <aside className="reader-dictionary" ref={ref} role="dialog" aria-label={word + ' 的释义'}>
      <div className="word-row">
        <strong lang="en">{word}</strong>
        {entry?.phonetic && <span>/{entry.phonetic}/</span>}
        <Button aria-label="关闭释义" onClick={close}><X size={17} /></Button>
      </div>
      <div className="word-row">
        <Button onClick={() => pronounce(1)}><Volume2 size={16} />发音</Button>
        <Button onClick={() => pronounce(0.7)}>慢速</Button>
        <Button className="word-license" aria-expanded={showLicense} onClick={() => setShowLicense(v => !v)}>
          英汉 · ECDICT
        </Button>
      </div>
      {soundError && <small role="status">无法发音，请检查浏览器权限和系统英语语音包。</small>}
      <div aria-live="polite">
        {entry?.meaning || (!lemma && (result === undefined ? '正在查词…'
          : result === null ? '词库加载失败，请检查网络后重试。' : '暂未收录这个词，仍可尝试发音。'))}
        {lemma && <div className="word-lemma"><small>原形</small> <b lang="en">{lemma.word}</b> {lemma.phonetic && <small>/{lemma.phonetic}/</small>}<br />{lemma.meaning}</div>}
      </div>
      {showLicense && <small className="word-notice">{dictionaryLicense}</small>}
    </aside>
  );
}
