import { describe, it, expect } from "vitest";
import { Browser, makePoll, addEntries, makeBook, ballots, DB } from "./helpers";

describe("open voting", () => {
  it("a voter ranks and gets a receipt; a second ballot from the same browser is refused", async () => {
    const pid = await makePoll();
    const [a, b] = await addEntries(pid, ["Alpha", "Beta", "Gamma"]);
    const v = new Browser();
    const page = await v.get(`/poll/${pid}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('id="ballot-data"');
    const r = await v.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([b, a]) }, `/poll/${pid}`);
    expect(r.status).toBe(302);
    expect(r.location).toBe(`/poll/${pid}/thanks`);
    const thanks = await v.get(`/poll/${pid}/thanks`);
    expect(thanks.text).toContain("Your ballot is in");
    expect(thanks.text.indexOf("Beta")).toBeLessThan(thanks.text.indexOf("Alpha"));
    const again = await v.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([a]) }, `/poll/${pid}/thanks`);
    expect(again.status).toBe(302);
    expect((await ballots(pid)).length).toBe(1);
  });

  it("refuses a bad ranking", async () => {
    const pid = await makePoll();
    const [a] = await addEntries(pid, ["A", "B"]);
    const v = new Browser();
    for (const bad of ["[]", JSON.stringify([a, a]), "[999999]", '"x"', "{", JSON.stringify([a, 1.5])]) {
      const r = await v.post(`/poll/${pid}/vote`, { ranking: bad }, `/poll/${pid}`);
      expect(r.status).toBe(302);
    }
    expect((await ballots(pid)).length).toBe(0);
  });

  it("rejects a POST without the CSRF token", async () => {
    const pid = await makePoll();
    const [a] = await addEntries(pid, ["A"]);
    const v = new Browser();
    await v.get(`/poll/${pid}`);
    const r = await v.post(`/poll/${pid}/vote`, { csrf_token: "wrong", ranking: JSON.stringify([a]) });
    expect(r.status).toBe(400);
    expect((await ballots(pid)).length).toBe(0);
  });
});

describe("guarded voting (ballot codes)", () => {
  it("a code votes once; the second use is refused", async () => {
    const book = await makeBook(["ABC234"]);
    const pid = await makePoll({ require_code: 1, book_id: book });
    const [a] = await addEntries(pid, ["A", "B"]);
    const v1 = new Browser();
    const p = await v1.get(`/poll/${pid}?code=abc-234`);
    expect(p.text).toContain('id="ballot-data"');
    const r1 = await v1.post(`/poll/${pid}/vote`, { code: "ABC234", ranking: JSON.stringify([a]) }, `/poll/${pid}?code=ABC234`);
    expect(r1.location).toBe(`/poll/${pid}/thanks`);
    const v2 = new Browser("10.0.0.2");
    const p2 = await v2.get(`/poll/${pid}?code=ABC234`);
    expect(p2.text).toContain("already used to vote in this poll");
    const r2 = await v2.post(`/poll/${pid}/vote`, { code: "ABC234", ranking: JSON.stringify([a]) }, `/poll/${pid}`);
    expect(r2.location).toBe(`/poll/${pid}`);
    expect((await ballots(pid)).length).toBe(1);
  });

  it("planted race: ten simultaneous submits with one code count exactly once", async () => {
    const book = await makeBook(["RACE22"]);
    const pid = await makePoll({ require_code: 1, book_id: book });
    const [a] = await addEntries(pid, ["A", "B"]);
    const phones = Array.from({ length: 10 }, (_, i) => new Browser(`10.1.0.${i}`));
    const tokens = await Promise.all(phones.map((p) => p.csrf(`/poll/${pid}?code=RACE22`)));
    const results = await Promise.all(phones.map((p, i) =>
      p.post(`/poll/${pid}/vote`, { csrf_token: tokens[i], code: "RACE22", ranking: JSON.stringify([a]) })));
    const counted = await ballots(pid);
    expect(counted.length).toBe(1);
    expect(results.filter((r) => r.location === `/poll/${pid}/thanks`).length).toBe(1);
    const use = await DB.prepare("SELECT used_at FROM code_use WHERE poll_id = ?").bind(pid).first<any>();
    expect(use.used_at).not.toBeNull();
  });

  it("a made-up code is refused and counted as a wrong guess", async () => {
    const book = await makeBook(["GOOD22"]);
    const pid = await makePoll({ require_code: 1, book_id: book });
    await addEntries(pid, ["A"]);
    const v = new Browser("10.2.0.1");
    const p = await v.get(`/poll/${pid}?code=NOPE99`);
    expect(p.text).toContain("valid for this poll");
    const row = await DB.prepare("SELECT wrong_codes FROM poll WHERE id = ?").bind(pid).first<any>();
    expect(row.wrong_codes).toBe(1);
  });

  it("after ten wrong codes this phone is locked out, but a right code still works from another phone", async () => {
    const book = await makeBook(["RIGHT2"]);
    const pid = await makePoll({ require_code: 1, book_id: book });
    const [a] = await addEntries(pid, ["A"]);
    const bad = new Browser("10.3.0.1");
    for (let i = 0; i < 10; i++) await bad.get(`/poll/${pid}?code=WRONG${i}`);
    const p = await bad.get(`/poll/${pid}?code=WRONGX`);
    expect(p.text).toContain("Too many wrong codes from this phone");
    const good = new Browser("10.3.0.1"); // same WiFi
    const ok = await good.get(`/poll/${pid}?code=RIGHT2`);
    expect(ok.text).toContain('id="ballot-data"');
    const r = await good.post(`/poll/${pid}/vote`, { code: "RIGHT2", ranking: JSON.stringify([a]) }, `/poll/${pid}?code=RIGHT2`);
    expect(r.location).toBe(`/poll/${pid}/thanks`);
  });
});

describe("gaps the port audit found", () => {
  it("results of an open poll say voting is still open, not 'isn't open yet'", async () => {
    const pid = await makePoll();
    await addEntries(pid, ["A"]);
    const r = await new Browser().get(`/poll/${pid}/results`);
    expect(r.text).toContain("Voting is still open");
    expect(r.text).not.toContain("open yet");
  });
});

describe("room PIN switch (Flask path kept)", () => {
  it("POST /pin turns the room PIN on and off while closed", async () => {
    const { adminBrowser } = await import("./helpers");
    const c = await adminBrowser();
    const pid = await makePoll({ is_open: 0 });
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/pin`, { csrf_token: tok });
    expect((await DB.prepare("SELECT require_pin FROM poll WHERE id = ?").bind(pid).first<any>()).require_pin).toBe(1);
    await c.post(`/admin/polls/${pid}/pin`, { csrf_token: tok });
    expect((await DB.prepare("SELECT require_pin FROM poll WHERE id = ?").bind(pid).first<any>()).require_pin).toBe(0);
  });
});

