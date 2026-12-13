import { createHash } from 'node:crypto';
import {
  BOOK_CATEGORIES,
  type BookCategory,
  type BookSerialStatus,
} from '@folio/dto';

const TRAD_TO_SIMP: Record<string, string> = {
  劍: '剑',
  龍: '龙',
  靈: '灵',
  聖: '圣',
  傳: '传',
  記: '记',
  錄: '录',
  國: '国',
  戰: '战',
  亂: '乱',
  絕: '绝',
  滅: '灭',
  無: '无',
  雙: '双',
  門: '门',
  陰: '阴',
  陽: '阳',
  歸: '归',
  夢: '梦',
  風: '风',
  雲: '云',
  氣: '气',
  經: '经',
  術: '术',
  師: '师',
  俠: '侠',
  異: '异',
  萬: '万',
  億: '亿',
  歲: '岁',
  華: '华',
  麗: '丽',
  紅: '红',
  塵: '尘',
  問: '问',
  滄: '沧',
  淵: '渊',
  鎮: '镇',
  獄: '狱',
  誅: '诛',
  斬: '斩',
  蒼: '苍',
  巔: '巅',
  獨: '独',
  業: '业',
  紀: '纪',
  體: '体',
  實: '实',
  書: '书',
  網: '网',
  遊: '游',
  戲: '戏',
  總: '总',
  醫: '医',
  藥: '药',
  學: '学',
  園: '园',
  戀: '恋',
  愛: '爱',
  寵: '宠',
  財: '财',
  寶: '宝',
  鑒: '鉴',
  賞: '赏',
  詭: '诡',
  謎: '谜',
  屍: '尸',
  獵: '猎',
  殺: '杀',
  機: '机',
  艦: '舰',
  際: '际',
  變: '变',
  進: '进',
  動: '动',
  畫: '画',
  輕: '轻',
  說: '说',
  諸: '诸',
  偽: '伪',
  葉: '叶',
  蕭: '萧',
  蘇: '苏',
  趙: '赵',
  劉: '刘',
  陳: '陈',
  楊: '杨',
  黃: '黄',
  吳: '吴',
  孫: '孙',
  馬: '马',
  許: '许',
  鄭: '郑',
  謝: '谢',
  韓: '韩',
  馮: '冯',
  鄧: '邓',
  蔣: '蒋',
  呂: '吕',
  盧: '卢',
  陸: '陆',
  賈: '贾',
  顧: '顾',
  齊: '齐',
  鐘: '钟',
  嚴: '严',
  韋: '韦',
  湯: '汤',
  蘭: '兰',
  貓: '猫',
  膩: '腻',
  東: '东',
  魚: '鱼',
  烏: '乌',
  賊: '贼',
  潛: '潜',
  豬: '猪',
  蟲: '虫',
  鵝: '鹅',
  鶴: '鹤',
  鳳: '凤',
  鷹: '鹰',
  鐵: '铁',
  銀: '银',
  銅: '铜',
  鋒: '锋',
  鍛: '锻',
  後: '后',
  與: '与',
  為: '为',
  開: '开',
  關: '关',
  長: '长',
  見: '见',
  來: '来',
  從: '从',
  時: '时',
  間: '间',
  對: '对',
  會: '会',
  發: '发',
  點: '点',
  號: '号',
  當: '当',
  過: '过',
  還: '还',
  這: '这',
  個: '个',
  們: '们',
  裏: '里',
  裡: '里',
  頭: '头',
  邊: '边',
  聽: '听',
  讓: '让',
  給: '给',
  條: '条',
  樣: '样',
  種: '种',
  現: '现',
  義: '义',
  級: '级',
  結: '结',
  連: '连',
  載: '载',
  譯: '译',
  校: '校',
  版: '版',
};

function toSimplified(input: string): string {
  let out = '';
  for (const ch of input) {
    out += TRAD_TO_SIMP[ch] ?? ch;
  }
  return out;
}

const TRAILING_EDITION_BRACKET_RE =
  /\s*[(\[（【][^()[\]（）【】]*(?:精校|校对|全本|完结|完本|全集|无弹窗|无删减|未删节|完整|番外|连载|实体|典藏|修订|最新|txt|epub)[^()[\]（）【】]*[)\]）】]\s*$/i;

