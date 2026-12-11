// Realms lore books: older-edition Forgotten Realms sourcebooks on the "Realms Lore" shelf
// (Calimport, Elves of Evermeet; scripts/books/build_books.py). They describe places and
// people the Realms Wiki also covers, and the group's rule is that where the two differ, the
// books win: their sections are shown ahead of the wiki's article, ranked ahead of wiki passages
// in Ask, and they answer single-fact questions before the wiki's info boxes do.
import { ftsQuery, query } from './db';
import { blocksFor, bookEntryHref, booksReady, type BookEntry, type BookInfo } from './books';
import { highlight, sentences, textOf } from './ask/highlight';

export const LORE_SHELF = 'Realms Lore';

let loreP: Promise<BookInfo[]> | null = null;
/** The lore books in the installed books pack (none until the pack has them and is unlocked). */
export function loreBooks(): Promise<BookInfo[]> {
  loreP ??= (async () => {
    if (!(await booksReady().catch(() => false))) return [];
    // straight from the database, not listBuiltInBooks()'s cache: that may predate a pack update
    return query<BookInfo>('books', 'SELECT id, title, short, shelf, edition, pages, ord FROM books WHERE shelf = ? ORDER BY ord', [LORE_SHELF]);
  })().catch(() => {
    loreP = null;
    return [];
  });
  return loreP.then((books) => {
    if (!books.length) loreP = null; // the books may be unlocked later
    return books;
  });
}
export const resetLoreCache = () => (loreP = null);

/** The book id of a "#/book/<id>/…" link, if that book is a lore book. */
export function loreBookOf(href: string, books: BookInfo[]): BookInfo | undefined {
  const id = href.match(/^#\/book\/([^/]+)\//)?.[1];
  return id ? books.find((b) => b.id === id) : undefined;
}

/** "The Yawning Portal", "Yawning Portal (inn)", "yawning portal" → "yawning portal". */
export const subjectKey = (t: string) =>
  t
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/['’`"]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');

export interface LoreHit {
  entry: BookEntry;
  book: BookInfo;
  href: string;
  label: string; // "Calim p. 23"
  exact: boolean; // the section is titled after the subject itself
}

// The subject each lore book is about as a whole, and the section that introduces it: a wiki
// article on that subject opens with this section, and single-fact questions about it search
// the whole book's sections on the attribute ("Population", "The Queen"), not only sections
// titled after the subject.
const BOOK_SUBJECTS: Record<string, { names: string[]; intro: string }> = {
  cal: { names: ['calimport'], intro: 'Calimport as a Whole' },
  eoe: { names: ['evermeet', 'evermeet island', 'green isle', 'elves of evermeet'], intro: 'The Land' },
};
const subjectBooks = (keys: string[], books: BookInfo[]) =>
  books.filter((b) => BOOK_SUBJECTS[b.id]?.names.some((n) => keys.includes(n)) || keys.includes(subjectKey(b.title)));

const COLS = 'e.id, e.book, e.anchor, e.title, e.kind, e.level, e.parent, e.path, e.page, e.start, e."end", e.summary, e.meta';
const parse = (r: any): BookEntry => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : null });

/**
 * Sections of the lore books about a subject: titled after it ("Blackstaff Tower"), or after it
 * plus a word or two ("Blackstaff Tower, The", "Khelben 'Blackstaff' Arunsun" for "Khelben
 * Arunsun"). `names` are the subject's names: a wiki article's title and its redirects.
 */
