const LEADING_NOISE =
  /^(?:\[(?:SEV[0-4]|P[0-3]|EMERGENCY|INCIDENT|ALERT)\]\s*|(?:SEV[0-4]|P[0-3]|Production\s+incident|Incident|Emergency|Alert)\s*[:\-–—]\s*)+/iu;

const RAW_PARENTHESIZED_TAG =
  /\s*\((?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|host:[^\s)]+|[a-z]{2,5}-(?=[0-9a-f]*\d)[0-9a-f]{6,})\)/giu;

const RAW_INLINE_TOKEN =
  /(?:^|\s)(?:\[?(?:host:[a-zA-Z0-9._-]+|[a-z]{2,5}-(?=[0-9a-f]*\d)[0-9a-f]{6,})\]?)(?=$|\s|[),.;:])/giu;

const DANGLING_EDGE = /^[\s·\-–—:|]+|[\s·\-–—:|]+$/gu;

/**
 * Strips raw pager prefixes and machine/detector identifiers (such as `Production incident: ...`,
 * `(detector_slug)`, or `host:node-...`) from an emergency title while preserving meaningful
 * plain-English text. Falls back to the trimmed original if stripping leaves no usable title.
 */
export function cleanEmergencyTitle(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/gu, " ");
  if (!trimmed) return "";
  let cleaned = trimmed
    .replace(LEADING_NOISE, "")
    .replace(RAW_PARENTHESIZED_TAG, "")
    .replace(RAW_INLINE_TOKEN, " ")
    .replace(/\(\s*\)/gu, "")
    .replace(/\s+/gu, " ")
    .replace(DANGLING_EDGE, "")
    .trim();
  if (cleaned.length < 3 || !/\p{L}/u.test(cleaned)) {
    cleaned = trimmed;
  }
  return cleaned;
}
