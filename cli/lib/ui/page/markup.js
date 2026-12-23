/* The page's limited markup, in one place so a test can load it without a browser.
   Server strings are text: everything is escaped, then ONLY these tags come back: <b>, <code>, <br>,
   `backtick code` and double-bracket glossary buttons. A line break is the one void tag allowed, so a message that
   asks for one gets it and never shows the literal tag. */
window.UI_MARKUP = (() => {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const safe = s => esc(s ?? '')
    .replace(/&lt;(\/?)(b|code)&gt;/g, '<$1$2>')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[\[([a-z0-9-]+)\|([^\]]+)\]\]/g, '<button type="button" class="term-btn" data-g="$1">$2</button>');
  /* The same text with no markup at all, for the terminal log and for labels: a break reads as a space. */
  const plain = s => String(s ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\[\[[^|\]]+\|([^\]]+)\]\]/g, '$1')
    .replace(/<\/?(?:b|code)>/g, '')
    .replace(/`/g, '');
  return { esc, safe, plain };
})();