export async function loreFor(names: string[], limit = 4): Promise<LoreHit[]> {
  const books = await loreBooks();
  if (!books.length) return [];
  const keys = [...new Set(names.map(subjectKey).filter((k) => k.length >= 3))];
  if (!keys.length) return [];
  const inBooks = books.map(() => '?').join(',');
  const ids = books.map((b) => b.id);
  const found = new Map<number, LoreHit>();
  const overview = new Set<number>();
  for (const book of subjectBooks(keys, books)) {
    const intro = BOOK_SUBJECTS[book.id]?.intro;
    if (!intro) continue;
    const [r] = await query<any>('books', `SELECT ${COLS} FROM entries e WHERE e.book = ? AND e.title = ? ORDER BY e.start LIMIT 1`, [book.id, intro]).catch(() => []);
    if (!r) continue;
    const entry = parse(r);
    found.set(r.id, { entry, book, href: bookEntryHref(entry), label: `${book.short} p. ${entry.page}`, exact: true });
    overview.add(r.id);
  }
  for (const key of keys.slice(0, 12)) {
    const words = key.split(' ');
    const fts = ftsQuery(words.join(' ')).replace(/\*/g, '');
    if (!fts) continue;
    const rows = await query<any>(
      'books',
      `SELECT ${COLS} FROM fts JOIN entries e ON e.id = fts.rowid WHERE fts MATCH ? AND e.book IN (${inBooks}) LIMIT 60`,
      [`title: (${fts})`, ...ids],
    ).catch(() => []);
    for (const r of rows) {
      if (found.has(r.id)) continue;
      const tk = subjectKey(r.title);
      const tw = tk.split(' ');
      const exact = tk === key;
      // every word of the subject, in a title at most two words longer
      if (!exact && !(words.every((w) => tw.includes(w)) && tw.length <= words.length + 2)) continue;
      const book = books.find((b) => b.id === r.book)!;
      const entry = parse(r);
      found.set(r.id, { entry, book, href: bookEntryHref(entry), label: `${book.short} p. ${entry.page}`, exact });
    }
  }
  // exact titles first, then the bigger section (a chapter on the city before a sidebar), then book order
  return [...found.values()]
    .sort((a, z) => Number(overview.has(z.entry.id)) - Number(overview.has(a.entry.id)) || Number(z.exact) - Number(a.exact) || a.entry.level - z.entry.level || z.entry.end - z.entry.start - (a.entry.end - a.entry.start) || (a.book.ord ?? 0) - (z.book.ord ?? 0))
    .slice(0, limit);
}

/** The opening of a lore section, without its own heading (for showing it inline). */
export async function loreExcerpt(hit: LoreHit, maxBlocks = 6): Promise<{ html: string; more: boolean }> {
  const { book, start, end } = hit.entry;
  const blocks = await blocksFor(book, start, Math.min(end, start + maxBlocks + 1));
  const body = blocks[0]?.startsWith('<h') ? blocks.slice(1) : blocks;
  return { html: body.join('\n'), more: end - start > maxBlocks + 1 };
}

/** Keyword search over the lore books only (for the Realms search and Ask). */
export async function searchLore(q: string, limit = 12): Promise<LoreHit[]> {
  const books = await loreBooks();
  const fts = ftsQuery(q);
  if (!books.length || !fts) return [];
  const rows = await query<any>(
    'books',
    `SELECT ${COLS} FROM fts JOIN entries e ON e.id = fts.rowid WHERE fts MATCH ? AND e.book IN (${books.map(() => '?').join(',')})
     ORDER BY bm25(fts, 10.0, 1.0) LIMIT ?`,
    [fts, ...books.map((b) => b.id), limit],
  ).catch(() => []);
  return rows.map((r) => {
    const entry = parse(r);
    const book = books.find((b) => b.id === r.book)!;
    return { entry, book, href: bookEntryHref(entry), label: `${book.short} p. ${entry.page}`, exact: subjectKey(entry.title) === subjectKey(q) };
  });
}

