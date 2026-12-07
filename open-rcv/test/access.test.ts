// Per-person sign-in through Cloudflare Access: each professor sees and runs only their own polls
// and code books; SUPER_ADMINS and the admin password see everything.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addEntries, adminBrowser, Browser, DB, makeBook, makePoll } from "./helpers";

const TEAM = "test-team.cloudflareaccess.com";
const AUD = "test-aud-tag";
const enc = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jsonPart = (o: unknown) => b64u(enc.encode(JSON.stringify(o)));

let key: Promise<CryptoKey> | null = null;
function signingKey() {
  key ??= crypto.subtle.importKey("jwk", JSON.parse((env as any).TEST_ACCESS_PRIVATE_JWK), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  return key;
}

/** A token as Cloudflare Access would send it; `over` breaks one claim for the refusal tests. */
async function accessToken(email: string, over: Record<string, unknown> = {}, header: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = jsonPart({ alg: "RS256", kid: "test-kid-1", typ: "JWT", ...header });
  const p = jsonPart({ aud: [AUD], email, iss: `https://${TEAM}`, iat: now, nbf: now, exp: now + 3600, sub: "u-" + email, ...over });
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(), enc.encode(`${h}.${p}`)));
  return `${h}.${p}.${b64u(sig)}`;
}

async function signedIn(email: string, ip = "10.1.0.1") {
  const b = new Browser(ip);
  b.extra["cf-access-jwt-assertion"] = await accessToken(email);
  return b;
}

const ownerOf = async (pollId: number) => (await DB.prepare("SELECT owner FROM poll WHERE id = ?").bind(pollId).first<{ owner: string | null }>())!.owner;

