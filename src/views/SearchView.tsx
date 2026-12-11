import { useEffect, useRef, useState } from 'react';
import { Icon, Notice, SourceBadge, useDebounced, useOnline } from '../components';
import { clearHistory, getHistory, HISTORY_EVENT } from '../lib/bookmarks';
import { BookHit, highlight, listBooks, searchBooks } from '../lib/library';
import { navigate, Route, wikiHref } from '../lib/router';
import { CATEGORY_LABEL } from '../lib/srd';
import { searchWikiBest, WikiSearchHit } from '../lib/wiki';
import { OfflineDataCard } from '../OfflineData';
import { useListNavigate, usePane } from '../lib/pane';
import { booksReady } from '../lib/books';
import { CatalogItem, searchRules } from '../lib/catalog';
import { CatalogRow } from './CategoryView';
import JumpTo from './JumpTo';
import { askDownloaded, prepareAsk } from '../lib/ask/engine';
import { loreBooks, searchLore, type LoreHit } from '../lib/lore';

type Scope = 'all' | 'rules' | 'books' | 'wiki';
const SCOPES: { id: Scope; label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'rules', label: 'Rules & books' },
  { id: 'wiki', label: 'Realms Wiki' },
  { id: 'books', label: 'Extra PDFs' },
];


export default function SearchView({ route }: { route: Route }) {
  const initialQ = route.query.get('q') || '';
  const scope = (route.query.get('in') as Scope) || 'all';
  const [q, setQ] = useState(initialQ);
  const dq = useDebounced(q, 160);
  const wq = useDebounced(q, 450);
  const online = useOnline();
  const inputRef = useRef<HTMLInputElement>(null);

  const [rules, setRules] = useState<CatalogItem[] | null>(null);
  const [books, setBooks] = useState<BookHit[] | null>(null);
  const [haveBooks, setHaveBooks] = useState(false);
  const [haveRulebooks, setHaveRulebooks] = useState(false);
  const [wiki, setWiki] = useState<WikiSearchHit[] | null>(null);
  const [wikiErr, setWikiErr] = useState<string | null>(null);
  const [wikiMode, setWikiMode] = useState<'offline' | 'live' | 'saved'>('live');
  const [lore, setLore] = useState<LoreHit[] | null>(null);
  const [loreIds, setLoreIds] = useState<Set<string>>(new Set());

  // Pick up queries that arrive via navigation (e.g. links to #/search?q=…).
  const routeQ = route.query.get('q') || '';
  useEffect(() => {
    setQ((cur) => (cur.trim() === routeQ ? cur : routeQ));
  }, [routeQ]);

  // keep URL in sync (replace, so typing doesn't flood history); in the left pane of the
  // two-pane layout only that pane's list changes, so the open entry stays
  const pane = usePane();
  useEffect(() => {
    const want = dq.trim();
    if (want !== (route.query.get('q') || '')) {
      const params = new URLSearchParams();
      if (want) params.set('q', want);
      if (scope !== 'all') params.set('in', scope);
      const s = params.toString();
      if (pane.embedded) pane.setList?.(`/search${s ? `?${s}` : ''}`);
      else window.history.replaceState(null, '', `#/search${s ? `?${s}` : ''}`);
    }
  }, [dq]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    listBooks().then((b) => setHaveBooks(b.length > 0));
    booksReady().then(setHaveRulebooks).catch(() => {});
    loreBooks().then((b) => setLoreIds(new Set(b.map((x) => x.id))));
    if (!initialQ && window.matchMedia('(min-width: 900px)').matches) inputRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let live = true;
    const query = dq.trim();
    if (!query) {
      setRules(null);
      setBooks(null);
      return;
    }
    searchRules(query, 80).then((r) => live && setRules(r)).catch(() => live && setRules([]));
    // the Realms lore books get their own group, above the wiki (they take priority over it)
    if (loreIds.size) searchLore(query, 40).then((r) => live && setLore(r));
    else setLore(null);
    if (haveBooks) searchBooks(query, { limit: 60 }).then((r) => live && setBooks(r));
    return () => {
      live = false;
    };
  }, [dq, haveBooks, haveRulebooks, loreIds]);

  useEffect(() => {
    const query = wq.trim();
    setWikiErr(null);
    if (!query || (scope !== 'all' && scope !== 'wiki')) {
      setWiki(null);
      return;
    }
    const ctrl = new AbortController();
    searchWikiBest(query, ctrl.signal)
      .then((r) => {
        setWiki(r.hits);
        setWikiMode(r.mode);
        if (r.error) setWikiErr(r.error);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [wq, scope, online]);

  const listNavigate = useListNavigate();
  const setScope = (s: Scope) => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (s !== 'all') params.set('in', s);
    listNavigate(`/search?${params}`);
  };

  const [history, setHistory] = useState(() => getHistory().slice(0, 12));
  const [confirmClear, setConfirmClear] = useState(false);
  // history from the user's other devices (iCloud sync) or another tab
  useEffect(() => {
    const on = () => setHistory(getHistory().slice(0, 12));
    window.addEventListener(HISTORY_EVENT, on);
    window.addEventListener('storage', on);
    return () => {
      window.removeEventListener(HISTORY_EVENT, on);
      window.removeEventListener('storage', on);
    };
  }, []);
  const query = dq.trim();
  const limit = (n: number) => (scope === 'all' ? n : 500);
  const bookOf = (href: string) => href.match(/^#\/book\/([^/]+)\//)?.[1] || '';
  // lore sections are listed with the Realms results below, not among the rules
  const ruleRows = loreIds.size && scope !== 'rules' ? rules?.filter((r) => !(r.kind === 'rule' && loreIds.has(bookOf(r.sources[0]?.href || '')))) : rules;

  return (
    <div className="page search-page">
      <div className="search-top">
        <div className="search-title-row">
          <h1 className="search-heading">3.5 Forgotten Realms Reference</h1>
          {/* phones have no sidebar, so About & Settings lives here */}
          <a className="settings-link" href="#/about" aria-label="About & Settings" title="About & Settings">
            <Icon name="settings" size={24} />
          </a>
        </div>
        <AskBox />
        <form
          className="searchbar"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            inputRef.current?.blur();
          }}
        >
          <Icon name="search" />
          <input
            ref={inputRef}
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Search spells, feats, monsters, Faerûn, your books…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search"
          />
          {q && (
            <button type="button" className="icon-btn" aria-label="Clear" onClick={() => (setQ(''), inputRef.current?.focus())}>
              <Icon name="close" size={18} />
            </button>
          )}
        </form>
        <div className="chips" role="tablist">
          {SCOPES.filter((s) => s.id !== 'books' || haveBooks).map((s) => (
            <button key={s.id} role="tab" aria-selected={scope === s.id} className={`chip ${scope === s.id ? 'active' : ''}`} onClick={() => setScope(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {!query && (
        <div className="home-blocks">
          <OfflineDataCard name="wiki" compact />
          <JumpTo />
          {history.length > 0 && (
            <section>
              <div className="section-head">
                <h2 className="section-title">Recently viewed</h2>
                {confirmClear ? (
                  <span className="clear-confirm">
                    <span className="muted">Clear all?</span>
                    <button
                      className="link-btn danger"
                      onClick={() => {
                        clearHistory();
                        setHistory([]);
                        setConfirmClear(false);
                      }}
                    >
                      Clear
                    </button>
                    <button className="link-btn" onClick={() => setConfirmClear(false)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button className="link-btn" onClick={() => setConfirmClear(true)}>
                    Clear history
                  </button>
                )}
              </div>
              <ul className="list">
                {history.map((h) => (
                  <li key={h.key}>
                    <a className="row" href={h.href}>
                      <SourceBadge source={h.source} />
                      <div className="row-main">
                        <div className="row-title">{h.title}</div>
                        {h.subtitle && <div className="row-sub">{h.subtitle}</div>}
                      </div>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {query && (scope === 'all' || scope === 'rules') && (
        <section className="results">
          <h2 className="section-title">
            Rules <span className="muted">· {haveRulebooks ? 'your books and the 3.5 SRD' : '3.5 SRD'}</span>
          </h2>
          {ruleRows === null && <p className="muted">Searching…</p>}
          {ruleRows && ruleRows.length === 0 && <p className="muted">No rules found for “{query}”.</p>}
          <ul className="list">
            {ruleRows?.slice(0, limit(12)).map((r) => (
              <li key={r.key}>
                <CatalogRow item={r} badge={r.kind === 'rule' ? 'Rules' : CATEGORY_LABEL[r.kind]} />
              </li>
            ))}
          </ul>
          {scope === 'all' && ruleRows && ruleRows.length > 12 && (
            <button className="more" onClick={() => setScope('rules')}>
              All {ruleRows.length >= 80 ? '80+' : ruleRows.length} rules results →
            </button>
          )}
        </section>
      )}

      {query && (scope === 'all' || scope === 'wiki') && lore && lore.length > 0 && (
        <section className="results">
          <h2 className="section-title">
            Your Realms books <span className="muted">· ahead of the wiki</span>
          </h2>
          <ul className="list">
            {lore.slice(0, limit(6)).map((h) => (
              <li key={h.entry.id}>
                <a className="row" href={h.href}>
                  <span className="cat cat-book">{h.book.short}</span>
                  <div className="row-main">
                    <div className="row-title">{h.entry.title}</div>
                    <div className="row-sub">
                      {[h.entry.parent, `${h.book.title} p. ${h.entry.page}`].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                </a>
              </li>
            ))}
          </ul>
          {scope === 'all' && lore.length > 6 && (
            <button className="more" onClick={() => setScope('wiki')}>
              More from your Realms books →
            </button>
          )}
        </section>
      )}

      {query && (scope === 'all' || scope === 'wiki') && (
        <section className="results">
          <h2 className="section-title">
            Forgotten Realms Wiki{' '}
            {wikiMode === 'offline' ? <span className="muted">· offline copy</span> : wikiMode === 'saved' ? <span className="muted">· searching articles saved on this device</span> : null}
          </h2>
          {wikiErr && <Notice kind="warn">{wikiErr} Showing articles saved on this device.</Notice>}
          {wiki === null && <p className="muted">Searching…</p>}
          {wiki && wiki.length === 0 && <p className="muted">No wiki articles found.</p>}
          <ul className="list">
            {wiki?.slice(0, limit(8)).map((h) => (
              <li key={h.title}>
                <a className="row" href={wikiHref(h.title)}>
                  <span className="cat cat-wiki">Wiki</span>
                  <div className="row-main">
                    <div className="row-title">{h.title}</div>
                    {h.snippet && <div className="row-sub" dangerouslySetInnerHTML={{ __html: h.snippet }} />}
                  </div>
                </a>
              </li>
            ))}
          </ul>
          {scope === 'all' && wiki && wiki.length > 8 && (
            <button className="more" onClick={() => setScope('wiki')}>
              More wiki results →
            </button>
          )}
        </section>
      )}

      {query && haveBooks && (scope === 'all' || scope === 'books') && (
        <section className="results">
          <h2 className="section-title">
            Extra PDFs <span className="muted">· on this device</span>
          </h2>
          {books && books.length === 0 && <p className="muted">No matches in your books.</p>}
          <ul className="list">
            {books?.slice(0, limit(6)).map((h) => (
              <li key={`${h.book.id}:${h.page}`}>
                <a className="row" href={`#/library/${h.book.id}?p=${h.page}&q=${encodeURIComponent(query)}`}>
                  <span className="cat cat-book">p. {h.page}</span>
                  <div className="row-main">
                    <div className="row-title">{h.book.title}</div>
                    <div className="row-sub" dangerouslySetInnerHTML={{ __html: highlight(h.snippet, query) }} />
                  </div>
                </a>
              </li>
            ))}
          </ul>
          {scope === 'all' && books && books.length > 6 && (
            <button className="more" onClick={() => setScope('books')}>
              All {books.length} book matches →
            </button>
          )}
        </section>
      )}
    </div>
  );
}

/** The separate natural-language box: sends the question to the Ask page. */
function AskBox() {
  const [text, setText] = useState('');
  return (
    <form
      className="searchbar askbox"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) navigate(`/ask?q=${encodeURIComponent(text.trim())}`);
      }}
    >
      <Icon name="ask" />
      <input
        type="search"
        enterKeyHint="go"
        placeholder="Ask a question… “what's the range of fireball?”"
        value={text}
        onFocus={() => void askDownloaded().then((ok) => void (ok && prepareAsk().catch(() => {})))}
        onChange={(e) => setText(e.target.value)} aria-label="Ask a question" />
      {text.trim() && (
        <button type="submit" className="btn primary ask-go">
          Ask
        </button>
      )}
    </form>
  );
}
