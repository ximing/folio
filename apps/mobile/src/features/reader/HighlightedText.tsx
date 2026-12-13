import { Text, type StyleProp, type TextStyle } from 'react-native';
import type { ReaderThemeTokens } from '../../theme/palette';
import { splitHighlightSegments } from './paginator';

export function HighlightedText({
  text,
  query,
  readerTheme,
  style,
  numberOfLines,
}: {
  text: string;
  query: string;
  readerTheme: ReaderThemeTokens;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const trimmed = query.trim();
  if (!trimmed) {
    return (
      <Text style={style} numberOfLines={numberOfLines}>
        {text}
      </Text>
    );
  }

  const segments = splitHighlightSegments(text, trimmed);
  return (
    <Text style={style} numberOfLines={numberOfLines}>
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