describe("Cloudflare Access sign-in", () => {
  it("a professor signs in with their school account and their new poll is theirs", async () => {
    const ana = await signedIn("ana@school.edu");
    const home = await ana.get("/admin");
    expect(home.status).toBe(200);
    expect(home.text).toContain("ana@school.edu");
    expect(home.text).toContain("Your polls");
    expect(home.text).not.toContain('href="/admin/brand"');
    const r = await ana.post("/admin/polls/create", { name: "Ana's screening", require_code: "1", book: "new", room: "none" }, "/admin");
    const id = Number(/\/admin\/polls\/(\d+)/.exec(r.location!)![1]);
    expect(await ownerOf(id)).toBe("ana@school.edu");
    const book = await DB.prepare("SELECT b.owner FROM code_book b JOIN poll p ON p.book_id = b.id WHERE p.id = ?").bind(id).first<{ owner: string }>();
    expect(book!.owner).toBe("ana@school.edu");
  });

  it("a professor can't see, open, change or import another professor's poll", async () => {
    const ana = await signedIn("ana2@school.edu");
    const ben = await signedIn("ben2@school.edu", "10.1.0.2");
    const r = await ana.post("/admin/polls/create", { name: "Ana only", require_code: "0", room: "none" }, "/admin");
    const anaPoll = Number(/\/admin\/polls\/(\d+)/.exec(r.location!)![1]);
    await addEntries(anaPoll, ["A1", "A2"]);

    expect((await ben.get("/admin")).text).not.toContain("Ana only");
    expect((await ben.get(`/admin/polls/${anaPoll}`)).status).toBe(404);
    expect((await ben.get(`/admin/polls/${anaPoll}/ballots/export`)).status).toBe(404);
    const open = await ben.post(`/admin/polls/${anaPoll}/open`, {}, "/admin");
    expect(open.status).toBe(404);
    expect((await DB.prepare("SELECT is_open FROM poll WHERE id = ?").bind(anaPoll).first<{ is_open: number }>())!.is_open).toBe(0);
    expect((await ben.post(`/admin/polls/${anaPoll}/delete`, {}, "/admin")).status).toBe(404);
    expect(await ownerOf(anaPoll)).toBe("ana2@school.edu");

    // Ben's own poll can't pull winners from Ana's poll by naming its id.
    await DB.prepare("UPDATE poll SET is_open = 0, closed_at = ? WHERE id = ?").bind(Date.now() - 600_000, anaPoll).run();
    const r2 = await ben.post("/admin/polls/create", { name: "Ben final", require_code: "0", room: "none" }, "/admin");
    const benPoll = Number(/\/admin\/polls\/(\d+)/.exec(r2.location!)![1]);
    expect((await ben.get(`/admin/polls/${benPoll}`)).text).not.toContain("Ana only");
    await ben.post(`/admin/polls/${benPoll}/import`, { source: String(anaPoll), top: "3" }, `/admin/polls/${benPoll}`);
    expect((await DB.prepare("SELECT COUNT(*) AS n FROM entry WHERE poll_id = ?").bind(benPoll).first<{ n: number }>())!.n).toBe(0);
  });

  it("a professor can't use or see another professor's code book", async () => {
    const ana = await signedIn("ana3@school.edu");
    const ben = await signedIn("ben3@school.edu", "10.1.0.3");
    const bookId = await makeBook(["ANA3CODE1"]);
    await DB.prepare("UPDATE code_book SET owner = 'ana3@school.edu', name = 'Ana book 3' WHERE id = ?").bind(bookId).run();
    expect((await ana.get(`/admin/books/${bookId}`)).status).toBe(200);
    expect((await ben.get(`/admin/books/${bookId}`)).status).toBe(404);
    expect((await ben.get(`/admin/books/${bookId}/print`)).status).toBe(404);
    expect((await ben.get("/admin/books")).text).not.toContain("Ana book 3");
    expect((await ben.get("/admin")).text).not.toContain("Ana book 3");

    // Picking Ana's book by id on poll create or on the poll page doesn't attach it.
    const r = await ben.post("/admin/polls/create", { name: "Ben guarded", require_code: "1", book: String(bookId), room: "none" }, "/admin");
    const benPoll = Number(/\/admin\/polls\/(\d+)/.exec(r.location!)![1]);
    const p = await DB.prepare("SELECT book_id FROM poll WHERE id = ?").bind(benPoll).first<{ book_id: number }>();
    expect(p!.book_id).not.toBe(bookId);
    expect((await ben.post(`/admin/polls/${benPoll}/book`, { book: String(bookId) }, `/admin/polls/${benPoll}`)).status).toBe(404);
  });

  it("only super admins change Branding", async () => {
    const ana = await signedIn("ana4@school.edu");
    expect((await ana.get("/admin/brand")).status).toBe(403);
    expect((await ana.post("/admin/brand", { name: "Hijacked" }, "/admin")).status).toBe(403);
    expect((await ana.post("/admin/brand/reset", {}, "/admin")).status).toBe(403);
    const dean = await signedIn("dean@school.edu", "10.1.0.9");
    expect((await dean.get("/admin/brand")).status).toBe(200);
  });

  it("a super admin (email case ignored) sees every poll and can hand one to a professor", async () => {
    const orphan = await makePoll({ name: "Old poll from before sign-in", is_open: 0 });
    const dean = await signedIn("DEAN@school.edu", "10.1.0.4");
    const home = await dean.get("/admin");
    expect(home.text).toContain("super admin");
    expect(home.text).toContain("Old poll from before sign-in");
    expect(home.text).toContain("No owner");

    const cara = await signedIn("cara@school.edu", "10.1.0.5");
    expect((await cara.get(`/admin/polls/${orphan}`)).status).toBe(404);
    expect((await dean.post(`/admin/polls/${orphan}/owner`, { owner: "not an email" }, `/admin/polls/${orphan}`)).status).toBe(302);
    expect(await ownerOf(orphan)).toBeNull();
    await dean.post(`/admin/polls/${orphan}/owner`, { owner: " Cara@School.edu " }, `/admin/polls/${orphan}`);
    expect(await ownerOf(orphan)).toBe("cara@school.edu");
    expect((await cara.get(`/admin/polls/${orphan}`)).status).toBe(200);
    // and a professor can't reassign
    expect((await cara.post(`/admin/polls/${orphan}/owner`, { owner: "cara2@school.edu" }, `/admin/polls/${orphan}`)).status).toBe(403);
    expect(await ownerOf(orphan)).toBe("cara@school.edu");
  });

  it("the admin password still works and sees every poll", async () => {
    const id = await makePoll({ name: "Somebody else class poll", is_open: 0 });
    await DB.prepare("UPDATE poll SET owner = 'zed@school.edu' WHERE id = ?").bind(id).run();
    const admin = await adminBrowser("10.1.0.6");
    expect((await admin.get("/admin")).text).toContain("Somebody else class poll");
    expect((await admin.get(`/admin/polls/${id}`)).status).toBe(200);
  });

  it("refuses a token with the wrong audience, issuer, expiry, key or signature", async () => {
    const now = Math.floor(Date.now() / 1000);
    const good = await accessToken("eve@school.edu");
    const bad = [
      await accessToken("eve@school.edu", { aud: ["some-other-app"] }),
      await accessToken("eve@school.edu", { iss: "https://evil.cloudflareaccess.com" }),
      await accessToken("eve@school.edu", { exp: now - 10 }),
      await accessToken("eve@school.edu", { nbf: now + 3600 }),
      await accessToken("eve@school.edu", {}, { kid: "unknown-kid" }),
      await accessToken("eve@school.edu", {}, { alg: "none" }),
      // same signature, edited claims: the signature no longer matches
      good.split(".")[0] + "." + jsonPart({ aud: [AUD], email: "dean@school.edu", iss: `https://${TEAM}`, exp: now + 3600 }) + "." + good.split(".")[2],
      "not-a-token",
    ];
    for (const tok of bad) {
      const b = new Browser("10.1.0.7");
      b.extra["cf-access-jwt-assertion"] = tok;
      const r = await b.get("/admin");
      expect(r.status, tok.slice(0, 40)).toBe(302);
      expect(r.location).toContain("/admin/login");
    }
    const ok = new Browser("10.1.0.7");
    ok.extra["cf-access-jwt-assertion"] = good;
    expect((await ok.get("/admin")).status).toBe(200);
  });

  it("the CF_Authorization cookie works where Access doesn't add the header (the projector reveal)", async () => {
    const id = await makePoll({ name: "Cookie reveal", is_open: 0 });
    await addEntries(id, ["X", "Y"]);
    await DB.prepare("UPDATE poll SET owner = 'fay@school.edu', closed_at = ? WHERE id = ?").bind(Date.now() - 600_000, id).run();
    const fay = new Browser("10.1.0.8");
    fay.jar.set("CF_Authorization", await accessToken("fay@school.edu"));
    const r = await fay.get(`/poll/${id}/results?show=1`);
    expect(r.status).toBe(200);
    expect(r.text).not.toContain("Voting is not currently open");
    // another professor's cookie gets the closed page, not a preview of the winner
    const gus = new Browser("10.1.0.8");
    gus.jar.set("CF_Authorization", await accessToken("gus@school.edu"));
    const r2 = await gus.get(`/poll/${id}/results?show=1`);
    expect(r2.text).not.toContain(">X<");
  });

  it("the sign-in page offers the school sign-in, and signing out ends the Access session", async () => {
    const anon = new Browser("10.1.0.10");
    const login = await anon.get("/admin/login");
    expect(login.text).toContain("Sign in with your school account");
    expect(login.text).toContain('name="password"');
    const ana = await signedIn("ana5@school.edu", "10.1.0.10");
    expect((await ana.get("/admin/login")).location).toBe("/admin");
    const out = await ana.post("/admin/logout", {}, "/admin");
    expect(out.location).toBe("/cdn-cgi/access/logout");
  });
});
