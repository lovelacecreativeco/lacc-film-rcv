// Turns an export of the Docker/Flask Film RCV database into SQL for D1.
// Pure function, so it can be tested; scripts/import-flask.mjs is the command.

const ms = (v) => (v == null || v === "" ? null : Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : v + "Z"));
const bool = (v) => (v === true || v === "t" || v === "true" || v === 1 ? 1 : 0);
const q = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const row = (table, cols, vals) => `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${vals.map(q).join(", ")});`;

/**
 * data: { poll: [...], film: [...], code_book: [...], ballot_code: [...], code_use: [...], ballot: [...] }
 * Each is the table's rows as JSON objects (see import-flask.mjs for the psql line that makes it).
 * Ids are kept, so every ballot's ranking still points at the right entries.
 */
export function flaskToD1(data) {
  const out = ["-- Imported from Film RCV (Flask). Ids are kept."];
  const t = (k) => data[k] ?? [];
  for (const b of t("code_book")) out.push(row("code_book", ["id", "name", "created_at"], [b.id, b.name, ms(b.created_at) ?? 0]));
  for (const p of t("poll")) {
    out.push(row("poll",
      ["id", "name", "description", "is_open", "results_visible", "require_code", "shuffle", "closed_at", "book_id", "require_pin", "room_pin",
        "require_scan", "room_key", "door_code", "door_expires", "screen_key", "top_n", "created_at"],
      [p.id, p.name, p.description ?? "", bool(p.is_open), bool(p.results_visible), bool(p.require_code), bool(p.shuffle), ms(p.closed_at),
        p.book_id ?? null, bool(p.require_pin), p.room_pin ?? null, bool(p.require_scan), p.room_key ?? null, p.door_code ?? null,
        ms(p.door_expires), p.screen_key ?? null, p.top_n ?? 5, ms(p.created_at) ?? 0]));
  }
  for (const f of t("film")) {
    out.push(row("entry",
      ["id", "poll_id", "title", "creator", "category", "tags", "detail1", "detail2", "sort_order", "source", "source_poll_id", "source_entry_id", "created_at"],
      [f.id, f.poll_id, f.title, f.student ?? "", f.class_num ?? "", f.genre ?? "", f.professor ?? "", f.semester ?? "", f.sort_order ?? 0,
        f.source ?? "", f.source_poll_id ?? null, f.source_film_id ?? null, ms(f.created_at) ?? 0]));
  }
  for (const c of t("ballot_code")) out.push(row("ballot_code", ["id", "book_id", "code", "created_at", "printed_at"], [c.id, c.book_id, c.code, ms(c.created_at) ?? 0, ms(c.printed_at)]));
  for (const u of t("code_use")) out.push(row("code_use", ["id", "code_id", "poll_id", "opened_at", "used_at"], [u.id, u.code_id, u.poll_id, ms(u.opened_at), ms(u.used_at)]));
  for (const b of t("ballot")) {
    out.push(row("ballot",
      ["id", "poll_id", "voter_token", "ranking", "submitted_at", "code_id", "device_id", "voided", "voided_at", "scan_nonce"],
      [b.id, b.poll_id, b.voter_token, typeof b.ranking === "string" ? b.ranking : JSON.stringify(b.ranking), ms(b.submitted_at) ?? 0,
        b.code_id ?? null, b.device_id ?? null, bool(b.voided), ms(b.voided_at), b.scan_nonce ?? null]));
  }
  return out.join("\n") + "\n";
}

export const PSQL_EXPORT =
  "SELECT json_build_object(" +
  ["poll", "film", "code_book", "ballot_code", "code_use", "ballot"].map((k) => `'${k}', (SELECT coalesce(json_agg(x), '[]') FROM ${k} x)`).join(", ") +
  ")";
