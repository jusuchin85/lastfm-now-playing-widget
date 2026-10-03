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

export function lastfmProfileUrl(user: string): string {
  return `https://www.last.fm/user/${encodeURIComponent(user)}`;
}
