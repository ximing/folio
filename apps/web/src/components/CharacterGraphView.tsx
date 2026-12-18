import { CHARACTER_FULL_PARAGRAPH, type CharacterGraph } from '@folio/dto';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { filterCharacterGraph, layoutCharacters } from '../lib/character-view.js';

const STAGE_WIDTH = 640;
const STAGE_HEIGHT = 420;

function chapterLabel(graph: CharacterGraph, index: number): string {
  return graph.chapters.find((chapter) => chapter.index === index)?.title || `第 ${index + 1} 章`;
}

function sourceHref(bookId: string, chapterIndex: number, paragraphIndex: number): string {
  const path = `/books/${bookId}/read/${chapterIndex}`;
  if (paragraphIndex >= CHARACTER_FULL_PARAGRAPH) return path;
  return `${path}?p=${paragraphIndex}`;
}

export function boundaryCopy(graph: CharacterGraph): string {
  if (!graph.view) return '还没有阅读进度，不会根据未读正文生成人物。';
  const title = graph.view.chapterTitle || chapterLabel(graph, graph.view.chapterIndex);
  if (graph.view.fullChapter) {
    return `正在回看「${title}」。这里只使用到这一章为止的人物、关系和别名，更晚的缓存不会显示。`;
  }
  return `只显示读到「${title}」第 ${graph.view.paragraphIndex + 1} 段为止的内容。后面的段落、人物和别名都已藏起。`;
}

export function CharacterGraphView({ graph }: { graph: CharacterGraph }) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(graph.characters[0]?.id ?? null);
  const shown = useMemo(() => filterCharacterGraph(graph, query), [graph, query]);
  const points = useMemo(
    () => layoutCharacters(shown.characters.map((character) => character.id), STAGE_WIDTH, STAGE_HEIGHT),
    [shown.characters],
  );
  const pointById = new Map(points.map((point) => [point.id, point]));

  useEffect(() => {
    if (!shown.characters.some((character) => character.id === selectedId)) {
      setSelectedId(shown.characters[0]?.id ?? null);
    }
  }, [shown.characters, selectedId]);

  const selected = shown.characters.find((character) => character.id === selectedId) ?? null;
  const relations = selected
    ? shown.relations.filter((relation) => relation.fromId === selected.id || relation.toId === selected.id)
    : [];

  return (
    <div className="character-layout">
      <div>
        <label className="insights-note" htmlFor="character-filter">在已显示的人物里查找</label>
        <input
          id="character-filter"
          className="input"
          value={query}
          placeholder="姓名或已读范围内的别名"
          onChange={(event) => setQuery(event.target.value)}
          style={{ width: '100%', margin: '8px 0 12px' }}
        />
        <div className="character-stage" aria-hidden={shown.characters.length === 0}>
          <svg viewBox={`0 0 ${STAGE_WIDTH} ${STAGE_HEIGHT}`}>
            {shown.relations.map((relation) => {
              const from = pointById.get(relation.fromId);
              const to = pointById.get(relation.toId);
              if (!from || !to) return null;
              return (
                <line
                  key={relation.id}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke="var(--accent)"
                  strokeWidth="1.5"
                >
                  <title>{`${relation.fromName} · ${relation.label} · ${relation.toName}`}</title>
                </line>
              );
            })}
          </svg>
          {shown.characters.map((character) => {
            const point = pointById.get(character.id);
            if (!point) return null;
            return (
              <button
                key={character.id}
                type="button"
                className="character-node"
                style={{ left: `${(point.x / STAGE_WIDTH) * 100}%`, top: `${(point.y / STAGE_HEIGHT) * 100}%` }}
                aria-pressed={character.id === selectedId}
                onClick={() => setSelectedId(character.id)}
              >
                {character.name}
              </button>
            );
          })}
        </div>
        {shown.characters.length === 0 && (
          <p className="insights-note">当前进度里没有可显示的人物。</p>
        )}
      </div>
      <aside className="card card-body character-detail" aria-live="polite">
        {selected ? (
          <>
            <p className="character-kicker">第 {selected.firstChapterIndex + 1} 章首次出现</p>
            <h3>{selected.name}</h3>
            {selected.aliases.length > 0 ? (
              <div className="alias-row">
                {selected.aliases.map((alias) => <span key={alias}>{alias}</span>)}
              </div>
            ) : (
              <p className="insights-note">已读范围内没有其他称呼。</p>
            )}
            <h4 className="section-title">已读介绍</h4>
            {selected.summaries.length === 0 && <p className="insights-note">这段进度里还没有介绍。</p>}
            <div className="source-list">
              {selected.summaries.map((summary) => (
                <Link key={`${summary.chapterIndex}-${summary.paragraphIndex}-${summary.text}`}
                  to={sourceHref(graph.bookId, summary.chapterIndex, summary.paragraphIndex)}>
                  <small>{chapterLabel(graph, summary.chapterIndex)} · 第 {summary.paragraphIndex + 1} 段</small>
                  <span>{summary.text}</span>
                </Link>
              ))}
            </div>
            <h4 className="section-title">关系</h4>
            {relations.length === 0 && <p className="insights-note">已读范围内还没有关系。</p>}
            <div className="source-list">
              {relations.map((relation) => (
                <button key={relation.id} type="button" onClick={() => {
                  setSelectedId(relation.fromId === selected.id ? relation.toId : relation.fromId);
                }}>
                  <strong>{relation.label}</strong>
                  <span>{relation.fromId === selected.id ? relation.toName : relation.fromName}</span>
                  {relation.descriptions[0]?.text && <small>{relation.descriptions[0].text}</small>}
                </button>
              ))}
            </div>
            <h4 className="section-title">已读出处</h4>
            <div className="source-list">
              {selected.excerpts.map((excerpt) => (
                <Link key={`${excerpt.chapterIndex}-${excerpt.paragraphIndex}-${excerpt.text}`}
                  to={sourceHref(graph.bookId, excerpt.chapterIndex, excerpt.paragraphIndex)}>
                  <small>{chapterLabel(graph, excerpt.chapterIndex)} · 第 {excerpt.paragraphIndex + 1} 段</small>
                  <span>{excerpt.text}</span>
                </Link>
              ))}
            </div>
          </>
        ) : (
          <p className="insights-note">选择一个人物，查看已读范围内的介绍和出处。</p>
        )}
      </aside>
    </div>
  );
}