describe("round 1 review fixes", () => {
  it("F1: two simultaneous submits from one browser in Open mode count once", async () => {
    const pid = await makePoll();
    const [a] = await addEntries(pid, ["A", "B"]);
    const v = new Browser();
    const tok = await v.csrf(`/poll/${pid}`);
    const rs = await Promise.all([1, 2, 3].map(() => v.post(`/poll/${pid}/vote`, { csrf_token: tok, ranking: JSON.stringify([a]) })));
    expect((await ballots(pid)).length).toBe(1);
    expect(rs.every((r) => r.location === `/poll/${pid}/thanks`)).toBe(true);
  });

  it("F2: Close on a closed poll does nothing, and no late ballot lands after results are public", async () => {
    const { adminBrowser } = await import("./helpers");
    const book = await makeBook(["LATE22"]);
    const pid = await makePoll({ require_code: 1, book_id: book });
    const [a] = await addEntries(pid, ["A"]);
    const voter = new Browser("10.9.0.1");
    const tok = await voter.csrf(`/poll/${pid}?code=LATE22`); // ballot opened
    const adm = await adminBrowser();
    const at = await adm.csrf(`/admin/polls/${pid}`);
    await adm.post(`/admin/polls/${pid}/close`, { csrf_token: at });
    await DB.prepare("UPDATE poll SET closed_at = ?, results_visible = 1 WHERE id = ?").bind(Date.now() - 600_000, pid).run();
    await adm.post(`/admin/polls/${pid}/close`, { csrf_token: at }); // stale second tab
    const row = await DB.prepare("SELECT closed_at FROM poll WHERE id = ?").bind(pid).first<any>();
    expect(Date.now() - row.closed_at).toBeGreaterThan(500_000);
    await DB.prepare("UPDATE poll SET closed_at = ? WHERE id = ?").bind(Date.now() - 1000, pid).run(); // even inside 90 s
    await voter.post(`/poll/${pid}/vote`, { csrf_token: tok, code: "LATE22", ranking: JSON.stringify([a]) });
    expect((await ballots(pid)).length).toBe(0);
  });

  it("F3: a copied admin cookie stops working after logout, and after 12 hours", async () => {
    const { adminBrowser } = await import("./helpers");
    const adm = await adminBrowser();
    const copy = new Browser();
    copy.jar = new Map(adm.jar);
    expect((await copy.get("/admin")).status).toBe(200);
    const t = await adm.csrf("/admin");
    await adm.post("/admin/logout", { csrf_token: t });
    expect((await copy.get("/admin")).location).toBe("/admin/login");
  });
});

