import { useEffect, useState } from 'react';
import { bookCoverPalette } from '../lib/format';

interface BookCoverProps {
  title: string;
  author?: string | null;
  coverUrl?: string | null;
  size?: 'sm' | 'lg';
}

export function BookCover({ title, author, coverUrl, size = 'sm' }: BookCoverProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [coverUrl]);

  const palette = bookCoverPalette(title || 'Folio');
  const sizeClass = size === 'lg' ? 'book-cover-lg' : 'book-cover-sm';

  return (
    <div className={`book-cover ${sizeClass}`}>
      {coverUrl && !imgFailed ? (
        <img
          src={coverUrl}
          alt={`${title} 封面`}
          className="book-cover-img"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <div
          className="book-cover-fallback"
          style={{ backgroundColor: palette.bg, color: palette.fg }}
        >
          <span className="book-cover-spine" style={{ backgroundColor: palette.spine }} />
          <span className="book-cover-frame" style={{ borderColor: palette.border }} />
          <div className="book-cover-title">{title || '未命名'}</div>
          <div className="book-cover-author" style={{ color: palette.muted }}>
            {author?.trim() || '佚名'}
          </div>
        </div>
      )}
    </div>
  );
}
