import { createHash } from "node:crypto";
import type { DocsDocument, DocsParagraph, DocsStructuralElement, DocsTab } from "./google-docs.ts";

/** One paragraph of a doc, ready to compare against stored chunks. */
export interface Paragraph {
  text: string;
  /** Headings above this paragraph, outermost first, joined with " > ". */
  headingPath: string;
  /** 0-based order in the doc. */
  position: number;
  hash: string;
  /** 0 for the first paragraph with this hash, 1 for the second, and so on. */
  occurrence: number;
}

const HEADING_LEVELS: Record<string, number> = {
  TITLE: 0,
  HEADING_1: 1,
  HEADING_2: 2,
  HEADING_3: 3,
  HEADING_4: 4,
  HEADING_5: 5,
  HEADING_6: 6,
};

/**
 * Cleans paragraph text so that invisible differences (non-breaking spaces,
 * runs of spaces, Unicode forms) don't count as edits.
 */
export function normalizeText(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\u000b/g, "\n") // Docs' soft line break (Shift+Enter)
    .replace(/[   ]/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Turns a Docs API document into paragraphs. Strikethrough text is dropped,
 * empty paragraphs are skipped, and table cells are read in order. Headings
 * are paragraphs too (they often name places), and each paragraph records the
 * headings above it.
 */
export function extractParagraphs(doc: DocsDocument): Paragraph[] {
  const raw: { text: string; headingPath: string }[] = [];
  const tabs = flattenTabs(doc.tabs ?? []);
  const labelTabs = tabs.length > 1;

  for (const tab of tabs) {
    const headings: { level: number; text: string }[] = [];
    const tabTitle = labelTabs ? tab.tabProperties?.title?.trim() : undefined;

    const visit = (elements: DocsStructuralElement[] | undefined) => {
      for (const element of elements ?? []) {
        if (element.paragraph) {
          const text = normalizeText(paragraphText(element.paragraph));
          const level = HEADING_LEVELS[element.paragraph.paragraphStyle?.namedStyleType ?? ""];
          if (level !== undefined) {
            while (headings.length > 0 && headings[headings.length - 1]!.level >= level) headings.pop();
          }
          if (text) {
            const path = [...(tabTitle ? [tabTitle] : []), ...headings.map((h) => h.text)].join(" > ");
            raw.push({ text, headingPath: path });
            if (level !== undefined) headings.push({ level, text: text.replace(/\n/g, " ") });
          }
        } else if (element.table) {
          for (const row of element.table.tableRows ?? []) {
            for (const cell of row.tableCells ?? []) visit(cell.content);
          }
        }
      }
    };
    visit(tab.documentTab?.body?.content);
  }

  const seen = new Map<string, number>();
  return raw.map((p, position) => {
    const hash = hashText(p.text);
    const occurrence = seen.get(hash) ?? 0;
    seen.set(hash, occurrence + 1);
    return { ...p, position, hash, occurrence };
  });
}

function paragraphText(paragraph: DocsParagraph): string {
  let text = "";
  for (const element of paragraph.elements ?? []) {
    if (element.textRun) {
      if (element.textRun.textStyle?.strikethrough) continue;
      text += element.textRun.content ?? "";
    } else if (element.person) {
      text += element.person.personProperties?.name ?? element.person.personProperties?.email ?? "";
    } else if (element.richLink) {
      text += element.richLink.richLinkProperties?.title ?? "";
    }
  }
  return text;
}

/** Tabs can nest; read them in the order they appear in the doc. */
function flattenTabs(tabs: DocsTab[]): DocsTab[] {
  return tabs.flatMap((tab) => [tab, ...flattenTabs(tab.childTabs ?? [])]);
}
