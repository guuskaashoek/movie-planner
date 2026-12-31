import test from "node:test";
import assert from "node:assert/strict";
import { signInTarget } from "../lib/sign-in-target.ts";

test("goes back to the invitation", () => {
  assert.equal(signInTarget("/invite/3f2a9c"), "/invite/3f2a9c");
});

test("goes to the board for everything else", () => {
  for (const to of [null, "", "/", "//evil.example", "https://evil.example/invite/a", "/invite/../admin", "/invite/a/b", "/invite/a?x=1", "/invite/a\n", "/\\evil.example"]) {
    assert.equal(signInTarget(to), "/board", String(to));
  }
});
