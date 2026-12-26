# Full shop backup (export & import)

A shop owner can download **everything in a shop** as one `.zip` file and restore it as a new shop on any Invento server, account or phone. The copy is exact: bill numbers, stock history, payments and returns all come across unchanged.

- **Web portal:** shop workspace → **Backup & restore** tab (owners only). Restore as a new shop from **Add or restore a business** (`#/setup`).
- **Phone:** Profile → **Backup & restore** (owners only). The shop setup screen has **Restore from a backup** (`/business/restore`).
- **API:** `GET /api/backup/export`, `POST /api/backup/imports`, `POST /api/backup/imports/:importId/restore`.

## Who can use it

Only a member with the **OWNER** role of the shop can download a backup or restore one into it. Platform support access is never allowed, because a backup contains every price, contact and bill. Anyone signed in can restore a backup as a **new** shop, which they then own.

## What is in the file

```
manifest.json                format, version, exportedAt, shop name/slug, counts, sha256 of every entry, missingFiles
data/business.json           shop settings: contact, GSTIN, state, invoice/purchase prefixes, purchase-price visibility
data/<table>.jsonl           one record per line (Decimal → string, DateTime → ISO)
data/users.jsonl             id and name of the people records mention (information only)
files/<sha256>/original      image or attachment bytes, as stored on the server
files/<sha256>/thumbnail
files/<sha256>/metadata.json
```

The tables, in restore order, are: document counters, products, inventories, stock movements, suppliers, customers, purchases and their items, purchase returns and their items, sales and their items, sale returns and their items, payments, product aliases (bill-scan names) and the activity log.

**Not included:** members, roles, sessions, sync history and the platform audit log.

## How a restore works

1. **Upload** (`POST /backup/imports`, multipart field `file`). The server opens the zip with `yauzl` and checks it all before anything is written:
   - Entry names must be on an allow-list.
   - Size caps apply to each entry and to the whole unpacked backup, which stops zip bombs.
   - Every entry's sha256 must match the manifest, and record counts must match.
   - Columns must be known to this server's Prisma schema. Unknown ones are dropped with a warning.
   - Ids must be unique, and every link must point at a record in the file.

   The upload is then kept for **one hour**, in memory plus a temp file. The response is a preview: shop, counts and warnings.
2. **Restore** (`{ target: "new", name, slug }` or `{ target: "existing", businessId }`). Everything happens in **one transaction**:
   - It creates the shop (`BusinessesService.create`: roles, walk-in customer, owner membership) or checks that the chosen shop is still empty.
   - It applies the settings, writes the files, inserts every table with `createMany`, and logs `SHOP_RESTORED`.
   - If anything fails, nothing is kept and the files it wrote are deleted.
   - The upload stays usable for another try. After a successful restore it is used up.

### Ids and links
- **Every record gets a new id.** All links are rewritten, including `Supplier.productIds` and the activity log's `entityId`, so a backup can be restored next to its original on the same server.
- **File references (`/files/<hash>/…`) keep their content hash.** Files are stored again under the new shop with the same id, so image columns need no rewrite.
- **The backup's walk-in customer becomes the new shop's walk-in customer.**
- **Every user link becomes the person restoring:** created, cancelled or edited by, activity actor and alias author. User accounts are not shop data.

### Versions
`BACKUP_VERSION` (in `@invento/shared`) is 1. A newer file is refused with "update the app". When the layout changes, raise the version and add an upgrade step to `UPGRADES` in `apps/api/src/backup/backup-archive.ts`.

## Phone specifics
- Export first syncs. If any change is still waiting on the phone, it stops and points to Sync status, so a backup never misses phone-only changes.
- The file is downloaded into the app's documents (`exports/`, only the latest kept) and offered through the share sheet.
- A restore as a new shop switches the phone to that shop, and the normal sync downloads it.
- Guest (device-only) shops have no server copy. The screen asks the person to move the shop to an account first.

## Limits and settings
| Setting | Default | Meaning |
|---|---|---|
| `BACKUP_IMPORT_MAX_MB` | 500 | Largest upload; the unpacked backup may be up to 4× this |
| `BACKUP_TEMP_PATH` | OS temp folder | Where uploads wait for their restore (cleared hourly and at start-up) |

The export is streamed (records page by page, files one at a time), so its memory use stays flat. A restore holds the records, but not the file bytes, in memory. Uploads are kept per API process, so a restore must reach the process that took the upload; this is fine for the single Render instance.

## Code
- API: `apps/api/src/backup/` (`backup-tables.ts` is the single table spec used by export, checks and restore), `FilesService.restore` / `removeRestored`
- Shared: `packages/shared/src/shop-backup.ts`
- Web: `apps/admin/src/backup-panel.tsx`, `backup-model.ts`
- Phone: `apps/mobile/services/shop-backup.ts`, `app/settings/data.tsx` (also served as `app/business/restore.tsx`)

## Tests
- `apps/api/src/backup/backup-archive.spec.ts` (BAK-01…10): reading, tampering, versions, size caps, links and remapping.
- `apps/api/test/backup.e2e-spec.ts` (BAK-E2E-01…04, `RUN_DATABASE_TESTS=1`):
  - export → restore on the same server gives an identical shop and numbering continues
  - owner-only and empty-target rules
  - a failed restore leaves no shop and no files
- `apps/admin/test/backup-model.test.mjs` and `apps/mobile/services/shop-backup.spec.ts`.
