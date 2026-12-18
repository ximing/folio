import { Pressable, Text, View } from 'react-native';
import Svg, { Line } from 'react-native-svg';
import type { CharacterEdge, CharacterProfile } from '@folio/dto';
import { useTheme } from '../../theme/use-theme.js';
import { layoutGraph, shortLabel } from './layout.js';

export function GraphCanvas({
  characters,
  relations,
  width,
  height,
  selectedId,
  onSelect,
}: {
  characters: readonly CharacterProfile[];
  relations: readonly CharacterEdge[];
  width: number;
  height: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTheme();
  const points = layoutGraph(characters.length, width, height);
  const index = new Map(characters.map((character, place) => [character.id, place]));
  const linked = new Set<string>();
  if (selectedId) {
    linked.add(selectedId);
    for (const edge of relations) {
      if (edge.fromId === selectedId) linked.add(edge.toId);
      if (edge.toId === selectedId) linked.add(edge.fromId);
    }
  }

  return (
    <View style={{ width, height }}>
      <Svg width={width} height={height}>
        {relations.map((edge) => {
          const from = points[index.get(edge.fromId) ?? -1];
          const to = points[index.get(edge.toId) ?? -1];
          if (!from || !to) return null;
          const active = selectedId !== null && (edge.fromId === selectedId || edge.toId === selectedId);
          return (
            <Line
              key={edge.id}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={active ? t.accent : t.borderStrong}
              strokeWidth={active ? 2.5 : 1.5}
            />
          );
        })}
      </Svg>
      {characters.map((character, place) => {
        const point = points[place];
        if (!point) return null;
        const active = selectedId === character.id;
        return (
          <Pressable
            key={character.id}
            accessibilityRole="button"
            accessibilityLabel={`人物 ${character.name}`}
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(character.id)}
            style={{
              position: 'absolute',
              left: point.x - 30,
              top: point.y - 18,
              width: 60,
              minHeight: 36,
              paddingHorizontal: 4,
              borderRadius: t.radius.md,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: active ? t.accent : t.bgCard,
              borderWidth: 1,
              borderColor: linked.has(character.id) ? t.accent : t.border,
            }}
          >
            <Text
              style={{
                fontSize: t.type.caption.fontSize,
                fontWeight: '700',
                color: active ? t.fgOnAccent : t.fgPrimary,
                textAlign: 'center',
              }}
              numberOfLines={1}
            >
              {shortLabel(character.name)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
