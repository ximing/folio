import type {
  CharacterGraph,
  CharacterViewQuery,
  ExtractCharactersInput,
  TextPosition,
} from '@folio/dto';

export class CharacterGenerationError extends Error {
  constructor(
    message: string,
    readonly code: 'not_triggered' | 'model_missing' | 'nothing_read',
  ) {
    super(message);
    this.name = 'CharacterGenerationError';
  }
}

export interface CharacterClient {
  getCharacterGraph(bookId: string, query?: CharacterViewQuery): Promise<CharacterGraph>;
  extractCharacters(bookId: string, input: ExtractCharactersInput): Promise<CharacterGraph>;
}

/** Read the graph for this position. Opening the screen must not call the model. */
export function loadCharacterGraph(
  client: CharacterClient,
  bookId: string,
  requested: TextPosition,
): Promise<CharacterGraph> {
  return client.getCharacterGraph(bookId, {
    chapterIndex: requested.chapterIndex,
    paragraphIndex: requested.paragraphIndex,
  });
}

/**
 * One explicit tap may walk the remaining read-only windows.
 * Every request repeats the same ceiling. Unread chapters are not part of the body.
 */
export async function generateFromReadPosition(options: {
  client: CharacterClient;
  bookId: string;
  requested: TextPosition;
  userTriggered: boolean;
  modelConfigured?: boolean;
  refresh?: boolean;
  shouldContinue?: () => boolean;
  onProgress?: (graph: CharacterGraph) => void;
}): Promise<CharacterGraph> {
  if (!options.userTriggered) {
    throw new CharacterGenerationError('需要你确认后才会根据已读内容生成人物', 'not_triggered');
  }
  if (options.modelConfigured === false) {
    throw new CharacterGenerationError('请先在设置里保存翻译模型', 'model_missing');
  }
  const input: ExtractCharactersInput = {
    chapterIndex: options.requested.chapterIndex,
    paragraphIndex: options.requested.paragraphIndex,
  };
  if (options.refresh) input.refresh = true;
  let graph = await options.client.extractCharacters(options.bookId, input);
  options.onProgress?.(graph);
  if (options.refresh) return graph;

  for (let guard = 0; graph.remainingChunks > 0 && graph.generatedChunks > 0 && guard < 40; guard += 1) {
    if (options.shouldContinue && !options.shouldContinue()) return graph;
    graph = await options.client.extractCharacters(options.bookId, {
      chapterIndex: options.requested.chapterIndex,
      paragraphIndex: options.requested.paragraphIndex,
    });
    options.onProgress?.(graph);
  }
  return graph;
}