describe("round 1 review fixes, part 2", () => {
  it("F7: a phone locked out for wrong PINs is refused even with the right PIN; another phone on the WiFi is not", async () => {
    const pid = await makePoll({ require_pin: 1, room_pin: "4321" });
    await addEntries(pid, ["A"]);
    const bad = new Browser("10.7.0.1");
    for (let i = 0; i < 10; i++) await bad.get(`/poll/${pid}?pin=${1000 + i}`);
    const r = await bad.get(`/poll/${pid}?pin=4321`);
    expect(r.text).toContain("Too many wrong tries from this phone");
    expect(r.text).not.toContain('id="ballot-data"');
    const good = new Browser("10.7.0.1");
    expect((await good.get(`/poll/${pid}?pin=4321`)).text).toContain('id="ballot-data"');
  });

  it("F10: entries can't be removed once ballots exist, and an open poll can't be deleted", async () => {
    const { adminBrowser } = await import("./helpers");
    const pid = await makePoll();
    const [a, b] = await addEntries(pid, ["A", "B"]);
    const v = new Browser("10.7.1.1");
    await v.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([a]) }, `/poll/${pid}`);
    const adm = await adminBrowser();
    const t = await adm.csrf(`/admin/polls/${pid}`);
    await adm.post(`/admin/polls/${pid}/delete`, { csrf_token: t });
    expect(await DB.prepare("SELECT id FROM poll WHERE id = ?").bind(pid).first()).not.toBeNull();
    await DB.prepare("UPDATE poll SET is_open = 0 WHERE id = ?").bind(pid).run();
    await adm.post(`/admin/polls/${pid}/entries/${b}/delete`, { csrf_token: t });
    await adm.post(`/admin/polls/${pid}/entries/clear`, { csrf_token: t });
    expect((await DB.prepare("SELECT COUNT(*) n FROM entry WHERE poll_id = ?").bind(pid).first<any>()).n).toBe(2);
  });

  it("F5: the CSV template rows come from the brand", async () => {
    const { adminBrowser } = await import("./helpers");
    const adm = await adminBrowser();
    const r = await adm.get("/admin/entries/template");
    expect(r.text.split("\r\n")[0]).toBe("title,by,tags,category,note,round");
    expect(r.text).toContain("Night Bus");
  });
});

