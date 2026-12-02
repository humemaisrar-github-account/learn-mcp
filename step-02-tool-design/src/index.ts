import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const prefix = "note:";
const noteId = z.uuid().describe("Note ID returned by list_notes or create_note.");
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

type NoteSummary = { id: string; title: string };
type Note = NoteSummary & { body: string };

function result(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], structuredContent };
}

function failure(code: string, message: string) {
  return { ...result(message, { code, message }), isError: true };
}

function missingNote() {
  return failure("note_not_found", "No note has that ID. List notes to find a current note ID.");
}

function createServer() {
  const notes = env.NOTES;
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

  server.registerTool("list_notes", {
    description: "List note titles and IDs without loading their full bodies. Use get_note for the body.",
    inputSchema: z.object({
      limit: z.number().int().min(1).max(50).default(20).describe("Maximum number of notes to return."),
      cursor: z.string().min(1).max(4096).optional().describe("Next-page cursor from the previous list result."),
    }).strict(),
    annotations: { ...readOnly, title: "List notes" },
  }, async ({ limit, cursor }) => {
    try {
      const page = await notes.list<NoteSummary>({ prefix, limit, cursor });
      const summaries = page.keys.flatMap((key) => key.metadata ? [key.metadata] : []);
      const nextCursor = page.list_complete ? null : page.cursor;
      const lines = [
        `Found ${summaries.length} note(s) on this page.`,
        ...summaries.map(({ id, title }) => `${title} (ID: ${id})`),
      ];
      if (nextCursor) lines.push(`Next cursor: ${nextCursor}`);
      return result(lines.join("\n"), { notes: summaries, nextCursor });
    } catch (error) {
      if (cursor && error instanceof Error && /cursor/i.test(error.message)) {
        return failure("invalid_cursor", "Start a new list without a cursor, or use nextCursor from the last page.");
      }
      return failure("storage_unavailable", "Could not list notes. Try again shortly.");
    }
  });

  server.registerTool("get_note", {
    description: "Read the full text of one note by ID. Use list_notes to find an ID by title.",
    inputSchema: z.object({ id: noteId }).strict(),
    annotations: { ...readOnly, title: "Read note" },
  }, async ({ id }) => {
    try {
      const note = await notes.get<Note>(prefix + id, "json");
      return note ? result(`Read note: ${note.title} (ID: ${id})\n\n${note.body}`, { note }) : missingNote();
    } catch {
      return failure("storage_unavailable", "Could not read the note. Try again shortly.");
    }
  });

  server.registerTool("create_note", {
    description: "Save a new standalone note with a title and body. Returns the new note's ID.",
    inputSchema: z.object({
      title: z.string().trim().min(1).max(120).describe("Short title for the note."),
      body: z.string().trim().min(1).max(4000).describe("The text to save."),
    }).strict(),
    annotations: {
      title: "Create note", readOnlyHint: false, destructiveHint: false,
      idempotentHint: false, openWorldHint: false,
    },
  }, async ({ title, body }) => {
    const id = crypto.randomUUID();
    const note = { id, title, body };
    try {
      await notes.put(prefix + id, JSON.stringify(note), { metadata: { id, title } });
      return result(`Created note: ${title} (ID: ${id})`, { note });
    } catch {
      return failure("storage_unavailable", "Could not confirm that the note was saved. Check the notes list before retrying.");
    }
  });

  server.registerTool("delete_note", {
    description: "Permanently delete one note by ID. Use only when the user asks to remove that note.",
    inputSchema: z.object({ id: noteId }).strict(),
    annotations: {
      title: "Delete note", readOnlyHint: false, destructiveHint: true,
      idempotentHint: true, openWorldHint: false,
    },
  }, async ({ id }) => {
    try {
      const note = await notes.get<Note>(prefix + id, "json");
      if (!note) return missingNote();
      await notes.delete(prefix + id);
      return result(`Deleted note: ${note.title}`, { id, deleted: true });
    } catch {
      return failure("storage_unavailable", "Could not confirm that the note was deleted. Check it before retrying.");
    }
  });

  return server;
}

const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, bindings, context) {
    return handleMcp(request, bindings, context);
  },
} satisfies ExportedHandler<Env>;
