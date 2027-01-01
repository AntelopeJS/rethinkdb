<a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration src="./.github/readme/strip.svg" width="100%" alt="PROVIDER · RETHINKDB: part of AntelopeJS, hexagonal architecture beyond your own code. A glowing button reads Star AntelopeJS."></a>

<div align="center">

# `@antelopejs/rethinkdb`

<a href="https://www.npmjs.com/package/@antelopejs/rethinkdb"><img data-illustration alt="npm" src="https://img.shields.io/npm/v/@antelopejs/rethinkdb?style=for-the-badge&labelColor=000000&color=000000"></a>
<a href="./LICENSE"><img data-illustration alt="License" src="https://img.shields.io/npm/l/@antelopejs/rethinkdb?style=for-the-badge&labelColor=000000&color=000000"></a>
<a href="https://discord.gg/g4pFt6eXqu"><img data-illustration alt="Discord" src="https://img.shields.io/badge/Discord-18181B?logo=discord&style=for-the-badge&color=000000"></a>
<a href="https://interfaces.antelopejs.com/docs/database"><img data-illustration alt="Documentation" src="https://img.shields.io/badge/Docs-18181B?style=for-the-badge&color=000000"></a>
<a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration alt="Star AntelopeJS" src="https://img.shields.io/github/stars/AntelopeJS/antelopejs?label=Star%20AntelopeJS&style=for-the-badge&labelColor=000000&color=000000&logo=github"></a>

**The RethinkDB backend of AntelopeJS. It runs the database interface's queries on RethinkDB with rethinkdb-ts.**

