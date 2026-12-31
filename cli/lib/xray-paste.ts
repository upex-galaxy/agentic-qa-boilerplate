export type XrayVarName = 'XRAY_CLIENT_ID' | 'XRAY_CLIENT_SECRET';

const ASSIGNMENT = /(?:export\s+)?(XRAY_CLIENT_ID|XRAY_CLIENT_SECRET)\s*=/g;

function clean(value: string): string {
  return (value.trim().split(/\s+/)[0] ?? '').replace(/^["']|["',;]+$/g, '');
}

export function parseXrayPaste(raw: string, asked: XrayVarName): Partial<Record<XrayVarName, string>> {
  const marks = [...raw.matchAll(ASSIGNMENT)];
  if (marks.length === 0) {
    const value = raw.trim();
    return value ? { [asked]: value } : {};
  }
  const found: Partial<Record<XrayVarName, string>> = {};
  marks.forEach((mark, i) => {
    const value = clean(raw.slice(mark.index + mark[0].length, marks[i + 1]?.index));
    if (value) { found[mark[1] as XrayVarName] = value; }
  });
  return found;
}