// Words that say which sentence of a lore section answers a single-fact question ("Who rules
// Calimport?" → a sentence with "rule"/"pasha"), keyed like the attributes in ask/direct.ts.
const ATTR_WORDS: Record<string, RegExp> = {
  ruler: /\b(rul(e|es|ed|er|ers|ing)|lords?|king|queen|monarch|throne|crown|coronal|governs?|governed|sovereign|leaders?|leads|(syl-)?pashas?|sultans?|caliphs?|emirs?|vizier)\b/i,
  government: /\b(govern(s|ed|ment)?|rul(e|ed|es)|council|lords?)\b/i,
  capital: /\bcapital\b/i,
  population: /\b(population|inhabitants|residents|citizens|persons|census|people live|dwell)\b/i,
  founded: /\b(found(ed|ing)|built|established|raised)\b/i,
  location: /\b(lies|located|situated|stands|north|south|east|west|coast|shore)\b/i,
  home: /\b(lives?|dwells?|resides?|home|abode|tower|villa)\b/i,
  religion: /\b(worship(s|ped)?|temples?|faith|god(dess)?|deit(y|ies))\b/i,
  races: /\b(elves|humans|dwarves|halflings|gnomes|races?|peoples?)\b/i,
  race: /\b(elf|elven|human|dwarf|halfling|gnome|half-elf|drow|moon elf|sun elf|wild elf|sea elf)\b/i,
  class: /\b(wizard|mage|fighter|cleric|priest|priestess|thief|rogue|ranger|paladin|bard|druid)\b/i,
  title: /\b(titles?|known as|called|styled)\b/i,
  languages: /\b(speaks?|languages?|tongue)\b/i,
  size: /\b(miles?|acres?|leagues?|feet|size)\b/i,
  alignment: /\b(lawful|chaotic|neutral|good|evil|alignment)\b/i,
};
// What a sentence must also have to answer the attribute at all (a ruler's title and name, or
// "ruled by"; a number for a population): without it a book sentence that merely mentions a
// ruler doesn't override the wiki's info box.
const RULER_NAME = /\b(Queen|King|Syl-Pasha|Pasha|Lord|Lady|Coronal|Sultan|Caliph|Emir|Qysar|Emperor|Empress)\s+[A-Z][\p{L}’'-]+/u;
const ATTR_STRONG: Record<string, RegExp> = {
  ruler: new RegExp(`${RULER_NAME.source}|\\b(ruled by|rules (over |both )?|ruler of|reigns? over|governs)`, 'u'),
  government: /\b(ruled by|rules|governed by|council of|ruler)\b/i,
  population: /\b\d{1,3}(,\d{3})+|\b\d{4,}\b|\b(thousand|million)\b/i,
};
// Sections that are about the attribute itself, in a book about the subject ("Population").
const ATTR_HEAD: Record<string, RegExp> = {
  ruler: /\b(queen|king|ruler|rulers|government|syl-pasha|court|the crown)\b/i,
  government: /\b(government|law|court|council)\b/i,
  population: /\b(population|census|people)\b/i,
  religion: /\b(gods?|goddess|religion|faiths?|temples?)\b/i,
  races: /\b(people|inhabitants|races)\b/i,
};
// A section on the subject's ruler, titled with their title ("Syl-Pasha Ralan el Pesarkhal").
const RULER_SECTION = /^(Queen|King|Syl-Pasha|Coronal|Emperor|Empress|Caliph|Qysar)\s+\S/;
const TOC = /(\.\s?){4,}/; // contents pages: dot leaders
const STATS = /\b(AC|THAC0|MV|hp)\s?-?\d|\(\s*[LNC][EGN]\s|^\(/;

export interface LoreAnswer {
  html: string; // the deciding sentence, subject words in <b>
  title: string;
  href: string;
  source: string; // "Calimport p. 12"
}

const answerOf = (html: string, entry: BookEntry, book: BookInfo): LoreAnswer => ({
  html,
  title: entry.title,
  href: bookEntryHref(entry),
  source: `${book.title} p. ${entry.page}`,
});

/**
 * The lore books' answer to a single-fact question about `subject` ("Who rules Calimport?"):
 * the best sentence of the sections about it that has the attribute's words, or — with no
 * attribute ("Who is Khelben?") — the opening sentence of the section titled after it.
 * Null when the books don't really answer it (the wiki's answer then stands).
 */
export async function loreAnswer(subject: string[], attr: string | null, q: string): Promise<LoreAnswer | null> {
  const hits = await loreFor(subject, 3);
  if (!hits.length) return null;
  const want = attr ? ATTR_WORDS[attr] : null;
  if (attr && !want) return null;
  const keys = [...new Set(subject.map(subjectKey).filter((k) => k.length >= 3))];
  const books = subjectBooks(keys, await loreBooks());
  if (!want) {
    // the section titled after the subject (or after it plus a title: "Queen Amlaruil Moonflower")
    const top = hits.find((h) => h.exact && !BOOK_SUBJECTS[h.book.id]) || hits.find((h) => keys.some((k) => k.includes(' ')));
    if (!top) return null;
    const blocks = await blocksFor(top.entry.book, top.entry.start, Math.min(top.entry.end, top.entry.start + 8));
    for (const b of blocks) {
      if (b.startsWith('<h') || b.startsWith('<table')) continue;
      const first = sentences(textOf(b)).find((s) => s.length > 30 && !STATS.test(s) && !TOC.test(s));
      if (first) return answerOf(esc(first), top.entry, top.book);
    }
    return null;
  }
  // a book about the subject with a section on its ruler answers "who rules" outright
  if (attr === 'ruler' || attr === 'government') {
    for (const book of books) {
      const rows = await query<any>('books', `SELECT ${COLS} FROM entries e WHERE e.book = ? ORDER BY e.level, e.start`, [book.id]).catch(() => []);
      const r = rows.find((x) => RULER_SECTION.test(x.title));
      if (!r) continue;
      const entry = parse(r);
      const blocks = await blocksFor(book.id, entry.start, Math.min(entry.end, entry.start + 6));
      const text = blocks.filter((b) => !b.startsWith('<h')).map((b) => textOf(b).replace(/^\([^)]{0,40}\)\s*/, '')).join(' ');
      const s = sentences(text).find((x) => x.length > 25 && !STATS.test(x) && want!.test(x)) || sentences(text).find((x) => x.length > 25 && !STATS.test(x));
      return answerOf(`<b>${esc(entry.title.replace(/\s*\([^)]*\)\s*$/, ''))}</b>${s ? ` — ${esc(s)}` : ''}`, entry, book);
    }
  }
  // otherwise the best sentence: in the sections about the subject, and (in a book about the
  // subject) in its sections on the attribute
  const spans: { entry: BookEntry; book: BookInfo; n: number; bonus: number }[] = hits.map((h) => ({ entry: h.entry, book: h.book, n: 60, bonus: h.exact ? 2 : 0 }));
  const head = ATTR_HEAD[attr!];
  if (head) {
    for (const book of books) {
      const rows = await query<any>('books', `SELECT ${COLS} FROM entries e WHERE e.book = ?`, [book.id]).catch(() => []);
      for (const r of rows.filter((x) => head.test(x.title)).slice(0, 6)) spans.push({ entry: parse(r), book, n: 20, bonus: 3 });
    }
  }
  const subjWords = keys.flatMap((k) => k.split(' ')).filter((w) => w.length > 2);
  const strong = ATTR_STRONG[attr!];
  const seen = new Set<string>();
  let best: { s: string; score: number; entry: BookEntry; book: BookInfo } | null = null;
  for (const sp of spans) {
    const blocks = await blocksFor(sp.entry.book, sp.entry.start, Math.min(sp.entry.end, sp.entry.start + sp.n));
    blocks.forEach((b, i) => {
      if (b.startsWith('<h') || b.startsWith('<table')) return;
      const text = textOf(b);
      if (TOC.test(text)) return;
      const inBlock = subjWords.some((w) => text.toLowerCase().includes(w));
      for (const s of sentences(text)) {
        if (s.length < 25 || s.length > 400 || !want.test(s) || seen.has(s)) continue;
        seen.add(s);
        if (strong && !strong.test(s)) continue;
        const lower = s.toLowerCase();
        const subj = subjWords.filter((w) => lower.includes(w)).length;
        if (!subj && !inBlock && sp.bonus < 3) continue; // must be about the subject
        const score =
          subj * 2 + (inBlock ? 1 : 0) + sp.bonus + highlight(s, q, 400).score +
          (RULER_NAME.test(s) ? 2 : 0) -
          (/\b\d{3,4}\s*DR\b/.test(s) ? 3 : 0) - // a year: history, not how things stand
          (/^[a-z]/.test(s) ? 1 : 0) - i / 30 - s.length / 400;
        if (!best || score > best.score) best = { s, score, entry: sp.entry, book: sp.book };
      }
    });
  }
  if (!best) return null;
  const { s, entry, book } = best as { s: string; score: number; entry: BookEntry; book: BookInfo };
  return answerOf(esc(s).replace(new RegExp(want.source, 'gi'), (m) => `<b>${m}</b>`), entry, book);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