[Documentation](https://interfaces.antelopejs.com/docs/database) · [Interfaces](#interfaces) · [All interfaces and providers](https://github.com/AntelopeJS/antelopejs#ecosystem)

</div>

The RethinkDB backend of AntelopeJS. It runs the queries of the database interface on RethinkDB through [`rethinkdb-ts`](https://github.com/rethinkdb/rethinkdb-ts), and gives that driver to the modules that need it directly.

## Interfaces

| Interface                                                                                            | Documentation                                                              |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [`@antelopejs/interface-database`](https://github.com/AntelopeJS/interface-database)                 | [Database](https://interfaces.antelopejs.com/docs/database)                |
| [`@antelopejs/interface-rethinkdb`](https://github.com/AntelopeJS/interface-rethinkdb)               | [RethinkDB](https://interfaces.antelopejs.com/docs/rethinkdb/introduction) |
| [`@antelopejs/interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) | [External mode](docs/external-mode.md#the-catalog)                         |

The database interface pages document schemas, tables, queries, change feeds, and atomic mutations.

## Install

```bash
ajs project modules add @antelopejs/rethinkdb
```

The command writes the default configuration of the module, which opens a connection pool to `127.0.0.1:28015` as `admin`.

## Configuration

The module connects through a connection pool (`pool`) or through a single connection (`connection`). When both are set, `pool` wins. When `url` is set, the module builds the pool from it and ignores `connection`.

```typescript [antelope.config.ts]
import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "my-project",
  modules: {
    rethinkdb: {
      source: {
        type: "package",
        package: "@antelopejs/rethinkdb",
        version: "~1.11.0",
      },
      config: {
        pool: {
          host: "127.0.0.1",
          port: 28015,
          user: "admin",
          password: "",
          pool: true,
          cursor: false,
          silent: true,
          discovery: true,
        },
      },
    },
  },
});
```

For a single connection:

```typescript fragment
config: {
  connection: { host: "127.0.0.1", port: 28015, user: "admin", password: "" },
},
```

| Key                  | Description                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pool`               | `rethinkdb-ts` pool options (`RPoolConnectionOptions`), passed to `r.connectPool()`.                                                                                              |
| `connection`         | `rethinkdb-ts` connection options (`RConnectionOptions`), passed to `r.connect()`. Used when `pool` and `url` are unset.                                                          |
| `url`                | `rethinkdb://user:password@host:port/database`, parsed into pool options. The port defaults to `28015` and the user to `admin`. Required in external mode.                        |
| `mode`               | `owned` (default) creates a database per schema and scopes rows to instances. `external` serves a database the module did not create. See [External mode](docs/external-mode.md). |
| `statementTimeoutMs` | Time limit, in milliseconds, of each read of an external instance. The module closes the connection of a read that runs past it. It must be a positive safe integer.              |
| `catalog`            | `{ enabled?: boolean }`. Turns the catalog of an external instance on or off. Unset, the catalog answers under `ajs project dev` and `ajs project run` only.                      |

The module turns on `noDelay` for the connections of its queries, so a query is sent at once while another one runs. To turn it off, name the server in `server` or `servers` and set `noDelay: false` there.

The module refuses to start when none of `url`, `pool`, or `connection` is set, and when `mode` is neither `owned` nor `external`. The option types come from [`rethinkdb-ts`](https://github.com/rethinkdb/rethinkdb-ts).

## Quick start

In the module that stores data, add the database interface:

```bash
pnpm add @antelopejs/interface-database
```

Then follow the [database interface guide](https://framework.antelopejs.com/docs/guides/database) to declare a schema and query it. The same code runs on [`@antelopejs/postgres`](https://github.com/AntelopeJS/postgres) and [`@antelopejs/mongodb`](https://github.com/AntelopeJS/mongodb).

To use the driver directly instead, add `@antelopejs/interface-rethinkdb` and read its [documentation](https://interfaces.antelopejs.com/docs/rethinkdb/introduction).

## Storage layout

- Each schema is a RethinkDB database, and each schema table is a table in it. Every table has a `tenant_id` index that scopes it to one instance. The database also holds an `__instances__` table that records the instances of the schema. The default instance needs no `createInstance`. A query on a named instance that was never created throws. So does a write to one that another process destroyed: each write to a named instance reads its row of `__instances__` in the same request. Wait for `destroyInstance` to finish before you create the instance again: an instance created while it runs can lose new rows, or keep rows of the destroyed one.
- Each declared index `<name>` becomes a `<name>__i` index led by the instance. An index declared with `crossInstance: true` also gets an unprefixed `<name>` index for `CROSS_INSTANCE` queries. Without that index, those queries scan the table and log a warning once per index. An index holds no document whose indexed field is missing, null or an object: an `orderBy` by it still answers those, first when ascending and last when descending. Initialization refuses a declared index whose name ends in `__i` or `__rebuild`.
- A `lookup` into a whole table whose `otherKey` names a declared index matches the entries of that index, in one instance and with `CROSS_INSTANCE` alike, and answers each document once. A compound index takes the local field as one key, a list of its values in field order. A `multi` index matches each element of the field it indexes.
- A `getAll` or a `between` answers each document once, however many keys or entries of a `multi` index match it. A read by a `multi` index therefore collects the `_id` of the documents it matches, then reads them again.
- An `orderBy` that uses no index, a `group`, a `distinct`, and a read by a `multi` index each hold a list on the server, of up to 1,000,000 elements. RethinkDB refuses a longer one.
- An `orderBy` keeps the documents that share the sorted value in one order, so the pages of `orderBy(...).slice(...)` hold each document once even when another query updates other fields of the listed documents between two pages. They come in `_id` order. When a descending `orderBy` comes first on one instance and names a declared index of one top-level field, they come in descending `_id` order instead, unless the field is boolean or the index `multi`. After a `between` or a `getAll` by index, the order of the index or of the keys comes before `_id`. After a `union`, the documents of the first source come first. After a `join`, the order of the left documents comes first, then the order of the right ones.
- The primary key is the `_id` field, which all instances of a table share. An insert of an `_id` that any instance already uses throws a `DuplicateKeyError` on `_id`. With a `conflict` option, the insert updates or replaces a document of its own instance, and still throws when another instance uses the `_id`. The other documents of the batch are stored.
- A write on one instance ignores a `tenant_id` in its document, whether the document is given or computed by the database. An `insert` stores the document in the instance of the query, and an `update` or a `replace` keeps it there. An `update` under `CROSS_INSTANCE` writes the `tenant_id` it names.
- An `update`, `replace` or `delete` of a selection checks the `filter`, `getAll` and `between` conditions of that selection again on each document as it writes it, and leaves a document another query changed so it no longer matches. Concurrent writes with the same filter, such as workers that claim a job by its state, therefore each change a document once, and the count each answers says which one did. Three limits apply. RethinkDB refuses a read of another table while it writes, so a `filter`, or the keys of a `getAll` or a `between`, that read one are checked only when the documents are read. The keys of a `getAll` are checked again up to 64 of them: a longer list is checked only when the documents are read, since each document would scan the whole list. The position of a document in `orderBy(...).slice(...)` is not checked again, only the filters around it.
- An `update`, or an insert with `conflict: "update"`, stores null in a field set to `undefined`. To keep the stored value, leave the field out. A plain insert and a `replace` store no such field. An `undefined` `_id` or `tenant_id` counts as left out.
- RethinkDB cannot enforce unique secondary indexes. Schema initialization refuses a table that declares an index with `unique: true`, and the error names the schema, the table, and the index.
- `upcase()` and `downcase()` change only the letters A to Z, because RethinkDB has no function for the others: `"é".upcase()` stays `"é"`. To change every letter, do it in JavaScript on the value you read.
- RethinkDB has no transaction over several documents, so the module refuses `instance.batch(...)` before its first query.
- Schema initialization creates the missing databases, tables, and indexes. It makes up to five attempts, and it waits for the indexes before the schema accepts queries.
- Several processes can initialize one schema at the same time through one server and end with one table per name. RethinkDB can still create two tables with one name in three cases. In each case, let one process finish its first start before you start the others:
  - A process is killed while it creates a table and another process creates the same table.
  - The account may not write `rethinkdb.table_config`. To give it that right, run `r.db("rethinkdb").table("table_config").grant("<user>", { read: true, write: true })`.
  - The processes connect to different servers of one cluster. The database itself can then be duplicated too.
- The module never drops or merges tables. When a database already holds two tables with one name, RethinkDB refuses every query on that name as ambiguous, and schema initialization fails until you remove or rename one of the two by hand.
- When schema initialization fails or refuses a schema, the module logs the error and every query on that schema fails with the same message. The project keeps running.

Initialization builds every missing index at boot, so a boot that adds indexes to a large table takes longer. The module never drops an index. Drop an index you no longer need by hand, for example `r.db("<schema>").table("<table>").indexDrop("<name>")`. [`CHANGELOG.md`](CHANGELOG.md) records when the index layout changed.

## Documentation

- [Database](https://interfaces.antelopejs.com/docs/database) documents `@antelopejs/interface-database`, which this module implements.
- [RethinkDB](https://interfaces.antelopejs.com/docs/rethinkdb/introduction) documents `@antelopejs/interface-rethinkdb`, which this module implements.
- [External mode](docs/external-mode.md) explains how the module serves a database it did not create, and what its catalog answers.
- [Configuration](https://framework.antelopejs.com/docs/concepts/configuration) documents module sources, `config` blocks, and config variables in `antelope.config.ts`.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                                  | Supported | Tested with |
| ---------------------------------------- | --------- | ----------- |
| `@antelopejs/interface-core`             | `~0.5.1`  | `0.5.8`     |
| `@antelopejs/interface-database`         | `~0.5.0`  | `0.5.0`     |
| `@antelopejs/interface-database-catalog` | `~0.2.0`  | `0.2.0`     |
| `@antelopejs/interface-rethinkdb`        | `~0.2.0`  | `0.2.0`     |

<!-- antelopejs-docs-compat:end -->

The repository pins its Node.js version in `.nvmrc`. The `rethinkdb-ts` range is in the `dependencies` of `package.json`. The RethinkDB image that the tests run against is in `.github/release-services.yml`.

## Contributing

The tests need a RethinkDB server on `127.0.0.1:28015`. Start the one CI uses:

```bash
docker compose -f .github/release-services.yml up -d --wait
```

Then run the checks:

```bash
pnpm install
pnpm lint
pnpm format:check
pnpm typecheck
pnpm knip
pnpm test           # build, then the owned and external-mode suites
```

The tests also run the shared conformance suites of `@antelopejs/interface-database`. Read the [contribution guidelines](CONTRIBUTING.md) before opening a pull request.

## Part of AntelopeJS

This package belongs to [AntelopeJS](https://github.com/AntelopeJS/antelopejs), the TypeScript framework where modules depend on contracts and the application chooses the provider. The open-source back office [AntelopeJS DMS](https://github.com/AntelopeJS/dms) is built on it.

<!-- antelopejs-framework-modules:start -->

| Area         | Contracts                                                                                                                                                                                                                                                                                                                                                                                                                  | Providers                                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | [`interface-api`](https://github.com/AntelopeJS/interface-api) · [`interface-api-util`](https://github.com/AntelopeJS/interface-api-util) · [`interface-data-api`](https://github.com/AntelopeJS/interface-data-api)                                                                                                                                                                                                       | [`api`](https://github.com/AntelopeJS/api)                                                                                                                                                                                                          |
| Auth         | [`interface-auth`](https://github.com/AntelopeJS/interface-auth)                                                                                                                                                                                                                                                                                                                                                           | [`auth-jwt`](https://github.com/AntelopeJS/auth-jwt)                                                                                                                                                                                                |
| Database     | [`interface-database`](https://github.com/AntelopeJS/interface-database) · [`interface-database-decorators`](https://github.com/AntelopeJS/interface-database-decorators) · [`interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) · [`interface-mongodb`](https://github.com/AntelopeJS/interface-mongodb) · [`interface-rethinkdb`](https://github.com/AntelopeJS/interface-rethinkdb) | [`postgres`](https://github.com/AntelopeJS/postgres) · [`mysql`](https://github.com/AntelopeJS/mysql) · [`mongodb`](https://github.com/AntelopeJS/mongodb) · **`rethinkdb`**                                                                        |
| Event store  | [`interface-event-store`](https://github.com/AntelopeJS/interface-event-store)                                                                                                                                                                                                                                                                                                                                             | [`event-store-database`](https://github.com/AntelopeJS/event-store-database) · [`clickhouse`](https://github.com/AntelopeJS/clickhouse)                                                                                                             |
| Redis        | [`interface-redis`](https://github.com/AntelopeJS/interface-redis) · [`interface-redis-scheduler`](https://github.com/AntelopeJS/interface-redis-scheduler)                                                                                                                                                                                                                                                                | [`redis`](https://github.com/AntelopeJS/redis)                                                                                                                                                                                                      |
| Email        | [`interface-email`](https://github.com/AntelopeJS/interface-email)                                                                                                                                                                                                                                                                                                                                                         | [`nodemailer`](https://github.com/AntelopeJS/nodemailer) · [`brevo`](https://github.com/AntelopeJS/brevo)                                                                                                                                           |
| File storage | [`interface-file-storage`](https://github.com/AntelopeJS/interface-file-storage)                                                                                                                                                                                                                                                                                                                                           | [`file-storage-local`](https://github.com/AntelopeJS/file-storage-local) · [`file-storage-s3`](https://github.com/AntelopeJS/file-storage-s3)                                                                                                       |
| Payments     | [`interface-payment`](https://github.com/AntelopeJS/interface-payment) · [`interface-subscriptions`](https://github.com/AntelopeJS/interface-subscriptions) · [`interface-stripe`](https://github.com/AntelopeJS/interface-stripe)                                                                                                                                                                                         | [`stripe`](https://github.com/AntelopeJS/stripe) · [`mollie`](https://github.com/AntelopeJS/mollie) · [`checkout-com`](https://github.com/AntelopeJS/checkout-com) · [`payment-subscriptions`](https://github.com/AntelopeJS/payment-subscriptions) |

<!-- antelopejs-framework-modules:end -->

## License

[Apache-2.0](LICENSE)

## Requirements

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->
