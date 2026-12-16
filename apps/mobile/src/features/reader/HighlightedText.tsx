import { wordRuns } from '@folio/api-client';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import type { ReaderThemeTokens } from '../../theme/palette.js';
import { splitHighlightSegments } from './paginator.js';

export function HighlightedText({
  text,
  query,
  readerTheme,
  style,
  numberOfLines,
  onWord,
  onLayout,
}: {
  onWord?: (word: string) => void;
  onLayout?: (event: import('react-native').LayoutChangeEvent) => void;
  text: string;
  query: string;
  readerTheme: ReaderThemeTokens;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const trimmed = query.trim();
  if (onWord && /[a-z]/i.test(text)) {
    return (
      <Text style={style} numberOfLines={numberOfLines} onLayout={onLayout}>
        {wordRuns(text, trimmed).map(({ word, token, parts }, i) => {
          const content = !trimmed ? token : parts.map((part, j) => part.marked
            ? <Text key={j} style={{ backgroundColor: readerTheme.markBg, color: readerTheme.markText }}>{part.text}</Text>
            : part.text);
          return word ? (
            <Text key={i} accessibilityRole="button" onPress={event => {
              event.stopPropagation();
              onWord(token);
            }}>{content}</Text>
          ) : content;
        })}
      </Text>
    );
  }
  if (!trimmed) {
    return (
      <Text style={style} numberOfLines={numberOfLines} onLayout={onLayout}>
        {text}
      </Text>
    );
  }

  const segments = splitHighlightSegments(text, trimmed);
  return (
    <Text style={style} numberOfLines={numberOfLines} onLayout={onLayout}>
      {segments.map((seg, idx) =>
        seg.highlight ? (
          <Text
            key={idx}
            style={{
              backgroundColor: readerTheme.markBg,
              color: readerTheme.markText,
              fontWeight: '600',
            }}
          >
            {seg.text}
          </Text>
        ) : (
          <Text key={idx}>{seg.text}</Text>
        ),
      )}
    </Text>
  );
}
