import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ROOT, TABS, addressFor, hashOf } from "../assets/addresses.js";

// A tab's address is a 404 without its page, and refreshing it lands on the wrong
// tab if the page and addresses.js disagree.
test("every tab's folder has a page that opens that tab", async () => {
  for (const [folder, hash] of Object.entries(TABS)) {
    const page = await readFile(new URL(`${folder}/index.html`, ROOT), "utf8");
    assert.ok(page.includes(`location.replace("../" + (location.hash || "${hash}"))`), folder);
  }
});

test("an address leads back to the route it was made from", () => {
  for (const hash of ["", "#/", "#/board/kills?view=period", "#/player/1/kd", "#/compare?players=1,2", ...Object.values(TABS)]) {
    assert.equal(hashOf(new URL(addressFor(hash))), hash);
  }
  assert.equal(addressFor("#/player/1/kd"), `${ROOT}players/#/player/1/kd`);
  assert.equal(addressFor("#/players"), `${ROOT}players/`);
});
