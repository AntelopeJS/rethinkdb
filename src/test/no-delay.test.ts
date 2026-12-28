import assert from "node:assert/strict";
import net from "node:net";
import { mock } from "node:test";
import { TermType } from "rethinkdb-ts/lib/proto/enums";

import { GetOptions } from "../config";
import {
  ConnectDirect,
  ConnectPool,
  executeBounded,
  SetDirectOptions,
} from "../connection";
import { SERVER } from "../test-external/fixture";

const READ_TIMEOUT_MS = 10_000;
const QUIET = { silent: true };
const DELAYED = { ...SERVER, noDelay: false };

/** Whether each socket `open` connects to a server asks for `noDelay`. */
async function NoDelays(open: () => Promise<void>): Promise<boolean[]> {
  const asked: boolean[] = [];
  const connect = net.connect;
  mock.method(net, "connect", (options: net.TcpNetConnectOpts) => {
    asked.push(options.noDelay === true);
    return connect(options);
  });
  try {
    await open();
    return asked;
  } finally {
    mock.restoreAll();
  }
}

describe("the noDelay of the sockets to a server", () => {
  after(async () => {
    const pool = GetOptions().pool;
    assert.ok(pool);
    await ConnectPool(pool);
    SetDirectOptions(pool);
  });

  it("is on for a pool, however its options name the server", async () => {
    for (const named of [SERVER, { server: SERVER }, { servers: [SERVER] }]) {
      assert.deepEqual(
        await NoDelays(() => ConnectPool({ ...QUIET, ...named })),
        [true],
      );
    }
  });

  it("is on for a direct connection and for a bounded read", async () => {
    const options = { ...QUIET, ...SERVER };
    assert.deepEqual(await NoDelays(() => ConnectDirect(options)), [true]);
    SetDirectOptions(options);
    assert.deepEqual(
      await NoDelays(() =>
        executeBounded([TermType.DB_LIST, []], READ_TIMEOUT_MS),
      ),
      [true],
    );
  });

  it("stays off when the caller turns it off on its server", async () => {
    for (const named of [{ server: DELAYED }, { servers: [DELAYED] }]) {
      assert.deepEqual(
        await NoDelays(() => ConnectPool({ ...QUIET, ...named })),
        [false],
      );
    }
  });

  it("does not hide a host or port that contradicts server or servers", async () => {
    await assert.rejects(
      ConnectPool({ ...QUIET, ...SERVER, server: SERVER }),
      /`host` or `port` are defined `server` must not be/,
    );
    await assert.rejects(
      ConnectPool({ ...QUIET, ...SERVER, servers: [SERVER] }),
      /`host` or `port` are defined `servers` must not be/,
    );
  });
});
