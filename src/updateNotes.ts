// Release notes for the update notice: the small part of Markdown GitHub's
// release notes use (headings, lists, paragraphs, bold, italics, code, links),
// parsed into plain data that UpdateNotice renders as React elements. Nothing
// is ever inserted as HTML, so notes can't inject markup. Links show as text
// (the app doesn't open web pages); GitHub pull request and issue links
// shorten to "#12", compare links to "v1.1.0...v1.2.0". Unclosed markers stay
// as typed, since notes may be cut short (updates.rs).

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong" | "em"; children: Inline[] }
  | { kind: "code"; text: string };

export type Block =
  | { kind: "heading"; level: number; content: Inline[] }
  | { kind: "paragraph"; content: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "code"; text: string };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s*(```|~~~)/;

export function parseNotes(source: string): Block[] {
  const lines = source.replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flush = () => {
    if (para.length) blocks.push({ kind: "paragraph", content: parseInline(para.join(" ")) });
    if (list) blocks.push({ kind: "list", ordered: list.ordered, items: list.items.map(parseInline) });
    para = [];
    list = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim() || RULE.test(line)) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1].length, content: parseInline(heading[2]) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    const item = bullet ?? numbered;
    if (item) {
      const ordered = !!numbered;
      if (para.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(item[1]);
      continue;
    }
    // A line under a list item carries it on; otherwise it's paragraph text.
    if (list && /^\s+/.test(line)) list.items[list.items.length - 1] += " " + line.trim();
    else {
      if (list) flush();
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/** Shorter text for a link: GitHub pull requests and issues as "#12", compares as their range. */
export function linkText(url: string): string {
  const gh = /^https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:pull|issues)\/(\d+)\/?$/.exec(url);
  if (gh) return `#${gh[1]}`;
  const compare = /^https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/compare\/(\S+?)\/?$/.exec(url);
  if (compare) return compare[1];
  return url;
}

const URL_AT = /^<?(https?:\/\/[^\s<>]+?)>?(?=[\s)]|[.,;:!?](?:\s|$)|$)/;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const push = (node: Inline) => {
    if (text) out.push({ kind: "text", text });
    text = "";
    out.push(node);
  };

  for (let i = 0; i < src.length; ) {
    const rest = src.slice(i);
    const c = src[i];
    if (c === "\\" && i + 1 < src.length && /[\\`*_[\]()#+\-.!<>~]/.test(src[i + 1])) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i) {
        push({ kind: "code", text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if ((c === "*" || c === "_") && src[i + 1] === c) {
      const end = src.indexOf(c + c, i + 2);
      if (end > i + 2) {
        push({ kind: "strong", children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    // Italics: a single marker before a non-space, closed before a word boundary (so snake_case stays).
    if ((c === "*" || c === "_") && src[i + 1] && src[i + 1] !== " " && src[i + 1] !== c && (c === "*" || !/\w/.test(src[i - 1] ?? ""))) {
      let end = i + 1;
      while ((end = src.indexOf(c, end)) > 0 && (src[end - 1] === " " || src[end + 1] === c || (c === "_" && /\w/.test(src[end + 1] ?? "")))) end++;
      if (end > i + 1) {
        push({ kind: "em", children: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (c === "!" && src[i + 1] === "[") {
      // Images: their alt text.
      const m = /^!\[([^\]]*)\]\(([^)\s]*)[^)]*\)/.exec(rest);
      if (m) {
        text += m[1];
        i += m[0].length;
        continue;
      }
    }
    if (c === "[") {
      const m = /^\[([^\]]+)\]\(([^)\s]*)[^)]*\)/.exec(rest);
      if (m) {
        const label = parseInline(m[1]);
        if (label.length === 1 && label[0].kind === "text" && label[0].text === m[2]) text += linkText(m[2]);
        else {
          if (text) out.push({ kind: "text", text });
          text = "";
          out.push(...label);
        }
        i += m[0].length;
        continue;
      }
    }
    if ((c === "h" || c === "<") && !/\w/.test(src[i - 1] ?? "")) {
      const m = URL_AT.exec(rest);
      if (m) {
        text += linkText(m[1]);
        i += m[0].length;
        continue;
      }
    }
    if (c === "<") {
      // Stray HTML tags (e.g. <br>, <details>): dropped, never rendered.
      const m = /^<\/?[a-zA-Z][^>]*>/.exec(rest);
      if (m) {
        i += m[0].length;
        continue;
      }
    }
    text += c;
    i++;
  }
  if (text) out.push({ kind: "text", text });
  return out;
}
