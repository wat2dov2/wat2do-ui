(() => [...new Set([...document.querySelectorAll("svg[aria-label]")].map(icon => {
  const holder = icon.closest('a,button,[role="link"],[role="button"]');
  return `${icon.getAttribute("aria-label")} in ${holder?.getAttribute("role") || holder?.localName || "nothing"}`;
}))].slice(0, 40).join("; "))()
