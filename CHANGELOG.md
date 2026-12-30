# Changelog

## v1.11.1

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.11.0...v1.11.1)

### ⚠️ Upgrade notes

- `update()`, and an insert with `conflict: "update"`, clear a field set to `undefined`: they store null. Before, they kept the stored value. `update({ email: undefined })` now erases the email, and so does `update({ email: form.email })` when the form has none. To keep the stored value, leave the field out of the document. This also holds on an external instance, where 1.11.0 kept the value.
- `merge()` answers null for a field set to `undefined`. Before, it kept the value of the field. `update((box) => ({ size: box.key("size").merge({ width: undefined }) }))` now erases the width.

### 🩹 Fixes

- **database:** Refuse writes to an instance another process destroyed ([#234](https://github.com/AntelopeJS/rethinkdb/pull/234))
- **database:** Clear a field an update or an upsert writes as undefined ([#235](https://github.com/AntelopeJS/rethinkdb/pull/235))
- **database:** Group by values the server cannot order together ([#237](https://github.com/AntelopeJS/rethinkdb/pull/237))
- Keep every field of a row its own ([#238](https://github.com/AntelopeJS/rethinkdb/pull/238))
- **database:** Keep the rows of an instance recreated during destroyInstance ([#239](https://github.com/AntelopeJS/rethinkdb/pull/239))

### 💅 Refactors

- **database:** Remove dead code, duplicate helpers, and redundant tests ([#236](https://github.com/AntelopeJS/rethinkdb/pull/236))

### ❤️ Contributors

- Antony Rizzitelli

## v1.11.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.14...v1.11.0)

### ⚠️ Upgrade notes

- `update()`, and an insert with `conflict: "update"`, replace a nested object. Before, they merged it into the stored one: `update({ size: { height: 2 } })` on `{ size: { width: 1 } }` stored both fields, and now stores only `height`. To keep the other fields, name them: `update((box) => ({ size: box.key("size").merge({ height: 2 }) }))`.
- `cursor()` and `for await` on an insert, an update, a replace or a delete now reject. Before, they dropped the write without an error. Run a write with `run()`.
- `changes().run()` now rejects, and so does `RunQuery` of `@antelopejs/interface-rethinkdb` on a change feed. Before, both answered the first batch and left the feed open on the server. Iterate `changes()` instead.
- `destroyInstance(null)` from JavaScript now rejects. Before, it deleted every row of the default instance.
- `cursor()` and `for await` now reject with the server's error when it refuses the query. Before, they ended as if there were no rows.
- `nth()` past the end of a stream answers `undefined` instead of rejecting.
- `group()` by a declared index groups by the fields the index reads. A compound index gives the mapper an object of its fields.
- `merge()` replaces a nested object. Before, it merged the two nested objects into each other.
- `getAll` and `between` answer each document once. Before, they repeated it once per matching entry of a `multi` index and once per repeated key, and an update through them ran as many times.
- `hasfields` finds a field that holds null. To skip nulls, filter with `row.key("phone").ne(undefined)`.
- `strlen` counts a combining mark as a codepoint of its own, so an "e" followed by a combining accent counts 2.
- `default()` on a stream replaces each null element. After `key(field)`, it also answers one element per document without the field.
- `do()` after `distinct()` receives the whole list. Before, it ran once per document.
- A `lookup` from a document whose key is null or missing answers null. Before, it found the document whose key is the empty text.
- An `orderBy` by a `crossInstance` index under `CROSS_INSTANCE` also answers the documents whose field is missing, null or an object: first when ascending, last when descending. An ascending first page takes longer on a large table, since it counts the table and the index.
- `union()` answers every element of the first stream, then those of the second. Before, it mixed them.
- An insert of documents computed by the database answers the key of each document it stored, up to 100,000 keys.
- `join`, `count(field)` and `distinct(field)` accept documents without the field, `between` accepts a null bound, and `replace` accepts a computed document. Before, they rejected.
- On an external instance, `undefined` counts as left out in every write: `update` keeps the stored value, and `replace` removes the field. Before, both stored null.
- On an external instance, a write stores a `tenant_id` or an `_instance` that the schema declares. Before, it dropped the field, and an upsert erased the stored value.
- On an external instance, a write whose `_id` is null, a document or a date is refused. Before, an insert stored the row under the empty text.
- On an external instance, a row whose array key holds a boolean or a date can be read and written by `_id`. Before, a write after a `filter` skipped it without an error.
- On an external instance, `DuplicateKeyError.index` is `"_id"`. Before, it was the name of the native key field.
- `DescribeRelations` rejects when it cannot read the sample of a table. Before, it answered no columns.

### 🔥 Performance

- **connection:** Send a query at once while another one runs ([#194](https://github.com/AntelopeJS/rethinkdb/pull/194))
- **database:** Register external tables in half the time ([#196](https://github.com/AntelopeJS/rethinkdb/pull/196))
- **database:** Look up one instance by its key ([#195](https://github.com/AntelopeJS/rethinkdb/pull/195))
- **package:** Publish without the compiled tests ([#197](https://github.com/AntelopeJS/rethinkdb/pull/197))
- **database:** List external tables once per registration ([#198](https://github.com/AntelopeJS/rethinkdb/pull/198))
- **catalog:** List relations without a sample of their keys ([#202](https://github.com/AntelopeJS/rethinkdb/pull/202))
- **database:** Count external rows without reading their fields ([#201](https://github.com/AntelopeJS/rethinkdb/pull/201))
- **database:** Replace external rows with one write ([#199](https://github.com/AntelopeJS/rethinkdb/pull/199))
- **database:** Read the first sorted rows of an instance from its index ([#200](https://github.com/AntelopeJS/rethinkdb/pull/200))
- **database:** Look up a plucked table by its index ([#203](https://github.com/AntelopeJS/rethinkdb/pull/203))
- **database:** Filter rows before sorting them in memory ([#204](https://github.com/AntelopeJS/rethinkdb/pull/204))
- **database:** Filter external rows on the fields the filter names ([#205](https://github.com/AntelopeJS/rethinkdb/pull/205))
- **database:** Filter an external index order inside its union ([#210](https://github.com/AntelopeJS/rethinkdb/pull/210))
- **database:** Sort a page of external rows on the stored rows ([#225](https://github.com/AntelopeJS/rethinkdb/pull/225))
- **database:** Count sorted rows without sorting them ([#229](https://github.com/AntelopeJS/rethinkdb/pull/229))
- **database:** Search for a literal text before sorting in memory ([#230](https://github.com/AntelopeJS/rethinkdb/pull/230))
- **external:** Count sorted rows without reading the index ([#231](https://github.com/AntelopeJS/rethinkdb/pull/231))

### 🩹 Fixes

- **database:** Say why a batch of queries is refused ([#185](https://github.com/AntelopeJS/rethinkdb/pull/185))
- **database:** Answer queries that failed, repeated or lost rows ([#191](https://github.com/AntelopeJS/rethinkdb/pull/191))
- **database:** Refuse calls that lost data, and reach every external row ([#192](https://github.com/AntelopeJS/rethinkdb/pull/192))
- **database:** Replace nested objects in merge ([#206](https://github.com/AntelopeJS/rethinkdb/pull/206))
- **database:** Find a database another process has just created ([#226](https://github.com/AntelopeJS/rethinkdb/pull/226))
- **database:** Keep a field an external update sends as undefined ([#207](https://github.com/AntelopeJS/rethinkdb/pull/207))
- **database:** Refuse an external _id that names no key ([#209](https://github.com/AntelopeJS/rethinkdb/pull/209))
- **insert:** Answer the key of every computed document ([#211](https://github.com/AntelopeJS/rethinkdb/pull/211))
- **database:** Count codepoints in strlen ([#214](https://github.com/AntelopeJS/rethinkdb/pull/214))
- **database:** Give do() the whole list after distinct() ([#217](https://github.com/AntelopeJS/rethinkdb/pull/217))
- **database:** Replace each null of a stream in default() ([#215](https://github.com/AntelopeJS/rethinkdb/pull/215))
- **external:** Address array keys that hold a boolean or a date ([#221](https://github.com/AntelopeJS/rethinkdb/pull/221))
- **external:** Match a declared index only to a native index that serves it ([#222](https://github.com/AntelopeJS/rethinkdb/pull/222))
- **catalog:** Describe a sample the server refused, and say why a column has no type ([#224](https://github.com/AntelopeJS/rethinkdb/pull/224))
- **database:** Answer each row of getAll and between once ([#212](https://github.com/AntelopeJS/rethinkdb/pull/212))
- **database:** Write the tenant_id an external table declares ([#208](https://github.com/AntelopeJS/rethinkdb/pull/208))
- **database:** Find a field that holds null in hasfields ([#213](https://github.com/AntelopeJS/rethinkdb/pull/213))
- **database:** Keep the rows an index lacks in a cross-instance orderBy ([#216](https://github.com/AntelopeJS/rethinkdb/pull/216))
- **external:** Name the reason a table has no _id, and _id in a duplicate key error ([#223](https://github.com/AntelopeJS/rethinkdb/pull/223))
- **database:** Answer the sides of a union one after the other ([#219](https://github.com/AntelopeJS/rethinkdb/pull/219))
- **database:** Find no document for a lookup key that is absent ([#218](https://github.com/AntelopeJS/rethinkdb/pull/218))
- **database:** Answer queries over an absent field, a null bound or a computed replacement ([#220](https://github.com/AntelopeJS/rethinkdb/pull/220))
- **database:** Replace a nested object in update and upsert ([#227](https://github.com/AntelopeJS/rethinkdb/pull/227))
- **deps:** Move to interface-database 0.5 and interface-rethinkdb 0.2 ([#233](https://github.com/AntelopeJS/rethinkdb/pull/233))

### 📖 Documentation

- **changelog:** Add the upgrade notes of 1.10.14 ([#189](https://github.com/AntelopeJS/rethinkdb/pull/189))
- Note what the database fixes change for users ([#228](https://github.com/AntelopeJS/rethinkdb/pull/228))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#190](https://github.com/AntelopeJS/rethinkdb/pull/190))
- **deps:** Update non-major dependencies ([#193](https://github.com/AntelopeJS/rethinkdb/pull/193))

### ✅ Tests

- Drop redundant tests and run the formal check once ([#232](https://github.com/AntelopeJS/rethinkdb/pull/232))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.14

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.13...v1.10.14)

### ⚠️ Upgrade notes

- An insert with a `conflict` option throws a `DuplicateKeyError` when another instance holds the `_id`. All instances of a table share the `_id` field, so give each instance its own `_id`, for example by putting the instance id in it.
- An `update` on one instance ignores `tenant_id`. To move a document to another instance, update it through `CROSS_INSTANCE`.
- An `insert` on one instance of rows read from another instance now stores the copies in the instance of the query. Before, they kept the `tenant_id` they were read with.

### 🩹 Fixes

- **database:** Check a row's instance when an insert or an update writes it ([#187](https://github.com/AntelopeJS/rethinkdb/pull/187))
- **insert:** Store a computed document in the instance of the query ([#188](https://github.com/AntelopeJS/rethinkdb/pull/188))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#186](https://github.com/AntelopeJS/rethinkdb/pull/186))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.13

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.12...v1.10.13)

### 🩹 Fixes

- **order-by:** Keep tied rows of a union or a join in one order between pages ([#184](https://github.com/AntelopeJS/rethinkdb/pull/184))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.12

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.11...v1.10.12)

### ⚠️ Upgrade notes

- A `lookup` into one instance by the name of a declared index now matches the entries of that index, as `CROSS_INSTANCE` does. Before, it compared the document's field of that name, so it found nothing by a compound index or an index named differently from its field, and it missed the documents that hold the key inside a list of a `multi` index. If an index shares its name with a field it does not index, rename the index to keep matching that field.
- A `CROSS_INSTANCE` `lookup` by `_id` or by an index declared `crossInstance` now answers each document once, as other lookups do, instead of once per matching key or `multi` entry. It no longer throws on a list that holds `null`.

### 🩹 Fixes

- **lookup:** Read the entries of the index in one instance and across instances ([#180](https://github.com/AntelopeJS/rethinkdb/pull/180))
- **database:** Accept the default instance without createInstance ([#181](https://github.com/AntelopeJS/rethinkdb/pull/181))
- **order-by:** Keep rows that share the sorted value in one order between pages ([#183](https://github.com/AntelopeJS/rethinkdb/pull/183))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#182](https://github.com/AntelopeJS/rethinkdb/pull/182))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.11

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.10...v1.10.11)

### 🔥 Performance

- **lookup:** Read a scoped lookup by primary key or instance index ([#177](https://github.com/AntelopeJS/rethinkdb/pull/177))

### 🩹 Fixes

- **schema:** Create each table once when several processes start together ([#178](https://github.com/AntelopeJS/rethinkdb/pull/178))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to v1.25.4 ([#167](https://github.com/AntelopeJS/rethinkdb/pull/167))
- **deps:** Update dependency @antelopejs/tooling-configs to ~0.11.0 ([#168](https://github.com/AntelopeJS/rethinkdb/pull/168))
- **deps:** Update dependency @antelopejs/core to ~1.26.0 ([#170](https://github.com/AntelopeJS/rethinkdb/pull/170))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.7 ([#169](https://github.com/AntelopeJS/rethinkdb/pull/169))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.8 ([#171](https://github.com/AntelopeJS/rethinkdb/pull/171))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.9 ([#174](https://github.com/AntelopeJS/rethinkdb/pull/174))
- **deps:** Update antelopejs packages ([#173](https://github.com/AntelopeJS/rethinkdb/pull/173))
- **deps:** Update dependency @types/node to ^22.20.8 ([#175](https://github.com/AntelopeJS/rethinkdb/pull/175))
- **deps:** Update pnpm to v10.34.10 ([#176](https://github.com/AntelopeJS/rethinkdb/pull/176))

### 🤖 CI

- Extract the Windows RethinkDB zip with Expand-Archive ([#172](https://github.com/AntelopeJS/rethinkdb/pull/172))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.10

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.9...v1.10.10)

### 🩹 Fixes

- **lint:** Satisfy antelopejs(no-inherited-key-lookup) ([#162](https://github.com/AntelopeJS/rethinkdb/pull/162))
- **deps:** Depend on the stable @antelopejs/interface-database

### 📦 Build

- **deps:** Pin interface-database 0.4.6-next.160.ge6d2fb7 ([#166](https://github.com/AntelopeJS/rethinkdb/pull/166))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.19 ([#155](https://github.com/AntelopeJS/rethinkdb/pull/155))
- **deps:** Update antelopejs packages ([#161](https://github.com/AntelopeJS/rethinkdb/pull/161))
- **deps:** Update antelopejs packages ([#163](https://github.com/AntelopeJS/rethinkdb/pull/163))
- **deps:** Update antelopejs tooling configs ([#164](https://github.com/AntelopeJS/rethinkdb/pull/164))
- **deps:** Update dependency @antelopejs/interface-database-catalog to v0.1.2 ([#165](https://github.com/AntelopeJS/rethinkdb/pull/165))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.9

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.8...v1.10.9)

### 🩹 Fixes

- **deps:** Update dependency chai to v6 ([#159](https://github.com/AntelopeJS/rethinkdb/pull/159))
- **deps:** Update dependency rethinkdb-ts to v3 ([#160](https://github.com/AntelopeJS/rethinkdb/pull/160))

### 📦 Build

- **ci:** Sync tooling-configs 0.10.12 ([#149](https://github.com/AntelopeJS/rethinkdb/pull/149))
- **deps:** Bump tooling-configs to 0.10.14 ([#152](https://github.com/AntelopeJS/rethinkdb/pull/152))
- **deps:** Bump tooling-configs to 0.10.15 ([#153](https://github.com/AntelopeJS/rethinkdb/pull/153))
- **deps:** Bump tooling-configs to 0.10.18 ([#157](https://github.com/AntelopeJS/rethinkdb/pull/157))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to ~1.24.0 ([#139](https://github.com/AntelopeJS/rethinkdb/pull/139))
- **deps:** Update dependency @types/node to v22.20.5 ([#141](https://github.com/AntelopeJS/rethinkdb/pull/141))
- **deps:** Update dependency @types/semver to v7.8.0 ([#142](https://github.com/AntelopeJS/rethinkdb/pull/142))
- **deps:** Update tooling-configs to 0.10.7 and refuse releases younger than 24 hours ([#140](https://github.com/AntelopeJS/rethinkdb/pull/140))
- **deps:** Update antelopejs tooling configs ([#138](https://github.com/AntelopeJS/rethinkdb/pull/138))
- **deps:** Update dependency eslint-plugin-perfectionist to v5.14.0 ([#143](https://github.com/AntelopeJS/rethinkdb/pull/143))
- **deps:** Update dependency knip to v6.48.0 ([#144](https://github.com/AntelopeJS/rethinkdb/pull/144))
- **deps:** Update dependency release-it to v21 ([#147](https://github.com/AntelopeJS/rethinkdb/pull/147))
- **deps:** Update dependency @antelopejs/core to v1.24.9 ([#150](https://github.com/AntelopeJS/rethinkdb/pull/150))
- **deps:** Update dependency @types/chai to v5 ([#146](https://github.com/AntelopeJS/rethinkdb/pull/146))
- **deps:** Update dependency @antelopejs/core to v1.24.12 ([#154](https://github.com/AntelopeJS/rethinkdb/pull/154))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.16 ([#151](https://github.com/AntelopeJS/rethinkdb/pull/151))
- **deps:** Update dependency @types/node to ^22.20.7 ([#156](https://github.com/AntelopeJS/rethinkdb/pull/156))
- **deps:** Update dependency @antelopejs/core to ~1.25.0 ([#158](https://github.com/AntelopeJS/rethinkdb/pull/158))

### ✅ Tests

- Give each test and hook 10 s ([#145](https://github.com/AntelopeJS/rethinkdb/pull/145))

### ❤️ Contributors

- Antony Rizzitelli
- dada-sudo

## v1.10.8

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.7...v1.10.8)

### 🩹 Fixes

- **deps:** Depend on the stable @antelopejs/interface-database

### 💅 Refactors

- Switch the update stage on options.by ([#132](https://github.com/AntelopeJS/rethinkdb/pull/132))
- Use UpdatesByFunction from interface-database ([#135](https://github.com/AntelopeJS/rethinkdb/pull/135))

### 🏡 Chore

- **deps:** Update dependency oxlint-tsgolint to v7.0.2008 ([#134](https://github.com/AntelopeJS/rethinkdb/pull/134))
- **deps:** Update dependency rimraf to v6.1.4 ([#136](https://github.com/AntelopeJS/rethinkdb/pull/136))

### 🤖 CI

- Re-sync the AntelopeJS pack for the release app ([#130](https://github.com/AntelopeJS/rethinkdb/pull/130))
- Stop forwarding the retired RELEASE_GITHUB_TOKEN ([#131](https://github.com/AntelopeJS/rethinkdb/pull/131))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.7

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.6...v1.10.7)

### 🩹 Fixes

- **deps:** Depend on the stable @antelopejs/interface-database-catalog

### ✅ Tests

- Run the shared fewer-than-5 profile check ([#128](https://github.com/AntelopeJS/rethinkdb/pull/128))

### 🤖 CI

- Roll out the trunk CI and the merge queue ([#127](https://github.com/AntelopeJS/rethinkdb/pull/127))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.6

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.5...v1.10.6)

### 🩹 Fixes

- Answer false for match on a value that is not a string ([#125](https://github.com/AntelopeJS/rethinkdb/pull/125))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.5

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.4...v1.10.5)

### 🩹 Fixes

- **probe:** Count the right to create tables as write access ([#121](https://github.com/AntelopeJS/rethinkdb/pull/121))
- **catalog:** End a number field's range at values counted 5 times ([#124](https://github.com/AntelopeJS/rethinkdb/pull/124))

### 📦 Build

- Move to @antelopejs/tooling-configs 0.8 and the three-tier CI ([#119](https://github.com/AntelopeJS/rethinkdb/pull/119))

### ✅ Tests

- **verify:** Keep the verification skill in line, add three journeys and a formal check of concurrent index rebuilds ([#122](https://github.com/AntelopeJS/rethinkdb/pull/122))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.4

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.3...v1.10.4)

### 🩹 Fixes

- **catalog:** Fold rare category values on the server ([#118](https://github.com/AntelopeJS/rethinkdb/pull/118))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.10.3

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.2...v1.10.3)

### 🚀 Enhancements

- **query:** Hand over one server response per ReadCursor read ([#117](https://github.com/AntelopeJS/rethinkdb/pull/117))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.10.2

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.1...v1.10.2)

### 🚀 Enhancements

- **probe:** Export the connection probe the DMS connect flow calls ([#116](https://github.com/AntelopeJS/rethinkdb/pull/116))

### 🩹 Fixes

- **external:** Say a statementTimeoutMs timeout frees the caller, not the server ([#115](https://github.com/AntelopeJS/rethinkdb/pull/115))

### ✅ Tests

- **external:** Fail the cursor time-bound test by assertion when the read keeps running ([#114](https://github.com/AntelopeJS/rethinkdb/pull/114))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.10.1

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.10.0...v1.10.1)

### 📦 Build

- **deps:** Cap the @antelopejs ranges below the next minor for tooling-configs 0.6.0 ([#113](https://github.com/AntelopeJS/rethinkdb/pull/113))

### ✅ Tests

- **external:** Stop the flaky timeouts of the external time-bound tests ([#112](https://github.com/AntelopeJS/rethinkdb/pull/112))

### 🤖 CI

- Run the checks on Windows beside Linux ([#111](https://github.com/AntelopeJS/rethinkdb/pull/111))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.10.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.9.0...v1.10.0)

### ⚠️ Upgrade notes

- Implements `@antelopejs/interface-database` `>=0.4.0 <0.5.0`, and no longer `0.3.x`. A project that loads this module must use interface-database 0.4.0, whose queries are not thenable: run each one with `.run()`, as in `await table.get(id).run()`. Awaiting a query without `.run()` answers the query object itself, not its result ([#110](https://github.com/AntelopeJS/rethinkdb/pull/110)).

### 🚀 Enhancements

- Support @antelopejs/interface-database 0.4.0 ([#110](https://github.com/AntelopeJS/rethinkdb/pull/110))

### ✅ Tests

- **indexes:** Give the stale index rebuild tests a 20s budget ([#108](https://github.com/AntelopeJS/rethinkdb/pull/108))
- Send the off-contract stages from plain-JS untyped specs ([#109](https://github.com/AntelopeJS/rethinkdb/pull/109))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.9.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.8.0...v1.9.0)

### ⚠️ Upgrade notes

- **Breaking in 1.9.0:** an index with one `fields` entry now reads that field's value, not a one-element tuple. `getAll`, `between` and `lookup` on it take the value itself as the key, so a caller that passed `["red"]` must now pass `"red"`. A `multi` index of one field indexes each element of the list ([#103](https://github.com/AntelopeJS/rethinkdb/pull/103)).
- Implements `@antelopejs/interface-database` `>=0.3.3 <0.4.0`. A dotted index field, index name, `orderBy` name or lookup key reads a nested path: `"title.fr"` reads `fr` inside `title`, not a top-level key named `title.fr`. This holds in owned mode; external mode keeps its own index matching ([#103](https://github.com/AntelopeJS/rethinkdb/pull/103)).
- The first boot after the upgrade rebuilds three kinds of index whose stored function changed: an index whose name or `fields` entry is dotted, a `crossInstance` index with one `fields` entry, and a `multi` index with one `fields` entry. Each one is built under `<name>__rebuild` and swapped in when ready, so it keeps answering reads during the build. Boot waits for these builds; on a large table that takes as long as creating the index. Every other index is kept, and no `indexDrop` is needed ([#105](https://github.com/AntelopeJS/rethinkdb/pull/105)).
- From now on, boot rebuilds any declared index whose stored function or `multi` flag differs from its definition, and logs `Index '<name>' was built from another definition; rebuilding it` ([#105](https://github.com/AntelopeJS/rethinkdb/pull/105)).
- During a rolling deploy, 1.x replicas still running read the rebuilt indexes with their old keys, so their reads on these three kinds return no rows until they are replaced ([#105](https://github.com/AntelopeJS/rethinkdb/pull/105)).
- Index names ending in `__rebuild` are now reserved, like `__i`, and schema initialization rejects them. Rename such an index before upgrading ([#105](https://github.com/AntelopeJS/rethinkdb/pull/105)).

### 🩹 Fixes

- **schema:** Reject a non-string instance id in createInstance ([#106](https://github.com/AntelopeJS/rethinkdb/pull/106))
- **database:** Read dotted index fields, orderBy names and lookup keys as nested paths ([#103](https://github.com/AntelopeJS/rethinkdb/pull/103))
- **database:** Rebuild an index whose stored function differs from its definition at boot ([#105](https://github.com/AntelopeJS/rethinkdb/pull/105))

### 💅 Refactors

- Burn the lint and SAFETY suppressions down to zero ([#104](https://github.com/AntelopeJS/rethinkdb/pull/104))

### 📖 Documentation

- **readme:** Adopt the AntelopeJS framework README style ([#102](https://github.com/AntelopeJS/rethinkdb/pull/102))
- **changelog:** Ship the upgrade notes in 1.9.0 ([#107](https://github.com/AntelopeJS/rethinkdb/pull/107))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.8.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.7.2...v1.8.0)

### 🔥 Performance

- **connection:** Stop building a query backtrace on every query ([#100](https://github.com/AntelopeJS/rethinkdb/pull/100))
- **external:** Reuse the connections of bounded reads that finish in time ([#101](https://github.com/AntelopeJS/rethinkdb/pull/101))

### 📖 Documentation

- **verify:** Add the features index the verify-module skill points to ([#98](https://github.com/AntelopeJS/rethinkdb/pull/98))

### 📦 Build

- **deps:** Bump @antelopejs/tooling-configs to 0.5.0 ([#97](https://github.com/AntelopeJS/rethinkdb/pull/97))
- **deps:** Bump @antelopejs/tooling-configs to 0.5.1 ([#99](https://github.com/AntelopeJS/rethinkdb/pull/99))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.2

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.7.1...v1.7.2)

### 🔥 Performance

- **verify:** Seed the client database with concurrent queries ([#90](https://github.com/AntelopeJS/rethinkdb/pull/90))

### 🩹 Fixes

- **database:** Read an update as a function only by the recorded func shape ([#91](https://github.com/AntelopeJS/rethinkdb/pull/91))
- **stream:** Give each row the key fallback for a null or missing field ([#93](https://github.com/AntelopeJS/rethinkdb/pull/93))
- **schema:** Keep a refused registration in the schema gate instead of rejecting ([#95](https://github.com/AntelopeJS/rethinkdb/pull/95))
- **database:** Resolve insert to the provided and generated keys ([#92](https://github.com/AntelopeJS/rethinkdb/pull/92))
- **lookup:** Read each key of a field holding a list of keys ([#94](https://github.com/AntelopeJS/rethinkdb/pull/94))

### 📦 Build

- **deps:** Bump @antelopejs/tooling-configs to 0.4.0 ([#96](https://github.com/AntelopeJS/rethinkdb/pull/96))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.1

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.7.0...v1.7.1)

### 📦 Build

- **deps:** Bump @antelopejs packages to the 2026-11-06 releases ([#88](https://github.com/AntelopeJS/rethinkdb/pull/88))
- **deps:** Bump @antelopejs packages to the 2026-11-06 releases ([#89](https://github.com/AntelopeJS/rethinkdb/pull/89))

### 🏡 Chore

- **verify:** Remove seeded runs from the verification skill ([#85](https://github.com/AntelopeJS/rethinkdb/pull/85))
- **ci:** Remove the weekly mutation caller ([#86](https://github.com/AntelopeJS/rethinkdb/pull/86))

### 🤖 CI

- Call ci-node.yml@v1 ([#87](https://github.com/AntelopeJS/rethinkdb/pull/87))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.6.1...v1.7.0)

### 🏡 Chore

- Land the cleanup campaign on main ([#83](https://github.com/AntelopeJS/rethinkdb/pull/83))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.6.1

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.6.0...v1.6.1)

### 📖 Documentation

- **readme:** List PostgreSQL as a backend that runs the same code ([#70](https://github.com/AntelopeJS/rethinkdb/pull/70))
- **readme:** Use one Discord invite ([#66](https://github.com/AntelopeJS/rethinkdb/pull/66))
- **github:** Send questions and ideas to Discord ([#76](https://github.com/AntelopeJS/rethinkdb/pull/76))
- **readme:** Link the package to AntelopeJS and AntelopeJS DMS ([723af1c](https://github.com/AntelopeJS/rethinkdb/commit/723af1c))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.6.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.5.0...v1.6.0)

### 🚀 Enhancements

- External mode and the database catalog ([#45](https://github.com/AntelopeJS/rethinkdb/pull/45))

### 🩹 Fixes

- **deps:** Cap @antelopejs/interface-rethinkdb below 0.1.0 ([#43](https://github.com/AntelopeJS/rethinkdb/pull/43))

### 💅 Refactors

- Clean the repo with the guardrail pack ([#46](https://github.com/AntelopeJS/rethinkdb/pull/46))
- Clear the residual ratchet findings ([#50](https://github.com/AntelopeJS/rethinkdb/pull/50))
- Narrow primitive values without constructor comparisons ([#52](https://github.com/AntelopeJS/rethinkdb/pull/52))

### 📖 Documentation

- **changelog:** Upgrade notes of rethinkdb 1.5.0 ([#40](https://github.com/AntelopeJS/rethinkdb/pull/40))
- **readme:** Align the compatibility table with package.json ranges ([#44](https://github.com/AntelopeJS/rethinkdb/pull/44))

### 📦 Build

- **deps:** Adopt @antelopejs/interface-rethinkdb 0.1.0 ([#49](https://github.com/AntelopeJS/rethinkdb/pull/49))
- **deps:** Adopt @antelopejs/interface-database 0.2.0 ([#48](https://github.com/AntelopeJS/rethinkdb/pull/48))
- **deps:** Bump @antelopejs/tooling-configs to 0.2.17 ([#53](https://github.com/AntelopeJS/rethinkdb/pull/53))

### 🏡 Chore

- Adopt the guardrail pack from tooling-configs 0.2.0 ([#41](https://github.com/AntelopeJS/rethinkdb/pull/41))
- Configure Renovate with the shared preset ([#42](https://github.com/AntelopeJS/rethinkdb/pull/42))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))
- Thomas ([@Thomasims](http://github.com/Thomasims))

## v1.5.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.4.1...v1.5.0)

### Upgrade notes

- Implements `@antelopejs/interface-database` `>=0.1.11 <0.2.0` ([#39](https://github.com/AntelopeJS/rethinkdb/pull/39)).
- **Behavior change:** a duplicate primary key now throws `DuplicateKeyError("_id", ["_id"])` instead of a plain `Error`. `_id` is shared by every instance of a table, so an `_id` used by another instance is refused too.
- **Breaking for schemas with unique secondary indexes:** RethinkDB cannot enforce them, so schema initialization refuses a table declaring `unique: true` on a secondary index (the error names schema, table and index). Use MongoDB or PostgreSQL for such schemas.

### 🚀 Enhancements

- **errors:** Throw DuplicateKeyError on duplicate primary keys ([#39](https://github.com/AntelopeJS/rethinkdb/pull/39))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.4.1

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.4.0...v1.4.1)

### 📖 Documentation

- **readme:** Fix the outdated CLI commands in the README ([#34](https://github.com/AntelopeJS/rethinkdb/pull/34))
- Rewrite the README ([#36](https://github.com/AntelopeJS/rethinkdb/pull/36))
- **agents:** Simplify repository guidance ([#37](https://github.com/AntelopeJS/rethinkdb/pull/37))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.4.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.3.0...v1.4.0)

### ⚠️ Upgrade notes

- The first boot adds the `<name>__i` indexes to existing tables and waits until RethinkDB has built them.
- Unprefixed `<name>` indexes of indexes that are not declared `crossInstance` are no longer used. They are not dropped automatically; drop them by hand with `indexDrop("<name>")`.

### ⚠️ Behavior changes

- `CROSS_INSTANCE` `orderBy` on an index that is not declared `crossInstance` now also returns documents missing the sorted field.
- `CROSS_INSTANCE` `getAll`, `between` and `lookup` on an index that is not declared `crossInstance` return each matching document once, instead of once per matching key or `multi` entry.
- Scoped `getAll` and `between` with a scalar key on a compound index now fail with an error instead of returning no documents.

### 🚀 Enhancements

- **indexes:** Add tenant-prefixed indexes and use them for scoped queries ([#32](https://github.com/AntelopeJS/rethinkdb/pull/32))
- **indexes:** Every declared index gets an instance-prefixed `<name>__i` index. Scoped `getAll` and `between` use it instead of filtering the `tenant_id` index.
- **indexes:** Indexes declared with `crossInstance: true` also keep the unprefixed `<name>` index, used by `CROSS_INSTANCE` queries. Other `CROSS_INSTANCE` index reads scan the table and log a warning once per schema, table and index.
- **schema:** Initialization ignores "already exists" errors from concurrent boots, retries with backoff, and waits for the indexes it manages to be ready.
- **schema:** Index names ending with the reserved `__i` suffix are rejected at initialization.

### 📖 Documentation

- **readme:** Remove social card image ([#26](https://github.com/AntelopeJS/rethinkdb/pull/26))

### 🏡 Chore

- Align community files with the organization defaults ([#25](https://github.com/AntelopeJS/rethinkdb/pull/25))
- Remove .git-blame-ignore-revs ([#27](https://github.com/AntelopeJS/rethinkdb/pull/27))

### 🤖 CI

- Harden specialized npm release workflow ([#24](https://github.com/AntelopeJS/rethinkdb/pull/24))
- **release:** Release next from a dedicated branch and restore requireCommits ([#28](https://github.com/AntelopeJS/rethinkdb/pull/28))
- **release:** Use the shared release workflow with compose services ([#29](https://github.com/AntelopeJS/rethinkdb/pull/29))
- Start test services from the shared compose file ([#30](https://github.com/AntelopeJS/rethinkdb/pull/30))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.2.4...v1.3.0)

### 🚀 Enhancements

- **database:** Add atomic single-record mutations ([#23](https://github.com/AntelopeJS/rethinkdb/pull/23))

### 🏡 Chore

- Replace Biome with oxlint, oxfmt and Knip ([#22](https://github.com/AntelopeJS/rethinkdb/pull/22))

### 🤖 CI

- Standardize npm releases ([#21](https://github.com/AntelopeJS/rethinkdb/pull/21))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>
- Thomas ([@Thomasims](http://github.com/Thomasims))

## v1.2.4

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.2.3...v1.2.4)

### 🩹 Fixes

- **runtime:** Support Core 1.5 interface packages ([#20](https://github.com/AntelopeJS/rethinkdb/pull/20))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.2.3

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.2.2...v1.2.3)

### 🔥 Performance

- Use tenant_id index for tenant-scoped reads instead of full-table filter ([#19](https://github.com/AntelopeJS/rethinkdb/pull/19))

### ❤️ Contributors

- Fabrice Cst <fabrice@altab.be>

## v1.2.2

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.2.1...v1.2.2)

## v1.2.1

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.1.0...v1.2.1)

### 🚀 Enhancements

- Explicit instance lifecycle, CROSS_INSTANCE rename ([#16](https://github.com/AntelopeJS/rethinkdb/pull/16))

### ❤️ Contributors

- Thomas ([@Thomasims](http://github.com/Thomasims))

## v1.2.0

### 🚀 Enhancements

- ⚠️ Explicit instance lifecycle (`createInstance`, `destroyInstance`, `listInstances`) tracked via a `__instances__` table inside each schema's database.
- ⚠️ Rename `CROSS_TENANT` import to `CROSS_INSTANCE` (semantics unchanged: skip filter on read/update/delete, reject on insert/replace).

### 🏗️ Breaking Changes

- ⚠️ `tenantScoped` and `physicalStore` are no longer honored — every table is implicitly instance-scoped, every schema lives in its own database (`${schemaId}`).
- ⚠️ Strict instance validation: `instance(id).table(...)` rejects unless `createInstance(id)` was called first.

## v1.1.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v1.0.0...v1.1.0)

### 🚀 Enhancements

- ⚠️ Per-table tenant scoping with shared physical stores ([#15](https://github.com/AntelopeJS/rethinkdb/pull/15))

### 🏡 Chore

- Update package.json ([5873032](https://github.com/AntelopeJS/rethinkdb/commit/5873032))
- Update dependencies ([2b18a04](https://github.com/AntelopeJS/rethinkdb/commit/2b18a04))

#### ⚠️ Breaking Changes

- ⚠️ Per-table tenant scoping with shared physical stores ([#15](https://github.com/AntelopeJS/rethinkdb/pull/15))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.0.0

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v0.1.2...v1.0.0)

### 🚀 Enhancements

- Add logging functionality to database connection and query execution ([#11](https://github.com/AntelopeJS/rethinkdb/pull/11))
- AQL2 query builder rewrite with modular architecture ([#13](https://github.com/AntelopeJS/rethinkdb/pull/13))
- Better group typing ([4bec429](https://github.com/AntelopeJS/rethinkdb/commit/4bec429))
- Support function-based .update() for expression-based field updates ([b50820f](https://github.com/AntelopeJS/rethinkdb/commit/b50820f))
- Add boolean to .getAll() key types ([58269b8](https://github.com/AntelopeJS/rethinkdb/commit/58269b8))
- Add union operation for streams ([8c2a22c](https://github.com/AntelopeJS/rethinkdb/commit/8c2a22c))
- Use Selection in lookup instead of Table ([b57cd6d](https://github.com/AntelopeJS/rethinkdb/commit/b57cd6d))
- **database:** Support conflict resolution options in table insert ([80b18d5](https://github.com/AntelopeJS/rethinkdb/commit/80b18d5))
- **database:** Support map and filter operations on array fields ([d054cd7](https://github.com/AntelopeJS/rethinkdb/commit/d054cd7))

### 🔥 Performance

- **database:** Use indexed orderBy when sorting on a table with a matching index ([aff781a](https://github.com/AntelopeJS/rethinkdb/commit/aff781a))

### 🩹 Fixes

- Datum.lookup ([99e3c83](https://github.com/AntelopeJS/rethinkdb/commit/99e3c83))
- **selection:** Decode args in get, getAll, and between stage handlers ([a1e8680](https://github.com/AntelopeJS/rethinkdb/commit/a1e8680))
- **selection:** Use query context for decoding args in read handlers ([ea9a41e](https://github.com/AntelopeJS/rethinkdb/commit/ea9a41e))
- **selection:** Use conditional return type for update callback overload ([4928f5d](https://github.com/AntelopeJS/rethinkdb/commit/4928f5d))
- **schema:** Preserve existing instances on re-registration ([e7864da](https://github.com/AntelopeJS/rethinkdb/commit/e7864da))
- Remove incorrect timezone parameter ([fcb675a](https://github.com/AntelopeJS/rethinkdb/commit/fcb675a))
- Mark singleElement with other reduction stages than nth ([a2a1a8e](https://github.com/AntelopeJS/rethinkdb/commit/a2a1a8e))
- Default localField in lookup to avoid errors ([9018526](https://github.com/AntelopeJS/rethinkdb/commit/9018526))
- Pass constant values as raw TermJson without decoding ([25f3bc4](https://github.com/AntelopeJS/rethinkdb/commit/25f3bc4))
- Avoid generating a GET_ALL on top of other stages ([312bcc0](https://github.com/AntelopeJS/rethinkdb/commit/312bcc0))
- Lookup: don't coerce to array before nth(0) ([6e4286e](https://github.com/AntelopeJS/rethinkdb/commit/6e4286e))
- Lookup: default to null to avoid error ([e72247e](https://github.com/AntelopeJS/rethinkdb/commit/e72247e))
- Resolve all lint warnings and migrate to biome ([#14](https://github.com/AntelopeJS/rethinkdb/pull/14))
- Lookup on single element queries ([2b4a9c1](https://github.com/AntelopeJS/rethinkdb/commit/2b4a9c1))

### 💅 Refactors

- Split boolean-option methods into dedicated variants ([550600e](https://github.com/AntelopeJS/rethinkdb/commit/550600e))
- Schema instance management for explicit control ([393e74f](https://github.com/AntelopeJS/rethinkdb/commit/393e74f))
- Align module structure with MongoDB conventions ([e22faa3](https://github.com/AntelopeJS/rethinkdb/commit/e22faa3))

### 📦 Build

- Replace rm -rf with rimraf ([#10](https://github.com/AntelopeJS/rethinkdb/pull/10))

### 🏡 Chore

- Remove ci publish adopt guidelines strict ts interface tests ([#12](https://github.com/AntelopeJS/rethinkdb/pull/12))
- Simplify CI workflow triggers and update AGENTS.md ([fbf8de9](https://github.com/AntelopeJS/rethinkdb/commit/fbf8de9))
- Generate exports ([fb1be39](https://github.com/AntelopeJS/rethinkdb/commit/fb1be39))
- Sync test with mongodb ([786b2e1](https://github.com/AntelopeJS/rethinkdb/commit/786b2e1))
- Migrate from local beta interfaces to published @antelopejs packages ([4e72cce](https://github.com/AntelopeJS/rethinkdb/commit/4e72cce))

### ✅ Tests

- Add multi-key .getAll() tests for index and primary key lookups ([f3443e1](https://github.com/AntelopeJS/rethinkdb/commit/f3443e1))
- Add getAll().orderBy() chaining test ([bac0eaf](https://github.com/AntelopeJS/rethinkdb/commit/bac0eaf))
- **database:** Add date operation query tests ([0765eaf](https://github.com/AntelopeJS/rethinkdb/commit/0765eaf))

### 🤖 CI

- Remove test:coverage step from CI workflow ([b3d9945](https://github.com/AntelopeJS/rethinkdb/commit/b3d9945))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>
- Thomasims <thomasims3@hotmail.fr>
- Fabrice Cst <fabrice@altab.be>
- Glastis ([@Glastis](http://github.com/Glastis))

## v0.1.2

[compare changes](https://github.com/AntelopeJS/rethinkdb/compare/v0.1.1...v0.1.2)

### 🚀 Enhancements

- Changelog generation is now using changelogen ([#8](https://github.com/AntelopeJS/rethinkdb/pull/8))

### 📦 Build

- Command 'build' that remove previous one before building ([#7](https://github.com/AntelopeJS/rethinkdb/pull/7))
- Update changelog config ([c7ad110](https://github.com/AntelopeJS/rethinkdb/commit/c7ad110))

### 🏡 Chore

- Update tsconfig.json paths ([15f46a0](https://github.com/AntelopeJS/rethinkdb/commit/15f46a0))

### 🤖 CI

- Add GitHub Workflow to validate interface export ([#9](https://github.com/AntelopeJS/rethinkdb/pull/9))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>
- Thomas ([@Thomasims](http://github.com/Thomasims))
- Fabrice Cst <fabrice@altab.be>
- Glastis ([@Glastis](http://github.com/Glastis))

## [0.1.1](https://github.com/AntelopeJS/rethinkdb/compare/v0.1.0...v0.1.1) (2025-07-28)

### Bug Fixes

- implementation and interface mismatch ([#6](https://github.com/AntelopeJS/rethinkdb/issues/6)) ([98a679d](https://github.com/AntelopeJS/rethinkdb/commit/98a679dc6d6eefb0bf007c09cf8009ef546b2442))

## [0.1.0](https://github.com/AntelopeJS/rethinkdb/compare/v0.0.1...v0.1.0) (2025-05-29)

### Features

- default config ([#4](https://github.com/AntelopeJS/rethinkdb/issues/4)) ([105fbc2](https://github.com/AntelopeJS/rethinkdb/commit/105fbc2761a9bbc5e6de12f117d253264a7be545))

## 0.0.1 (2025-05-08)
