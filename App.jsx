// Barproof — App.jsx
//
// Whole app in one file, matching the pattern used on Life Flame and Closeout.
// All data logic lives in src/data/; this file is UI and navigation only.

import {
  useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore,
} from 'react';
import './App.css';

import {
  UNITS, METHODS, GLASSES, ICE, LABELS, RECIPE_SOURCE, normalizeRecipe,
  INGREDIENT_CATEGORIES,
} from './data/schema.js';
import { substitutesFor, subRatio } from './data/ingredients.js';
import { parseSpecText, splitSpecs, parseAmount } from './data/parse.js';
import { SEED_PREPS, scalePrep, PREP_SIZES } from './data/preps.js';
import {
  JUICE_ACIDITY, ACID_TARGETS, acidAdjustment, milkClarification,
  CARBONATION_TARGETS, carbonationPressure, carbonationDilution,
  FATS, fatWash, formatGrams, formatMl,
} from './data/techniques.js';
import {
  formatAmount, batchRecipe, specAbv, mlToOz, snapToPour, BATCH_PRESETS,
} from './data/units.js';
import {
  loadBook, saveBook, buildIndex, searchRecipes, upsertRecipe, deleteRecipe,
  revertToSeed, setNote, toggleFavorite, addCustomIngredient, exportBook,
  importBook, emptyBook, toggle86, clear86, blockedBy, blockedRecipes,
  toggleMenu, menuRecipes, resolvePreps, upsertPrep, deletePrep, revertPrepToSeed,
  createFolder, renameFolder, deleteFolder, toggleRecipeInFolder, foldersForRecipe,
  folderRecipes, buildAvailability, availabilityOf, toggleCarried, clearBarList,
  deleteCustomIngredient, markPrepMade, clearPrepBatch, prepFreshness,
  prepsNeedingAttention,
  eightySixHistory, clear86History, menuAsText,
  setIngredientPrice, clearIngredientPrice, recipeCost, suggestedPrice, ingredientsByUsage,
} from './data/book.js';
import { capacitorStorage } from './data/storage.js';
import { buzz, setHapticsEnabled, screenStayOn, screenMaySleep, keepAwakeSupported } from './data/device.js';
import { logEvent, logScreen, setUserShape, setAnalyticsEnabled, EVENTS } from './data/telemetry.js';
import {
  resolveEntitlement, buy, restore, fetchPrices, isBillingAvailable, grantsAccess,
  trialDaysFor, openSubscriptionManagement,
  isLocked, canAddRecipe, GATED, FREE_RECIPE_LIMIT, IS_TEST_UNLOCK, ENTITLEMENT,
  TEST_UNLOCK_EXPIRES, closedTestActive,
} from './data/premium.js';
import {
  subscribe as barSubscribe, getSnapshot as barSnapshot, isSharedActive,
  initBarSession, startBar, joinBarByCode, disconnect as barDisconnect,
  shared86, sharedClearBoard,
  sharedCarried, sharedCarriedMany, sharedClearCarried,
} from './data/barSession.js';
import { normalizeJoinCode } from './data/bar.js';
import { Share } from '@capacitor/share';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const BASE_TAGS = ['gin', 'whiskey', 'rum', 'tequila', 'mezcal', 'brandy', 'vodka', 'pisco', 'sherry'];

/** The spirit family shown beside a search result. */
function baseOf(recipe) {
  const hit = recipe.tags.find((t) => BASE_TAGS.includes(t));
  return hit || '';
}

function label(kind, value) {
  return LABELS[kind]?.[value] || value || '—';
}

/**
 * What the right-hand slot of a result row says.
 *
 * The row has one slot, not three, so this replaces the spirit family rather
 * than adding to it. When a drink is unmakeable, what is missing matters more
 * than knowing it is a gin drink.
 */
function availNote(avail, ingredientsById) {
  if (!avail || avail.state === 'ready') return null;
  const nameOf = (id) => ingredientsById[id]?.name || id;

  if (avail.state === 'sub') {
    const s = avail.swaps[0];
    const more = avail.swaps.length - 1;
    return {
      tone: 'sub',
      text: `sub ${nameOf(s.to)}${more > 0 ? ` +${more}` : ''}`,
    };
  }

  // Blocked. Lead with the thing that has no answer rather than the first
  // missing line, which might be the one you could have swapped.
  const dead = avail.swaps.filter((s) => !s.to).map((s) => s.from);
  const list = dead.length ? dead : avail.missing;
  const only86 = avail.missing86.length > 0 && avail.missingStock.length === 0;
  return {
    tone: only86 ? 'out' : 'nostock',
    text: `${only86 ? '86 ' : 'no '}${list.slice(0, 2).map(nameOf).join(', ')}${
      list.length > 2 ? '…' : ''
    }`,
  };
}

/**
 * Build banner for an unlocked test build.
 *
 * Deliberately impossible to miss. An override that ships unnoticed is the
 * failure this exists to prevent, so it sits above everything, on every
 * screen, in a colour nothing else uses — and it stays up after the fuse
 * blows, because a tester whose premium just vanished deserves to know why
 * rather than think the app broke.
 */
function TestBuildBanner() {
  if (!IS_TEST_UNLOCK) return null;
  const live = closedTestActive();
  const when = TEST_UNLOCK_EXPIRES
    ? TEST_UNLOCK_EXPIRES.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : null;
  return (
    <div className={`bp-testbar${live ? '' : ' is-dead'}`}>
      {live
        ? `TEST BUILD · PREMIUM UNLOCKED${when ? ` UNTIL ${when.toUpperCase()}` : ''}`
        : 'TEST BUILD · UNLOCK EXPIRED'}
    </div>
  );
}

/**
 * Settings entry, last item in the header.
 *
 * Sits to the right of whatever action a screen already has, so the order
 * across every tab is title, that screen's action, then settings — and the
 * settings button lands in the same spot every time regardless of what else
 * is up there.
 */
function MenuButton({ onClick }) {
  return (
    <button className="bp-topbar-menu" onClick={onClick} aria-label="Settings">
      ≡
    </button>
  );
}

/**
 * Ingredient field with its own suggestion list.
 *
 * This replaces `<input list="bp-ings">`. The native datalist popup is broken
 * in Android WebView: it renders detached from the page, so it lands on top of
 * whatever row happens to be below, and it is positioned against the viewport
 * rather than the document — scroll the form and the popup stays where it was,
 * floating over unrelated fields.
 *
 * Rendering the suggestions in normal flow fixes both. They push the rows below
 * down instead of covering them, and they scroll with everything else because
 * they are part of the same document.
 */
