(() => {
  const settings = document.querySelector('[aria-label="Settings"]');
  const more = settings?.closest('a,button,[role="link"],[role="button"]');
  if (!more) return "missing";
  more.click();
  return "clicked";
})()