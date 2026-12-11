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

// Deterministic bilingual concept normalization (Zero-LLM) for cross-language unlinked issue recall.
const BILINGUAL_CONCEPTS = [
  [/^(?:discount|折扣|折數|優惠折扣|折扣率|promo|促銷價|特價|優惠價|活動價|offer)$/i, 'c:promo_price'],
  [/^(?:launch|上市|開賣|上線|活動開始|開檔)$/i, 'c:launch_date'],
  [/^(?:channel|channels|通路|銷售通路|管道|渠道|電商|門市)$/i, 'c:channel'],
  [/^(?:claim|copy|文案|標語|聲明|法務聲明)$/i, 'c:claim_copy'],
  [/^(?:mold|cavity|tooling|模具|模仁|模穴|射出|工模)$/i, 'c:mold'],
  [/^(?:drawing|cad|圖面|圖檔|工程圖|設計圖)$/i, 'c:drawing'],
  [/^(?:tolerance|公差|尺寸公差|間隙)$/i, 'c:tolerance'],
  [/^(?:material|材質|材料|樹脂|鋼材|abs|pc)$/i, 'c:material'],
  [/^(?:eco|設變|設計變更|工程變更)$/i, 'c:eco'],
  [/^(?:proof|打樣|校稿|簽樣|核准打樣|印前)$/i, 'c:proof'],
  [/^(?:pantone|spot|spotcolor|特別色|專色|潘通|色號)$/i, 'c:spot_color'],
  [/^(?:dieline|刀模|刀線|包裝盒)$/i, 'c:dieline'],
  [/^(?:terms|條款|保單條款|條款版次)$/i, 'c:terms'],
  [/^(?:coverage|保額|承保|保障額度|限額)$/i, 'c:coverage'],
  [/^(?:deductible|自負額|免賠額)$/i, 'c:deductible'],
  [/^(?:effective|生效|生效日|生效日期)$/i, 'c:effective_date'],
  [/^(?:revision|rev|版次|版本|改版)$/i, 'c:revision'],
];

function addBilingualConceptTokens(tokenSet, token) {
  for (const [re, concept] of BILINGUAL_CONCEPTS) {
    if (re.test(token)) tokenSet.add(concept);
  }
}

function tokenizeLexical(text) {
  // Split camelCase boundaries before lowercasing so keys like discountPct/launchDate yield "discount" & "launch".
  const s = String(text || '')
    .normalize('NFC')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  if (!s.trim()) return [];
  const tokens = new Set();
  const pushToken = (t) => {
    if (!t || t.length < 2 || STOP_WORDS.has(t)) return;
    tokens.add(t);
    addBilingualConceptTokens(tokens, t);
  };
  if (WORD_SEGMENTER) {
    for (const seg of WORD_SEGMENTER.segment(s)) {
      const w = seg.segment.trim();
      if (!w) continue;
      if (seg.isWordLike || /[\p{L}\p{N}]/u.test(w)) {
        pushToken(w);
        // Add CJK 2-grams and 3-grams for finer recall on Chinese compound specs.
        if (/^[\u4e00-\u9fff]{3,}$/.test(w)) {
          for (let i = 0; i < w.length - 1; i++) pushToken(w.slice(i, i + 2));
          for (let i = 0; i < w.length - 2; i++) pushToken(w.slice(i, i + 3));
        }
      }
    }
    // Scan contiguous CJK spans so bilingual concepts still trigger even when Intl.Segmenter splits 4-char compounds awkwardly.
    for (const span of s.match(/[\u4e00-\u9fff]{2,}/g) || []) {
      for (let i = 0; i <= span.length - 2; i++) {
        addBilingualConceptTokens(tokens, span.slice(i, i + 2));
        if (i <= span.length - 3) addBilingualConceptTokens(tokens, span.slice(i, i + 3));
      }
    }
    return [...tokens];
  }
  for (const w of s.split(/[^\p{L}\p{N}]+/u)) {
    pushToken(w);
  }
  return [...tokens];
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
      const reqText = `${r.title || ''} ${Object.entries(r.fields || {}).slice(0, 8).map(([k, v]) => `${k} ${v}`).join(' ')}`;
      const reqTokens = tokenizeLexical(reqText);
      if (!reqTokens.length) continue;
      let overlap = 0;
      let conceptHits = 0;
      for (const t of reqTokens) {
        if (itemSet.has(t)) {
          if (t.startsWith('c:')) {
            overlap += 1.5;
            conceptHits += 1;
          } else {
            overlap += 1;
          }
        }
      }
      if (overlap === 0) continue;
      const union = new Set([...itemTokens, ...reqTokens]).size || 1;
      const rawScore = (overlap / Math.sqrt(itemTokens.length * reqTokens.length)) * 0.7 + (overlap / union) * 0.3 + (conceptHits >= 2 ? 0.08 : 0);
      const score = Number(Math.min(0.99, rawScore).toFixed(3));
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
