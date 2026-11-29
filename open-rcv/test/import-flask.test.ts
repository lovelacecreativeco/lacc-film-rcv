import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS module
import { flaskToD1 } from "../scripts/flask-to-d1.mjs";
import { DB, Browser } from "./helpers";

// A slice of a real-shaped Flask export: psql json_agg output (ISO times, booleans).
const fixture = {
  code_book: [{ id: 900, name: "Showcase audience", created_at: "2026-05-01T18:00:00.123" }],
  poll: [{ id: 900, name: "Spring Best of", description: "It's the one", is_open: false, results_visible: true, require_code: true,
    shuffle: true, closed_at: "2026-05-01T21:00:00", book_id: 900, require_pin: false, room_pin: null, require_scan: false,
    room_key: "ab", door_code: null, door_expires: null, screen_key: null, top_n: 3, created_at: "2026-05-01T17:00:00" }],
  film: [
    { id: 901, poll_id: 900, title: "O'Brien's Lens", student: "Kai", genre: "Drama", semester: "Spring 2026", class_num: "Cinema 033", professor: "Prof. G", sort_order: 1, source: "", created_at: "2026-05-01T17:00:00" },
    { id: 902, poll_id: 900, title: "Static", student: "Sam", genre: "", semester: "", class_num: "", professor: "", sort_order: 2, source: null, created_at: "2026-05-01T17:00:00" },
  ],
  ballot_code: [{ id: 900, book_id: 900, code: "IMPRT2", created_at: "2026-05-01T18:00:00", printed_at: null }],
  code_use: [{ id: 900, code_id: 900, poll_id: 900, opened_at: "2026-05-01T20:59:00", used_at: "2026-05-01T20:59:30" }],
  ballot: [
    { id: 900, poll_id: 900, voter_token: "t1", ranking: "[902, 901]", submitted_at: "2026-05-01T20:59:30", code_id: 900, device_id: "d", voided: false, voided_at: null, scan_nonce: null },
    { id: 901, poll_id: 900, voter_token: "t2", ranking: "[901]", submitted_at: "2026-05-01T20:59:40", code_id: null, device_id: "d2", voided: true, voided_at: "2026-05-01T21:05:00", scan_nonce: null },
  ],
};

describe("import from the Flask app", () => {
  it("loads polls, films, codes and ballots with ids kept, and the results page counts them", async () => {
    const sql: string = flaskToD1(fixture);
    for (const stmt of sql.split("\n").filter((l) => l.startsWith("INSERT"))) await DB.prepare(stmt).run();
    const e = await DB.prepare("SELECT * FROM entry WHERE id = 901").first<any>();
    expect(e).toMatchObject({ title: "O'Brien's Lens", creator: "Kai", category: "Cinema 033", tags: "Drama", detail1: "Prof. G", detail2: "Spring 2026" });
    const p = await DB.prepare("SELECT * FROM poll WHERE id = 900").first<any>();
    expect(p.results_visible).toBe(1);
    expect(p.closed_at).toBe(Date.parse("2026-05-01T21:00:00Z"));
    const b = await DB.prepare("SELECT voided FROM ballot WHERE id = 901").first<any>();
    expect(b.voided).toBe(1);
    const page = await new Browser().get("/poll/900/results");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Static");          // the one counted ballot ranks Static first
    expect(page.text).toMatch(/<div class="num">1<\/div><div class="lbl">Ballots cast/);
  });
});
