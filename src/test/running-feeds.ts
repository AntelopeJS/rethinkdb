import { setTimeout as sleep } from "node:timers/promises";
import { r, type RDatum } from "rethinkdb-ts";

import { AdminConnection } from "../test-external/fixture";

const POLL_INTERVAL_MS = 50;

/** The change feed queries on `table` that the server still runs. */
async function RunningFeeds(table: string): Promise<number> {
  const connection = await AdminConnection();
  try {
    const queries = await r
      .db("rethinkdb")
      .table("jobs")
      .filter({ type: "query" })
      .map<string>((job: RDatum) => job("info")("query"))
      .run(connection);
    return queries.filter(
      (query) => query.includes(table) && query.includes(".changes("),
    ).length;
  } finally {
    await connection.close();
  }
}

/** The change feed queries left on `table` once they had `ms` to stop. */
export async function FeedsLeftAfter(
  table: string,
  ms: number,
): Promise<number> {
  const deadline = Date.now() + ms;
  let running = await RunningFeeds(table);
  while (running > 0 && Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    running = await RunningFeeds(table);
  }
  return running;
}
