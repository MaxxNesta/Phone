# The ERP on a shop's own computer

For a shop with **one location** whose internet is often off for hours. The ERP
and its database run on one Windows computer in the shop; other computers and
phones use it over the shop's Wi-Fi. A shop with branches belongs on the cloud:
if this computer is off, everybody stops.

Same program as the cloud version. What is extra lives in `shop-pc/`:

| File | Does |
|---|---|
| `run.mjs` | Keeps the database and the ERP running, restarts an ERP that stops or stops answering, takes a copy every hour |
| `backup.mjs` | One copy: dump, check it reads, encrypt, keep here, send to the cloud, one a day to the USB stick |
| `restore.mjs` | Brings a copy back into a **new** database and checks it |
| `autostart.ps1` | Makes Windows run `run.mjs` when the computer starts, signed in or not |

**Not built yet:** HTTPS for the other devices with a certificate they trust
(and the sign-in redirect behind it, which names localhost), attachments and
photos without R2, the daily depreciation timer, an installer, updates, and
showing a failed copy inside the ERP. **Not tried yet:** `autostart.ps1` as
administrator, a real power cut, real R2, a real stick. Until then this is not
ready for a shop.

## Settings file

One file, e.g. `C:\Program Files\ERP\shop.env`, never in this repository:

```
# a code, used in the names of the copies
SHOP=shop2
# logs, copies, backup-status.json
SHOP_DATA=C:/Program Files/ERP/data
DATABASE_URL=postgresql://erp:<password>@127.0.0.1:5432/erp
PG_BIN=C:/Program Files/PostgreSQL/18/bin
PORT=3000
BACKUP_PASSPHRASE=<long and random>
BACKUP_R2_ENDPOINT=https://<account>.r2.cloudflarestorage.com
BACKUP_R2_BUCKET=<this shop's own bucket>
BACKUP_R2_KEY_ID=
BACKUP_R2_SECRET=
```

- **Keep the passphrase somewhere else too**, not only on this computer.
  Without it no copy can be opened, by anybody.
- One bucket and one key **per shop**: the key sits in the shop, and must not
  open another customer's copies. Add a bucket lock rule (25 days) so a stolen
  computer cannot delete them, and a lifecycle rule to delete after 30 days.
- The USB stick is any drive with a folder named `ERP-BACKUP` at its top.
- Postgres installed the ordinary way is a Windows service and starts by
  itself. `PG_DATA` is only for one that is not.

## Starting with the computer

As administrator, once: `powershell -ExecutionPolicy Bypass -File shop-pc\autostart.ps1 -Settings "C:\Program Files\ERP\shop.env"`

It locks the program, the settings and the data folder so that only administrators
can change them. So it insists on places Windows already protects: everything
under `C:\Program Files\ERP` (`app`, `data`, `shop.env`). Update as administrator.

Also set **Restore on AC power loss = Power on** in the computer's BIOS, or it
waits for somebody to press the button after a power cut. Use a UPS for the
computer and the router: the database survives a sudden stop, a disk may not.

## Copies

Kept here and on the stick: the last 48, and the last one of each of 30 days.
`backup-status.json` in `SHOP_DATA` says when the last copy, cloud and USB copy
were made and what is wrong. No internet is not an error: the next run sends
every copy the cloud does not have.

## Bringing a copy back

On the same computer or a new one with Postgres, this program and the settings file:

```
node "--env-file=C:\Program Files\ERP\shop.env" shop-pc/restore.mjs <copy.dump.enc> erp_back
```

It refuses a damaged copy, a wrong passphrase and a database name already in
use, sets the shop's time zone again (a dump leaves it behind) and runs
`scripts/verify-restore.mjs`. Then put the new name in `DATABASE_URL` and
restart. Anything entered after the copy was made has to be entered again.

## Test

`npx tsx scripts/test-shop-pc.mts` makes its own databases, cuts the power
while sales are being saved, and restores on a "new computer". Needs a build.
