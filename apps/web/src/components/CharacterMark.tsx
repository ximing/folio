import type { CharacterProfile } from '@folio/dto';
import { useEffect, useState } from 'react';
import { Button } from './controls.js';
import { ApiError, api } from '../lib/api.js';

const EXCERPT_MAX = 200;

interface Mark {
  paragraphIndex: number;
  excerpt: string;
  top: number;
  left: number;
}

function paragraphElement(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  return element?.closest<HTMLElement>('p[data-paragraph]') ?? null;
}

function readMark(root: HTMLElement, paragraphs: readonly string[]): Mark | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const excerpt = selection.toString().replace(/\s+/g, ' ').trim();
  if (!excerpt || excerpt.length > EXCERPT_MAX) return null;
  const range = selection.getRangeAt(0);
  const start = paragraphElement(range.startContainer);
  const end = paragraphElement(range.endContainer);
  if (!start || start !== end || !root.contains(start)) return null;
  const translated = start.querySelector('.translated-text');
  if (translated && range.intersectsNode(translated)) return null;
  const paragraphIndex = Number(start.dataset.paragraph);
  const source = paragraphs[paragraphIndex];
  if (!Number.isInteger(paragraphIndex) || !source || !source.includes(excerpt)) return null;
  const rect = range.getBoundingClientRect();
  return {
    paragraphIndex,
    excerpt,
    top: Math.min(window.innerHeight - 16, rect.bottom + 8),
    left: Math.max(12, Math.min(window.innerWidth - 332, rect.left)),
  };
}

export function CharacterMark({
  bookId,
  chapterIndex,
  paragraphs,
  container,
  onPrepare,
}: {
  bookId: string;
  chapterIndex: number;
  paragraphs: readonly string[];
  container: { current: HTMLElement | null };
  onPrepare: (paragraphIndex: number) => Promise<void>;
}) {
  const [mark, setMark] = useState<Mark | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [cardId, setCardId] = useState('');
  const [cards, setCards] = useState<CharacterProfile[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onPointerUp = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.character-mark')) return;
      const root = container.current?.querySelector<HTMLElement>('.reading-paragraphs');
      if (!root) return;
      const next = readMark(root, paragraphs);
      if (!next) return;
      setMark(next);
      setName(next.excerpt.length <= 20 ? next.excerpt : '');
      setNote('');
      setCardId('');
      setMessage('');
    };
    document.addEventListener('pointerup', onPointerUp);
    return () => document.removeEventListener('pointerup', onPointerUp);
  }, [container, paragraphs]);

  useEffect(() => {
    if (!mark) return;
    let cancelled = false;
    void api.getCharacterGraph(bookId, { chapterIndex, paragraphIndex: mark.paragraphIndex }).then((graph) => {
      if (!cancelled) setCards(graph.characters);
    }, () => {
      if (!cancelled) setCards([]);
    });
    return () => {
      cancelled = true;
    };
  }, [bookId, chapterIndex, mark]);

  if (!mark) return null;

  const save = async () => {
    setBusy(true);
    setMessage('');
    try {
      await onPrepare(mark.paragraphIndex);
      const query = { chapterIndex, paragraphIndex: mark.paragraphIndex };
      if (cardId) {
        await api.addCharacterExcerpt(bookId, cardId, {
          chapterIndex,
          paragraphIndex: mark.paragraphIndex,
          excerpt: mark.excerpt,
        }, query);
      } else {
        await api.createCharacterCard(bookId, {
          name,
          note,
          chapterIndex,
          paragraphIndex: mark.paragraphIndex,
          excerpt: mark.excerpt,
        }, query);
      }
      window.getSelection()?.removeAllRanges();
      setMark(null);
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : '这句没有记下来。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="character-mark"
      style={{ top: mark.top, left: mark.left }}
      onMouseDown={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest('input, textarea, select, button')) return;
        event.preventDefault();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p>把这句记成人物</p>
      <q>{mark.excerpt}</q>
      <label>
        记到
        <select className="input" value={cardId} onChange={(event) => setCardId(event.target.value)}>
          <option value="">新的人物</option>
          {cards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
        </select>
      </label>
      {!cardId && (
        <>
          <label>
            名字
            <input className="input" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
          </label>
          <label>
            笔记
            <input className="input" value={note} maxLength={240} onChange={(event) => setNote(event.target.value)} />
          </label>
        </>
      )}
      {message && <p role="alert">{message}</p>}
      <div className="insights-actions">
        <Button type="submit" className="btn btn-primary" disabled={busy || (!cardId && !name.trim())}>记下</Button>
        <Button type="button" className="btn btn-ghost" onClick={() => setMark(null)}>取消</Button>
      </div>
    </form>
  );
}