const PUNCT_AND_SPACE_RE = /[\p{P}\p{S}\s]+/gu;

export function normalizeBookTitle(title: string): string {
  if (!title) {
    return '';
  }
  let s = toSimplified(title.normalize('NFKC')).trim();
  s = s.replace(/[《》]/g, '').trim();

  // Repeatedly strip trailing edition/status brackets such as (精校版), （全本）, [完结]
  while (TRAILING_EDITION_BRACKET_RE.test(s)) {
    s = s.replace(TRAILING_EDITION_BRACKET_RE, '').trim();
  }

  return s.replace(PUNCT_AND_SPACE_RE, '').toLowerCase();
}

export function normalizeBookAuthor(author: string): string {
  if (!author) {
    return '';
  }
  let s = toSimplified(author.normalize('NFKC')).trim();
  s = s.replace(/^作\s*者\s*[:：]\s*/, '').trim();
  return s.replace(PUNCT_AND_SPACE_RE, '').toLowerCase();
}

const BOOK_CATEGORY_SET = new Set<string>(BOOK_CATEGORIES);

const CATEGORY_RULES: ReadonlyArray<{ category: BookCategory; pattern: RegExp }> = [
  {
    category: '言情女频',
    pattern:
      /言情|女频|女生|耽美|古言|现言|总裁|宫斗|穿越重生|宅斗|种田|甜宠|豪门|婚恋|纯爱|百合|霸总|宠文|女尊|民国言情|幻想言情|古代言情|现代言情/,
  },
  {
    category: '轻小说',
    pattern: /轻小说|二次元|同人|动漫|衍生|综漫|轻文/,
  },
  {
    category: '玄幻奇幻',
    pattern: /玄幻|奇幻|魔法|异界|异世|魔幻|东方玄幻|西方奇幻|巫师/,
  },
  {
    category: '仙侠修真',
    pattern: /仙侠|修真|修仙|洪荒|古典仙侠|幻想修仙|现代修真|仙道/,
  },
  {
    category: '武侠',
    pattern: /武侠|传统武侠|江湖|国术|侠客/,
  },
  {
    category: '都市现实',
    pattern: /都市|现实|职场|官场|校园|娱乐|商战|青春|生活|乡土|民生/,
  },
  {
    category: '科幻未来',
    pattern: /科幻|末世|星际|未来|机甲|进化|赛博|无限流|时空|废土|黑科技/,
  },
  {
    category: '历史军事',
    pattern: /历史|军事|架空|穿越|三国|明朝|唐朝|宋朝|清朝|秦汉|抗战|战争|谍战|军旅/,
  },
  {
    category: '悬疑灵异',
    pattern: /悬疑|灵异|恐怖|推理|侦探|惊悚|诡异|盗墓|刑侦|探险|奇闻|民俗/,
  },
  {
    category: '游戏竞技',
    pattern: /游戏|网游|竞技|电竞|体育|篮球|足球|虚拟网游/,
  },
  {
    category: '传统文学',
    pattern: /文学|名著|散文|经典|传记|诗歌|纪实|随笔|社科|人文|国学/,
  },
];

export function normalizeCategory(raw?: string | null): BookCategory | null {
  if (!raw) {
    return null;
  }
  const cleaned = toSimplified(raw.normalize('NFKC')).trim();
  if (!cleaned) {
    return null;
  }
  if (BOOK_CATEGORY_SET.has(cleaned)) {
    return cleaned as BookCategory;
  }
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(cleaned)) {
      return rule.category;
    }
  }
  return '其他';
}

const COMPLETED_STATUS_RE = /完结|已完结|全本|完本|结束|finished|completed|complete/i;
const ONGOING_STATUS_RE = /连载|连载中|更新中|新书|ongoing|serial/i;

export function normalizeSerialStatus(raw?: string | null): BookSerialStatus {
  if (!raw) {
    return 'unknown';
  }
  const cleaned = toSimplified(raw.normalize('NFKC')).trim();
  if (!cleaned) {
    return 'unknown';
  }
  if (COMPLETED_STATUS_RE.test(cleaned)) {
    return 'completed';
  }
  if (ONGOING_STATUS_RE.test(cleaned)) {
    return 'ongoing';
  }
  return 'unknown';
}

