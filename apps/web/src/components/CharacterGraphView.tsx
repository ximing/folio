import {
  CHARACTER_FULL_PARAGRAPH,
  type CharacterGraph,
  type CreateCharacterLinkInput,
  type UpdateCharacterCardInput,
} from '@folio/dto';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button } from './controls.js';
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
  if (!graph.view) return '还没有阅读进度。先在正文里读过一段，划线记下的人物才会出现。';
  const title = graph.view.chapterTitle || chapterLabel(graph, graph.view.chapterIndex);
  if (graph.view.fullChapter) {
    return `正在回看「${title}」。这里只显示到这一章为止记下的人物和关系，更晚的划线先藏起来。`;
  }
  return `只显示读到「${title}」第 ${graph.view.paragraphIndex + 1} 段为止的人物。后面的划线和关系都已藏起。`;
}

export function CharacterGraphView({
  graph,
  busy = false,
  onSaveCard,
  onDeleteCard,
  onDeleteExcerpt,
  onCreateRelation,
  onDeleteRelation,
}: {
  graph: CharacterGraph;
  busy?: boolean;
  onSaveCard?: (cardId: string, input: UpdateCharacterCardInput) => Promise<void>;
  onDeleteCard?: (cardId: string) => Promise<void>;
  onDeleteExcerpt?: (cardId: string, excerptId: string) => Promise<void>;
  onCreateRelation?: (input: CreateCharacterLinkInput) => Promise<void>;
  onDeleteRelation?: (linkId: string) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(graph.characters[0]?.id ?? null);
  const [draft, setDraft] = useState<{ id: string; name: string; aliases: string; note: string } | null>(null);
  const [ends, setEnds] = useState<{ anchor: string; fromId: string; toId: string } | null>(null);
  const [label, setLabel] = useState('');
  const [relationNote, setRelationNote] = useState('');
  const shown = useMemo(() => filterCharacterGraph(graph, query), [graph, query]);
  const points = useMemo(
    () => layoutCharacters(shown.characters.map((character) => character.id), STAGE_WIDTH, STAGE_HEIGHT),
    [shown.characters],
  );
  const pointById = new Map(points.map((point) => [point.id, point]));
  const selected = shown.characters.find((character) => character.id === selectedId) ?? shown.characters[0] ?? null;
  const fields = draft?.id === selected?.id
    ? draft
    : {
        id: selected?.id ?? '',
        name: selected?.name ?? '',
        aliases: selected?.aliases.join('、') ?? '',
        note: selected?.note ?? '',
      };
  const defaultFrom = selected?.id ?? '';
  const defaultTo = shown.characters.find((character) => character.id !== defaultFrom)?.id ?? '';
  const relationEnds = ends?.anchor === (selected?.id ?? '')
    && shown.characters.some((character) => character.id === ends.fromId)
    && shown.characters.some((character) => character.id === ends.toId)
    ? ends
    : { anchor: selected?.id ?? '', fromId: defaultFrom, toId: defaultTo };

  const relations = selected
    ? shown.relations.filter((relation) => relation.fromId === selected.id || relation.toId === selected.id)
    : [];

  return (
    <div className="character-layout">
      <div>
        <label className="insights-note" htmlFor="character-filter">在已记下的人物里查找</label>
        <input
          id="character-filter"
          className="input"
          value={query}
          placeholder="姓名或别名"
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
                aria-pressed={character.id === selected?.id}
                onClick={() => setSelectedId(character.id)}
              >
                {character.name}
              </button>
            );
          })}
        </div>
        {shown.characters.length === 0 && (
          <p className="insights-note">当前进度里还没有划线记下的人物。</p>
        )}
        {onCreateRelation && shown.characters.length >= 2 && (
          <form className="character-mark-form" onSubmit={(event) => {
            event.preventDefault();
            void onCreateRelation({ fromId: relationEnds.fromId, toId: relationEnds.toId, label, note: relationNote });
            setLabel('');
            setRelationNote('');
          }}>
            <h4 className="section-title">连一条关系</h4>
            <label>
              从
              <select className="input" value={relationEnds.fromId} onChange={(event) => setEnds({ ...relationEnds, fromId: event.target.value })}>
                {shown.characters.map((character) => (
                  <option key={character.id} value={character.id}>{character.name}</option>
                ))}
              </select>
            </label>
            <label>
              到
              <select className="input" value={relationEnds.toId} onChange={(event) => setEnds({ ...relationEnds, toId: event.target.value })}>
                {shown.characters.map((character) => (
                  <option key={character.id} value={character.id}>{character.name}</option>
                ))}
              </select>
            </label>
            <label>
              关系
              <input className="input" value={label} maxLength={40} placeholder="例如：同路、师徒" onChange={(event) => setLabel(event.target.value)} />
            </label>
            <label>
              备注
              <input className="input" value={relationNote} maxLength={240} onChange={(event) => setRelationNote(event.target.value)} />
            </label>
            <Button type="submit" className="btn btn-secondary" disabled={busy || !label.trim() || relationEnds.fromId === relationEnds.toId}>记下关系</Button>
          </form>
        )}
      </div>
      <aside className="card card-body character-detail" aria-live="polite">
        {selected ? (
          <>
            <p className="character-kicker">第 {selected.firstChapterIndex + 1} 章首次划线</p>
            <form onSubmit={(event) => {
              event.preventDefault();
              void onSaveCard?.(selected.id, {
                name: fields.name,
                note: fields.note,
                aliases: fields.aliases.split(/[、,，]/).map((item) => item.trim()).filter(Boolean),
              });
            }}>
              <label>
                名字
                <input className="input" value={fields.name} maxLength={40} onChange={(event) => setDraft({ ...fields, name: event.target.value })} />
              </label>
              <label>
                别名
                <input className="input" value={fields.aliases} placeholder="用顿号分开" onChange={(event) => setDraft({ ...fields, aliases: event.target.value })} />
              </label>
              <label>
                笔记
                <textarea className="input" value={fields.note} maxLength={240} rows={3} onChange={(event) => setDraft({ ...fields, note: event.target.value })} />
              </label>
              <div className="insights-actions">
                <Button type="submit" className="btn btn-primary" disabled={busy || !onSaveCard}>保存卡片</Button>
                <Button type="button" className="btn btn-ghost" disabled={busy || !onDeleteCard} onClick={() => {
                  if (window.confirm(`删除人物「${selected.name}」？划线和关系会一起去掉。`)) {
                    void onDeleteCard?.(selected.id);
                  }
                }}>删除</Button>
              </div>
            </form>
            <h4 className="section-title">关系</h4>
            {relations.length === 0 && <p className="insights-note">还没有和这个人连上的关系。</p>}
            <div className="source-list">
              {relations.map((relation) => (
                <div key={relation.id}>
                  <button type="button" onClick={() => {
                    setSelectedId(relation.fromId === selected.id ? relation.toId : relation.fromId);
                  }}>
                    <strong>{relation.label}</strong>
                    <span>{relation.fromId === selected.id ? relation.toName : relation.fromName}</span>
                    {relation.note && <small>{relation.note}</small>}
                  </button>
                  <Button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void onDeleteRelation?.(relation.id)}>
                    去掉这条关系
                  </Button>
                </div>
              ))}
            </div>
            <h4 className="section-title">划线</h4>
            <div className="source-list">
              {selected.excerpts.map((excerpt) => (
                <div key={excerpt.id}>
                  <Link to={sourceHref(graph.bookId, excerpt.chapterIndex, excerpt.paragraphIndex)}>
                    <small>{chapterLabel(graph, excerpt.chapterIndex)} · 第 {excerpt.paragraphIndex + 1} 段</small>
                    <span>{excerpt.text}</span>
                  </Link>
                  <Button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void onDeleteExcerpt?.(selected.id, excerpt.id)}>
                    去掉这句
                  </Button>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="insights-note">在正文里划选一句，记成人物。选中一个人后，可以改名字、别名和笔记。</p>
        )}
      </aside>
    </div>
  );
}
