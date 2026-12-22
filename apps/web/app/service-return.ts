/** Only navigable account/workspace destinations may be used as a return link. */
export function serviceReturn(value: string | string[] | undefined, fallback = "/") {
  if (typeof value !== "string" || !value.startsWith("/") || value.includes("\\") || /[\u0000-\u001f\u007f]/u.test(value)) return fallback;
  try {
    const base = "https://return.7book.invalid";
    const url = new URL(value, base);
    if (url.origin !== base || !/^(?:\/|\/(?:photos|places|reports|privacy|connected-accounts|profile|archive|help|how-it-works|billing|notifications)|\/projects\/[a-f0-9-]{36})$/iu.test(url.pathname)) return fallback;
    return url.pathname + url.search + url.hash;
  } catch { return fallback; }
}

export function serviceLink(path: string, returnPath: string) {
  return `${path}?${new URLSearchParams({ return: serviceReturn(returnPath) })}`;
}

export const serviceReturnStorage = "7book-account-return";

export function rememberServiceReturn(target: string, returnPath: string, opener: "account" | "guide") {
  try {
    if (window.location.pathname !== target) sessionStorage.setItem(serviceReturnStorage, JSON.stringify({
      target, path: serviceReturn(returnPath), scroll: window.scrollY, entered: false, opener,
    }));
  } catch {}
}