export interface ProseFingerprint {
  contentFingerprint: string | null;
  proseShingles: string[];
}

export interface ShingleOverlapResult {
  shared: number;
  ratio: number;
}

const PROSE_MIN_LENGTH = 300;
const PROSE_SAMPLE_LIMIT = 40_000;
const PROSE_SHINGLE_SIZE = 32;
const PROSE_MINHASH_COUNT = 24;

const LEADING_META_LINE_RE = /^(?:书名|作者|简介|内容简介|来源|网址)\s*[:：]/;
const SHORT_CHAPTER_HEADING_RE =
  /^(?:第.{1,12}[章节回卷集部篇]|序\s*[章曲言]?|楔\s*子|引\s*子|前\s*言|尾\s*声|番\s*外|后\s*记)(?:[\s:：\-—·.,，。].*)?$/i;
const NON_PROSE_CHAR_RE = /[^\p{L}]+/gu;

export function extractProseFingerprint(utf8Content: string): ProseFingerprint {
  if (!utf8Content) {
    return { contentFingerprint: null, proseShingles: [] };
  }

  const lines = utf8Content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const keptLines: string[] = [];
  let inHeader = true;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    if (inHeader && LEADING_META_LINE_RE.test(trimmed)) {
      continue;
    }
    inHeader = false;

    if (trimmed.length <= 40 && SHORT_CHAPTER_HEADING_RE.test(trimmed)) {
      continue;
    }
    keptLines.push(trimmed);
  }

  const normalizedProse = toSimplified(keptLines.join('').normalize('NFKC'))
    .toLowerCase()
    .replace(NON_PROSE_CHAR_RE, '');

  if (normalizedProse.length < PROSE_MIN_LENGTH) {
    return { contentFingerprint: null, proseShingles: [] };
  }

  const body = normalizedProse.slice(0, PROSE_SAMPLE_LIMIT);
  const top: string[] = [];
  const topSet = new Set<string>();

  for (let i = 0; i + PROSE_SHINGLE_SIZE <= body.length; i += 1) {
    const hash = createHash('sha256')
      .update(body.slice(i, i + PROSE_SHINGLE_SIZE))
      .digest('hex')
      .slice(0, 8);

    if (topSet.has(hash)) {
      continue;
    }

    if (top.length < PROSE_MINHASH_COUNT) {
      top.push(hash);
      topSet.add(hash);
      if (top.length === PROSE_MINHASH_COUNT) {
        top.sort();
      }
    } else if (hash < top[PROSE_MINHASH_COUNT - 1]!) {
      const removed = top.pop()!;
      topSet.delete(removed);
      topSet.add(hash);
      let idx = top.length;
      while (idx > 0 && hash < top[idx - 1]!) {
        top[idx] = top[idx - 1]!;
        idx -= 1;
      }
      top[idx] = hash;
    }
  }

  if (top.length < PROSE_MINHASH_COUNT) {
    top.sort();
  }

  if (top.length === 0) {
    return { contentFingerprint: null, proseShingles: [] };
  }

  const contentFingerprint = createHash('sha256')
    .update(top.join(','))
    .digest('hex');

  return {
    contentFingerprint,
    proseShingles: top,
  };
}

export function computeShingleOverlap(
  a: string[],
  b: string[],
): ShingleOverlapResult {
  if (a.length === 0 || b.length === 0) {
    return { shared: 0, ratio: 0 };
  }
  const setA = new Set(a);
  const setB = new Set(b);
  const denom = Math.min(setA.size, setB.size);
  if (denom === 0) {
    return { shared: 0, ratio: 0 };
  }
  let shared = 0;
  for (const shingle of setA) {
    if (setB.has(shingle)) {
      shared += 1;
    }
  }
  return {
    shared,
    ratio: shared / denom,
  };
}

export function isNearDuplicateShingleOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  const minLen = Math.min(new Set(a).size, new Set(b).size);
  if (minLen === 0) {
    return false;
  }
  const { shared, ratio } = computeShingleOverlap(a, b);
  return (shared >= 5 && ratio >= 0.35) || (minLen < 12 && shared >= 3 && ratio >= 0.5);
}
