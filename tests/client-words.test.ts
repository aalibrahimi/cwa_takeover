/**
 * client-words.test.ts. What a client is allowed to read about the work.
 *
 *   bun test
 *
 * The rule under test: a client is shown a written account, never the studio's log. Whatever Axon does, and
 * whether or not it can be reached, no commit message, repository name, file name or commit count gets through.
 */
import { beforeEach, describe, expect, test } from "bun:test";

process.env.ANTHROPIC_API_KEY = "sk-ant-test";

const world = { text: "", status: 200, asked: 0 };
const fakeFetch = async (): Promise<Response> => {
  world.asked++;
  return world.status === 200 ? new Response(JSON.stringify({ content: [{ type: "text", text: world.text }] })) : new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: world.status });
};
beforeEach(() => {
  globalThis.fetch = fakeFetch as unknown as typeof fetch;
  Object.assign(world, { text: "", status: 200, asked: 0 });
});

const { clientAccount, fallbackAccount, isCommitNote, readsLikeTheLog, typedNotes } = await import("../src/lib/clientWords");

const LOG = [
  "Meeting On Saturdays",
  "2 commits on Revora_Site: Added Google Analytics configuration; Added rewrite logic for the next.config.ts for Google Analytics",
  "1 commit on Revora: Fixed incorrect BACKEND_URL value",
  "worked on the revora website",
  "Client work",
  "worked on the revora website",
];

describe("telling the log from a person's note", () => {
  test("a note filled in from commits is recognised", () => {
    expect(isCommitNote("2 commits on Revora_Site: Added Google Analytics")).toBe(true);
    expect(isCommitNote("1 commit on Revora: Fixed a value")).toBe(true);
    expect(isCommitNote("Meeting On Saturdays")).toBe(false);
  });

  test("text that speaks of commits, files or code names reads like the log", () => {
    expect(readsLikeTheLog("We made 3 commits this week.")).toBe(true);
    expect(readsLikeTheLog("We updated next.config.ts.")).toBe(true);
    expect(readsLikeTheLog("We fixed save_raw_email.")).toBe(true);
    expect(readsLikeTheLog("We set up analytics so you can see who visits the site.")).toBe(false);
  });

  test("the typed notes are kept once each, tidied, and nothing from the log comes with them", () => {
    expect(typedNotes(LOG)).toEqual(["Meeting On Saturdays.", "Worked on the revora website."]);
  });

  test("with nothing typed, the fallback is one plain sentence", () => {
    expect(fallbackAccount(["3 commits on Revora: things", "Client work", null])).toEqual(["Development work on your project."]);
  });
});

describe("the account a client reads", () => {
  test("is what Axon wrote, when it is fit to show", async () => {
    world.text = JSON.stringify({ paragraphs: ["We set up visitor analytics on your site.", "We also met to plan the weeks ahead."] });
    expect(await clientAccount("Revora", LOG, "page")).toEqual({ paragraphs: ["We set up visitor analytics on your site.", "We also met to plan the weeks ahead."], written: true });
  });

  test("falls back to the typed notes when Axon repeats the log", async () => {
    world.text = JSON.stringify({ paragraphs: ["2 commits on Revora_Site: Added Google Analytics configuration."] });
    const account = await clientAccount("Revora", LOG, "invoice");
    expect(account.written).toBe(false);
    expect(account.paragraphs).toEqual(["Meeting On Saturdays.", "Worked on the revora website."]);
  });

  test("falls back when Axon cannot be reached, answers with nothing, or writes too much", async () => {
    world.status = 529;
    expect((await clientAccount("Revora", LOG, "page")).written).toBe(false);
    world.status = 200;
    world.text = JSON.stringify({ paragraphs: [] });
    expect((await clientAccount("Revora", LOG, "page")).written).toBe(false);
    world.text = JSON.stringify({ paragraphs: ["x".repeat(900)] });
    expect((await clientAccount("Revora", LOG, "page")).written).toBe(false);
  });

  test("an invoice gets at most two paragraphs, a page at most four", async () => {
    world.text = JSON.stringify({ paragraphs: ["One.", "Two.", "Three."] });
    expect((await clientAccount("Revora", LOG, "invoice")).paragraphs).toEqual(["One.", "Two."]);
    world.text = JSON.stringify({ paragraphs: ["One.", "Two.", "Three.", "Four.", "Five."] });
    expect((await clientAccount("Revora", LOG, "page")).paragraphs).toEqual(["One.", "Two.", "Three.", "Four."]);
  });

  test("with no entries at all, Axon is not asked", async () => {
    expect(await clientAccount("Revora", [], "page")).toEqual({ paragraphs: ["Development work on your project."], written: false });
    expect(world.asked).toBe(0);
  });

  test("no result, from any of these paths, carries a commit note", async () => {
    for (const text of ["not json", JSON.stringify({ paragraphs: ["1 commit on Revora: Fixed incorrect BACKEND_URL value"] }), JSON.stringify({ paragraphs: ["We improved the site."] })]) {
      world.text = text;
      const { paragraphs } = await clientAccount("Revora", LOG, "page");
      expect(paragraphs.join(" ")).not.toMatch(/commit|Revora_Site|BACKEND_URL|next\\.config/);
    }
  });
});
