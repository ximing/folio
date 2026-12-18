import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CharacterGraph, TextPosition } from '@folio/dto';
import { client } from '../../lib/api.js';
import {
  characterProgressKey,
  characterStoreKey,
  parseCharacterCache,
  parseCharacterProgress,
  recallGraph,
  rememberGraph,
} from './cache.js';
import { generateFromReadPosition, loadCharacterGraph } from './generate.js';

async function readFile(userId: string) {
  return parseCharacterCache(await AsyncStorage.getItem(characterStoreKey(userId)));
}

export function cachedCharacterGraph(
  userId: string,
  bookId: string,
  progress: TextPosition | null,
  requested: TextPosition,
): Promise<CharacterGraph | null> {
  return readFile(userId).then((file) => recallGraph(file, bookId, progress, requested));
}

export async function storeCharacterGraph(userId: string, graph: CharacterGraph): Promise<void> {
  const file = rememberGraph(await readFile(userId), graph);
  await AsyncStorage.setItem(characterStoreKey(userId), JSON.stringify(file));
  if (graph.progress) await rememberCharacterCeiling(userId, graph.bookId, graph.progress);
}

export function rememberCharacterCeiling(userId: string, bookId: string, place: TextPosition): Promise<void> {
  return AsyncStorage.setItem(characterProgressKey(userId, bookId), JSON.stringify({
    chapterIndex: Math.max(0, Math.floor(place.chapterIndex)),
    paragraphIndex: Math.max(0, Math.floor(place.paragraphIndex)),
  }));
}

export function readCharacterCeiling(userId: string, bookId: string): Promise<TextPosition | null> {
  return AsyncStorage.getItem(characterProgressKey(userId, bookId)).then(parseCharacterProgress);
}

export function fetchCharacterGraph(bookId: string, requested: TextPosition) {
  return loadCharacterGraph(client, bookId, requested);
}

export function generateCharacterGraph(options: {
  bookId: string;
  requested: TextPosition;
  userTriggered: boolean;
  modelConfigured?: boolean;
  refresh?: boolean;
  shouldContinue?: () => boolean;
  onProgress?: (graph: CharacterGraph) => void;
}) {
  return generateFromReadPosition({ ...options, client });
}
