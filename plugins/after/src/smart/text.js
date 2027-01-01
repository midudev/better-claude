// Tiny, dependency-free fuzzy matching tuned for short task descriptions in English and Spanish.

const STOPWORDS = new Set([
  // English
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'at', 'by', 'with', 'from', 'into',
  'it', 'its', 'this', 'that', 'these', 'those', 'my', 'our', 'your', 'me', 'us', 'please', 'task',
  'tasks', 'item', 'one', 'thing', 'stuff', 'about', 'some', 'all', 'is', 'be', 'are', 'was',
  // Spanish
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'y', 'o', 'de', 'del', 'al', 'en', 'con',
  'para', 'por', 'que', 'lo', 'le', 'les', 'se', 'su', 'sus', 'mi', 'mis', 'tu', 'tus', 'este',
  'esta', 'esto', 'ese', 'esa', 'eso', 'tarea', 'tareas', 'cosa', 'porfa', 'favor'
])

const SUFFIXES = [
  ['ciones', 'cion'], ['ations', 'ate'], ['ation', 'ate'], ['iendo', ''], ['ando', ''],
  ['mente', ''], ['ings', ''], ['ing', ''], ['ies', 'y'], ['ers', ''], ['es', ''], ['ed', ''],
  ['er', ''], ['ar', ''], ['ir', ''], ['s', '']
]

/** Lowercase, strip accents and punctuation, collapse whitespace. */
export function normalize (text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export const tokenize = (text) => normalize(text).split(' ').filter(Boolean)

export const keywords = (text) => tokenize(text).filter(word => word.length > 1 && !STOPWORDS.has(word))

const MIN_STEM = 3

/** Very small suffix stripper; good enough to match "adding"/"add" or "tests"/"test". */
export function stem (word) {
  for (const [suffix, replacement] of SUFFIXES) {
    if (word.length - suffix.length >= MIN_STEM && word.endsWith(suffix)) {
      return word.slice(0, -suffix.length) + replacement
    }
  }
  return word
}

const commonPrefix = (a, b) => {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/** 0..1 similarity between two normalized words. */
export function wordSimilarity (a, b) {
  if (a === b) return 1
  const sa = stem(a)
  const sb = stem(b)
  if (sa === sb) return 0.9
  // One word (or its stem) is a prefix of the other: "read"/"readme", "añadir"/"añade"
  const isPrefix = (x, y) => {
    const shorter = Math.min(x.length, y.length)
    return shorter >= MIN_STEM && commonPrefix(x, y) === shorter
  }
  if (isPrefix(a, b) || isPrefix(sa, sb)) return 0.8
  const prefix = commonPrefix(a, b)
  if (prefix >= 5 && prefix >= Math.min(a.length, b.length) * 0.75) return 0.7
  return 0
}

/** The start two words have to share to be alike without one being the start of the other. */
const ALIKE = 5
const INDEXED_TEXTS = 64
const indexes = new Map()

/**
 * The keywords of a text, laid out so the closest one to a word is looked up instead of compared
 * with each: two pasted prompts of a few thousand words took ten seconds to compare. Kept for the
 * last texts, as the same queue is asked again and again.
 */
function indexOf (text) {
  const known = indexes.get(text)
  if (known) return known
  const words = keywords(text)
  const index = { words, whole: new Set(words), starts: new Set(), variants: null }
  // Every fuzzy match preserves the first three characters. Unrelated texts
  // can skip building all the longer prefixes and stems.
  for (const word of index.whole) {
    if (word.length >= MIN_STEM) index.starts.add(word.slice(0, MIN_STEM))
  }
  if (indexes.size >= INDEXED_TEXTS) indexes.clear()
  indexes.set(text, index)
  return index
}

function variantsOf (index) {
  const stems = new Set()
  const stemStarts = new Set()
  const alike = new Map()
  for (const word of index.whole) {
    const root = stem(word)
    for (let size = MIN_STEM + 1; size <= word.length; size++) index.starts.add(word.slice(0, size))
    if (!stems.has(root)) for (let size = MIN_STEM; size <= root.length; size++) stemStarts.add(root.slice(0, size))
    stems.add(root)
    if (word.length < ALIKE) continue
    const start = word.slice(0, ALIKE)
    if (alike.has(start)) alike.get(start).push(word)
    else alike.set(start, [word])
  }
  return { stems, stemStarts, alike }
}

/** Whether `word` starts one of the words, or one of them starts it: three letters at least. */
function sharesStart (word, words, starts) {
  if (word.length < MIN_STEM) return false
  if (starts.has(word)) return true
  for (let size = MIN_STEM; size < word.length; size++) if (words.has(word.slice(0, size))) return true
  return false
}

/** The highest `wordSimilarity` between `word` and the indexed ones. */
function closest (word, index) {
  if (index.whole.has(word)) return 1
  if (!index.starts.has(word.slice(0, MIN_STEM))) return 0
  const variants = index.variants ??= variantsOf(index)
  const root = stem(word)
  if (variants.stems.has(root)) return 0.9
  if (sharesStart(word, index.whole, index.starts) || sharesStart(root, variants.stems, variants.stemStarts)) return 0.8
  const alike = variants.alike.get(word.slice(0, ALIKE)) ?? []
  return alike.some(other => wordSimilarity(word, other) > 0) ? 0.7 : 0
}

/** Whether the two texts share a meaningful word, or two that differ in their ending. */
export function sharesKeyword (a, b) {
  const index = indexOf(b)
  return indexOf(a).words.some(word => closest(word, index) >= 0.8)
}

const coverage = (from, to) => from.words.reduce((sum, word) => sum + closest(word, to), 0) / from.words.length

/**
 * How well `query` describes `target` (0..1). Weighted towards the query being fully
 * explained by the target, because users refer to tasks with a few of their words.
 */
export function similarity (query, target) {
  const q = indexOf(query)
  const t = indexOf(target)
  if (q.words.length === 0 || t.words.length === 0) return 0
  return 0.7 * coverage(q, t) + 0.3 * coverage(t, q)
}

/** Items sorted by similarity to `query`, best first. */
export function rank (query, items) {
  return items
    .map(item => ({ item, score: similarity(query, item.text) }))
    .sort((a, b) => b.score - a.score)
}

/**
 * The single item `query` clearly refers to, or null when there is no good match
 * or when two items are too close to call.
 */
export function bestMatch (query, items, { min = 0.6, margin = 0.12 } = {}) {
  const [first, second] = rank(query, items)
  if (!first || first.score < min) return null
  if (second && first.score - second.score < margin) return null
  return first
}
