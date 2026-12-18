import type { CharacterGraph, CharacterViewQuery, TextPosition } from '@folio/dto';

export interface CharacterClient {
  getCharacterGraph(bookId: string, query?: CharacterViewQuery): Promise<CharacterGraph>;
}

/** Read the cards for this position. Opening the screen does not create any. */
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
