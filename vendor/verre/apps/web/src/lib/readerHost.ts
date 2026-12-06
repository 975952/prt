const parentOrigin = typeof window === "undefined" ? null : new URLSearchParams(location.hash.slice(1)).get("prtOrigin");

export const readerOrigin = parentOrigin && parent !== window && parentOrigin !== location.origin
  && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d*$/.test(parentOrigin) ? parentOrigin : null;