function IngredientField({ value, typed, ingredients, nameById, onChange, className }) {
  const [open, setOpen] = useState(false);
  const text = typed ?? nameById[value] ?? '';

  const matches = useMemo(() => {
    const s = text.trim().toLowerCase();
    if (!s) return [];
    // An exact hit means the field is already resolved — nothing to suggest.
    if (ingredients.some((i) => i.name.toLowerCase() === s)) return [];
    const starts = [];
    const contains = [];
    for (const i of ingredients) {
      const n = i.name.toLowerCase();
      if (n.startsWith(s)) starts.push(i);
      else if (n.includes(s) || (i.aliases || []).some((a) => a.toLowerCase().includes(s))) {
        contains.push(i);
      }
      if (starts.length >= 8) break;
    }
    return [...starts, ...contains].slice(0, 6);
  }, [text, ingredients]);

  return (
    <div className="bp-ing-field">
      <input
        className={className}
        placeholder="Ingredient"
        value={text}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setOpen(true);
          onChange({ typed: e.target.value, ingredientId: '' });
        }}
        onBlur={() => {
          // Delayed so a tap on a suggestion lands before the list unmounts.
          setTimeout(() => setOpen(false), 120);
        }}
      />
      {open && matches.length > 0 && (
        <div className="bp-ing-suggest">
          {matches.map((i) => (
            <button
              key={i.id}
              // pointerdown fires before blur, so the pick is never lost.
              onPointerDown={(e) => {
                e.preventDefault();
                onChange({ typed: undefined, ingredientId: i.id });
                setOpen(false);
              }}
            >
              {i.name}
              {i.isCustom && <span className="bp-spec-opt">yours</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** One row in Search, Browse, and anywhere else a recipe is listed. */
function ResultRow({ recipe, avail, ingredientsById, onClick, showBase = true }) {
  const note = availNote(avail, ingredientsById);
  const state = avail?.state || 'ready';
  return (
    <button
      className={`bp-result${state !== 'ready' ? ` is-${state}` : ''}`}
      onClick={onClick}
    >
      <span className="bp-result-name">{recipe.name}</span>
      {recipe.isFavorite && <span className="bp-result-star">★</span>}
      {note ? (
        <span className={`bp-result-base bp-avail bp-avail-${note.tone}`}>{note.text}</span>
      ) : (
        showBase && (
          /* `|| 'other'` to match Browse, which buckets an undefined base into
             OTHER. Without it the same drink showed a blank cell here and sat
             under OTHER there — one function, two different answers, and no
             way for somebody comparing the two screens to tell which was
             right. */
          <span className="bp-result-base">{baseOf(recipe) || 'other'}</span>
        )
      )}
    </button>
  );
}

/**
 * Amount entry that survives being typed into.
 *
 * A controlled `<input type="number">` cannot do this. Halfway through typing
 * "0.75" the field holds "0.", which is not a valid floating-point number, so
 * the browser reports an empty value, which parses to 0, which React writes
 * back — eating the decimal point. You end up entering 75 oz of gin.
 *
 * So: text input with a decimal keypad, raw string held locally, parsed on the
 * way out. parseAmount comes from parse.js so the editor and the spec importer
 * agree on what "3/4" means.
 */
function AmountInput({ value, onChange, className = 'bp-ing-amount' }) {
  const [raw, setRaw] = useState(() => (value || value === 0 ? String(value) : ''));
  const editing = useRef(false);

  // Follow the outside value only while the field is not being typed into.
  useEffect(() => {
    if (!editing.current) setRaw(value || value === 0 ? String(value) : '');
  }, [value]);

  return (
    <input
      className={className}
      type="text"
      inputMode="decimal"
      value={raw}
      onFocus={(e) => {
        editing.current = true;
        e.target.select();
      }}
      onChange={(e) => {
        const next = e.target.value.replace(/[^0-9./ ]/g, '');
        setRaw(next);
        const n = parseAmount(next);
        if (n !== null) onChange(n);
      }}
      onBlur={() => {
        editing.current = false;
        const n = parseAmount(raw);
        onChange(n === null ? 0 : n);
        setRaw(n === null ? '' : String(n));
      }}
    />
  );
}


// ---------------------------------------------------------------------------
// Swipe navigation
// ---------------------------------------------------------------------------

/**
 * Tab order, left to right. This is the single source of truth: the nav bar at
 * the bottom of App() is built from it, so a swipe and a tap can never disagree
 * about which screen sits to the left of which.
 */
// Settings is deliberately absent: it moved to a button in the header. It is
// the least-used destination in the app and was occupying a fifth of the
// thumb's best real estate.
const TAB_ORDER = ['search', 'browse', 'prep', 'board', 'menu'];

const TAB_LABELS = {
  search: 'Search',
  browse: 'Browse',
  prep: 'Prep',
  board: '86',
  menu: 'Menu',
};

// Tuned for a big phone held one-handed. A short flick counts; a slow drag that
// wandered vertically does not.
const SWIPE_MIN_X = 64;    // px travelled horizontally
const SWIPE_MAX_T = 700;   // ms — longer than this is a drag, not a flick
const SWIPE_RATIO = 1.6;   // horizontal travel must beat vertical by this much

/**
 * True when the touch started somewhere a horizontal drag already means
 * something else.
 *
 * Note what is deliberately *not* checked here: whether an ancestor can scroll
 * sideways. Nothing in App.css scrolls horizontally — the chip rows wrap — but
 * `.bp-body` is `overflow-y: auto`, which makes the browser compute `overflow-x`
 * as `auto` too. Any row that overflows its width would then look like a
 * scroller and silently disable swiping for that whole screen. Use
 * `data-noswipe` on an element if one ever genuinely needs the gesture.
 */
function gestureBlocked(target) {
  if (!target || !target.closest) return true;

  // Text fields own horizontal drags — that is cursor placement, not navigation.
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return true;

  // Explicit opt-out for anything added later that wants the gesture itself.
  if (target.closest('[data-noswipe]')) return true;

  // A sheet is open. Swiping would navigate the screen behind it.
  if (typeof document !== 'undefined' && document.querySelector('.bp-scrim')) return true;

  return false;
}

/**
 * Returns touch handlers that call `onSwipe('left' | 'right')`.
 * Direction is the direction the finger moved.
 */
function useSwipe(onSwipe) {
  const g = useRef(null);

  const onTouchStart = (e) => {
    if (e.touches.length !== 1 || gestureBlocked(e.target)) {
      g.current = null;
      return;
    }
    const t = e.touches[0];
    g.current = { x: t.clientX, y: t.clientY, at: Date.now(), dyMax: 0 };
  };

  const onTouchMove = (e) => {
    if (!g.current) return;
    if (e.touches.length !== 1) {
      g.current = null; // second finger down — probably a pinch
      return;
    }
    const dy = Math.abs(e.touches[0].clientY - g.current.y);
    if (dy > g.current.dyMax) g.current.dyMax = dy;
  };

  const onTouchEnd = (e) => {
    const start = g.current;
    g.current = null;
    if (!start) return;

    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;

    const dx = t.clientX - start.x;
    const dt = Date.now() - start.at;
    if (dt > SWIPE_MAX_T) return;
    if (Math.abs(dx) < SWIPE_MIN_X) return;
    // Compare against the furthest the finger ever strayed vertically, not just
    // where it ended up — a scroll that curls back would otherwise qualify.
    if (Math.abs(dx) < Math.max(start.dyMax, Math.abs(t.clientY - start.y)) * SWIPE_RATIO) return;

    onSwipe(dx < 0 ? 'left' : 'right');
  };

  const onTouchCancel = () => {
    g.current = null;
  };

  return { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel };
}

// ---------------------------------------------------------------------------
// Brand
// ---------------------------------------------------------------------------

/**
 * The jigger mark, drawn inline so it inherits colour and needs no asset load.
 * Strokes are heavier than the launcher icon: at 22px the fine version turns to
 * mush, so this is a deliberately coarser cut of the same drawing.
 */
function Mark({ size = 22 }) {
  return (
    <svg
      className="bp-mark"
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      aria-hidden="true"
      focusable="false"
    >
      <g fill="none" stroke="currentColor" strokeWidth="72" strokeLinejoin="round" strokeLinecap="round">
        <ellipse cx="512" cy="262" rx="204" ry="54" />
        <path d="M308 262 L466 512 H558 L716 262" />
        <path d="M466 512 L406 730 M558 512 L618 730" />
        <ellipse cx="512" cy="730" rx="106" ry="30" />
      </g>
    </svg>
  );
}

/** Header lockup. `title` replaces the wordmark on screens that have a name. */
function Brand({ title }) {
  return (
    <span className="bp-brand">
      <Mark />
      <span className={title ? 'bp-brand-title' : 'bp-brand-word'}>{title || 'Barproof'}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

export default function App() {
  const [book, setBook] = useState(null);
  const [isPremium, setIsPremium] = useState(false);
  // Which tier, not just whether. Settings can then say "Lifetime unlock" or
  // "Barproof Pro" rather than treating a subscriber and a lifetime buyer as
  // the same anonymous "unlocked" state.
  const [entitlement, setEntitlement] = useState(null);
  const [paywall, setPaywall] = useState(null); // the feature that triggered it
  const [stack, setStack] = useState([{ screen: 'search' }]);
  const view = stack[stack.length - 1];
  // Search text lives up here so it survives opening a drink and coming back.
  const [searchQ, setSearchQ] = useState('');
  // Always the current book, readable from a callback that has gone stale.
  const bookRef = useRef(null);
  // A fresh object every time so repeating a direction still re-triggers.
  const [slide, setSlide] = useState(null);

  // The shared bar. Lives outside React so bar.js can update it from a
  // Firestore listener without a provider wrapping the tree.
  const bar = useSyncExternalStore(barSubscribe, barSnapshot);
  // While connected, the bar's board REPLACES the local one everywhere —
  // availability, search ranking, the tab badge, all of it. The local board is
  // never read and never written until you disconnect, at which point it is
  // exactly as you left it.
  const sharedOn = isSharedActive();
  const effectiveOut = sharedOn ? bar.outOfStock : book?.outOfStock || [];
  // Same rule for the back bar list. It is more obviously a property of the
  // bar than the 86 board is — what a place stocks does not depend on who is
  // holding the phone — so a shared bar owning it is the point, not a
  // compromise.
  const effectiveNotCarried = sharedOn ? bar.notCarried : book?.notCarried || [];

  useEffect(() => {
    let alive = true;
    loadBook(capacitorStorage).then((b) => {
      if (!alive) return;
      bookRef.current = b;
      setBook(b);
      setHapticsEnabled(b.settings?.haptics !== false);
      setAnalyticsEnabled(b.settings?.analytics !== false);
      logEvent(EVENTS.APP_OPEN);
    });
    // Reconnect to a saved bar. No-op when unconfigured or never joined, so a
    // build without Firebase env values stays entirely local.
    initBarSession();
    // The store is the only record of entitlement — there's no server to ask.
    // resolveEntitlement calls back twice: once with the cached answer so the
    // app doesn't render locked while billing connects, then again if Play
    // gives a definitive answer. An unreachable store changes nothing.
    resolveEntitlement((p, state) => {
      if (!alive) return;
      setIsPremium(p);
      setEntitlement(state);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Screen-wake follows the setting, and is released whenever the app leaves
  // the foreground so it can't quietly drain the phone after shift.
  useEffect(() => {
    if (!book) return undefined;
    const on = book.settings?.keepAwake === true;
    if (on) screenStayOn();
    else screenMaySleep();
    return () => screenMaySleep();
    // Only the setting matters. Depending on `book` re-acquired the wake lock
    // on every keystroke that saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.settings?.keepAwake]);

  useEffect(() => {
    if (!book) return;
    setUserShape({ ownRecipes: (book.userRecipes || []).length, isPremium });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.userRecipes?.length, isPremium]);

  useEffect(() => {
    logScreen(view.screen);
  }, [view.screen]);

  // Drop the attribute once the animation has run, so an unrelated re-render
  // never leaves a stale direction sitting on the root.
  useEffect(() => {
    if (!slide) return undefined;
    const id = setTimeout(() => setSlide(null), 240);
    return () => clearTimeout(id);
  }, [slide]);

  // Persist on every change. The book is small enough that debouncing isn't
  // worth the complexity, but notes typing goes through a debounce below.
  //
  // `next` may be a function. Anything that writes on a delay — the notes
  // debounce is the only one today — must use that form, because the book it
  // captured when the timer was set is stale by the time the timer fires, and
  // committing it would roll back whatever happened in between.
  const commit = useCallback((next) => {
    const value = typeof next === 'function' ? next(bookRef.current) : next;
    bookRef.current = value;
    setBook(value);
    saveBook(capacitorStorage, value).catch((err) =>
      console.error('[barproof] save failed', err)
    );
  }, []);

  const index = useMemo(() => (book ? buildIndex(book) : null), [book]);

  // Recomputed whenever the bar list or the 86 board moves. Dormant — and
  // effectively free — until somebody actually switches something off.
  //
  // Built from `effectiveOut` rather than book.outOfStock. This one line is
  // what makes the whole app shared-aware: availability feeds Search ranking,
  // Browse and Detail, so pointing it at the bar's board means every screen
  // agrees about what can be poured. Doing this inside BoardScreen instead
  // would have left Search answering from the personal board while the 86
  // board answered from the bar's.
  const availability = useMemo(
    () =>
      book && index
        ? buildAvailability(
            { ...book, outOfStock: effectiveOut, notCarried: effectiveNotCarried },
            index
          )
        : null,
    [effectiveNotCarried, effectiveOut, index]
  );

  // Preps past their date, or within two days of it. Surfaced on the tab the
  // way the 86 count is, because a syrup that went off last Tuesday is only
  // useful information if you find out before you pour it.
  //
  // This MUST live above the `if (!book || !index)` return below. A hook after
  // a conditional return does not run on the first render, when book is still
  // null, but does on the second — the hook count changes between renders and
  // React throws. That is a black screen, not a warning.
  const prepAlert = useMemo(() => {
    if (!book || !isPremium) return 0;
    try {
      return prepsNeedingAttention(book, resolvePreps(book)).length;
    } catch {
      return 0;
    }
  }, [book, isPremium]);

  const push = (v) => setStack((s) => [...s, v]);
  const pop = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));

  // Tapping a tab animates in the same direction a swipe there would have, so
  // the two ways of moving feel like the same motion.
  const replaceTab = (screen) => {
    const from = TAB_ORDER.indexOf(view.screen);
    const to = TAB_ORDER.indexOf(screen);
    if (from !== -1 && to !== -1 && from !== to) {
      setSlide({ dir: to > from ? 'left' : 'right' });
    }
    setStack([{ screen }]);
  };

  /**
   * Run `fn` if the feature is unlocked, otherwise open the paywall. Every
   * gated entry point goes through this so there is exactly one place the
   * lock is decided.
   */
  const gate = (feature, fn) => {
    if (isLocked(feature, isPremium)) {
      logEvent(EVENTS.PAYWALL_VIEW, { feature });
      buzz('warn');
      setPaywall(feature);
      return;
    }
    fn();
  };

  /**
   * Every 86 in the app goes through here.
   *
   * This is the counterpart to `effectiveOut`, and the reason it exists is a
   * trap: screens used to write with `commit(toggle86(book, id))`. If a screen
   * were handed the shared board and did that, toggle86 would return a book
   * whose outOfStock is the BAR's list and commit would persist it straight
   * over local storage — silently destroying the local board we promised to
   * leave frozen. So reads and writes are split: screens read `out86` and call
   * `on86`, and never touch the board through `book`.
   *
   * History stays local either way. A shared bar syncs two fields and nothing
   * else, so "what keeps running out" remains this phone's own record.
   */
  const on86 = useCallback(
    (ingredientId) => {
      if (isSharedActive()) {
        const goingOut = !barSnapshot().outOfStock.includes(ingredientId);
        shared86(ingredientId, goingOut);
        // Mirror the log locally so the History screen keeps working while
        // connected. LOG_86_MAX in book.js is 400; kept in step by hand.
        if (goingOut) {
          commit((b) => ({
            ...b,
            log86: [...(b.log86 || []), { ing: ingredientId, at: Date.now() }].slice(-400),
            updatedAt: Date.now(),
          }));
        }
        return;
      }
      commit(toggle86(bookRef.current, ingredientId));
    },
    [commit]
  );

  /**
   * Switching an ingredient off, or a whole category at once.
   *
   * Same split as on86: screens never write the carried list through `book`,
   * because a screen handed the bar's list and committing a book derived from
   * it would overwrite the local one.
   */
  const onCarried = useCallback(
    (ingredientId, carried) => {
      if (isSharedActive()) {
        sharedCarried(ingredientId, carried);
        return;
      }
      commit(toggleCarried(bookRef.current, ingredientId));
    },
    [commit]
  );

  const onCarriedMany = useCallback(
    (ingredientIds, carried) => {
      if (isSharedActive()) {
        sharedCarriedMany(ingredientIds, carried);
        return;
      }
      let next = bookRef.current;
      for (const id of ingredientIds) {
        const isOff = (next.notCarried || []).includes(id);
        if (isOff === carried) next = toggleCarried(next, id);
      }
      commit(next);
    },
    [commit]
  );

  const onClearCarried = useCallback(() => {
    if (isSharedActive()) {
      sharedClearCarried();
      return;
    }
    commit(clearBarList(bookRef.current));
  }, [commit]);

  const onClear86 = useCallback(() => {
    if (isSharedActive()) {
      sharedClearBoard();
      return;
    }
    commit(clear86(bookRef.current));
  }, [commit]);

  // Editors are deliberately not swipe-backable: a half-typed spec is the last
  // thing that should be thrown away by a thumb that drifted sideways.
  const SWIPE_BACK_BLOCKED = ['edit', 'prepedit'];

  const swipe = useSwipe((dir) => {
    // On a pushed screen the gesture means back, and only back.
    if (stack.length > 1) {
      if (dir === 'right' && !SWIPE_BACK_BLOCKED.includes(view.screen)) {
        buzz('tap');
        setSlide({ dir: 'right' });
        pop();
      }
      return;
    }

    const i = TAB_ORDER.indexOf(view.screen);
    if (i === -1) return;
    const next = i + (dir === 'left' ? 1 : -1);
    // No wrap. Running off the end of the tab bar and landing back at the start
    // is disorienting when you are not looking at the screen.
    if (next < 0 || next >= TAB_ORDER.length) return;
    buzz('tap');
    setSlide({ dir });
    setStack([{ screen: TAB_ORDER[next] }]);
  });

  // Android hardware back. Registered here so every screen gets it for free.
  useEffect(() => {
    let remove;
    import('@capacitor/app')
      .then(({ App: CapApp }) =>
        CapApp.addListener('backButton', () => {
          setStack((s) => {
            if (s.length > 1) return s.slice(0, -1);
            CapApp.exitApp();
            return s;
          });
        })
      )
      .then((h) => {
        remove = h?.remove;
      })
      .catch(() => {});
    return () => remove?.();
  }, []);

  if (!book || !index) {
    return (
      <div className="bp-app">
        <div className="bp-empty">Loading your book…</div>
      </div>
    );
  }

  const unit = book.settings?.preferredUnit || UNITS.OZ;

  // Must stay below the `if (!book || !index)` guard above. Reading
  // book.outOfStock any earlier throws on the very first render, when book is
  // still null and the loading screen has not had its chance to return.
  const outCount = effectiveOut.length;

  if (!book.settings?.onboarded) {
    return (
      <div className="bp-app">
        <Onboarding
          onDone={() =>
            commit({ ...book, settings: { ...(book.settings || {}), onboarded: true } })
          }
        />
      </div>
    );
  }

  let content;
  switch (view.screen) {
    case 'detail':
      content = (
        <DetailScreen
          recipeId={view.recipeId}
          book={book}
          index={index}
          unit={unit}
          commit={commit}
          push={push}
          pop={pop}
          gate={gate}
          availability={availability}
          out86={effectiveOut}
          notCarried86={effectiveNotCarried}
        />
      );
      break;
    case 'import':
      content = (
        <ImportScreen
          book={book}
          index={index}
          commit={commit}
          pop={pop}
          isPremium={isPremium}
          onBlocked={() => setPaywall(GATED.UNLIMITED)}
        />
      );
      break;
    case 'bar':
      content = (
        <BarScreen
          book={book}
          index={index}
          commit={commit}
          pop={pop}
          notCarried86={effectiveNotCarried}
          onCarried={onCarried}
          onCarriedMany={onCarriedMany}
          onClearCarried={onClearCarried}
          shared={sharedOn}
        />
      );
      break;
    case 'sharedbar':
      content = (
        <SharedBarScreen
          book={book}
          bar={bar}
          pop={pop}
          isPremium={isPremium}
          openPaywall={() => setPaywall(GATED.SHARED)}
        />
      );
      break;
    case 'edit':
      content = (
        <EditScreen
          recipeId={view.recipeId}
          book={book}
          index={index}
          commit={commit}
          pop={pop}
          push={push}
          isPremium={isPremium}
          onBlocked={() => setPaywall(GATED.UNLIMITED)}
        />
      );
      break;
    case 'browse':
      content = (
        <BrowseScreen
          book={book}
          index={index}
          push={push}
          availability={availability}
          openSettings={() => push({ screen: 'settings' })}
        />
      );
      break;
    case 'board':
      content = (
        <BoardScreen
          book={book}
          index={index}
          commit={commit}
          push={push}
          pop={stack.length > 1 ? pop : undefined}
          availability={availability}
          openSettings={() => push({ screen: 'settings' })}
          out86={effectiveOut}
          on86={on86}
          onClear86={onClear86}
          bar={bar}
          notCarried86={effectiveNotCarried}
        />
      );
      break;
    case 'prep':
      content = (
        <PrepScreen
          book={book}
          unit={unit}
          gate={gate}
          isPremium={isPremium}
          push={push}
          commit={commit}
          openSettings={() => push({ screen: 'settings' })}
        />
      );
      break;
    case 'costs':
      content = <CostScreen book={book} index={index} commit={commit} pop={pop} />;
      break;
    case 'history':
      content = <HistoryScreen book={book} index={index} commit={commit} pop={pop} />;
      break;
    case 'techniques':
      content = <TechniquesScreen pop={pop} />;
      break;
    case 'prepedit':
      content = (
        <PrepEditScreen prepId={view.prepId} book={book} commit={commit} pop={pop} />
      );
      break;
    case 'menu':
      content = (
        <MenuScreen
          book={book}
          index={index}
          commit={commit}
          push={push}
          pop={stack.length > 1 ? pop : undefined}
          unit={unit}
          isPremium={isPremium}
          openPaywall={() => setPaywall(GATED.MENU)}
          openSettings={() => push({ screen: 'settings' })}
          out86={effectiveOut}
        />
      );
      break;
    case 'settings':
      content = (
        <SettingsScreen
          book={book}
          commit={commit}
          push={push}
          pop={pop}
          gate={gate}
          isPremium={isPremium}
          setIsPremium={setIsPremium}
          entitlement={entitlement}
          setEntitlement={setEntitlement}
          openPaywall={() => setPaywall(GATED.UNLIMITED)}
        />
      );
      break;
    case 'search':
    default:
      content = (
        <SearchScreen
          index={index}
          push={push}
          q={searchQ}
          setQ={setSearchQ}
          availability={availability}
          openSettings={() => push({ screen: 'settings' })}
        />
      );
  }

  const showTabs = ['search', 'browse', 'board', 'menu', 'prep'].includes(view.screen);

  return (
    <div className="bp-app" data-slide={slide?.dir} {...swipe}>
      <TestBuildBanner />
      {content}
      {paywall && (
        <Paywall
          feature={paywall}
          onClose={() => setPaywall(null)}
          onUnlocked={() => {
            setIsPremium(true);
            setPaywall(null);
          }}
        />
      )}
      {showTabs && (
        <nav className="bp-tabs">
          {TAB_ORDER.map((id) => (
            <button
              key={id}
              className={`${view.screen === id ? 'is-on' : ''}${
                (id === 'board' && outCount) || (id === 'prep' && prepAlert)
                  ? ' has-alert'
                  : ''
              }`}
              onClick={() => replaceTab(id)}
            >
              {id === 'board' && outCount
                ? `86·${outCount}`
                : id === 'prep' && prepAlert
                  ? `Prep·${prepAlert}`
                  : TAB_LABELS[id]}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Search — field at the bottom, results stacking upward from it
// ---------------------------------------------------------------------------

// Raised once per app launch. Coming back from a drink should not throw the
// keyboard up over the results you were reading.
let searchFocusedOnce = false;

function SearchScreen({ index, push, q, setQ, availability, openSettings }) {
  const inputRef = useRef(null);

  useEffect(() => {
    if (searchFocusedOnce) return;
    searchFocusedOnce = true;
    inputRef.current?.focus();
  }, []);

  const results = useMemo(() => {
    if (!q.trim()) {
      return index.recipes.filter((r) => r.isFavorite).slice(0, 12);
    }
    return searchRecipes(q, index, { limit: 30, availability });
  }, [q, index, availability]);

  // Best match sits at the bottom, nearest the thumb.
  const ordered = [...results].reverse();

  return (
    <div className="bp-search-screen">
      <div className="bp-brandbar">
        <Brand />
        <MenuButton onClick={openSettings} />
      </div>
      <div className="bp-results">
        {ordered.length === 0 ? (
          <div className="bp-empty">
            {q.trim() ? `Nothing matching "${q}".` : 'Star a few drinks and they will wait here.'}
          </div>
        ) : (
          ordered.map((r) => (
            <ResultRow
              key={r.id}
              recipe={r}
              avail={availabilityOf(availability, r.id)}
              ingredientsById={index.ingredientsById}
              onClick={() => push({ screen: 'detail', recipeId: r.id })}
            />
          ))
        )}
      </div>

      <div className="bp-searchbar">
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

function DetailScreen({
  recipeId, book, index, unit, commit, push, pop, gate, availability, out86,
  notCarried86,
}) {
  const recipe = index.recipesById[recipeId];
  const [sheet, setSheet] = useState(null); // 'batch' | { sub: ingredientId }
  // Above the `if (!recipe)` return further down — a hook below a conditional
  // return does not run on every render, and React throws when the count
  // changes. Seeded from the default; resets when the screen closes.
  const [viewUnit, setViewUnit] = useState(unit);
  const [notes, setNotes] = useState(recipe?.notes || '');
  const noteTimer = useRef(null);
  const pendingNote = useRef(null);

  // Only on arrival. Syncing from recipe.notes as well meant a save landing
  // mid-sentence rewound the textarea to the value from 600ms ago.
  useEffect(() => setViewUnit(unit), [unit]);

  useEffect(() => {
    setNotes(index.recipesById[recipeId]?.notes || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipeId]);

  // Leaving the screen inside the debounce window still saves the note.
  useEffect(
    () => () => {
      clearTimeout(noteTimer.current);
      if (pendingNote.current !== null) {
        const value = pendingNote.current;
        pendingNote.current = null;
        commit((b) => setNote(b, recipeId, value));
      }
    },
    [recipeId, commit]
  );

  // Deliberately keyed on the id alone. `recipe` is a fresh object after every
  // save, so depending on it logged a view on every star and every note write.
  useEffect(() => {
    const r = index.recipesById[recipeId];
    if (r) logEvent(EVENTS.RECIPE_VIEW, { source: r.source, method: r.method });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipeId]);

  if (!recipe) {
    return (
      <>
        <TopBar onBack={pop} title="Not found" />
        <div className="bp-empty">That drink is no longer in your book.</div>
      </>
    );
  }

  const onNotes = (value) => {
    setNotes(value);
    pendingNote.current = value;
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => {
      pendingNote.current = null;
      commit((b) => setNote(b, recipeId, value));
    }, 600);
  };

  const abv = specAbv(recipe, index.ingredientsById);
  const cost = recipeCost(recipe, book, index.ingredientsById);
  const target = book.settings?.targetPourCost || 20;
  const avail = availabilityOf(availability, recipeId);
  const isFork = recipe.source === RECIPE_SOURCE.USER && recipe.seedId;
  const filedIn = foldersForRecipe(book, recipeId);

  return (
    <>
      <TopBar
        onBack={pop}
        title={isFork ? 'Your version' : ''}
        action={{ text: 'Edit', onClick: () => push({ screen: 'edit', recipeId }) }}
      />

      <div className="bp-body">
        <div className="bp-detail-head">
          <h1 className="bp-title">{recipe.name}</h1>
          {isFork && <span className="bp-fork-flag">Edited from the original</span>}
          {(recipe.tags.length > 0 || filedIn.length > 0) && (
            <div className="bp-tags">
              {filedIn.map((f) => (
                <span className="bp-tag bp-tag-folder" key={f.id}>
                  {f.name}
                </span>
              ))}
              {recipe.tags.map((t) => (
                <span className="bp-tag" key={t}>
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>

        {avail.state !== 'ready' && (
          <div className={`bp-warn bp-avail-banner bp-avail-${avail.state}`}>
            {avail.state === 'sub' ? (
              <>
                You can still pour this.{' '}
                {avail.swaps
                  .map(
                    (s) =>
                      `${index.ingredientsById[s.from]?.name || s.from} → ${
                        index.ingredientsById[s.to]?.name || s.to
                      }`
                  )
                  .join(', ')}
                . Tap the line for amounts.
              </>
            ) : (
              <>
                Missing{' '}
                {avail.swaps
                  .filter((s) => !s.to)
                  .map((s) => index.ingredientsById[s.from]?.name || s.from)
                  .join(', ')}{' '}
                with nothing to swap in.
              </>
            )}
          </div>
        )}

        <div className="bp-group-head bp-spec-head">
          <span>Spec</span>
          <UnitToggle value={viewUnit} onChange={setViewUnit} />
        </div>

        <div className="bp-spec">
          {recipe.ingredients.map((line, i) => {
            const ing = index.ingredientsById[line.ingredientId];
            const isOut = out86.includes(line.ingredientId);
            const notHere = notCarried86.includes(line.ingredientId);
            return (
              <button
                key={`${line.ingredientId}-${i}`}
                className={`bp-spec-row${isOut ? ' is-out' : ''}${
                  notHere && !isOut ? ' is-nostock' : ''
                }`}
                onClick={() => setSheet({ sub: line.ingredientId })}
              >
                <span className="bp-spec-amount">
                  {formatAmount(line.amount, line.unit, viewUnit)}
                </span>
                <span className="bp-spec-name">
                  {ing?.name || line.ingredientId}
                  {line.note && <span className="bp-spec-note"> — {line.note}</span>}
                </span>
                {isOut && <span className="bp-spec-opt bp-bitters">86</span>}
                {notHere && !isOut && <span className="bp-spec-opt">not carried</span>}
                {line.optional && !isOut && !notHere && (
                  <span className="bp-spec-opt">opt</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="bp-facts">
          <div className="bp-fact">
            <span className="bp-fact-label">Method</span>
            <span className="bp-fact-value">{label('method', recipe.method)}</span>
          </div>
          <div className="bp-fact">
            <span className="bp-fact-label">Glass</span>
            <span className="bp-fact-value">{label('glass', recipe.glass)}</span>
          </div>
          <div className="bp-fact">
            <span className="bp-fact-label">Ice</span>
            <span className="bp-fact-value">{label('ice', recipe.ice)}</span>
          </div>
        </div>

        {/* Only when every pourable line has a price. A cost that quietly
            skipped the Chartreuse would look like an answer while being
            wrong, which is worse than showing nothing. */}
        {cost.complete && (
          <div className="bp-facts">
            <div className="bp-fact">
              <span className="bp-fact-label">Pour cost</span>
              <span className="bp-fact-value">${cost.cost.toFixed(2)}</span>
            </div>
            <div className="bp-fact">
              <span className="bp-fact-label">Menu price</span>
              <span className="bp-fact-value">
                ${suggestedPrice(cost.cost, target).toFixed(2)}
                {/* The target moves the number, so it has to stay visible —
                    otherwise two bartenders comparing phones get different
                    prices for the same drink with no explanation on screen. */}
                <small className="bp-fact-note">at {target}%</small>
              </span>
            </div>
          </div>
        )}

        {/* Always rendered, even when empty. Hiding the row made "this drink
            takes no garnish" and "nobody wrote one down" look identical, which
            matters most on your own imported specs — the ones most likely to
            be missing it. */}
        <div className="bp-block">
          <span className="bp-eyebrow">Garnish</span>
          <p className={recipe.garnish ? undefined : 'bp-dimmed'}>
            {recipe.garnish || 'None'}
          </p>
        </div>

        {recipe.steps && (
          <div className="bp-block">
            <span className="bp-eyebrow">Build</span>
            <p>{recipe.steps}</p>
          </div>
        )}

        <div className="bp-block">
          <span className="bp-eyebrow">Your notes</span>
          <textarea
            className="bp-notes-field"
            value={notes}
            onChange={(e) => onNotes(e.target.value)}
            placeholder="How you actually run it"
          />
        </div>

        <div className="bp-block">
          <span className="bp-eyebrow">
            {abv > 0 ? `≈${abv.toFixed(0)}% before dilution` : 'No-proof spec'}
          </span>
        </div>
      </div>

      <div className="bp-actions">
        <button
          className={recipe.isFavorite ? 'is-on' : ''}
          onClick={() => {
            buzz('tap');
            logEvent(EVENTS.RECIPE_STAR, { on: !recipe.isFavorite });
            commit(toggleFavorite(book, recipeId));
          }}
        >
          {recipe.isFavorite ? '★ Starred' : '☆ Star'}
        </button>
        <button
          onClick={() =>
            gate(GATED.BATCH, () => {
              buzz('tap');
              logEvent(EVENTS.BATCH_OPEN, { method: recipe.method });
              setSheet('batch');
            })
          }
        >
          Batch
        </button>
        <button
          onClick={() => {
            // Without the guard an empty spec sets {sub: undefined}, which
            // renders nothing and leaves the sheet stuck open behind no scrim.
            const first = recipe.ingredients[0]?.ingredientId;
            if (!first) {
              buzz('warn');
              return;
            }
            buzz('tap');
            logEvent(EVENTS.SUBS_OPEN);
            setSheet({ sub: first });
          }}
        >
          Subs
        </button>
        <button
          className={filedIn.length ? 'is-on' : ''}
          onClick={() => {
            buzz('tap');
            setSheet('folders');
          }}
        >
          {filedIn.length ? `Filed · ${filedIn.length}` : 'File'}
        </button>
      </div>

      {sheet === 'batch' && (
        <BatchSheet recipe={recipe} index={index} onClose={() => setSheet(null)} />
      )}
      {sheet === 'folders' && (
        <FolderSheet
          book={book}
          recipeId={recipeId}
          commit={commit}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet && sheet.sub && (
        <SubSheet
          ingredientId={sheet.sub}
          recipe={recipe}
          index={index}
          unit={unit}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  );
}

function TopBar({ onBack, title, action }) {
  return (
    <div className="bp-topbar">
      <button className="bp-back" onClick={onBack}>
        ‹
      </button>
      <span className="bp-topbar-title">
        <Brand title={title} />
      </span>
      {action && (
        <button className="bp-topbar-action" onClick={action.onClick}>
          {action.text}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Batch sheet
// ---------------------------------------------------------------------------

function BatchSheet({ recipe, index, onClose }) {
  const [targetMl, setTargetMl] = useState(1000);
  const [finished, setFinished] = useState(true);
  // Batching happens with a graduated cylinder, so this defaults to ml even when
  // the rest of the app is set to oz. 13.53 oz is not a measurement anyone takes.
  const [batchUnit, setBatchUnit] = useState(UNITS.ML);

  const result = useMemo(
    () =>
      batchRecipe(recipe, {
        targetMl,
        includeDilution: finished,
        ingredientsById: index.ingredientsById,
      }),
    [recipe, targetMl, finished, index]
  );

  const show = (ml) =>
    batchUnit === UNITS.ML ? `${Math.round(ml)} ml` : `${mlToOz(ml).toFixed(1)} oz`;

  return (
    <>
      <div className="bp-scrim" onClick={onClose} />
      <div className="bp-sheet">
        <div className="bp-sheet-head">
          <h2 className="bp-title-sm">Batch — {recipe.name}</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="bp-mode">
              <button
                className={batchUnit === UNITS.ML ? 'is-on' : ''}
                onClick={() => setBatchUnit(UNITS.ML)}
              >
                ml
              </button>
              <button
                className={batchUnit === UNITS.OZ ? 'is-on' : ''}
                onClick={() => setBatchUnit(UNITS.OZ)}
              >
                oz
              </button>
            </div>
            <button className="bp-topbar-action" onClick={onClose}>
              Done
            </button>
          </div>
        </div>

        <div className="bp-sheet-body">
          <div className="bp-toggle">
            <button className={finished ? 'is-on' : ''} onClick={() => setFinished(true)}>
              Bottle it
              <br />
              <small>water mixed in</small>
            </button>
            <button className={!finished ? 'is-on' : ''} onClick={() => setFinished(false)}>
              Shake to order
              <br />
              <small>water kept out</small>
            </button>
          </div>

          <div className="bp-chiprow">
            {BATCH_PRESETS.map((p) => (
              <button
                key={p.label}
                className={`bp-chip${Math.abs(targetMl - p.ml) < 1 ? ' is-on' : ''}`}
                onClick={() => {
                  buzz('tap');
                  logEvent(EVENTS.BATCH_SIZE, { ml: Math.round(p.ml) });
                  setTargetMl(p.ml);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="bp-readout">
            <div>
              <span className="bp-fact-label">Yields</span>
              <b>{result.servings.toFixed(1)}</b>
            </div>
            <div>
              <span className="bp-fact-label">Finished ABV</span>
              <b>{result.abv.toFixed(1)}%</b>
            </div>
            <div>
              <span className="bp-fact-label">Dilution</span>
              <b>{Math.round(result.dilution * 100)}%</b>
            </div>
          </div>

          <div className="bp-spec">
            {result.lines.map((l, i) => (
              <div className="bp-spec-row" key={`${l.ingredientId}-${i}`}>
                <span className="bp-spec-amount">{show(l.ml)}</span>
                <span className="bp-spec-name">
                  {index.ingredientsById[l.ingredientId]?.name || l.ingredientId}
                  {l.note && <span className="bp-spec-note"> — {l.note}</span>}
                </span>
                {l.optional && <span className="bp-spec-opt">opt</span>}
              </div>
            ))}
            <div className="bp-spec-row">
              <span className="bp-spec-amount bp-water">{show(result.waterMl)}</span>
              <span className="bp-spec-name">
                Water
                <span className="bp-spec-note">
                  {finished ? ' — already counted in the total' : ' — add per drink, not to the batch'}
                </span>
              </span>
            </div>
          </div>

          {result.excludedLines.length > 0 && (
            <div className="bp-warn">
              Not scaled: {result.excludedLines
                .map((l) => index.ingredientsById[l.ingredientId]?.name || l.ingredientId)
                .join(', ')}
              . Add these per drink.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Substitution sheet
// ---------------------------------------------------------------------------

function SubSheet({ ingredientId, recipe, index, unit, onClose }) {
  const target = index.ingredientsById[ingredientId];
  const line = recipe.ingredients.find((l) => l.ingredientId === ingredientId);
  const subs = useMemo(
    () => substitutesFor(ingredientId, index.ingredients).slice(0, 10),
    [ingredientId, index]
  );

  if (!target) return null;

  const CLOSENESS = ['Direct swap', 'Works in reverse', 'Same family'];

  return (
    <>
      <div className="bp-scrim" onClick={onClose} />
      <div className="bp-sheet">
        <div className="bp-sheet-head">
          <div>
            <span className="bp-eyebrow">86 the</span>
            <h2 className="bp-title-sm">{target.name}</h2>
          </div>
          <button className="bp-topbar-action" onClick={onClose}>
            Done
          </button>
        </div>

        <div className="bp-sheet-body">
          {subs.length === 0 && <div className="bp-empty">Nothing close enough to suggest.</div>}
          {subs.map(({ ingredient, closeness }) => {
            const ratio = subRatio(target, ingredient);
            const raw = line ? line.amount * ratio : null;
            const newAmount =
              raw !== null && line.unit === UNITS.OZ ? snapToPour(raw) : raw;
            return (
              <div className="bp-sub" key={ingredient.id}>
                <span className="bp-spec-name">{ingredient.name}</span>
                {newAmount !== null && (
                  <span className="bp-sub-ratio">
                    {formatAmount(newAmount, line.unit, unit)}
                  </span>
                )}
                <span className="bp-sub-close">{CLOSENESS[closeness]}</span>
              </div>
            );
          })}
          <div className="bp-warn">
            Amounts are scaled by strength alone. Taste before you send it — sweetness and
            bitterness do not track proof.
          </div>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

const BLANK = () =>
  normalizeRecipe({
    id: '',
    name: '',
    source: RECIPE_SOURCE.USER,
    ingredients: [{ ingredientId: '', amount: 2, unit: UNITS.OZ }],
    method: METHODS.SHAKE,
    glass: GLASSES.COUPE,
    ice: ICE.NONE,
    tags: [],
  });

function EditScreen({ recipeId, book, index, commit, pop, isPremium, onBlocked }) {
  const original = recipeId ? index.recipesById[recipeId] : null;
  const [draft, setDraft] = useState(() => (original ? { ...original } : BLANK()));
  const [nameByIngId] = useState(() => {
    const m = {};
    for (const i of index.ingredients) m[i.id] = i.name;
    return m;
  });

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));

  const setLine = (i, patch) =>
    setDraft((d) => ({
      ...d,
      ingredients: d.ingredients.map((l, j) => (j === i ? { ...l, ...patch } : l)),
    }));

  const addLine = () =>
    setDraft((d) => ({
      ...d,
      ingredients: [...d.ingredients, { ingredientId: '', amount: 0.75, unit: UNITS.OZ }],
    }));

  const removeLine = (i) =>
    setDraft((d) => ({ ...d, ingredients: d.ingredients.filter((_, j) => j !== i) }));

  const save = () => {
    let working = book;
    const lines = [];

    for (const line of draft.ingredients) {
      const typed = (line._typed ?? nameByIngId[line.ingredientId] ?? '').trim();
      if (!typed) continue;

      // Match an existing ingredient by name or alias before creating a new one.
      const match = index.ingredients.find(
        (i) =>
          i.name.toLowerCase() === typed.toLowerCase() ||
          (i.aliases || []).some((a) => a.toLowerCase() === typed.toLowerCase())
      );

      if (match) {
        lines.push({ ...line, ingredientId: match.id, _typed: undefined });
      } else {
        const res = addCustomIngredient(working, { name: typed, category: 'other', abv: 0 });
        working = res.book;
        lines.push({ ...line, ingredientId: res.ingredient.id, _typed: undefined });
      }
    }

    if (!draft.name.trim() || lines.length === 0) return;

    // Editing something you already own is always allowed; the limit is on how
    // many of your own drinks the free tier holds.
    const isNew = !recipeId || original?.source === RECIPE_SOURCE.SEED;
    if (isNew && !canAddRecipe((book.userRecipes || []).length, isPremium)) {
      buzz('warn');
      onBlocked?.();
      return;
    }

    const { book: next } = upsertRecipe(working, { ...draft, ingredients: lines });
    buzz('commit');
    logEvent(original?.source === RECIPE_SOURCE.SEED ? EVENTS.RECIPE_FORK : EVENTS.RECIPE_CREATE);
    commit(next);
    pop();
  };

  const remove = () => {
    if (!recipeId) return;
    buzz('warn');
    commit(deleteRecipe(book, recipeId));
    pop();
    pop();
  };

  const revert = () => {
    buzz('warn');
    commit(revertToSeed(book, recipeId));
    pop();
    pop();
  };

  const isFork = original?.source === RECIPE_SOURCE.USER && original?.seedId;
  const willFork = original?.source === RECIPE_SOURCE.SEED;

  return (
    <>
      <TopBar
        onBack={pop}
        title={recipeId ? 'Edit' : 'New drink'}
        action={{ text: 'Save', onClick: save }}
      />

      <div className="bp-body bp-body-safe">
        {willFork && (
          <div className="bp-warn">
            Saving keeps your version and leaves the original untouched. You can go back to it
            any time.
          </div>
        )}

        <div className="bp-field">
          <label>Name</label>
          <input value={draft.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
        </div>

        <span className="bp-group-head">Spec</span>
        {draft.ingredients.map((line, i) => (
          <div className="bp-ing-row" key={i}>
            <AmountInput
              value={line.amount}
              onChange={(amount) => setLine(i, { amount })}
            />
            <select
              className="bp-ing-unit"
              value={line.unit}
              onChange={(e) => setLine(i, { unit: e.target.value })}
            >
              {Object.values(UNITS).map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
            <IngredientField
              className="bp-ing-name"
              value={line.ingredientId}
              typed={line._typed}
              ingredients={index.ingredients}
              nameById={nameByIngId}
              onChange={(patch) => setLine(i, { _typed: patch.typed, ingredientId: patch.ingredientId })}
            />
            <button className="bp-x" onClick={() => removeLine(i)}>
              ×
            </button>
          </div>
        ))}
        <button className="bp-addrow" onClick={addLine}>
          + Add line
        </button>

        <div className="bp-field">
          <label>Method</label>
          <select value={draft.method} onChange={(e) => set({ method: e.target.value })}>
            {Object.values(METHODS).map((m) => (
              <option key={m} value={m}>
                {label('method', m)}
              </option>
            ))}
          </select>
        </div>

        <div className="bp-field">
          <label>Glass</label>
          <select value={draft.glass} onChange={(e) => set({ glass: e.target.value })}>
            {Object.values(GLASSES).map((g) => (
              <option key={g} value={g}>
                {label('glass', g)}
              </option>
            ))}
          </select>
        </div>

        <div className="bp-field">
          <label>Ice</label>
          <select value={draft.ice} onChange={(e) => set({ ice: e.target.value })}>
            {Object.values(ICE).map((ic) => (
              <option key={ic} value={ic}>
                {label('ice', ic)}
              </option>
            ))}
          </select>
        </div>

        <div className="bp-field">
          <label>Garnish</label>
          <input
            value={draft.garnish ?? ''}
            onChange={(e) => set({ garnish: e.target.value })}
          />
        </div>

        <div className="bp-field">
          <label>Build</label>
          <textarea
            rows={4}
            value={draft.steps ?? ''}
            onChange={(e) => set({ steps: e.target.value })}
          />
        </div>

        <div className="bp-field">
          <label>Tags — comma separated</label>
          <input
            value={(draft.tags || []).join(', ')}
            onChange={(e) =>
              set({
                tags: e.target.value
                  .split(',')
                  .map((t) => t.trim().toLowerCase())
                  .filter(Boolean),
              })
            }
          />
        </div>

        {isFork && (
          <button className="bp-setting bp-danger" onClick={revert}>
            Go back to the original
          </button>
        )}
        {recipeId && (
          <button className="bp-setting bp-danger" onClick={remove}>
            Remove from my book
          </button>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Browse
// ---------------------------------------------------------------------------

function BrowseScreen({ book, index, push, availability, openSettings }) {
  const [group, setGroup] = useState('base');
  const [q, setQ] = useState('');
  // Independent toggles rather than one exclusive mode: "starred gin drinks I
  // can actually pour" is a real question and three separate chips answer it.
  const [onlyMakeable, setOnlyMakeable] = useState(false);
  const [onlyStarred, setOnlyStarred] = useState(false);
  const [onlyMine, setOnlyMine] = useState(false);
  const [open, setOpen] = useState(() => new Set());

  const searching = q.trim().length > 0;
  const filtering = onlyMakeable || onlyStarred || onlyMine;

  // Filter first, then group, so the counts in each header describe what you
  // are actually looking at rather than the unfiltered library.
  const pool = useMemo(() => {
    const s = q.trim().toLowerCase();
    return index.recipes.filter((r) => {
      if (onlyStarred && !r.isFavorite) return false;
      if (onlyMine && r.source !== RECIPE_SOURCE.USER) return false;
      if (onlyMakeable && availabilityOf(availability, r.id).state === 'blocked') return false;
      if (s && !(index.searchText[r.id] || '').includes(s)) return false;
      return true;
    });
  }, [index, q, onlyStarred, onlyMine, onlyMakeable, availability]);

  const groups = useMemo(() => {
    if (group === 'folder') {
      // Folders keep the user's own order and are listed even when empty —
      // an empty folder you just made should not silently vanish. Under a
      // filter they are dropped once emptied, since the emptiness is ours.
      const ids = new Set(pool.map((r) => r.id));
      return (book.folders || [])
        .map((f) => [
          f.id,
          f.name,
          folderRecipes(f, index)
            .filter((r) => ids.has(r.id))
            .sort((a, b) => a.name.localeCompare(b.name)),
        ])
        .filter(([, , list]) => list.length > 0 || !(searching || filtering));
    }

    const out = new Map();
    const add = (key, r) => {
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(r);
    };

    for (const r of pool) {
      if (group === 'base') add(baseOf(r) || 'other', r);
      else if (group === 'method') add(r.method, r);
      else if (group === 'glass') add(r.glass, r);
      // Tags put a drink in several sections at once, which is the point of
      // grouping by them — a Bitter Mai Tai is both tiki and modern.
      else if (group === 'tag') for (const t of r.tags || []) add(t, r);
      else add(r.isFavorite ? 'starred' : 'everything else', r);
    }

    for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name));

    const entries = [...out.entries()];
    if (group === 'fav') {
      // Size-ordering put "everything else" above "starred", which is the one
      // thing you tapped the Starred chip to see.
      entries.sort((a, b) => (a[0] === 'starred' ? -1 : b[0] === 'starred' ? 1 : 0));
    } else {
      entries.sort((a, b) => b[1].length - a[1].length);
    }
    return entries.map(([key, list]) => [key, key, list]);
  }, [index, group, book, pool, searching, filtering]);

  // Open the biggest section when the grouping changes, so switching chips
  // lands on content rather than a wall of closed headers.
  useEffect(() => {
    setOpen(new Set());
  }, [group]);

  const headingFor = (key) =>
    group === 'method'
      ? label('method', key)
      : group === 'glass'
        ? label('glass', key)
        : key;

  const total = pool.length;

  return (
    <>
      <div className="bp-topbar">
        <span className="bp-topbar-title">
          <Brand title="Browse" />
        </span>
        <button
          className="bp-topbar-action"
          onClick={() => {
            buzz('tap');
            push({ screen: 'edit', recipeId: null });
          }}
        >
          + New
        </button>
        <MenuButton onClick={openSettings} />
      </div>

      <div className="bp-chiprow">
        {[
          ['base', 'By spirit'],
          ['method', 'By method'],
          ['glass', 'By glass'],
          ['tag', 'By tag'],
          ['folder', 'Folders'],
          // Not just "Starred" — the filter chip below already carries that
          // name, and two controls labelled the same doing different things
          // is worse than one slightly longer label.
          ['fav', 'Starred first'],
        ].map(([id, text]) => (
          <button
            key={id}
            className={`bp-chip${group === id ? ' is-on' : ''}`}
            onClick={() => setGroup(id)}
          >
            {text}
          </button>
        ))}
      </div>

      <div className="bp-chiprow bp-filterrow">
        {/* Only offered once it would do something — with no bar list set and
            nothing 86'd, every drink is makeable and the chip is a lie. */}
        {availability?.active && (
          <button
            className={`bp-chip${onlyMakeable ? ' is-on' : ''}`}
            onClick={() => setOnlyMakeable((v) => !v)}
          >
            Can make
          </button>
        )}
        <button
          className={`bp-chip${onlyStarred ? ' is-on' : ''}`}
          onClick={() => setOnlyStarred((v) => !v)}
        >
          ★ Starred
        </button>
        <button
          className={`bp-chip${onlyMine ? ' is-on' : ''}`}
          onClick={() => setOnlyMine((v) => !v)}
        >
          Mine
        </button>
        {(filtering || searching) && (
          <span className="bp-filter-count">
            {total} of {index.recipes.length}
          </span>
        )}
      </div>

      <div className="bp-body">
        {group === 'folder' && groups.length === 0 && (
          <div className="bp-empty">
            No folders yet. Open any drink and tap File to make one.
          </div>
        )}

        {group !== 'folder' && groups.length === 0 && (
          <div className="bp-empty">
            Nothing matches. Try clearing a filter.
          </div>
        )}

        {groups.map(([key, heading, list]) => {
          // A search should show its hits without making you open sections.
          const isOpen = searching || open.has(key);
          return (
            <section key={key}>
              <button
                className="bp-group-head bp-group-toggle"
                onClick={() => {
                  setOpen((prev) => {
                    const next = new Set(prev);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  });
                }}
              >
                <span className={`bp-chev${isOpen ? ' is-open' : ''}`}>›</span>
                {headingFor(heading)}
                <span className="bp-bar-count">{list.length}</span>
              </button>

              {isOpen &&
                list.map((r) => (
                  <ResultRow
                    key={r.id}
                    recipe={r}
                    avail={availabilityOf(availability, r.id)}
                    ingredientsById={index.ingredientsById}
                    showBase={false}
                    onClick={() => push({ screen: 'detail', recipeId: r.id })}
                  />
                ))}
            </section>
          );
        })}
      </div>

      <div className="bp-searchbar">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter these drinks"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function SettingsScreen({
  book, commit, push, pop, gate, isPremium, setIsPremium, openPaywall,
  entitlement, setEntitlement,
}) {
  // Subscribed here rather than threaded down as a prop. Settings already
  // takes ten of them, and the store is global anyway.
  const sharedBar = useSyncExternalStore(barSubscribe, barSnapshot);
  const barConfigured = sharedBar.configured;
  const [pane, setPane] = useState(null); // 'export' | 'import'
  const [payload, setPayload] = useState('');
  const [status, setStatus] = useState('');
  // Guards against a double-tap firing two concurrent restore queries.
  const [restoring, setRestoring] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  // Reported by the plugin. Not used to hide the setting — a toggle that only
  // appears on some builds is worse than one that explains itself.
  const [wakeOk, setWakeOk] = useState(true);

  useEffect(() => {
    keepAwakeSupported().then(setWakeOk);
  }, []);

  const setFlag = (key, value) => {
    commit({ ...book, settings: { ...(book.settings || {}), [key]: value } });
    if (key === 'haptics') setHapticsEnabled(value);
    if (key === 'analytics') setAnalyticsEnabled(value);
  };

  const unit = book.settings?.preferredUnit || UNITS.OZ;

  const setUnit = (u) =>
    commit({ ...book, settings: { ...(book.settings || {}), preferredUnit: u } });

  const openExport = () => {
    logEvent(EVENTS.EXPORT_RUN, { recipes: (book.userRecipes || []).length });
    setPayload(exportBook(book));
    setStatus('');
    setPane('export');
  };

  const runImport = (mode) => {
    const res = importBook(payload, book, mode);
    if (!res.ok) {
      setStatus(res.errors?.[0] || 'That file could not be read.');
      return;
    }
    commit(res.book);
    setStatus(`Brought in ${res.imported} drinks.`);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(payload);
      setStatus('Copied. Paste it somewhere safe.');
    } catch {
      setStatus('Copy failed — select the text and copy it by hand.');
    }
  };

  const counts = {
    mine: (book.userRecipes || []).length,
    custom: (book.customIngredients || []).length,
  };

  return (
    <>
      <div className="bp-topbar">
        <button className="bp-back" onClick={pop}>
          ‹
        </button>
        <span className="bp-topbar-title">
          <Brand title="Settings" />
        </span>
      </div>

      <div className="bp-body">
        {!isPremium && (
          <button className="bp-setting" onClick={openPaywall}>
            <div>
              Unlock Barproof
              <small>Batch, prep, menu mode, backups, unlimited drinks of your own</small>
            </div>
            <span className="bp-eyebrow bp-brass">Unlock</span>
          </button>
        )}

        {isPremium && (
          <div className="bp-setting">
            <div>
              Unlocked
              <small>
                {IS_TEST_UNLOCK
                  ? closedTestActive()
                    ? `Test build override — not a real purchase. Expires ${
                        TEST_UNLOCK_EXPIRES ? TEST_UNLOCK_EXPIRES.toLocaleDateString() : 'soon'
                      }.`
                    : 'Test build override has expired.'
                  : 'Thanks. Everything is open.'}
              </small>
            </div>
            <span className="bp-eyebrow bp-brass">✓</span>
          </div>
        )}

        <div className="bp-group-head">Your bar</div>

        <button className="bp-setting" onClick={() => push({ screen: 'bar' })}>
          <div>
            My bar
            <small>
              {sharedBar.notCarried?.length
                ? `${sharedBar.notCarried.length} switched off · shared`
                : (book.notCarried || []).length === 0
                  ? 'Everything is on. Switch off what you do not stock.'
                  : `${(book.notCarried || []).length} ingredients switched off`}
            </small>
          </div>
          <span className="bp-eyebrow">Set up</span>
        </button>

        {barConfigured && (
          <button
            className="bp-setting"
            onClick={() => push({ screen: 'sharedbar' })}
          >
            <div>
              Shared board
              <small>
                {sharedBar.status === 'live' || sharedBar.status === 'error'
                  ? `On ${sharedBar.barName || 'a bar'} · code ${sharedBar.barId}`
                  : 'One 86 board for the whole crew'}
              </small>
            </div>
            <span className="bp-eyebrow">
              {sharedBar.status === 'live' || sharedBar.status === 'error'
                ? 'On'
                : 'Set up'}
            </span>
          </button>
        )}

        <div className="bp-group-head">Pricing</div>

        <button
          className="bp-setting"
          onClick={() => gate(GATED.COST, () => push({ screen: 'costs' }))}
        >
          <div>
            Pour cost
            <small>
              {Object.keys(book.prices || {}).length === 0
                ? 'Price your bottles to see cost per drink'
                : `${Object.keys(book.prices || {}).length} ingredients priced`}
            </small>
          </div>
          <span className="bp-eyebrow">Set up</span>
        </button>

        <div className="bp-setting">
          <div>
            Target pour cost
            <small>What a drink should cost as a share of its menu price</small>
          </div>
          <div className="bp-chiprow">
            {[16, 18, 20, 22, 25].map((n) => (
              <button
                key={n}
                className={`bp-chip${(book.settings?.targetPourCost || 20) === n ? ' is-on' : ''}`}
                onClick={() =>
                  commit({
                    ...book,
                    settings: { ...(book.settings || {}), targetPourCost: n },
                  })
                }
              >
                {n}%
              </button>
            ))}
          </div>
        </div>

        <div className="bp-group-head">Specs</div>

        <button className="bp-setting" onClick={() => push({ screen: 'import' })}>
          <div>
            Import a spec
            <small>Paste a written recipe and Barproof reads it</small>
          </div>
          <span className="bp-eyebrow">Paste</span>
        </button>

        <button className="bp-setting" onClick={() => gate(GATED.EXPORT, openExport)}>
          <div>
            Back up my book
            <small>
              {counts.mine} of your drinks, {counts.custom} of your ingredients
            </small>
          </div>
          <span className="bp-eyebrow">Export</span>
        </button>

        <button
          className="bp-setting"
          onClick={() => {
            setPayload('');
            setStatus('');
            setPane('import');
          }}
        >
          <div>
            Restore from a backup
            <small>Paste a file you saved earlier</small>
          </div>
          <span className="bp-eyebrow">Import</span>
        </button>

        {pane && (
          <div className="bp-field">
            <label>{pane === 'export' ? 'Your backup' : 'Paste your backup'}</label>
            <textarea
              className="bp-json"
              value={payload}
              onChange={(e) => setPayload(e.target.value)}
              readOnly={pane === 'export'}
              spellCheck={false}
            />
            <div className="bp-chiprow" style={{ paddingLeft: 0, paddingRight: 0 }}>
              {pane === 'export' ? (
                <button className="bp-chip is-on" onClick={copy}>
                  Copy
                </button>
              ) : (
                <>
                  <button className="bp-chip is-on" onClick={() => runImport('merge')}>
                    Add to my book
                  </button>
                  <button className="bp-chip" onClick={() => runImport('replace')}>
                    Replace everything
                  </button>
                </>
              )}
              <button className="bp-chip" onClick={() => setPane(null)}>
                Close
              </button>
            </div>
            {status && <p className="bp-spec-note">{status}</p>}
          </div>
        )}

        <div className="bp-group-head">The app</div>

        <div className="bp-setting">
          <div>
            Default measurements
            <small>What every spec opens in. Any drink or prep can be switched on its own.</small>
          </div>
          <div className="bp-mode">
            <button className={unit === UNITS.OZ ? 'is-on' : ''} onClick={() => setUnit(UNITS.OZ)}>
              oz
            </button>
            <button className={unit === UNITS.ML ? 'is-on' : ''} onClick={() => setUnit(UNITS.ML)}>
              ml
            </button>
          </div>
        </div>

        <div className="bp-setting">
          <div>
            Haptics
            <small>A tap when something lands</small>
          </div>
          <div className="bp-mode">
            <button
              className={book.settings?.haptics !== false ? 'is-on' : ''}
              onClick={() => {
                setFlag('haptics', true);
                buzz('tap');
              }}
            >
              On
            </button>
            <button
              className={book.settings?.haptics === false ? 'is-on' : ''}
              onClick={() => setFlag('haptics', false)}
            >
              Off
            </button>
          </div>
        </div>

        <div className="bp-setting">
            <div>
              Keep the screen on
              <small>
                {wakeOk
                  ? 'Costs battery. Released whenever you leave the app.'
                  : 'Only works on the phone — no effect in a browser.'}
              </small>
            </div>
            <div className="bp-mode">
              <button
                className={book.settings?.keepAwake === true ? 'is-on' : ''}
                onClick={() => setFlag('keepAwake', true)}
              >
                On
              </button>
              <button
                className={book.settings?.keepAwake !== true ? 'is-on' : ''}
                onClick={() => setFlag('keepAwake', false)}
              >
                Off
              </button>
            </div>
        </div>

        <div className="bp-setting">
          <div>
            Anonymous usage data
            <small>Counts only — never your recipes, notes, or ingredients</small>
          </div>
          <div className="bp-mode">
            <button
              className={book.settings?.analytics !== false ? 'is-on' : ''}
              onClick={() => setFlag('analytics', true)}
            >
              On
            </button>
            <button
              className={book.settings?.analytics === false ? 'is-on' : ''}
              onClick={() => setFlag('analytics', false)}
            >
              Off
            </button>
          </div>
        </div>

        <div className="bp-group-head">Purchases</div>

        {isPremium && entitlement === ENTITLEMENT.ACTIVE && (
          /* An app that takes a subscription and offers no way to cancel from
             inside it reads as evasive, whatever the reason. Play owns the
             actual cancellation; this is just the door to it. */
          <button
            className="bp-setting"
            onClick={async () => {
              const opened = await openSubscriptionManagement();
              if (!opened) {
                setStatus('Manage it in the Play Store under Payments and subscriptions.');
              }
            }}
          >
            <div>
              Manage subscription
              <small>Change plan or cancel, in the Play Store</small>
            </div>
            <span className="bp-eyebrow">Open</span>
          </button>
        )}

        <button
          className="bp-setting"
          disabled={restoring}
          onClick={async () => {
            if (restoring) return;
            setRestoring(true);
            setStatus('Checking with Google Play…');
            try {
              const res = await restore();
              if (res.isPremium === true) {
                setIsPremium(true);
                setEntitlement(res.state);
                setStatus(
                  res.state === ENTITLEMENT.LIFETIME ? 'Lifetime unlock restored.' : 'Subscription restored.'
                );
                buzz('commit');
              } else if (res.isPremium === false) {
                // Play answered definitively. Safe to reflect, including the
                // refund case this needs to handle.
                setIsPremium(false);
                setStatus('No purchase found on this Google account.');
                buzz('warn');
              } else {
                // Couldn't reach the store. Deliberately does not touch
                // isPremium — this button must never revoke a real purchase
                // because the wifi dropped.
                setStatus(
                  res.detail
                    ? `Couldn't reach Google Play — your unlock hasn't changed. (${res.detail})`
                    : "Couldn't reach Google Play. Your unlock hasn't changed — try again on a better connection."
                );
                buzz('warn');
              }
            } catch (err) {
              console.error('[barproof] restore failed', err);
              setStatus("Couldn't reach Google Play. Your unlock hasn't changed.");
              buzz('warn');
            } finally {
              setRestoring(false);
            }
          }}
        >
          <div>
            Restore my purchase
            <small>After a reinstall or a new phone</small>
          </div>
          <span className="bp-eyebrow">Restore</span>
        </button>

        <div className="bp-group-head">Start over</div>

        {/* Last item on the screen on purpose, and two taps deep. It is also
            what makes the Play data-deletion answer true in-app rather than
            only via uninstall. */}
        <button
          className="bp-setting bp-danger"
          onClick={() => {
            if (!confirmReset) {
              setConfirmReset(true);
              setStatus('');
              return;
            }
            buzz('warn');
            // Settings survive: units, haptics, keep-awake and the analytics
            // choice are preferences, not data, and making someone set them
            // again is a punishment rather than a reset. Onboarding stays
            // done for the same reason.
            const keep = book.settings || {};
            commit({ ...emptyBook(), settings: { ...keep } });
            setConfirmReset(false);
            setStatus('Everything cleared. The library is back to its 264 specs.');
          }}
        >
          <div>
            {confirmReset ? 'Tap again to erase everything' : 'Reset everything'}
            <small>
              {confirmReset
                ? 'Your recipes, notes, folders, bar list, 86 board, menu and preps. This cannot be undone.'
                : 'Clears your book back to a fresh install. Export first if you might want it back.'}
            </small>
          </div>
          <span className="bp-eyebrow bp-bitters">{confirmReset ? 'Erase' : 'Reset'}</span>
        </button>

        {confirmReset && (
          <button className="bp-addrow" onClick={() => setConfirmReset(false)}>
            Cancel
          </button>
        )}

        <div className="bp-block">
          <span className="bp-eyebrow">
            Your book stays on this phone. Nothing in it is uploaded, and nothing is
            recoverable if the phone is lost — so export every so often. A shared
            board syncs only what is 86&apos;d and what is on the menu.
          </span>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// 86 board — what's out tonight, and what it kills
// ---------------------------------------------------------------------------

function BoardScreen({
  book, index, commit, push, pop, availability, openSettings,
  out86, on86, onClear86, bar, notCarried86,
}) {
  const [q, setQ] = useState('');
  // The board on screen is the bar's when connected, this phone's when not.
  // `book` is still the true local book — it is what notCarried and the
  // history log come from — but the 86 list never comes off it here.
  const out = out86;
  const outSet = new Set(out);
  const shared = isSharedActive();

  // When each thing went out. Connected, that comes from the bar so everyone
  // sees the same age. Local, it is reconstructed from this phone's own log —
  // the last time this ingredient was 86'd is when it went down.
  const outAt = useMemo(() => {
    if (shared) return bar.out86At || {};
    const map = {};
    for (const entry of book.log86 || []) {
      if (entry?.ing) map[entry.ing] = entry.at;
    }
    return map;
  }, [shared, bar.out86At, book.log86]);

  const notCarried = useMemo(() => new Set(notCarried86), [notCarried86]);

  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return index.ingredients
      .filter(
        (i) =>
          i.category !== 'garnish' &&
          // You cannot run out of something you never carried. Once a bar list
          // exists this drops the search space by however much was switched
          // off, so three letters lands where six used to.
          !notCarried.has(i.id) &&
          (i.name.toLowerCase().includes(s) ||
            (i.aliases || []).some((a) => a.toLowerCase().includes(s)))
      )
      .slice(0, 8);
  }, [q, index, notCarried]);

  const blocked = useMemo(
    () => blockedRecipes({ ...book, outOfStock: out86 }, index),
    [book, out86, index]
  );

  return (
    <>
      <div className="bp-topbar">
        {pop && (
          <button className="bp-back" onClick={pop}>
            ‹
          </button>
        )}
        <span className="bp-topbar-title">
          <Brand title="86 board" />
        </span>
        {out.length > 0 && (
          <button
            className="bp-topbar-action"
            onClick={() => {
              buzz('commit');
              logEvent(EVENTS.BOARD_CLEAR, { count: out.length });
              onClear86();
            }}
          >
            Clear all
          </button>
        )}
        {/* Only a tab shows the settings door; when this screen was pushed
            from Settings, the back chevron on the left is the way out. */}
        {!pop && <MenuButton onClick={openSettings} />}
      </div>

      {/* Under the header, above everything else, spanning the full width.
          Somebody about to 86 a bottle needs to know whether they are marking
          it out for the whole room or only for themselves, and finding that
          out afterwards is too late. */}
      {shared && (
        <button
          className="bp-barbanner"
          onClick={() => push({ screen: 'sharedbar' })}
        >
          <BarPulse online={bar.status === 'error' ? false : bar.online} />
          <span className="bp-barbanner-text">
            Connected to {bar.barName || 'the bar'}
          </span>
          <span className="bp-barbanner-note">
            {bar.status === 'error'
              ? 'Reconnecting'
              : bar.online === false
                ? 'May be out of date'
                : bar.pending
                  ? 'Saving…'
                  : ''}
          </span>
        </button>
      )}

      <div className="bp-body">
        {matches.length > 0 && (
          <>
            <div className="bp-group-head">Mark out</div>
            {matches.map((i) => (
              <button
                key={i.id}
                className="bp-result"
                onClick={() => {
                  buzz('commit');
                  logEvent(EVENTS.BOARD_86, { on: !outSet.has(i.id) });
                  on86(i.id);
                  setQ('');
                }}
              >
                <span className="bp-result-name">{i.name}</span>
                <span className="bp-eyebrow">{outSet.has(i.id) ? 'Already out' : "86 it"}</span>
              </button>
            ))}
          </>
        )}

        {matches.length === 0 && out.length === 0 && (
          <div className="bp-empty">
            Nothing is 86&apos;d. Search below to mark something out and see what it takes down
            with it.
          </div>
        )}

        {matches.length === 0 && out.length > 0 && (
          <>
            <div className="bp-group-head">Out tonight · {out.length}</div>
            {out.map((id) => (
              <button
                    key={id}
                    className="bp-result"
                    onClick={() => {
                      buzz('tap');
                      on86(id);
                    }}
                  >
                <span className="bp-result-name bp-struck">
                  {index.ingredientsById[id]?.name || id}
                </span>
                {/* Only appears once something has outlived a shift. A board
                    that quietly goes stale is worse shared than solo: five
                    people trust it instead of one, and each assumes somebody
                    else is keeping it current. Showing the age lets a person
                    decide — an automatic nightly wipe would clear the board
                    mid-service at midnight and lie the other way. */}
                {sinceLabel(outAt[id]) && (
                  <span className="bp-stale">{sinceLabel(outAt[id])}</span>
                )}
                <span className="bp-eyebrow">Put back</span>
              </button>
            ))}
          </>
        )}

        {matches.length === 0 && blocked.length > 0 && (
          <>
            {/* Split by whether a swap exists. This list was headed "Can't
                make" while every row beneath it named a substitution — the
                heading said the opposite of the rows. A drink you can pour
                with a swap is a different problem from one you cannot pour. */}
            {['blocked', 'sub'].map((state) => {
              const group = blocked.filter(
                (b) => availabilityOf(availability, b.recipe.id).state === state
              );
              if (group.length === 0) return null;
              return (
                <div key={state}>
                  <div className="bp-group-head">
                    {state === 'blocked' ? "Can't make" : 'Needs a swap'} · {group.length}
                  </div>
                  {group.map(({ recipe, missing }) => {
                    const a = availabilityOf(availability, recipe.id);
                    return (
                      <button
                        key={recipe.id}
                        className="bp-result"
                        onClick={() => push({ screen: 'detail', recipeId: recipe.id })}
                      >
                        <span
                          className={`bp-result-name${a.state === 'blocked' ? ' bp-dimmed' : ''}`}
                        >
                          {recipe.name}
                        </span>
                        <span
                          className={`bp-result-base ${
                            a.state === 'sub' ? 'bp-avail bp-avail-sub' : 'bp-bitters'
                          }`}
                        >
                          {a.state === 'sub'
                            ? `sub ${index.ingredientsById[a.swaps[0].to]?.name || ''}`
                            : missing.map((m) => index.ingredientsById[m]?.name).join(', ')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
            <div className="bp-warn">
              Tap any drink to open its spec — the subs sheet will offer what you can pour
              instead.
            </div>
          </>
        )}

        {/* Bottom of the screen on purpose. During service you are here to mark
            something out, not to read a report — but this is where you land
            when you scroll past the night's problems. */}
        {(book.log86 || []).length > 0 && (
          <button className="bp-setting" onClick={() => push({ screen: 'history' })}>
            <div>
              What keeps running out
              <small>
                {(book.log86 || []).length} recorded{shared ? ' · this phone' : ''}
              </small>
            </div>
            <span className="bp-eyebrow">Open</span>
          </button>
        )}
      </div>

      <div className="bp-searchbar">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="What ran out?"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
    </>
  );
}


// ---------------------------------------------------------------------------
// Shared bar — one 86 board across the whole crew
//
// Named SharedBarScreen, not BarScreen: BarScreen already exists further down
// and is the My Bar inventory. Two different things called "bar" in one file
// is how somebody edits the wrong one at 2am.
// ---------------------------------------------------------------------------

/**
 * How long something has been 86'd, or null if it is from this shift.
 *
 * Nothing is shown under 14 hours. Bars do not run on calendar days — you
 * close at 3am and the board should carry into that shift, not reset at
 * midnight — so "yesterday" is a useless unit here. 14 hours is roughly "not
 * this shift", which is the only distinction that matters: a bottle that went
 * down tonight is news, one that has been down since Tuesday is a question
 * nobody has asked.
 */
function sinceLabel(at) {
  if (!at) return null;
  const hours = (Date.now() - at) / 36e5;
  if (hours < 14) return null;
  const days = Math.round(hours / 24);
  if (days <= 1) return 'since yesterday';
  if (days < 7) {
    return `since ${new Date(at).toLocaleDateString(undefined, { weekday: 'long' })}`;
  }
  return `${days} days`;
}

/**
 * Live indicator.
 *
 * A dot rather than a word because this is read at arm's length, across a bar,
 * mid-service. Colour is not carrying it alone — the dot pulses when live and
 * sits still when not, and the word stays — because a fair number of
 * bartenders are red-green colourblind.
 */
function BarPulse({ online }) {
  // null means the server has not answered yet. Saying either "Live" or
  // "Offline" then would be a guess, and both guesses are wrong often enough
  // to matter when somebody is deciding whether the room can see their 86.
  if (online === null || online === undefined) {
    return (
      <span className="bp-pulse is-wait">
        <i aria-hidden="true" />
        Connecting
      </span>
    );
  }
  return (
    <span className={`bp-pulse${online ? '' : ' is-off'}`}>
      <i aria-hidden="true" />
      {online ? 'Live' : 'Offline'}
    </span>
  );
}

function SharedBarScreen({ book, bar, pop, isPremium, openPaywall }) {
  const [mode, setMode] = useState(null); // 'create' | 'join'
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  /**
   * Hand the code to the OS share sheet.
   *
   * This is the "text it to everyone" feature. Doing it in-app would need
   * READ_CONTACTS to pick people and SEND_SMS to send — both restricted on
   * Play, and both would break the no-runtime-permissions claim in the privacy
   * policy for something Messages already does better. The share sheet lets
   * somebody pick a group thread and send to the whole crew at once, and
   * Barproof never sees a contact.
   */
  const shareCode = async () => {
    const text =
      `Join the Barproof board for ${bar.barName || 'the bar'}: ${bar.barId}\n\n` +
      `Everyone sees the same 86 list. Free to join — get Barproof on Google Play, ` +
      `then Settings → Shared board → Join a bar.`;
    try {
      await Share.share({
        title: 'Barproof board',
        text,
        dialogTitle: 'Send the code',
      });
    } catch (e) {
      // Dismissing the sheet throws. Only a real failure is worth a fallback.
      if (/cancel|abort/i.test(String(e?.message || e))) return;
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } catch {
        setErr('Could not open the share sheet. The code is above.');
      }
    }
  };

  const connected = isSharedActive();

  const start = async () => {
    // Belt and braces. The row above cannot be reached without Pro, but this
    // is the function that spends money on Firestore reads for the life of the
    // bar, and a second check here costs nothing.
    if (!isPremium) {
      openPaywall();
      return;
    }
    setBusy(true);
    setErr('');
    // Seed the new bar with whatever this phone already has 86'd, so a manager
    // who has been using Barproof all week does not start from an empty board.
    const res = await startBar(name.trim() || 'The bar', {
      outOfStock: book.outOfStock || [],
      menuIds: book.menuIds || [],
    });
    setBusy(false);
    if (!res.ok) setErr(reasonText(res.reason));
    else buzz('commit');
  };

  const join = async () => {
    setBusy(true);
    setErr('');
    const res = await joinBarByCode(code);
    setBusy(false);
    if (!res.ok) setErr(reasonText(res.reason));
    else buzz('commit');
  };

  if (!bar.configured) {
    return (
      <>
        <TopBar onBack={pop} title={<Brand title="Shared board" />} />
        <div className="bp-body">
          <div className="bp-empty">
            Shared boards are not available in this build.
          </div>
        </div>
      </>
    );
  }

  if (connected) {
    return (
      <>
        <TopBar onBack={pop} title={<Brand title="Shared board" />} />
        <div className="bp-body">
          <div className="bp-group-head">
            {bar.barName || 'The bar'}
            {bar.memberCount > 1 && ` · ${bar.memberCount} on this board`}
          </div>

          <button
            className="bp-setting"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(bar.barId);
                setCopied(true);
                buzz('tap');
                setTimeout(() => setCopied(false), 1600);
              } catch {
                setCopied(false);
              }
            }}
          >
            <div>
              Join code
              <small>Anyone with this code can read and edit the board</small>
            </div>
            <span className="bp-eyebrow">{copied ? 'Copied' : bar.barId}</span>
          </button>

          <button
            className="bp-setting"
            onClick={() => {
              buzz('tap');
              shareCode();
            }}
          >
            <div>
              Send the code
              <small>Pick a group thread and the whole crew gets it at once</small>
            </div>
            <span className="bp-eyebrow">Share</span>
          </button>

          <div className="bp-setting">
            <div>
              Status
              <small>
                {bar.status === 'error'
                  ? 'Cannot reach the bar. Showing the last board everyone saw.'
                  : bar.online === false
                    ? 'No signal. Changes will sync when you are back.'
                    : bar.online === null
                      ? 'Checking the bar…'
                      : 'Live'}
              </small>
            </div>
            <BarPulse online={bar.status === 'error' ? false : bar.online} />
          </div>

          <div className="bp-warn">
            While you are on this bar, the 86 board is the bar&apos;s — yours is
            put aside untouched and comes back if you leave. Your specs, notes,
            preps and costs never leave this phone either way.
          </div>

          {/* The warmest lead in the app: somebody using a shared board every
              shift, who has already watched it work, and who did not pay for
              it. Nothing else on this screen mentions that they could run one
              of their own. */}
          {!isPremium && (
            <button
              className="bp-setting"
              onClick={() => {
                buzz('tap');
                openPaywall();
              }}
            >
              <div>
                Run your own bar
                <small>
                  Start a board for your bar and hand out the code. Included
                  with Barproof Pro.
                </small>
              </div>
              <span className="bp-eyebrow">Pro</span>
            </button>
          )}

          <button
            className="bp-setting"
            onClick={() => {
              buzz('warn');
              barDisconnect();
            }}
          >
            <div>
              Leave this bar
              <small>Your own board comes back, exactly as you left it</small>
            </div>
            <span className="bp-eyebrow">Leave</span>
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <TopBar onBack={pop} title={<Brand title="Shared board" />} />
      <div className="bp-body">
        {!mode && (
          <>
            <div className="bp-empty">
              One 86 board for the whole bar. Somebody kills the last bottle of
              Campari, everyone else sees it before they build the drink.
            </div>
            {/* Only creating is gated. Joining below stays free on purpose —
                see GATED.SHARED in premium.js. */}
            <button
              className="bp-setting"
              onClick={() => (isPremium ? setMode('create') : openPaywall())}
            >
              <div>
                Start a bar
                <small>
                  {isPremium
                    ? 'You get a code to give the rest of the crew'
                    : 'Run a board for your bar. Included with Barproof Pro.'}
                </small>
              </div>
              <span className="bp-eyebrow">{isPremium ? 'New' : 'Pro'}</span>
            </button>
            <button className="bp-setting" onClick={() => setMode('join')}>
              <div>
                Join a bar
                <small>Somebody already started one</small>
              </div>
              <span className="bp-eyebrow">Code</span>
            </button>
          </>
        )}

        {mode === 'create' && (
          <>
            <div className="bp-group-head">Name it</div>
            {/* .bp-field supplies the dark background. Without that wrapper
                the browser default white showed through under inherited light
                text, which is why this was invisible to type into. The import
                textarea class it used before also carried a 220px min-height —
                wrong for a one-line field. */}
            <div className="bp-field">
              <input
                className="bp-textinput"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="The bar"
                maxLength={60}
              />
            </div>
            <div className="bp-warn">
              Your current 86 board comes with you — it becomes the bar&apos;s
              starting board.
            </div>
            <button className="bp-setting" disabled={busy} onClick={start}>
              <div>{busy ? 'Starting…' : 'Start'}</div>
              <span className="bp-eyebrow">Go</span>
            </button>
          </>
        )}

        {mode === 'join' && (
          <>
            <div className="bp-group-head">Six characters</div>
            <div className="bp-field">
              <input
                className="bp-textinput bp-codeinput"
                value={code}
                // Folded as it is typed: I, L and 1 all become J, O and 0
                // become Q. Somebody is reading this out across a full room.
                onChange={(e) => setCode(normalizeJoinCode(e.target.value))}
                placeholder="ABC123"
                inputMode="text"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>
            <button
              className="bp-setting"
              disabled={busy || code.length !== 6}
              onClick={join}
            >
              <div>{busy ? 'Joining…' : 'Join'}</div>
              <span className="bp-eyebrow">Go</span>
            </button>
          </>
        )}

        {err && <div className="bp-warn">{err}</div>}
      </div>
    </>
  );
}

/** Firestore reasons are not sentences anyone should read mid-shift. */
function reasonText(reason) {
  const r = String(reason || '');
  if (r === 'not-found') return 'No bar with that code. Check it and try again.';
  if (r === 'bad-code') return 'That code is not six characters.';
  if (r === 'offline' || r.includes('offline')) return 'No connection. Try again when you have signal.';
  if (r === 'not-configured') return 'Shared boards are not available in this build.';
  if (r.includes('permission')) return 'That bar would not let you in.';
  return 'Could not connect. Try again.';
}

// ---------------------------------------------------------------------------
// Prep — syrups and cordials, scaled to a finished volume
// ---------------------------------------------------------------------------

function PrepScreen({ book, unit, gate, isPremium, push, openSettings, commit }) {
  const [viewUnit, setViewUnit] = useState(unit);
  useEffect(() => setViewUnit(unit), [unit]);
  const [openId, setOpenId] = useState(null);
  const [targetMl, setTargetMl] = useState(1000);

  const preps = useMemo(() => resolvePreps(book), [book]);
  const prep = preps.find((p) => p.id === openId);
  const scaled = prep ? scalePrep(prep, targetMl) : null;

  return (
    <>
      <div className="bp-topbar">
        <span className="bp-topbar-title">
          <Brand title="Prep" />
        </span>
        <button
          className="bp-topbar-action"
          onClick={() =>
            gate(GATED.PREP, () => {
              buzz('tap');
              push({ screen: 'prepedit', prepId: null });
            })
          }
        >
          + New
        </button>
        <MenuButton onClick={openSettings} />
      </div>

      <div className="bp-body">
        {/* Sits with prep because that is when you need it — you are already
            at the bench weighing something. */}
        <button
          className="bp-setting"
          onClick={() => gate(GATED.PREP, () => push({ screen: 'techniques' }))}
        >
          <div>
            Techniques
            <small>Acid adjustment, milk punch, carbonation, fat washing</small>
          </div>
          <span className="bp-eyebrow">{isPremium ? 'Open' : 'Locked'}</span>
        </button>

        {preps.map((p) => (
          <div key={p.id}>
            <button
              className="bp-result"
              onClick={() =>
                gate(GATED.PREP, () => {
                  buzz('tap');
                  if (openId !== p.id) logEvent(EVENTS.PREP_OPEN, { prep: p.id });
                  setOpenId(openId === p.id ? null : p.id);
                })
              }
            >
              <span className={`bp-result-name${isPremium ? '' : ' bp-dimmed'}`}>{p.name}</span>
              {(() => {
                if (!isPremium) return <span className="bp-result-base">Locked</span>;
                const fresh = prepFreshness(p, (book.prepBatches || {})[p.id]);
                // Untracked preps keep showing their shelf life; tracked ones
                // show what is left of it, which is the more useful number
                // once you have actually made a batch.
                if (!fresh) return <span className="bp-result-base">{p.keepsShort}</span>;
                return (
                  <span className={`bp-result-base bp-fresh is-${fresh.state}`}>
                    {fresh.state === 'expired'
                      ? `${Math.abs(fresh.daysLeft)}d past`
                      : fresh.daysLeft === 0
                        ? 'last day'
                        : `${fresh.daysLeft}d left`}
                  </span>
                );
              })()}
            </button>

            {openId === p.id && scaled && (
              <div className="bp-prep-open">
                <div className="bp-group-head bp-spec-head">
                  <span>Makes</span>
                  <UnitToggle value={viewUnit} onChange={setViewUnit} />
                </div>

                <div className="bp-chiprow">
                  {PREP_SIZES.map((sz) => (
                    <button
                      key={sz.label}
                      className={`bp-chip${targetMl === sz.ml ? ' is-on' : ''}`}
                      onClick={() => setTargetMl(sz.ml)}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>

                <div className="bp-spec">
                  {scaled.lines.map((l, i) => (
                    <div className="bp-spec-row" key={i}>
                      <span className="bp-spec-amount">
                        {/* Weights stay weights — an ounce of sugar by volume
                            is a different number from one on a scale, and
                            converting it would be quietly wrong. */}
                        {formatAmount(
                          l.amount,
                          l.unit,
                          l.unit === UNITS.G || l.unit === UNITS.KG ? l.unit : viewUnit
                        )}
                      </span>
                      <span className="bp-spec-name">{l.name}</span>
                    </div>
                  ))}
                </div>

                <div className="bp-block">
                  <span className="bp-eyebrow">Method</span>
                  <p>{p.steps}</p>
                </div>
                <div className="bp-block">
                  <span className="bp-eyebrow">Keeps</span>
                  <p>{p.keeps}</p>
                  {(() => {
                    const fresh = prepFreshness(p, (book.prepBatches || {})[p.id]);
                    if (!fresh) return null;
                    const made = new Date(fresh.madeAt).toLocaleDateString();
                    const useBy = new Date(fresh.useBy).toLocaleDateString();
                    return (
                      <span className={`bp-spec-note bp-fresh is-${fresh.state}`}>
                        {fresh.state === 'expired'
                          ? `Made ${made}. Was good until ${useBy}.`
                          : `Made ${made}. Use by ${useBy}.`}
                      </span>
                    );
                  })()}
                </div>

                {/* Stamping the batch is the whole feature — everything else
                    is arithmetic off this one tap. */}
                <button
                  className="bp-addrow"
                  onClick={() => {
                    buzz('commit');
                    commit(markPrepMade(book, p.id));
                  }}
                >
                  {(book.prepBatches || {})[p.id] ? 'Made again today' : 'Made today'}
                </button>

                {(book.prepBatches || {})[p.id] && (
                  <button
                    className="bp-addrow"
                    onClick={() => {
                      buzz('warn');
                      commit(clearPrepBatch(book, p.id));
                    }}
                  >
                    Forget this batch
                  </button>
                )}

                <button
                  className="bp-addrow"
                  onClick={() => push({ screen: 'prepedit', prepId: p.id })}
                >
                  Edit this prep
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Menu mode — big type, read-only, for propping on the well
// ---------------------------------------------------------------------------

function MenuScreen({
  book, index, commit, push, pop, unit, isPremium, openPaywall, openSettings,
  out86,
}) {
  const [copied, setCopied] = useState('');
  const list = menuRecipes(book, index);
  const [picking, setPicking] = useState(list.length === 0);
  const [q, setQ] = useState('');

  /**
   * What the picker offers before you search.
   *
   * This used to be favourites only, which meant a menu you had already built
   * was invisible here — the header said "2 on menu" while the list showed
   * nothing, and there was no way to take a drink off. Worse, someone with no
   * favourites got a completely blank screen.
   *
   * So: what is already on the menu first, then favourites, then enough of the
   * library to fill the space. Something is always on screen.
   */
  const options = useMemo(() => {
    if (q.trim()) return searchRecipes(q, index, { limit: 20 });

    const onMenu = new Set(book.menuIds || []);
    const picked = index.recipes.filter((r) => onMenu.has(r.id));
    const seen = new Set(picked.map((r) => r.id));

    for (const r of index.recipes) {
      if (picked.length >= 20) break;
      if (r.isFavorite && !seen.has(r.id)) {
        picked.push(r);
        seen.add(r.id);
      }
    }
    for (const r of index.recipes) {
      if (picked.length >= 20) break;
      if (!seen.has(r.id)) {
        picked.push(r);
        seen.add(r.id);
      }
    }
    return picked;
  }, [q, index, book.menuIds]);

  // Locked inline rather than behind gate(). Menu is a tab now, and swipe
  // navigation means a modal paywall on entry would fire every time somebody
  // swiped past this screen on their way to Prep.
  if (!isPremium) {
    return (
      <>
        <div className="bp-topbar">
          {pop && (
            <button className="bp-back" onClick={pop}>
              ‹
            </button>
          )}
          <span className="bp-topbar-title">
            <Brand title="Menu" />
          </span>
          {!pop && <MenuButton onClick={openSettings} />}
        </div>
        <div className="bp-body">
          <div className="bp-block">
            <span className="bp-eyebrow">Menu mode</span>
            <p>
              Pick the drinks your bar is pouring tonight and read them off the well in
              type you can see at a glance. Anything 86&apos;d is marked as you go.
            </p>
          </div>
          <button className="bp-addrow" onClick={openPaywall}>
            Unlock menu mode
          </button>
        </div>
      </>
    );
  }

  if (picking) {
    return (
      <>
        <div className="bp-topbar">
          {(list.length > 0 || pop) && (
            <button
              className="bp-back"
              onClick={() => (list.length ? setPicking(false) : pop && pop())}
            >
              ‹
            </button>
          )}
          <span className="bp-topbar-title">
            <Brand title="Build the menu" />
          </span>
        </div>
        <div className="bp-body">
          {index.recipes.length > 0 && (
            <div className="bp-group-head">Tap to add or remove · {list.length} on menu</div>
          )}
          {options.length === 0 && (
            <div className="bp-empty">
              Nothing matches “{q.trim()}”. Try a different name.
            </div>
          )}
          {options.map((r) => {
            const on = (book.menuIds || []).includes(r.id);
            return (
              <button
                key={r.id}
                className="bp-result"
                onClick={() => {
                  buzz('tap');
                  commit(toggleMenu(book, r.id));
                }}
              >
                <span className={`bp-result-name${on ? '' : ' bp-dimmed'}`}>{r.name}</span>
                <span className="bp-eyebrow">{on ? 'On menu' : 'Add'}</span>
              </button>
            );
          })}
        </div>
        <div className="bp-searchbar">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a drink"
            autoCapitalize="off"
            spellCheck={false}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <div className="bp-topbar">
        {pop && (
          <button className="bp-back" onClick={pop}>
            ‹
          </button>
        )}
        <span className="bp-topbar-title">
          <Brand title="Menu" />
        </span>
        <button className="bp-topbar-action" onClick={() => setPicking(true)}>
          Edit
        </button>
        {!pop && <MenuButton onClick={openSettings} />}
      </div>
      <div className="bp-body bp-menu">
        {list.map((r) => {
          const missing = blockedBy(r, out86);
          return (
            <button
              key={r.id}
              className="bp-menu-item"
              onClick={() => push({ screen: 'detail', recipeId: r.id })}
            >
              <h2 className={missing.length ? 'bp-dimmed' : ''}>{r.name}</h2>
              <p>
                {r.ingredients
                  .filter((l) => !l.optional && l.unit !== UNITS.TOP)
                  .map((l) => index.ingredientsById[l.ingredientId]?.name)
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {missing.length > 0 && <span className="bp-bitters bp-eyebrow">86 tonight</span>}
            </button>
          );
        })}

        {/* Clipboard rather than a share plugin. The backup export already
            uses navigator.clipboard, so this needs no native dependency and
            lands in whatever chat app is already open. */}
        <button
          className="bp-addrow"
          onClick={async () => {
            const text = menuAsText(book, index);
            if (!text) return;
            try {
              await navigator.clipboard.writeText(text);
              buzz('commit');
              setCopied('Copied. Paste it into the staff chat.');
            } catch {
              buzz('warn');
              setCopied('Copy failed — this build cannot reach the clipboard.');
            }
          }}
        >
          Copy the menu
        </button>

        {copied && <p className="bp-spec-note">{copied}</p>}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Onboarding — three screens, once
// ---------------------------------------------------------------------------

const STEPS = [
  {
    eyebrow: 'Barproof',
    title: 'Your book, not a database.',
    body: 'A hundred-odd classics are already in here. Change any of them and your version replaces it — the original stays put in case you want it back.',
  },
  {
    eyebrow: 'Built for service',
    title: 'Search sits at the bottom.',
    body: 'Phone in one hand, tin in the other. Type two or three letters and the closest match lands right above your thumb.',
  },
  {
    eyebrow: '86 board',
    title: 'Mark what ran out.',
    body: 'Tap an ingredient onto the board and every drink that needed it is marked — with what to pour instead where a swap actually works. Clear it at the start of the next shift.',
  },
  {
    eyebrow: 'My bar',
    title: 'Switch off what you do not stock.',
    body: 'Everything is on to begin with. Turn off the bottles your bar does not carry and those drinks grey out quietly, so what is left is what you can actually make.',
  },
  {
    eyebrow: 'Before you start',
    title: 'Nothing leaves this phone.',
    body: 'No account, no sync, no upload. That also means a lost phone is a lost book, so export a backup from More every so often.',
  },
];

function Onboarding({ onDone }) {
  const [i, setI] = useState(0);
  const step = STEPS[i];
  const last = i === STEPS.length - 1;

  const swipe = useSwipe((dir) => {
    if (dir === 'left' && !last) setI(i + 1);
    if (dir === 'right' && i > 0) setI(i - 1);
  });

  return (
    <div className="bp-onboard" {...swipe}>
      <div className="bp-onboard-body">
        <span className="bp-onboard-mark">
          <Mark size={40} />
        </span>
        <span className="bp-eyebrow">{step.eyebrow}</span>
        <h1 className="bp-title">{step.title}</h1>
        <p>{step.body}</p>
      </div>
      <div className="bp-onboard-dots">
        {STEPS.map((_, n) => (
          <span key={n} className={n === i ? 'is-on' : ''} />
        ))}
      </div>
      <div className="bp-actions">
        {!last && <button onClick={onDone}>Skip</button>}
        <button className="is-on" onClick={() => (last ? onDone() : setI(i + 1))}>
          {last ? 'Open my book' : 'Next'}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Paywall
// ---------------------------------------------------------------------------

const PITCH = {
  batch: 'Batch scaling',
  prep: 'The prep list',
  menu: 'Menu mode',
  export: 'Backups',
  // Was missing, so opening the paywall from pour cost said "This is part of
  // Pro" instead of naming the thing the person just tapped.
  cost: 'Pour cost',
  shared: 'Running a board for your bar',
  unlimited: 'More than five of your own drinks',
};

/**
 * The subscription terms, in plain words, for whichever plan is selected.
 *
 * Written out per plan rather than as one generic paragraph because the terms
 * can genuinely differ, and a blanket "free trial" line on a plan without one
 * is its own policy problem. Both subscriptions currently carry a 7-day trial,
 * but that is read from PLAN_TRIAL_DAYS rather than assumed — assuming it is
 * what got version 26 rejected, in the opposite direction.
 */
function termsFor(choice, prices) {
  if (choice === 'lifetime') {
    return `One payment of ${prices.lifetime || 'the listed price'}. Not a subscription — nothing renews and there is nothing to cancel.`;
  }

  const price = choice === 'monthly' ? prices.monthly : prices.yearly;
  const every = choice === 'monthly' ? 'month' : 'year';
  const days = trialDaysFor(choice);
  const shown = price || 'the listed price';

  if (days > 0) {
    return (
      `Free for ${days} days, then ${shown} per ${every}. ` +
      `The subscription renews automatically every ${every} until you cancel. ` +
      `Cancel any time in the Google Play app under Subscriptions — cancel at ` +
      `least 24 hours before the ${days} days are up and you will not be charged.`
    );
  }

  return (
    `${shown} per ${every}, charged today. Renews automatically every ${every} ` +
    `until you cancel. Cancel any time in the Google Play app under Subscriptions.`
  );
}

function Paywall({ feature, onClose, onUnlocked }) {
  const [prices, setPrices] = useState({ monthly: null, yearly: null, lifetime: null });
  const [available, setAvailable] = useState(null); // null = still checking
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Yearly by default. It is the one most people want once they see the
  // difference, and defaulting to monthly quietly costs them money.
  const [choice, setChoice] = useState('yearly');

  useEffect(() => {
    let alive = true;
    isBillingAvailable().then((ok) => {
      if (!alive) return;
      setAvailable(ok);
      if (ok) fetchPrices().then((p) => alive && setPrices(p));
    });
    return () => {
      alive = false;
    };
  }, []);

  const run = async () => {
    setBusy(true);
    setError('');
    const res = await buy(choice);
    setBusy(false);
    if (res.ok) {
      buzz('commit');
      onUnlocked();
      return;
    }
    if (res.reason === 'cancelled') return;
    buzz('warn');
    setError(
      res.reason === 'unavailable'
        ? 'The Play Store is not reachable from this build.'
        : 'That did not go through. Nothing was charged.'
    );
  };

  return (
    <>
      <div className="bp-scrim" onClick={onClose} />
      <div className="bp-sheet">
        <div className="bp-sheet-head">
          <div>
            <span className="bp-eyebrow">{PITCH[feature] || 'This'} is part of Pro</span>
            <h2 className="bp-title-sm">Barproof Pro</h2>
          </div>
          <button className="bp-topbar-action" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="bp-sheet-body">
          <div className="bp-block">
            <span className="bp-eyebrow">What opens up</span>
            <ul className="bp-list">
              <li>New specs added to the library every month</li>
              <li>Batch scaling with dilution, to any bottle or keg</li>
              <li>Prep sheets and the technique calculators</li>
              <li>Pour cost and menu pricing</li>
              <li>Menu mode, backups, and unlimited recipes of your own</li>
            </ul>
            <p className="bp-spec-note">
              The 264 specs you have, search, notes, the 86 board and My Bar stay free.
            </p>
          </div>

          {available === false && (
            <div className="bp-warn">
              This build cannot reach Play Billing — that happens when the app is installed over
              ADB instead of from a Play track. Install from the testing track to buy.
            </div>
          )}

          {error && <div className="bp-warn">{error}</div>}

          {/* Three options, chosen then confirmed. A row of three buy buttons
              makes people compare prices under time pressure; picking first
              and confirming second is calmer and harder to mis-tap. */}
          <div className="bp-plans">
            {[
              { id: 'yearly', label: 'Yearly', price: prices.yearly },
              { id: 'monthly', label: 'Monthly', price: prices.monthly },
              { id: 'lifetime', label: 'Lifetime', price: prices.lifetime, note: 'pay once' },
            ].map((p) => (
              <button
                key={p.id}
                className={`bp-plan${choice === p.id ? ' is-on' : ''}`}
                onClick={() => setChoice(p.id)}
                disabled={busy}
              >
                <span className="bp-plan-label">{p.label}</span>
                <span className="bp-plan-price">{p.price || '—'}</span>
                {/* The trial note comes from the declared plan config, not from
                    the plan's name — the button used to assume any subscription
                    had a trial, and monthly does not. */}
                {(() => {
                  const days = trialDaysFor(p.id);
                  const note = days > 0 ? `${days}-day free trial` : p.note;
                  return note ? <span className="bp-plan-note">{note}</span> : null;
                })()}
              </button>
            ))}
          </div>

          {/* REQUIRED BY PLAY POLICY — do not remove or shorten.
              Version 25 was rejected under the Subscriptions policy for
              "Terms of trial offer or introductory pricing are unclear". The
              screen said "Start 7-day free trial" and showed a price, but
              never stated that the trial converts, when, to what, that it
              renews, or how to cancel. Google's payment sheet says all of it —
              the policy requires it in the app's own offer screen AS WELL AS
              the cart. Every term below is one Google named explicitly. */}
          <div className="bp-terms">{termsFor(choice, prices)}</div>

          <div className="bp-chiprow">
            <button className="bp-chip is-on bp-buy" onClick={run} disabled={busy || available === false}>
              {busy
                ? 'Working…'
                : choice === 'lifetime'
                  ? 'Unlock forever'
                  : trialDaysFor(choice) > 0
                    ? `Start ${trialDaysFor(choice)}-day free trial`
                    : 'Subscribe'}
            </button>
            <button
              className="bp-chip"
              disabled={busy}
              onClick={async () => {
                setError('');
                try {
                  const res = await restore();
                  if (res.isPremium === true) {
                    buzz('commit');
                    onUnlocked();
                  } else if (res.isPremium === false) {
                    buzz('warn');
                    setError('Nothing active on this Google account.');
                  } else {
                    buzz('warn');
                    setError(
                      res.detail
                        ? `Couldn't reach Google Play. (${res.detail})`
                        : "Couldn't reach Google Play. Try again in a moment."
                    );
                  }
                } catch (err) {
                  console.error('[barproof] restore failed', err);
                  buzz('warn');
                  setError("Couldn't reach Google Play. Try again in a moment.");
                }
              }}
            >
              Restore
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Pour cost
// ---------------------------------------------------------------------------

/**
 * Sizes worth one tap, by what the thing actually comes in.
 *
 * A single spirit-bottle list was wrong for most of the top of this screen.
 * Angostura is a 200 ml bottle, not a 750. And citrus is not a bottle at all —
 * you buy a case of fruit and juice it, so the honest question is what the
 * fruit cost and how much juice came out of it.
 */
const SIZE_PRESETS = {
  [INGREDIENT_CATEGORIES.BITTERS]: [
    { label: '100 ml', ml: 100 },
    { label: '150 ml', ml: 150 },
    { label: '200 ml', ml: 200 },
    { label: '375 ml', ml: 375 },
  ],
  [INGREDIENT_CATEGORIES.CITRUS]: [
    { label: '500 ml', ml: 500 },
    { label: '750 ml', ml: 750 },
    { label: '1 L', ml: 1000 },
    { label: '2 L', ml: 2000 },
  ],
  [INGREDIENT_CATEGORIES.JUICE]: [
    { label: '500 ml', ml: 500 },
    { label: '1 L', ml: 1000 },
    { label: '1.89 L', ml: 1890 },
    { label: '2 L', ml: 2000 },
  ],
  [INGREDIENT_CATEGORIES.SYRUP]: [
    { label: '250 ml', ml: 250 },
    { label: '500 ml', ml: 500 },
    { label: '750 ml', ml: 750 },
    { label: '1 L', ml: 1000 },
  ],
  [INGREDIENT_CATEGORIES.MIXER]: [
    { label: '200 ml', ml: 200 },
    { label: '330 ml', ml: 330 },
    { label: '750 ml', ml: 750 },
    { label: '1 L', ml: 1000 },
    { label: '2 L', ml: 2000 },
  ],
  [INGREDIENT_CATEGORIES.DAIRY]: [
    { label: '500 ml', ml: 500 },
    { label: '1 L', ml: 1000 },
    { label: '2 L', ml: 2000 },
  ],
  [INGREDIENT_CATEGORIES.OTHER]: [
    { label: '100 g', ml: 100 },
    { label: '250 g', ml: 250 },
    { label: '500 g', ml: 500 },
    { label: '1 kg', ml: 1000 },
  ],
};

/** Spirits, liqueurs, amari and fortified wine all come in bottles. */
const DEFAULT_SIZES = [
  { label: '375 ml', ml: 375 },
  { label: '700 ml', ml: 700 },
  { label: '750 ml', ml: 750 },
  { label: '1 L', ml: 1000 },
  { label: '1.75 L', ml: 1750 },
];

function sizesFor(category) {
  return SIZE_PRESETS[category] || DEFAULT_SIZES;
}

/** What to call the two numbers, which is not "bottle" for half the list. */
function costLabels(category) {
  if (category === INGREDIENT_CATEGORIES.CITRUS || category === INGREDIENT_CATEGORIES.JUICE) {
    return { cost: 'Cost of the fruit', size: 'Juice you got out of it' };
  }
  if (category === INGREDIENT_CATEGORIES.SYRUP) {
    return { cost: 'Cost to buy or make', size: 'How much it made' };
  }
  if (category === INGREDIENT_CATEGORIES.OTHER) {
    return { cost: 'What it cost', size: 'How much you got' };
  }
  return { cost: 'Bottle cost', size: 'Bottle size' };
}

function CostScreen({ book, index, commit, pop }) {
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState(null);

  const prices = book.prices || {};

  /**
   * Ordered by how many recipes pour each thing, not alphabetically.
   *
   * Pricing 240 ingredients is a job nobody finishes. Pricing the twenty at
   * the top covers most of what a bar actually sells, and putting them first
   * is the difference between a feature people use and one they abandon on
   * the second screen.
   */
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return ingredientsByUsage(index).filter(
      (x) => !s || x.ingredient.name.toLowerCase().includes(s)
    );
  }, [index, q]);

  const pricedCount = Object.keys(prices).length;

  return (
    <>
      <TopBar onBack={pop} title="Pour cost" />

      <div className="bp-body">
        <div className="bp-block">
          <span className="bp-eyebrow">
            {pricedCount === 0
              ? 'Price the ones at the top first — they are in the most drinks. Twenty gets you most of the menu.'
              : `${pricedCount} priced. Costs show on any drink where everything pourable has a price.`}
          </span>
        </div>

        {rows.map(({ ingredient: i, uses }) => {
          const p = prices[i.id];
          const perOz = p ? (p.cost / p.sizeMl) * 29.5735 : 0;
          const isOpen = openId === i.id;
          const sizes = sizesFor(i.category);
          const labels = costLabels(i.category);
          return (
            <div key={i.id}>
              <button
                className="bp-result"
                onClick={() => setOpenId(isOpen ? null : i.id)}
              >
                <span className="bp-result-name">{i.name}</span>
                <span className={`bp-result-base${p ? ' bp-avail bp-avail-sub' : ''}`}>
                  {p ? `$${perOz.toFixed(2)}/oz` : `${uses} drinks`}
                </span>
              </button>

              {isOpen && (
                <div className="bp-prep-open">
                  <div className="bp-field">
                    <label>{labels.cost}</label>
                    <div className="bp-yield-row">
                      <span className="bp-unit-tag">$</span>
                      <AmountInput
                        className="bp-yield-amount"
                        value={p?.cost ?? null}
                        onChange={(cost) =>
                          commit(setIngredientPrice(book, i.id, cost, p?.sizeMl || sizes[0].ml))
                        }
                      />
                    </div>
                  </div>

                  <div className="bp-field">
                    <label>{labels.size}</label>
                    <div className="bp-yield-row">
                      <AmountInput
                        className="bp-yield-amount"
                        value={p?.sizeMl ?? null}
                        onChange={(ml) =>
                          commit(setIngredientPrice(book, i.id, p?.cost || 0, ml))
                        }
                      />
                      <span className="bp-unit-tag">ml</span>
                    </div>
                  </div>

                  <div className="bp-chiprow">
                    {sizes.map((sz) => (
                      <button
                        key={sz.ml}
                        className={`bp-chip${p?.sizeMl === sz.ml ? ' is-on' : ''}`}
                        onClick={() =>
                          commit(setIngredientPrice(book, i.id, p?.cost || 0, sz.ml))
                        }
                      >
                        {sz.label}
                      </button>
                    ))}
                  </div>

                  {p && (
                    <>
                      <div className="bp-readouts">
                        <Readout label="Per oz" value={`$${perOz.toFixed(2)}`} />
                        <Readout
                          label="In"
                          value={`${uses} ${uses === 1 ? 'drink' : 'drinks'}`}
                        />
                      </div>
                      <button
                        className="bp-addrow"
                        onClick={() => {
                          buzz('warn');
                          commit(clearIngredientPrice(book, i.id));
                        }}
                      >
                        Clear this price
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="bp-searchbar">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find an ingredient"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// 86 history — what keeps running out
// ---------------------------------------------------------------------------

const HISTORY_WINDOWS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
];

function HistoryScreen({ book, index, commit, pop }) {
  const [days, setDays] = useState(30);
  const [confirmClear, setConfirmClear] = useState(false);

  const rows = useMemo(() => eightySixHistory(book, { days }), [book, days]);
  const total = rows.reduce((n, r) => n + r.count, 0);

  return (
    <>
      <TopBar
        onBack={pop}
        title="Ran out"
        action={
          (book.log86 || []).length > 0
            ? {
                text: confirmClear ? 'Sure?' : 'Clear',
                onClick: () => {
                  if (confirmClear) {
                    buzz('warn');
                    commit(clear86History(book));
                    setConfirmClear(false);
                  } else {
                    setConfirmClear(true);
                  }
                },
              }
            : undefined
        }
      />

      <div className="bp-body">
        <div className="bp-chiprow">
          {HISTORY_WINDOWS.map((w) => (
            <button
              key={w.days}
              className={`bp-chip${days === w.days ? ' is-on' : ''}`}
              onClick={() => setDays(w.days)}
            >
              {w.label}
            </button>
          ))}
        </div>

        {rows.length === 0 ? (
          <div className="bp-empty">
            Nothing 86&apos;d in the last {days} days. This fills itself in as you use the
            board.
          </div>
        ) : (
          <>
            <div className="bp-group-head">
              {rows.length} {rows.length === 1 ? 'ingredient' : 'ingredients'} · {total} times
            </div>
            {rows.map((r) => {
              const ing = index.ingredientsById[r.ing];
              const ago = Math.round((Date.now() - r.lastAt) / 86400000);
              return (
                <div key={r.ing} className="bp-result">
                  <span className="bp-result-name">{ing?.name || r.ing}</span>
                  <span className="bp-result-base">
                    {r.count}× · {ago === 0 ? 'today' : `${ago}d ago`}
                  </span>
                </div>
              );
            })}
            <div className="bp-block">
              <span className="bp-eyebrow">
                Counts how many times each thing went on the board, not how long it stayed.
                Anything near the top is worth a word with whoever orders.
              </span>
            </div>
          </>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Techniques — the arithmetic behind advanced prep
// ---------------------------------------------------------------------------

/**
 * Per-screen oz/ml switch.
 *
 * Starts from the default in Settings and overrides it for this screen only.
 * Deliberately not saved: a bartender working a metric spec off a printout
 * wants that one drink in ml, not their whole book flipped — and flipping it
 * back afterwards is the kind of chore that makes people stop using a setting.
 */
function UnitToggle({ value, onChange }) {
  return (
    <span className="bp-unit-toggle">
      {[UNITS.OZ, UNITS.ML].map((u) => (
        <button
          key={u}
          className={value === u ? 'is-on' : ''}
          onClick={() => {
            buzz('tap');
            onChange(u);
          }}
        >
          {u}
        </button>
      ))}
    </span>
  );
}

/** A labelled number, sized to be read off a bench rather than squinted at. */
function Readout({ label, value, note }) {
  return (
    <div className="bp-readout">
      <span className="bp-readout-label">{label}</span>
      <span className="bp-readout-value">{value}</span>
      {note && <span className="bp-readout-note">{note}</span>}
    </div>
  );
}

function TechniquesScreen({ pop }) {
  const [open, setOpen] = useState('acid');

  const [acidMl, setAcidMl] = useState(500);
  const [juiceId, setJuiceId] = useState('orange');
  const [targetId, setTargetId] = useState('lime');
  const juice = JUICE_ACIDITY.find((j) => j.id === juiceId) || JUICE_ACIDITY[0];
  const acidTarget = ACID_TARGETS.find((t) => t.id === targetId) || ACID_TARGETS[0];
  const acid = acidAdjustment(acidMl || 0, juice.percent, acidTarget);

  const [batchMl, setBatchMl] = useState(2000);
  const clar = milkClarification(batchMl || 0);

  const [tempC, setTempC] = useState(3);
  const [carbId, setCarbId] = useState('standard');
  const carbTarget = CARBONATION_TARGETS.find((c) => c.id === carbId) || CARBONATION_TARGETS[1];
  const psi = carbonationPressure(carbTarget.volumes, tempC ?? 0);
  const [specMl, setSpecMl] = useState(900);
  const carbDil = carbonationDilution(specMl || 0, 0.2);

  const [spiritMl, setSpiritMl] = useState(750);
  const [fatId, setFatId] = useState('butter');
  const fat = FATS.find((f) => f.id === fatId) || FATS[0];
  const wash = fatWash(spiritMl || 0, fat);

  const mlField = (label, value, onChange, unit = 'ml') => (
    <div className="bp-field">
      <label>{label}</label>
      <div className="bp-yield-row">
        <AmountInput className="bp-yield-amount" value={value} onChange={onChange} />
        <span className="bp-unit-tag">{unit}</span>
      </div>
    </div>
  );

  const section = (id, title, body) => (
    <section key={id}>
      <button
        className="bp-group-head bp-group-toggle"
        onClick={() => setOpen(open === id ? '' : id)}
      >
        <span className={`bp-chev${open === id ? ' is-open' : ''}`}>›</span>
        {title}
      </button>
      {open === id && <div className="bp-technique">{body}</div>}
    </section>
  );

  return (
    <>
      <TopBar onBack={pop} title="Techniques" />

      <div className="bp-body">
        {section(
          'acid',
          'Acid adjustment',
          <>
            <p className="bp-spec-note">
              Turns a juice that is not sour enough into one that reads as lemon or lime.
              Weigh the acid in, stir until it clears, taste before you commit it.
            </p>

            {mlField('Juice to adjust', acidMl, setAcidMl)}

            <div className="bp-field">
              <label>Starting from</label>
              <select value={juiceId} onChange={(e) => setJuiceId(e.target.value)}>
                {JUICE_ACIDITY.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.label} · {j.percent}%
                  </option>
                ))}
              </select>
            </div>

            <div className="bp-field">
              <label>Should taste like</label>
              <select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                {ACID_TARGETS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} · {t.percent}%
                  </option>
                ))}
              </select>
            </div>

            {acid.alreadyThere ? (
              <p className="bp-spec-note">
                {juice.label} is already at or above that. Nothing to add.
              </p>
            ) : (
              <div className="bp-readouts">
                <Readout label="Citric acid" value={formatGrams(acid.citricG)} />
                {acidTarget.malic > 0 && (
                  <Readout label="Malic acid" value={formatGrams(acid.malicG)} />
                )}
                <Readout
                  label="Raises acidity"
                  value={`+${acid.deficit.toFixed(1)}%`}
                  note="fruit varies — taste it"
                />
              </div>
            )}
          </>
        )}

        {section(
          'clarify',
          'Milk punch',
          <>
            <p className="bp-spec-note">
              Add the acidified batch to the milk, not the other way round. It curdles on
              contact, rests an hour, then goes through a filter twice.
            </p>

            {mlField('Acidified batch, before milk', batchMl, setBatchMl)}

            <div className="bp-readouts">
              <Readout label="Whole milk" value={formatMl(clar.milkMl)} note="one part to four" />
              <Readout label="Combined" value={formatMl(clar.combinedMl)} note="before straining" />
              <Readout
                label="Expect back"
                value={`${formatMl(clar.yieldLowMl)} – ${formatMl(clar.yieldHighMl)}`}
                note="the curd keeps the rest"
              />
              <Readout
                label="Citrus needed"
                value={`${formatMl(clar.minCitrusMl)} min`}
                note="or it will not break"
              />
            </div>
          </>
        )}

        {section(
          'carb',
          'Carbonation',
          <>
            <p className="bp-warn">
              Use vessels rated for pressure. Never carbonate in a bottle that was not made
              for it, and never leave one on gas unattended.
            </p>

            {mlField('Liquid temperature', tempC, setTempC, '°C')}

            <div className="bp-field">
              <label>How hard</label>
              <select value={carbId} onChange={(e) => setCarbId(e.target.value)}>
                {CARBONATION_TARGETS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} · {c.volumes} vol
                  </option>
                ))}
              </select>
            </div>

            <div className="bp-readouts">
              <Readout
                label="Set regulator to"
                value={`${Math.max(0, psi).toFixed(0)} psi`}
                note={tempC > 6 ? 'colder would need far less' : 'good and cold'}
              />
            </div>

            {mlField('Spec volume, undiluted', specMl, setSpecMl)}

            <div className="bp-readouts">
              <Readout
                label="Add water"
                value={formatMl(carbDil.waterMl)}
                note="the shake it will never get"
              />
              <Readout label="Bottle at" value={formatMl(carbDil.finishedMl)} />
            </div>
          </>
        )}

        {section(
          'fat',
          'Fat washing',
          <>
            <p className="bp-spec-note">
              Stir the melted fat through the spirit, leave it four hours at room
              temperature, then freeze overnight and lift the cap off. Coffee filter after
              that if you want it clear.
            </p>

            {mlField('Spirit', spiritMl, setSpiritMl)}

            <div className="bp-field">
              <label>Fat</label>
              <select value={fatId} onChange={(e) => setFatId(e.target.value)}>
                {FATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="bp-readouts">
              <Readout
                label="Use"
                value={`${formatGrams(wash.lowG)} – ${formatGrams(wash.highG)}`}
                note="start low and taste"
              />
            </div>
          </>
        )}

        <div className="bp-block">
          <span className="bp-eyebrow">
            Every number here is a starting point. Fruit, fat and palates all vary — these
            get you close enough to taste against, not close enough to skip tasting.
          </span>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Prep editor
// ---------------------------------------------------------------------------

const PREP_UNITS = [UNITS.G, UNITS.ML, UNITS.KG, UNITS.L, UNITS.PIECE, UNITS.OZ];

const BLANK_PREP = () => ({
  id: '',
  name: '',
  source: 'user',
  seedId: null,
  makes: '',
  yieldMl: 1000,
  ingredients: [{ name: '', amount: 500, unit: UNITS.G }],
  steps: '',
  keeps: '',
  keepsShort: '',
});

function PrepEditScreen({ prepId, book, commit, pop }) {
  const all = useMemo(() => resolvePreps(book), [book]);
  const original = prepId ? all.find((p) => p.id === prepId) : null;
  const [draft, setDraft] = useState(() => (original ? { ...original } : BLANK_PREP()));

  /**
   * Yield is stored in ml because everything scales off it — but nobody
   * measures a batch that way. You fill a 32 oz bottle, or a litre bottle.
   * Forcing the conversion before you could save was asking for arithmetic to
   * describe a number printed on the label.
   *
   * Only the entry changes. The stored value is still ml.
   */
  const [yieldUnit, setYieldUnit] = useState(UNITS.ML);

  const YIELD_UNITS = [
    { unit: UNITS.ML, label: 'ml', per: 1 },
    { unit: UNITS.OZ, label: 'oz', per: 29.5735 },
    { unit: UNITS.L, label: 'L', per: 1000 },
  ];
  const perYieldUnit = YIELD_UNITS.find((u) => u.unit === yieldUnit)?.per || 1;
  // Rounded for display only; the stored ml is exactly what was entered.
  const yieldShown = draft.yieldMl ? Number((draft.yieldMl / perYieldUnit).toFixed(2)) : null;

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const setLine = (i, patch) =>
    setDraft((d) => ({
      ...d,
      ingredients: d.ingredients.map((l, j) => (j === i ? { ...l, ...patch } : l)),
    }));

  const save = () => {
    const lines = draft.ingredients.filter((l) => l.name.trim());
    if (!draft.name.trim() || lines.length === 0 || !draft.yieldMl) return;
    buzz('commit');
    const { book: next } = upsertPrep(book, {
      ...draft,
      ingredients: lines,
      // Fall back to the long form so the list row is never blank.
      keepsShort: (draft.keepsShort || draft.keeps || '').split(' ').slice(0, 2).join(' '),
    });
    commit(next);
    pop();
  };

  const isFork = original?.source === 'user' && original?.seedId;
  const willFork = original && (!original.source || original.source === 'seed');

  return (
    <>
      <TopBar
        onBack={pop}
        title={prepId ? 'Edit prep' : 'New prep'}
        action={{ text: 'Save', onClick: save }}
      />

      <div className="bp-body bp-body-safe">
        {willFork && (
          <div className="bp-warn">
            Saving keeps your version and leaves the original alone. You can go back to it any
            time.
          </div>
        )}

        <div className="bp-field">
          <label>Name</label>
          <input value={draft.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
        </div>

        <div className="bp-field">
          <label>Makes — finished volume</label>
          <div className="bp-yield-row">
            <AmountInput
              className="bp-yield-amount"
              value={yieldShown}
              onChange={(v) => set({ yieldMl: v ? v * perYieldUnit : 0 })}
            />
            <select
              className="bp-ing-unit"
              value={yieldUnit}
              onChange={(e) => setYieldUnit(e.target.value)}
            >
              {YIELD_UNITS.map((u) => (
                <option key={u.unit} value={u.unit}>
                  {u.label}
                </option>
              ))}
            </select>
          </div>

          {/* The bottles people actually decant into — faster than typing, and
              it removes the conversion entirely. */}
          <div className="bp-chiprow bp-yield-presets">
            {PREP_SIZES.map((sz) => (
              <button
                key={sz.label}
                className={`bp-chip${Math.abs((draft.yieldMl || 0) - sz.ml) < 1 ? ' is-on' : ''}`}
                onClick={() => set({ yieldMl: sz.ml })}
              >
                {sz.label}
              </button>
            ))}
          </div>

          <span className="bp-spec-note">
            {draft.yieldMl
              ? `${Math.round(draft.yieldMl)} ml. Everything scales off this, so it has to be the finished yield — not the sum of what goes in.`
              : 'Everything scales off this, so it has to be the finished yield — not the sum of what goes in.'}
          </span>
        </div>

        <span className="bp-group-head">Ingredients</span>
        {draft.ingredients.map((l, i) => (
          <div className="bp-ing-row" key={i}>
            <AmountInput value={l.amount} onChange={(amount) => setLine(i, { amount })} />
            <select
              className="bp-ing-unit"
              value={l.unit}
              onChange={(e) => setLine(i, { unit: e.target.value })}
            >
              {PREP_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
            <input
              className="bp-ing-name"
              placeholder="Sugar, water, ginger juice…"
              value={l.name}
              onChange={(e) => setLine(i, { name: e.target.value })}
            />
            <button
              className="bp-x"
              onClick={() =>
                setDraft((d) => ({ ...d, ingredients: d.ingredients.filter((_, j) => j !== i) }))
              }
            >
              ×
            </button>
          </div>
        ))}
        <button
          className="bp-addrow"
          onClick={() =>
            setDraft((d) => ({
              ...d,
              ingredients: [...d.ingredients, { name: '', amount: 100, unit: UNITS.G }],
            }))
          }
        >
          + Add ingredient
        </button>

        <div className="bp-field">
          <label>Method</label>
          <textarea
            rows={4}
            value={draft.steps ?? ''}
            onChange={(e) => set({ steps: e.target.value })}
          />
        </div>

        <div className="bp-field">
          <label>Keeps</label>
          <input
            value={draft.keeps ?? ''}
            placeholder="About a month refrigerated"
            onChange={(e) => set({ keeps: e.target.value })}
          />
        </div>

        {isFork && (
          <button
            className="bp-setting bp-danger"
            onClick={() => {
              commit(revertPrepToSeed(book, prepId));
              pop();
            }}
          >
            Go back to the original
          </button>
        )}
        {prepId && (
          <button
            className="bp-setting bp-danger"
            onClick={() => {
              buzz('warn');
            commit(deletePrep(book, prepId));
              pop();
            }}
          >
            Remove from my prep list
          </button>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Import a written spec
// ---------------------------------------------------------------------------

/**
 * Paste a spec, confirm what the parser made of it, save.
 *
 * The confirm step is not optional and never will be. A misread spec that
 * saved itself is worse than one you had to type, because you would go on to
 * trust it during service. Everything here is a draft until you tap Save.
 */
function ImportScreen({ book, index, commit, pop, isPremium, onBlocked }) {
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState(null); // null = not parsed yet
  const [saved, setSaved] = useState(0);

  const nameByIngId = useMemo(() => {
    const m = {};
    for (const i of index.ingredients) m[i.id] = i.name;
    return m;
  }, [index]);

  /**
   * Turn a parse into something editable.
   *
   * The parser reports what it read; from here on it is a draft you own. An
   * ingredient it could not place keeps its original text in `_typed` so you
   * can correct the wording rather than retype the line, and a line it read
   * with no amount arrives blank rather than as a zero — a 0 oz pour saved
   * into your book is worse than an empty field asking to be filled.
   */
  const toEditable = (d) => ({
    name: d.name || '',
    method: d.method || '',
    glass: d.glass || '',
    ice: d.ice || '',
    garnish: d.garnish || '',
    steps: d.steps || '',
    ingredients: d.lines.map((l) => ({
      ingredientId: l.ingredientId || '',
      amount: l.amount || null,
      unit: l.unit || UNITS.OZ,
      optional: l.optional,
      note: l.note || '',
      _typed: l.ingredientId ? undefined : l.display,
      _score: l.score,
    })),
  });

  const run = () => {
    const parsed = splitSpecs(text)
      .map((chunk) => parseSpecText(chunk, index))
      .filter((d) => d.lines.length > 0)
      .map(toEditable);
    buzz(parsed.length ? 'commit' : 'warn');
    setDrafts(parsed);
  };

  const setDraft = (di, patch) =>
    setDrafts((ds) => ds.map((d, j) => (j === di ? { ...d, ...patch } : d)));

  const setLine = (di, li, patch) =>
    setDrafts((ds) =>
      ds.map((d, j) =>
        j === di
          ? { ...d, ingredients: d.ingredients.map((l, k) => (k === li ? { ...l, ...patch } : l)) }
          : d
      )
    );

  const dropLine = (di, li) =>
    setDrafts((ds) =>
      ds.map((d, j) =>
        j === di ? { ...d, ingredients: d.ingredients.filter((_, k) => k !== li) } : d
      )
    );

  const addLine = (di) =>
    setDrafts((ds) =>
      ds.map((d, j) =>
        j === di
          ? { ...d, ingredients: [...d.ingredients, { ingredientId: '', amount: 0.75, unit: UNITS.OZ, _typed: '' }] }
          : d
      )
    );

  const drop = (di) => setDrafts((ds) => ds.filter((_, j) => j !== di));

  /** A line is ready when it names something and pours some of it. */
  const lineReady = (l) =>
    (l.ingredientId || (l._typed || '').trim()) && typeof l.amount === 'number' && l.amount > 0;

  const saveOne = (d, di) => {
    if (!canAddRecipe((book.userRecipes || []).length + saved, isPremium)) {
      onBlocked();
      return;
    }

    // Anything still typed rather than picked becomes a custom ingredient, the
    // same way the recipe editor handles it.
    let working = book;
    const lines = [];
    for (const l of d.ingredients) {
      if (!lineReady(l)) continue;
      const typed = (l._typed || '').trim();
      if (l.ingredientId && !typed) {
        lines.push({ ingredientId: l.ingredientId, amount: l.amount, unit: l.unit, optional: l.optional, note: l.note });
        continue;
      }
      const hit = index.ingredients.find(
        (i) => i.name.toLowerCase() === typed.toLowerCase()
      );
      if (hit) {
        lines.push({ ingredientId: hit.id, amount: l.amount, unit: l.unit, optional: l.optional, note: l.note });
        continue;
      }
      const res = addCustomIngredient(working, { name: typed, category: 'other', abv: 0 });
      working = res.book;
      lines.push({ ingredientId: res.ingredient.id, amount: l.amount, unit: l.unit, optional: l.optional, note: l.note });
    }

    if (!d.name.trim() || lines.length === 0) return;

    const recipe = normalizeRecipe({
      name: d.name.trim(),
      source: RECIPE_SOURCE.USER,
      ingredients: lines,
      method: d.method || METHODS.SHAKE,
      glass: d.glass || GLASSES.COUPE,
      ice: d.ice || ICE.NONE,
      garnish: d.garnish,
      steps: d.steps,
      tags: ['imported'],
    });
    buzz('commit');
    commit(upsertRecipe(working, recipe).book);
    setSaved((n) => n + 1);
    drop(di);
  };

  return (
    <>
      <TopBar
        onBack={pop}
        title="Import a spec"
        action={drafts ? { text: 'Edit text', onClick: () => setDrafts(null) } : undefined}
      />

      <div className="bp-body">
        {drafts === null ? (
          <>
            <div className="bp-block">
              <span className="bp-eyebrow">
                Paste one spec or a whole page. Leave a blank line between drinks and each
                one is read separately. Everything stays editable, and nothing saves until
                you say so.
              </span>
            </div>
            <div className="bp-field">
              <textarea
                className="bp-import-text"
                rows={14}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={'Negroni\n1 oz gin\n1 oz Campari\n1 oz sweet vermouth\nStir, rocks, orange peel'}
                autoCapitalize="off"
                spellCheck={false}
              />
            </div>
            <button className="bp-addrow" onClick={run} disabled={!text.trim()}>
              Read this
            </button>
          </>
        ) : drafts.length === 0 ? (
          <div className="bp-empty">
            {saved > 0
              ? `${saved} ${saved === 1 ? 'recipe' : 'recipes'} added. Paste more, or head back.`
              : "Couldn't find any ingredient lines in that. Check the text and try again."}
          </div>
        ) : (
          <>
            {drafts.map((d, di) => {
              const usable = d.ingredients.filter(lineReady).length;
              // A second Negroni landing silently is the thing that turns a
              // library into a mess. Named rather than blocked — importing a
              // deliberate variant under the same name is legitimate.
              const clash = d.name.trim()
                ? index.recipes.find(
                    (r) => r.name.toLowerCase() === d.name.trim().toLowerCase()
                  )
                : null;
              const needsAmount = d.ingredients.filter(
                (l) => (l.ingredientId || l._typed) && !(l.amount > 0)
              ).length;
              const unsure = d.ingredients.filter(
                (l) => l.ingredientId && l._score > 0 && l._score < 0.8
              ).length;

              return (
                <div key={di} className="bp-block bp-draft">
                  <div className="bp-field">
                    <label>Name</label>
                    <input
                      value={d.name}
                      onChange={(e) => setDraft(di, { name: e.target.value })}
                      placeholder="Untitled"
                    />
                  </div>

                  <span className="bp-group-head">Spec</span>
                  {d.ingredients.map((l, li) => (
                    <div className="bp-ing-row" key={li}>
                      <AmountInput
                        value={l.amount}
                        onChange={(amount) => setLine(di, li, { amount })}
                      />
                      <select
                        className="bp-ing-unit"
                        value={l.unit}
                        onChange={(e) => setLine(di, li, { unit: e.target.value })}
                      >
                        {Object.values(UNITS).map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                      <IngredientField
                        className={`bp-ing-name${
                          !l.ingredientId && !(l._typed || '').trim() ? ' is-unknown' : ''
                        }${l.ingredientId && l._score > 0 && l._score < 0.8 ? ' is-shaky' : ''}`}
                        value={l.ingredientId}
                        typed={l._typed}
                        ingredients={index.ingredients}
                        nameById={nameByIngId}
                        onChange={(patch) =>
                          setLine(di, li, {
                            _typed: patch.typed,
                            ingredientId: patch.ingredientId,
                            _score: patch.ingredientId ? 1 : 0,
                          })
                        }
                      />
                      {/* Without this the screen dead-ends: an ingredient the
                          parser did not know meant leaving, adding it in My
                          bar, coming back and pasting again. */}
                      {!l.ingredientId && (l._typed || '').trim() && (
                        <button
                          className="bp-x bp-add-ing"
                          title={`Add ${l._typed.trim()}`}
                          onClick={() => {
                            const name = l._typed.trim();
                            const res = addCustomIngredient(book, {
                              name,
                              category: 'other',
                              abv: 0,
                            });
                            buzz('commit');
                            commit(res.book);
                            setLine(di, li, {
                              ingredientId: res.ingredient.id,
                              _typed: undefined,
                              _score: 1,
                            });
                          }}
                        >
                          +
                        </button>
                      )}
                      <button className="bp-x" onClick={() => dropLine(di, li)}>
                        ×
                      </button>
                    </div>
                  ))}

                  <button className="bp-addrow" onClick={() => addLine(di)}>
                    Add a line
                  </button>

                  <div className="bp-field">
                    <label>Method</label>
                    <select
                      value={d.method}
                      onChange={(e) => setDraft(di, { method: e.target.value })}
                    >
                      <option value="">— pick —</option>
                      {Object.values(METHODS).map((m) => (
                        <option key={m} value={m}>
                          {label('method', m)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="bp-field">
                    <label>Glass</label>
                    <select
                      value={d.glass}
                      onChange={(e) => setDraft(di, { glass: e.target.value })}
                    >
                      <option value="">— pick —</option>
                      {Object.values(GLASSES).map((g) => (
                        <option key={g} value={g}>
                          {label('glass', g)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="bp-field">
                    <label>Ice</label>
                    <select value={d.ice} onChange={(e) => setDraft(di, { ice: e.target.value })}>
                      <option value="">— pick —</option>
                      {Object.values(ICE).map((i) => (
                        <option key={i} value={i}>
                          {label('ice', i)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="bp-field">
                    <label>Garnish</label>
                    <input
                      value={d.garnish}
                      onChange={(e) => setDraft(di, { garnish: e.target.value })}
                    />
                  </div>

                  <div className="bp-field">
                    <label>Method notes</label>
                    <textarea
                      rows={3}
                      value={d.steps}
                      onChange={(e) => setDraft(di, { steps: e.target.value })}
                    />
                  </div>

                  {clash && (
                    <p className="bp-spec-note bp-bitters">
                      You already have a {clash.name}. Saving this adds a second one — rename
                      it, or open the original and edit that instead.
                    </p>
                  )}

                  {(needsAmount > 0 || unsure > 0) && (
                    <p className="bp-spec-note">
                      {needsAmount > 0 &&
                        `${needsAmount} ${needsAmount === 1 ? 'line needs' : 'lines need'} an amount. `}
                      {unsure > 0 && `${unsure} came back uncertain — worth a look.`}
                    </p>
                  )}

                  <div className="bp-actions">
                    <button onClick={() => drop(di)}>Skip</button>
                    <button
                      className="is-on"
                      onClick={() => saveOne(d, di)}
                      disabled={usable === 0 || !d.name.trim()}
                    >
                      Save{usable ? ` · ${usable}` : ''}
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// My bar — what this bar carries
// ---------------------------------------------------------------------------

// Category order for the list. Spirits first because that is what people
// switch off; garnishes last because almost nobody bothers.
const BAR_ORDER = [
  INGREDIENT_CATEGORIES.SPIRIT,
  INGREDIENT_CATEGORIES.LIQUEUR,
  INGREDIENT_CATEGORIES.AMARO,
  INGREDIENT_CATEGORIES.FORTIFIED,
  INGREDIENT_CATEGORIES.BITTERS,
  INGREDIENT_CATEGORIES.SYRUP,
  INGREDIENT_CATEGORIES.CITRUS,
  INGREDIENT_CATEGORIES.JUICE,
  INGREDIENT_CATEGORIES.DAIRY,
  INGREDIENT_CATEGORIES.MIXER,
  INGREDIENT_CATEGORIES.OTHER,
  INGREDIENT_CATEGORIES.GARNISH,
];

function BarScreen({
  book, index, commit, pop,
  notCarried86, onCarried, onCarriedMany, onClearCarried, shared,
}) {
  const [q, setQ] = useState('');
  // Sections start closed. 226 ingredients in one flat list means Lillet sits
  // behind 87 rows of spirits and liqueurs, which is the same as not being
  // there. Closed, the whole back bar fits on one screen and you drill in.
  const [open, setOpen] = useState(() => new Set());
  const [adding, setAdding] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  // id of the custom ingredient armed for deletion, and why one was refused
  const [armed, setArmed] = useState(null);
  const [blocked, setBlocked] = useState('');

  // The bar's list when connected, this phone's when not. `book` stays the
  // true local book — custom ingredients still come off it.
  const off = useMemo(() => new Set(notCarried86), [notCarried86]);
  const searching = q.trim().length > 0;

  const groups = useMemo(() => {
    const s = q.trim().toLowerCase();
    const byCat = new Map();
    for (const i of index.ingredients) {
      if (
        s &&
        !i.name.toLowerCase().includes(s) &&
        !(i.aliases || []).some((a) => a.toLowerCase().includes(s))
      ) {
        continue;
      }
      if (!byCat.has(i.category)) byCat.set(i.category, []);
      byCat.get(i.category).push(i);
    }
    for (const list of byCat.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return BAR_ORDER.filter((c) => byCat.has(c)).map((c) => [c, byCat.get(c)]);
  }, [index, q]);

  // What switching things off actually costs, so the decision has a price tag.
  const cost = useMemo(() => {
    if (off.size === 0) return 0;
    return index.recipes.filter((r) =>
      r.ingredients.some((l) => !l.optional && off.has(l.ingredientId))
    ).length;
  }, [index, off]);

  const toggleSection = (cat) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const flip = (id) => {
    buzz('tap');
    onCarried(id, off.has(id));
  };

  const remove = (ing) => {
    if (armed !== ing.id) {
      setArmed(ing.id);
      setBlocked('');
      return;
    }
    const res = deleteCustomIngredient(book, ing.id);
    if (!res.ok) {
      buzz('warn');
      setArmed(null);
      setBlocked(
        res.reason === 'in-use'
          ? `${ing.name} is still in ${res.blocking.length} ${
              res.blocking.length === 1 ? 'recipe' : 'recipes'
            } — ${res.blocking
              .slice(0, 3)
              .map((r) => r.name)
              .join(', ')}${res.blocking.length > 3 ? '…' : ''}. Remove it from those first.`
          : `${ing.name} ships with Barproof and can't be deleted. Switch it off instead.`
      );
      return;
    }
    buzz('commit');
    commit(res.book);
    setArmed(null);
    setBlocked('');
  };

  const setGroup = (list, carried) => {
    buzz('commit');
    // Only the ones that would actually change. arrayUnion/arrayRemove are
    // idempotent so passing the rest would be harmless, but a category can be
    // 80 ids and there is no reason to send them.
    const changing = list
      .filter((i) => off.has(i.id) === carried)
      .map((i) => i.id);
    if (changing.length) onCarriedMany(changing, carried);
  };

  return (
    <>
      <div className="bp-topbar">
        <button className="bp-back" onClick={pop}>
          ‹
        </button>
        <span className="bp-topbar-title">
          <Brand title="My bar" />
        </span>
        {off.size > 0 && (
          <button
            className="bp-topbar-action"
            onClick={() => {
              if (confirmReset) {
                buzz('warn');
                onClearCarried();
                setConfirmReset(false);
              } else {
                setConfirmReset(true);
              }
            }}
          >
            {confirmReset ? 'Sure?' : 'Reset'}
          </button>
        )}
      </div>

      <div className="bp-body">
        <div className="bp-block">
          <span className="bp-eyebrow">
            {off.size === 0
              ? 'Everything is on. Switch off what you do not stock — drinks that need it get greyed out, nothing disappears.'
              : `${off.size} switched off · ${cost} of ${index.recipes.length} drinks affected`}
          </span>
        </div>

        {/* What a place stocks is a fact about the place, not about whoever is
            holding the phone — so on a shared bar this list belongs to the bar
            and everyone edits the same one. Said outright because otherwise
            somebody switches off a bottle for the whole room thinking they are
            tidying their own phone. */}
        {shared && (
          <div className="bp-warn">
            This is the bar&apos;s list. Anything you switch off here changes
            for everyone on the board. Your own list is set aside and comes
            back if you leave.
          </div>
        )}

        {adding ? (
          <AddIngredientForm
            book={book}
            commit={commit}
            onDone={() => setAdding(false)}
          />
        ) : (
          <button className="bp-addrow" onClick={() => setAdding(true)}>
            Add an ingredient
          </button>
        )}

        {groups.map(([cat, list]) => {
          const onCount = list.filter((i) => !off.has(i.id)).length;
          // A search should show its hits, not make you open sections to find them.
          const isOpen = searching || open.has(cat);
          return (
            <section key={cat}>
              <div className="bp-group-head bp-bar-head">
                <button className="bp-bar-toggle" onClick={() => toggleSection(cat)}>
                  <span className={`bp-chev${isOpen ? ' is-open' : ''}`}>›</span>
                  {label('category', cat)}
                  <span className="bp-bar-count">
                    {onCount}/{list.length}
                  </span>
                </button>
                {isOpen && (
                  <span className="bp-bar-bulk">
                    <button onClick={() => setGroup(list, true)}>all</button>
                    <button onClick={() => setGroup(list, false)}>none</button>
                  </span>
                )}
              </div>

              {isOpen &&
                list.map((i) => {
                  const carried = !off.has(i.id);
                  return (
                    <div key={i.id} className="bp-bar-line">
                      <button
                        className={`bp-result bp-bar-row${carried ? '' : ' is-off'}`}
                        onClick={() => flip(i.id)}
                      >
                        <span className="bp-result-name">{i.name}</span>
                        {i.isCustom && <span className="bp-spec-opt">yours</span>}
                        <span className={`bp-bar-pip${carried ? ' is-on' : ''}`} />
                      </button>
                      {/* Only ingredients you added. The seed table is what 264
                          recipes point at — switching off is the delete for
                          those, and the row above is how you do it. */}
                      {i.isCustom && (
                        <button
                          className={`bp-x${armed === i.id ? ' is-armed' : ''}`}
                          onClick={() => remove(i)}
                        >
                          {armed === i.id ? 'Delete?' : '×'}
                        </button>
                      )}
                    </div>
                  );
                })}
            </section>
          );
        })}

        {blocked && <p className="bp-spec-note bp-bitters">{blocked}</p>}

        {groups.length === 0 && (
          <p className="bp-empty">
            Nothing matches “{q.trim()}”. Add it as your own ingredient above.
          </p>
        )}
      </div>

      <div className="bp-searchbar">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find an ingredient"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
    </>
  );
}

/**
 * Add a bottle the seed table does not know about.
 *
 * ABV is asked for rather than assumed because it feeds the batch calculator
 * and the spec ABV readout. Left blank it defaults to 0, which is right for
 * a syrup and wrong for a bottle of amaro, so the field explains itself.
 */
function AddIngredientForm({ book, commit, onDone }) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState(INGREDIENT_CATEGORIES.LIQUEUR);
  const [abv, setAbv] = useState('');

  const save = () => {
    const clean = name.trim();
    if (!clean) return;
    const parsed = Number.parseFloat(abv);
    const { book: next } = addCustomIngredient(book, {
      name: clean,
      category,
      abv: Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 100) : 0,
    });
    buzz('commit');
    commit(next);
    onDone();
  };

  return (
    <div className="bp-block bp-addform">
      <span className="bp-eyebrow">New ingredient</span>

      <div className="bp-field">
        <label>Name</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Amaro Nardini"
          autoFocus
        />
      </div>

      <div className="bp-field">
        <label>Category</label>
        <div className="bp-chiprow">
          {BAR_ORDER.map((c) => (
            <button
              key={c}
              className={`bp-chip${category === c ? ' is-on' : ''}`}
              onClick={() => setCategory(c)}
            >
              {label('category', c)}
            </button>
          ))}
        </div>
      </div>

      <div className="bp-field">
        <label>ABV · used for batch strength, leave blank for anything non-alcoholic</label>
        <AmountInput className="" value={abv} onChange={(v) => setAbv(String(v))} />
      </div>

      <div className="bp-actions">
        <button onClick={onDone}>Cancel</button>
        <button className="is-on" onClick={save} disabled={!name.trim()}>
          Add
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Folder sheet
// ---------------------------------------------------------------------------

function FolderSheet({ book, recipeId, commit, onClose }) {
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null);
  const folders = book.folders || [];

  const add = () => {
    const clean = name.trim();
    if (!clean) return;
    buzz('commit');
    const { book: withFolder, folder } = createFolder(book, clean);
    // File the current drink straight into it — making a folder from a recipe
    // and then having to tap it again would be a pointless second step.
    commit(folder ? toggleRecipeInFolder(withFolder, folder.id, recipeId) : withFolder);
    setName('');
  };

  return (
    <>
      <div className="bp-scrim" onClick={onClose} />
      <div className="bp-sheet">
        <div className="bp-sheet-head">
          <div>
            <span className="bp-eyebrow">File this drink</span>
            <h2 className="bp-title-sm">Folders</h2>
          </div>
          <button className="bp-topbar-action" onClick={onClose}>
            Done
          </button>
        </div>

        <div className="bp-sheet-body">
          {folders.length === 0 && (
            <div className="bp-empty">
              Nothing yet. Name a folder below — house menu, summer list, whatever you actually
              call it.
            </div>
          )}

          {folders.map((f) => {
            const on = (f.recipeIds || []).includes(recipeId);
            const arming = confirmDelete === f.id;
            return (
              <div className="bp-folder-row" key={f.id}>
                <button
                  className="bp-folder-main"
                  onClick={() => {
                    buzz('tap');
                    commit(toggleRecipeInFolder(book, f.id, recipeId));
                  }}
                >
                  <span className={`bp-spec-name${on ? '' : ' bp-dimmed'}`}>{f.name}</span>
                  <span className="bp-eyebrow">
                    {on ? '✓ In this folder' : `${(f.recipeIds || []).length} drinks`}
                  </span>
                </button>
                <button
                  className={`bp-x${arming ? ' bp-bitters' : ''}`}
                  onClick={() => {
                    if (arming) {
                      buzz('warn');
                      commit(deleteFolder(book, f.id));
                      setConfirmDelete(null);
                    } else {
                      setConfirmDelete(f.id);
                    }
                  }}
                >
                  {arming ? 'Sure?' : '×'}
                </button>
              </div>
            );
          })}

          <div className="bp-ing-row">
            <input
              className="bp-ing-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="New folder name"
              onKeyDown={(e) => e.key === 'Enter' && add()}
            />
            <button className="bp-topbar-action" onClick={add}>
              Add
            </button>
          </div>

          <div className="bp-block">
            <span className="bp-eyebrow">
              Deleting a folder never deletes the drinks inside it — they stay in your book.
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
