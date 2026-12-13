import type { DateQuestion, Understanding } from "@/lib/ai/understand";
import type { SuggestedReminder } from "@/lib/db/schema";
import { clampChars } from "@/lib/ai/prompt";

/** Pure helpers: what to save for an ingested message, and the WhatsApp reply. */

export type IngestSourceType = "text" | "link" | "youtube" | "instagram";
type ContentKind = Understanding["content_kind"];
type Priority = Understanding["priority"];

/** Something to save, before understanding. LinkExtraction satisfies this. */
export type IngestSource = {
  sourceType: IngestSourceType;
  sourceUrl: string | null;
  title: string | null;
  content: string;
  notice: string | null;
  hint: string | null;
};

export type ItemDraft = {
  sourceType: IngestSourceType;
  sourceUrl: string | null;
  title: string;
  summary: string | null;
  contentText: string | null;
  topic: string | null;
  contentKind: ContentKind;
  priority: Priority;
  entities: Understanding["entities"];
  actionItems: string[];
  suggestedReminder: SuggestedReminder | null;
  /** Not stored: asked as a date_pick question after saving. */
  dateQuestion: DateQuestion | null;
  /** Shown in the reply, not stored. */
  notice: string | null;
};

export function noteSource(text: string): IngestSource {
  return { sourceType: "text", sourceUrl: null, title: null, content: text.trim(), notice: null, hint: null };
}

export const SOURCE_LABELS: Record<IngestSourceType, string> = {
  text: "WhatsApp note written by the user",
  link: "web page",
  youtube: "YouTube video",
  instagram: "Instagram link",
};

/** The model has something to work with: page/video text or the user's own note. */
export function hasUnderstandableContent(source: IngestSource, note: string): boolean {
  return source.content.trim().length > 0 || note.trim().length > 0;
}

function fallbackTitle(source: IngestSource): string {
  if (source.title) return source.title;
  switch (source.sourceType) {
    case "instagram":
      return "Instagram post";
    case "youtube":
      return "YouTube video";
    case "link":
      try {
        return new URL(source.sourceUrl ?? "").hostname.replace(/^www\./, "");
      } catch {
        return "Saved link";
      }
    case "text":
      return clampChars(source.content.split("\n")[0] ?? "Note", 80) || "Note";
  }
}

const DEFAULT_KIND: Record<IngestSourceType, ContentKind> = {
  text: "note",
  link: "article",
  youtube: "video",
  instagram: "other",
};

export function buildItemDraft(source: IngestSource, note: string, understanding: Understanding | null): ItemDraft {
  const userNote = note.trim();
  const contentText = [userNote && `Note: ${userNote}`, source.content.trim()].filter(Boolean).join("\n\n") || null;
  const u = understanding;
  return {
    sourceType: source.sourceType,
    sourceUrl: source.sourceUrl,
    title: u?.title ?? clampChars(fallbackTitle(source), 80),
    summary: u?.summary ?? null,
    contentText,
    topic: u?.topic ?? null,
    contentKind: u?.content_kind ?? DEFAULT_KIND[source.sourceType],
    priority: u?.priority ?? "medium",
    entities: u?.entities ?? [],
    actionItems: u?.action_items ?? [],
    suggestedReminder: u?.date_question ? null : (u?.suggested_reminder ?? null),
    dateQuestion: u?.date_question ?? null,
    notice: source.notice,
  };
}

/** WhatsApp bold is *…*: keep the title on one line and free of asterisks. */
function whatsappBoldSafe(text: string): string {
  return text.replace(/[*\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * "✅ Saved: *<title>*\n<summary>\n🏷 <topic> · <priority>"
 * + the notice line if part of the link couldn't be read.
 * A found date is not mentioned here: it is asked as a separate question (offer_reminder).
 */
export function formatSavedReply(draft: Pick<ItemDraft, "title" | "summary" | "topic" | "priority" | "notice">): string {
  const lines = [`✅ Saved: *${whatsappBoldSafe(draft.title) || "Untitled"}*`];
  if (draft.summary) lines.push(draft.summary);
  lines.push(`🏷 ${[draft.topic, draft.priority].filter(Boolean).join(" · ")}`);
  if (draft.notice) lines.push(draft.notice);
  return lines.join("\n");
}

// ---------- intent placeholder replies ----------

export const QUESTION_REPLY = "Search arrives in Phase 6.";
export const REMINDER_REPLY = "Reminders from text arrive in Phase 7.";
export const SMALLTALK_REPLY = "Hi! 👋 Send me anything you want to remember — notes, ideas or links.\nSend 'help' for commands.";
export const EMPTY_TEXT_REPLY = "Send me something to remember, or 'help' for commands.";

export type NonNoteIntent = "question" | "reminder" | "smalltalk";

/**
 * The handler for a non-note intent, run on the user's original text. Used by
 * normal routing and by the intent_unclear answer. Placeholders until Phases 6/7.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the text is used once Phases 6/7 replace the placeholders
export function handleIntent(intent: NonNoteIntent, _text: string): { reply: string } {
  switch (intent) {
    case "question":
      return { reply: QUESTION_REPLY };
    case "reminder":
      return { reply: REMINDER_REPLY };
    case "smalltalk":
      return { reply: SMALLTALK_REPLY };
  }
}
