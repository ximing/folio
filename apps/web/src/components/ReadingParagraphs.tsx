import { Component, createRef } from 'react';
import type { TranslationMode } from '@folio/dto';
import { splitHighlightSegments } from '../lib/format.js';

interface Props {
  paragraphs: string[];
  query: string;
  lines?: string[];
  mode: TranslationMode;
  target: string;
  failed: boolean;
}

// Keep the paragraph crossing the reading line in place as batches arrive above it.
// A stable wrapper per TXT paragraph also preserves search targets through mode changes.
export class ReadingParagraphs extends Component<Props> {
  private body = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(previous: Props) {
    const body = this.body.current;
    if (!body || previous.paragraphs !== this.props.paragraphs || window.scrollY < 1 ||
        (previous.lines === this.props.lines && previous.mode === this.props.mode)) return null;
    if (body.getBoundingClientRect().top > 72) return null;
    const node = Array.from(body.children).find((item) => item.getBoundingClientRect().bottom > 72);
    return node ? { node, top: node.getBoundingClientRect().top } : null;
  }

  componentDidUpdate(_: Props, _state: unknown, anchor?: { node: Element; top: number } | null) {
    if (anchor?.node.isConnected) {
      const delta = anchor.node.getBoundingClientRect().top - anchor.top;
      if (delta) window.scrollBy({ top: delta, behavior: 'instant' });
    }
  }

  render() {
    const { paragraphs, mode, query, lines, target, failed } = this.props;
    return (
      <div ref={this.body} className="reading-paragraphs" data-mode={mode}>
        {paragraphs.map((para, index) => {
          const translated = mode === 'original' ? undefined : lines?.[index];
          const showOriginal = mode !== 'translated' || (!translated && failed);
          const match = query && para.toLowerCase().includes(query.toLowerCase());
          return (
            <p key={index} className={match ? 'matched-paragraph' : undefined}>
              {showOriginal && (match
                ? splitHighlightSegments(para, query).map((seg, i) =>
                  seg.matched ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>)
                : para)}
              {translated && (
                <span className="translated-text" lang={target}>
                  {match && !showOriginal ? <mark>{translated}</mark> : translated}
                </span>
              )}
              {!showOriginal && !translated && <span className="translation-pending" aria-hidden="true">{para}</span>}
            </p>
          );
        })}
      </div>
    );
  }
}
