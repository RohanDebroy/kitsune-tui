/** Shared Cloudflare/challenge heuristics for the fetch and browser layers. Ported from the reference core. */

const TITLE_MARKERS: RegExp[] = [
  /<title[^>]*>\s*Just a moment\.\.\./i,
  /<title[^>]*>\s*Attention Required!/i,
  /<title[^>]*>\s*Access denied/i,
  /<title[^>]*>\s*Please wait\.\.\./i,
];

const BODY_MARKERS: RegExp[] = [
  /id=["']challenge-form["']/i,
  /cf-chl-/i,
  /Enable JavaScript and cookies to continue/i,
  /Attention Required! \| Cloudflare/i,
  /cf-error-details/i,
  /_cf_chl_opt/i,
];

export function looksLikeChallenge(html: string, status?: number): boolean {
  const head = html.slice(0, 30_000);
  if (TITLE_MARKERS.some((re) => re.test(head))) return true;
  if (BODY_MARKERS.some((re) => re.test(head))) return true;

  // A tiny Cloudflare error page is almost always a block, not real content.
  if (
    status !== undefined &&
    [401, 403, 429, 503].includes(status) &&
    /cloudflare/i.test(head) &&
    head.length < 20_000
  ) {
    return true;
  }

  return false;
}
