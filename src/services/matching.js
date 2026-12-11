/**
 * Drift Ledger — deterministic tiered requirement-matching engine (pure JS, Zero-LLM).
 * Tier 1: exact anchors (REQ-ID, Notion pageId URL, Confluence /pages/<id> URL).
 * Tier 2: deterministic Intl.Segmenter + CJK 2-gram / EN lexical ranking for top-3 advisory suggestions.
 * Created 2026-12-06.
 */
'use strict';

const WORD_SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'word' })
  : null;

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'item', 'task', 'jira', 'req', 'spec', 'brief']);

function tokenizeLexical(text) {
  const s = String(text || '').normalize('NFC').toLowerCase();
  if (!s.trim()) return [];
  const tokens = [];
  if (WORD_SEGMENTER) {
    for (const seg of WORD_SEGMENTER.segment(s)) {
      const w = seg.segment.trim();
      if (!w) continue;
      if (seg.isWordLike || /[\p{L}\p{N}]/u.test(w)) {
        if (!STOP_WORDS.has(w) && w.length >= 2) tokens.push(w);
        // Add CJK 2-grams for finer recall on Chinese compound specs.
        if (/^[\u4e00-\u9fff]{3,}$/.test(w)) {
          for (let i = 0; i < w.length - 1; i++) tokens.push(w.slice(i, i + 2));
        }
      }
    }
    return [...new Set(tokens)];
  }
  for (const w of s.split(/[^\p{L}\p{N}]+/u)) {
    if (w && w.length >= 2 && !STOP_WORDS.has(w)) tokens.push(w);
  }
  return [...new Set(tokens)];
}

/** Extract numeric Confluence pageId from `confluence:<pageId>#...` or `confluence:<pageId>`. */
function confluencePageIdOf(sourceRef) {
  const m = /^confluence:(\d{1,20})(?:#|$)/i.exec(String(sourceRef || '').trim());
  return m ? m[1] : null;
}

/**
 * Check if `hay` (Jira summary + descriptionText) contains a Tier-1 exact anchor to `req`.
 * Returns `{ id, title, matchedBy, confidence }` or null.
 */
function matchExactAnchor(hay, availableReqs) {
  if (!hay || !Array.isArray(availableReqs) || !availableReqs.length) return null;
  const hayUpper = String(hay).toUpperCase();
  const hayCompact = String(hay).toLowerCase().replace(/-/g, '');
  let bestIdMatch = null;
  for (const r of availableReqs) {
    if (!r || !r.id) continue;
    const escId = r.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const idRe = new RegExp(`(^|[^A-Z0-9])${escId}([^A-Z0-9]|$)`);
    const m = idRe.exec(hayUpper);
    if (m) {
      if (!bestIdMatch || m.index < bestIdMatch.index) {
        bestIdMatch = { id: r.id, title: r.title || r.id, matchedBy: 'id', confidence: 1.0, index: m.index };
      }
    }
  }
  if (bestIdMatch) {
    return {
      id: bestIdMatch.id,
      title: bestIdMatch.title,
      matchedBy: bestIdMatch.matchedBy,
      confidence: bestIdMatch.confidence,
    };
  }
  for (const r of availableReqs) {
    if (!r || !r.id) continue;
    if (r.pageId && hayCompact.includes(String(r.pageId).toLowerCase().replace(/-/g, ''))) {
      return { id: r.id, title: r.title || r.id, matchedBy: 'notion_url', confidence: 1.0 };
    }
    const confId = confluencePageIdOf(r.sourceRef);
    if (confId) {
      const confRe = new RegExp(`(?:/pages/|pageId=)${confId}(?:[/?&#\\s]|$)`, 'i');
      if (confRe.test(String(hay))) {
        return { id: r.id, title: r.title || r.id, matchedBy: 'confluence_url', confidence: 1.0 };
      }
    }
  }
  return null;
}

/**
 * Produce Tier-1 exact match (for 1-click link / batch auto-link) and top-3 deterministic lexical
 * candidates (advisory suggestions for issues without an ID/URL).
 */
function detectRequirementMatches(item, availableReqs) {
  const hay = `${(item && item.summary) || ''} ${(item && item.descriptionText) || ''}`.trim();
  const exact = matchExactAnchor(hay, availableReqs);
  const itemTokens = tokenizeLexical(hay);
  const candidates = [];
  if (exact) {
    const exactReq = (availableReqs || []).find((r) => r && r.id === exact.id);
    candidates.push({ ...exact, pack: (exactReq && exactReq.pack) || 'core', score: 1.0 });
  }
  if (itemTokens.length > 0 && Array.isArray(availableReqs)) {
    const itemSet = new Set(itemTokens);
    const scored = [];
    for (const r of availableReqs) {
      if (!r || !r.id || (exact && r.id === exact.id) || r.status === 'deprecated') continue;
      const reqText = `${r.title || ''} ${Object.values(r.fields || {}).slice(0, 6).join(' ')}`;
      const reqTokens = tokenizeLexical(reqText);
      if (!reqTokens.length) continue;
      let overlap = 0;
      for (const t of reqTokens) {
        if (itemSet.has(t)) overlap += 1;
      }
      if (overlap === 0) continue;
      const union = new Set([...itemTokens, ...reqTokens]).size || 1;
      const score = Number(((overlap / Math.sqrt(itemTokens.length * reqTokens.length)) * 0.7 + (overlap / union) * 0.3).toFixed(3));
      if (score >= 0.18) {
        scored.push({
          id: r.id,
          title: r.title || r.id,
          pack: r.pack || 'core',
          matchedBy: 'lexical_similarity',
          score,
        });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    for (const c of scored) {
      if (candidates.length >= 3) break;
      candidates.push(c);
    }
  }
  return {
    exactMatch: exact,
    suggestedCandidates: candidates.slice(0, 3),
  };
}

module.exports = {
  tokenizeLexical,
  confluencePageIdOf,
  matchExactAnchor,
  detectRequirementMatches,
};
