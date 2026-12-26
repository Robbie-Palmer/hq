# Finance migrations

The SQL files and `meta/_journal.json` are the migration history. Keep the
applied SQL, journal entries, and their ordering intact.

Drizzle Kit 0.x generates migrations from the latest full snapshot. We keep
`0000`, `0001`, and a checkpoint linked directly to `0001` active alongside any
newer snapshots. Standard migration generation and database upgrades use
these files directly.

## Archive snapshots

At a branch milestone, preview the next checkpoint from the repository root.
The command reads and writes tar archives in Node and checks the original
parent chain against the journal. Finish any migration generation before applying it.

```sh
mise //packages/personal-finance-data:db:archive-snapshots
mise //packages/personal-finance-data:db:archive-snapshots -- --apply
mise //packages/personal-finance-data:check
```

Commit the new archive and the metadata changes together. Each archive
includes the original latest snapshot. The command verifies the new archive
byte for byte before replacing the active checkpoint and removing superseded
snapshots. Running it again with no new migrations leaves the files unchanged.

## Restore the full history

If a tooling upgrade requires one snapshot per migration, restore the original
snapshots and their parent IDs in a separate upgrade checkout. Run this from
the migration directory.

```sh
(
  for archive in schema-snapshots-*.tar.gz; do
    tar -xzf "$archive" -C meta || exit 1
  done
)
```
