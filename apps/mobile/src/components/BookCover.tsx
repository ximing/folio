import Svg, { Path } from 'react-native-svg';
import { useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { bookCoverPalette, type ThemeTokens } from '../theme/palette.js';
import { useTheme } from '../theme/use-theme.js';

export function BookCover({
  title,
  author,
  coverUrl,
  size = 'md',
}: {
  title: string;
  author?: string | null;
  coverUrl?: string | null;
  size?: 'sm' | 'md' | 'lg' | 'fluid';
}) {
  const t = useTheme();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [coverUrl]);

  const palette = useMemo(() => bookCoverPalette(title || 'Folio'), [title]);
  const styles = useMemo(() => createStyles(t), [t]);
  const dimensions = size === 'fluid'
    ? { width: '100%' as const, aspectRatio: 0.72 }
    : size === 'lg'
      ? { width: 108, height: 148 }
      : size === 'sm'
        ? { width: 54, height: 74 }
        : { width: 68, height: 94 };

  return (
    <View style={[styles.container, dimensions]}>
      {coverUrl && !failed ? (
        <Image
          source={{ uri: coverUrl }}
          style={styles.image}
          resizeMode="cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <View style={[styles.fallback, { backgroundColor: palette.bg }]}>
          <View style={[styles.spine, { backgroundColor: palette.spine }]} />
          <View style={[styles.frame, { borderColor: palette.border }]} />
          {size !== 'sm' && (
            <View style={styles.engraving} pointerEvents="none">
              <Svg width="100%" height="100%" viewBox="0 0 100 54">
                <Path d={palette.ornament} fill="none" stroke={palette.border} strokeWidth={0.65} />
              </Svg>
            </View>
          )}
          <View style={styles.textWrap}>
            <Text
              style={[
                styles.title,
                size === 'lg' || size === 'fluid' ? styles.titleLg : size === 'sm' ? styles.titleSm : null,
                { color: palette.fg },
              ]}
              numberOfLines={size === 'sm' ? 2 : 3}
            >
              {title || '未命名'}
            </Text>
            {size !== 'sm' ? (
              <Text style={[styles.author, { color: palette.muted }]} numberOfLines={1}>
                {author?.trim() || '佚名'}
              </Text>
            ) : null}
          </View>
        </View>
      )}
    </View>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    container: {
      borderRadius: 5,
      borderTopLeftRadius: 2,
      borderBottomLeftRadius: 2,
      overflow: 'hidden',
      backgroundColor: t.bgSubtle,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
    },
    image: {
      width: '100%',
      height: '100%',
    },
    fallback: {
      flex: 1,
      position: 'relative',
      justifyContent: 'space-between',
      paddingLeft: 10,
      paddingRight: 6,
      paddingVertical: 8,
    },
    engraving: {
      position: 'absolute', left: '8%', right: '3%', bottom: '18%', height: '31%', opacity: 0.64,
    },
    spine: {
      position: 'absolute',
      left: 0,
      top: 0,
      bottom: 0,
      width: 4,
    },
    frame: {
      position: 'absolute',
      top: 5,
      right: 5,
      bottom: 5,
      left: 10,
      borderWidth: 1,
      borderRadius: 2,
      opacity: 0.32,
    },
    textWrap: {
      flex: 1,
      justifyContent: 'space-between',
      paddingHorizontal: 3,
      paddingVertical: 2,
    },
    title: {
      fontFamily: 'serif',
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '700',
    },
    titleSm: {
      fontSize: 10,
      lineHeight: 13,
    },
    titleLg: {
      fontSize: 16,
      lineHeight: 23,
    },
    author: {
      fontSize: 9,
      lineHeight: 12,
    },
  });
