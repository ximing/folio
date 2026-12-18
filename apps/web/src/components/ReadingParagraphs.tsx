import { Component, createRef, memo } from 'react';
import type { TranslationMode } from '@folio/dto';
import { wordText } from './WordCard.js';
import { visibleParagraphs } from '../lib/reader-viewport.js';

interface Props {
  paragraphs: string[];
  query: string;
  lines?: (string | null)[];
  mode: TranslationMode;
  target: string;
  failed: boolean;
}

// Large chapters can contain thousands of interactive word targets. Mount only
// the newly translated ones as each batch arrives.
const Passage = memo(function Passage({
  para, query, translated, mode, target, failed, index,
}: Omit<Props, 'paragraphs' | 'lines'> & { para: string; translated?: string | null; index: number }) {
  const showOriginal = mode !== 'translated' || (!translated && failed);
  const match = query && para.toLowerCase().includes(query.toLowerCase());
  const rendered = translated && target === 'en' ? wordText(translated) : translated;
  return (
    <p className={match ? 'matched-paragraph' : undefined} data-paragraph={index}>
      {showOriginal && wordText(para, match ? query : '')}
      {translated && (
        <span className="translated-text" lang={target}>
          {match && !showOriginal ? <mark>{rendered}</mark> : rendered}
        </span>
      )}
      {!showOriginal && !translated && <span className="translation-pending">{para}</span>}
    </p>
  );
});

// Preserve the visible line when content above it changes, e.g. after restoring
// a partial cache. Appending translations below it requires no scroll adjustment.
export class ReadingParagraphs extends Component<Props> {
  private body = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(previous: Props) {
    const body = this.body.current;
    if (!body || previous.paragraphs !== this.props.paragraphs || window.scrollY < 1 ||
        (previous.lines === this.props.lines && previous.mode === this.props.mode)) return null;
    const visible = visibleParagraphs(body);
    return visible ? { node: visible.node, top: visible.rect.top } : null;
  }

  componentDidUpdate(_: Props, _state: unknown, anchor?: { node: Element; top: number } | null) {
    if (anchor?.node.isConnected) {
      const delta = anchor.node.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: 'instant' });
    }
  }

  render() {
    const { paragraphs, mode, query, lines, target, failed } = this.props;
    return (
      <div ref={this.body} className="reading-paragraphs" data-mode={mode}>
        {paragraphs.map((para, index) => (
          <Passage key={index} para={para} query={query} mode={mode} failed={failed} target={target}
            index={index}
            translated={mode === 'original' ? undefined : lines?.[index]} />
        ))}
      </div>
    );
  }
}