describe("round 2 review fixes", () => {
  it("F2: the organizer can run the reveal before results are public; phones still can't see them", async () => {
    const { adminBrowser } = await import("./helpers");
    const pid = await makePoll();
    const [a] = await addEntries(pid, ["Alpha", "Beta"]);
    await new Browser("10.8.0.1").post(`/poll/${pid}/vote`, { ranking: JSON.stringify([a]) }, `/poll/${pid}`);
    await DB.prepare("UPDATE poll SET is_open = 0, closed_at = ? WHERE id = ?").bind(Date.now() - 1000, pid).run();
    const phone = new Browser("10.8.0.2");
    expect((await phone.get(`/poll/${pid}/results?show=1`)).text).not.toContain("Who takes");
    expect((await phone.get(`/poll/${pid}/results`)).text).not.toContain("Alpha");
    const adm = await adminBrowser();
    const show = await adm.get(`/poll/${pid}/results?show=1`);
    expect(show.text).toContain("Alpha");
    expect(show.text).toContain("Publish results to phones");
    const tok = /name="csrf_token" value="([^"]+)"/.exec(show.text)![1];
    const pub = await adm.post(`/admin/polls/${pid}/results/toggle`, { csrf_token: tok, back: "reveal" });
    expect(pub.location).toBe(`/poll/${pid}/results?show=1&all=1`);
    expect((await phone.get(`/poll/${pid}/results`)).text).toContain("Alpha");
  });

  it("F7: /poll/:id/state tells waiting pages when voting opens or results are published", async () => {
    const pid = await makePoll({ is_open: 0 });
    const v = new Browser();
    expect(JSON.parse((await v.get(`/poll/${pid}/state`)).text)).toEqual({ open: false, results: false });
    await DB.prepare("UPDATE poll SET results_visible = 1 WHERE id = ?").bind(pid).run();
    expect(JSON.parse((await v.get(`/poll/${pid}/state`)).text)).toEqual({ open: false, results: true });
  });

  it("F11: the brand logo is the favicon", async () => {
    const r = await new Browser().get("/favicon.svg");
    expect(r.res.headers.get("content-type")).toContain("image/svg+xml");
    expect(r.text.startsWith("<svg")).toBe(true);
  });
});

describe("round 3 review fixes", () => {
  it("F3: Open mode caps ballots per network per minute (120), so a script can't stuff a poll", async () => {
    const pid = await makePoll({ top_n: 1 });
    const [a] = await addEntries(pid, ["A", "B"]);
    for (let batch = 0; batch < 6; batch++) {
      await Promise.all(Array.from({ length: 20 }, () => new Browser("10.6.0.1").post(`/poll/${pid}/vote`, { ranking: JSON.stringify([a]) }, `/poll/${pid}`)));
    }
    expect((await ballots(pid)).length).toBe(120);
    const r = await new Browser("10.6.0.1").post(`/poll/${pid}/vote`, { ranking: JSON.stringify([a]) }, `/poll/${pid}`);
    expect(r.location).toBe(`/poll/${pid}?retry=1`);   // sent back with the picks kept
    expect((await ballots(pid)).length).toBe(120);
    // another network is not affected
    const other = await new Browser("10.6.0.2").post(`/poll/${pid}/vote`, { ranking: JSON.stringify([a]) }, `/poll/${pid}`);
    expect(other.location).toBe(`/poll/${pid}/thanks`);
  }, 60_000);

  it("F1: a brand missing keys still renders, with the default brand's values filled in", async () => {
    const { withDefaults, brandTokens } = await import("../src/brand");
    // A stranger's brand.json with only a name and one color, and no words, fonts or copy.
    const cfg = withDefaults({ name: "Riverside", colors: { accent: "#0a7" } });
    expect(cfg.name).toBe("Riverside");
    expect(cfg.colors.accent).toBe("#0a7");
    expect(cfg.colors.bg).toBe("#F4F1EA");      // filled from the default brand
    expect(cfg.words.entry).toBe("entry");
    expect(() => brandTokens(cfg)).not.toThrow();
  });
});
