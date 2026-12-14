import test from "node:test";
import assert from "node:assert/strict";
import { createHaikuReranker, voteOrder } from "./haiku.js";

const fakeHaiku = (answers) => {
  const calls = [];
  return {
    model: "claude-haiku-5-5",
    calls,
    json: async (system, user, schema, options) => {
      calls.push({ user, options });
      const next = answers[calls.length - 1];
      if (next instanceof Error) throw next;
      return { scores: next.map((score, id) => ({ id, score })) };
    },
  };
};

test("reranker votes are averaged and a failed vote is ignored", async () => {
  const haiku = fakeHaiku([[10, 4], new Error("timeout"), [6, 4]]);
  const reranker = createHaikuReranker({ haiku, votes: 3 });
  assert.deepEqual(await reranker.score("pergunta", ["a", "b"]), [0.8, 0.4]);
  assert.equal(haiku.calls.length, 3);
  assert.equal(haiku.calls[0].options.use, "claude-haiku-5-5");
});

test("reranker can use another model and fails only when every vote fails", async () => {
  const haiku = fakeHaiku([new Error("fora")]);
  const reranker = createHaikuReranker({ haiku, model: "claude-sonnet-5-5" });
  await assert.rejects(reranker.score("pergunta", ["a"]), /fora/);
  assert.equal(haiku.calls[0].options.use, "claude-sonnet-5-5");
  assert.equal(reranker.model, "claude-sonnet-5-5");
});

test("long candidates reach the model whole up to 2600 characters", async () => {
  const haiku = fakeHaiku([[7]]);
  await createHaikuReranker({ haiku }).score("q", ["y".repeat(2000) + "FIM"]);
  assert.ok(haiku.calls[0].user.includes("FIM"));
});

test("each vote reads the candidates in another order and scores map back to them", async () => {
  assert.deepEqual(voteOrder(5, 0), [0, 1, 2, 3, 4]);
  assert.deepEqual(voteOrder(5, 1), [4, 3, 2, 1, 0]);
  assert.deepEqual(voteOrder(5, 2), [0, 4, 1, 3, 2]);
  // The model always likes whatever it reads first: averaged over two orders, the bias cancels.
  const haiku = fakeHaiku([[10, 0], [10, 0]]);
  assert.deepEqual(await createHaikuReranker({ haiku, votes: 2 }).score("q", ["a", "b"]), [0.5, 0.5]);
  assert.ok(haiku.calls[1].user.indexOf("b") < haiku.calls[1].user.indexOf("\na\n"));
});

test("one search can ask for another number of votes, up to 5", async () => {
  const haiku = fakeHaiku(Array.from({ length: 8 }, () => [10]));
  const reranker = createHaikuReranker({ haiku, votes: 2 });
  await reranker.score("pergunta", ["a"], { votes: 1 });
  assert.equal(haiku.calls.length, 1);
  await reranker.score("pergunta", ["a"], { votes: 9 });
  assert.equal(haiku.calls.length, 6);
});

test("the caller's project reaches the reranker only when the search says it", async () => {
  const haiku = fakeHaiku([[7], [7]]);
  const reranker = createHaikuReranker({ haiku });
  await reranker.score("e agora?", ["a"], { home: "knowledge-rag" });
  await reranker.score("e agora?", ["a"]);
  assert.match(haiku.calls[0].user, /^A pergunta foi feita .* projeto knowledge-rag\./);
  assert.match(haiku.calls[1].user, /^Pergunta: e agora\?/);
});

test("one search can ask the reranker to think more or less", async () => {
  const haiku = fakeHaiku([[5]]);
  await createHaikuReranker({ haiku }).score("q", ["a"], { effort: "low" });
  assert.equal(haiku.calls[0].options.effort, "low");
});
