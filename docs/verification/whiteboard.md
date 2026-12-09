# Whiteboard server

Verify the whiteboard store, write checks, live frames and routes against an
isolated fixture. Never use the app that you run every day.

## Launch

```sh
node --experimental-strip-types scripts/control-seira.ts launch
```

Note the printed URL. Call it `$URL` below. Use the token of the fixture for
`$TOKEN` when the fixture asks for one.

## Create a board and write to it

```sh
curl -s -X POST "$URL/api/whiteboards" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"threadId":"<threadId>"}'
curl -s -X POST "$URL/api/whiteboards/<boardId>/write" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"ops":[{"op":"add","element":{"type":"sticky","x":0,"y":0,"w":160,"h":100,"text":"hello"}}]}'
curl -s "$URL/api/whiteboards/<boardId>" -H "authorization: Bearer $TOKEN"
curl -s "$URL/api/whiteboards/<boardId>/changes?since=0" -H "authorization: Bearer $TOKEN"
```

Expect:

- The write returns `seq`, `revs`, `added` and `writeId`.
- The board lists the sticky with `rev` 1.
- The changes call lists the sticky with the same `seq`.

## Refusals

Send a write with an image `attachment` of `../x.png`, a `sticky` with `w` of `0`, and an arrow that ends at
a missing element. Expect status 409, `code` and a `refused` list with one entry for each bad op. Read the board
again: it must not have changed.

## Undo, svg and read-only

```sh
curl -s -X POST "$URL/api/whiteboards/writes/<writeId>/undo" -H "authorization: Bearer $TOKEN"
curl -s -D - "$URL/api/whiteboards/<boardId>/pages/<pageId>/svg" -H "authorization: Bearer $TOKEN" -o /dev/null
```

Expect the undo to return `restored` and `skipped`. Expect the svg answer to carry `image/svg+xml`, `nosniff`
and a `content-security-policy` with `sandbox`. Send the same request with the `etag` as `if-none-match`: expect 304.
A person with only view access to the bot gets 403 on a write and 404 when the thread is not visible.

## Bot tool, card and Undo

Use a bot that runs on Full access in the fixture. Script a turn that calls the `whiteboard` tool (the `e2e` test
`server/whiteboard.e2e.test.ts` shows how), or ask the fixture bot to draw on a board that you made with `POST /api/whiteboards`.

1. Call `whiteboard` with `action: "list"`, then `claim` with an `area`. Expect a `whiteboard.claim` frame on `/api/events` at once.
2. Call `write` with two `add` ops in one batch. Expect a `whiteboard.changed` frame with both elements and one new chat message
   from the bot with a `whiteboardCard` (`boardId`, `title`, `page`, `seq`, `writeId`, `added` 2).
3. Expect a `whiteboard.claim` frame with `claim: null` when the turn ends.
4. Call `read` without ids: expect one line per element. Call `write` that changes a locked element: expect `whiteboard_locked` and no change.
5. Send `POST /api/whiteboards/writes/<writeId>/undo`. Expect `restored` 2, an empty board, and a `message.patch` frame that sets
   `undone` on the card.
6. Send a message with `openPage: { whiteboard: { boardId, page, seq, selected } }`. Expect the bot turn to name the board, the page,
   the change number and the selected ids, and the person's message to carry `whiteboardView`.

## Tests and benchmark

Run on the build host, with a memory cap:

```sh
pnpm vitest run server/whiteboards server/host/whiteboard-host.test.ts server/host/whiteboard-wiring.test.ts server/routes/whiteboards.test.ts server/routes/whiteboard-agent.test.ts server/drivers/agents-whiteboard-tool.test.ts server/open-page.test.ts server/whiteboard.e2e.test.ts --maxWorkers=4
pnpm bench:whiteboard
```

The benchmark seeds a board with 20,000 elements and times 200 writes of 200 ops. Its p95 must stay at or under 50 ms.
