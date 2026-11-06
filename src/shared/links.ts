export function safeLastfmUrl(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value === "" ||
    /[\s\\]/u.test(value) ||
    !/^https:\/\//iu.test(value) ||
    /^https:\/\/[^/?#]*@/iu.test(value)
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "last.fm" && url.hostname !== "www.last.fm") ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    return null;
  }
  return url.href;
}

const LASTFM_ARTWORK_HOSTS = new Set([
  "lastfm.freetls.fastly.net",
  "lastfm-img.freetls.fastly.net",
  "lastfm-img2.akamaized.net",
]);
const LASTFM_DEFAULT_ARTWORK_HASH = "2a96cbd8b46e442fc41c2b86b821562f";
const MAX_ARTWORK_DATA_URL_LENGTH = 24_576;
const ARTWORK_DATA_URL_PATTERN =
  /^data:image\/(?:png|jpeg|gif);base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)$/u;

export function isDefaultLastfmArtworkUrl(value: string): boolean {
  return value.toLowerCase().includes(LASTFM_DEFAULT_ARTWORK_HASH);
}

export function safeLastfmImageUrl(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value === "" ||
    !value.isWellFormed() ||
    /[\s\\]/u.test(value) ||
    !/^https:\/\//iu.test(value) ||
    /^https:\/\/[^/?#]*@/iu.test(value)
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    !LASTFM_ARTWORK_HOSTS.has(url.hostname) ||
    !url.pathname.startsWith("/i/u/") ||
    isDefaultLastfmArtworkUrl(url.pathname) ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    return null;
  }
  return url.href;
}

export function safeArtworkDataUrl(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value === "" ||
    value.length > MAX_ARTWORK_DATA_URL_LENGTH ||
    !ARTWORK_DATA_URL_PATTERN.test(value)
  ) {
    return null;
  }
  return value;
}

export function lastfmProfileUrl(user: string): string {
  return `https://www.last.fm/user/${encodeURIComponent(user)}`;
}
