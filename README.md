# Karobar Invoice

Quotes, invoices and what customers owe, for service businesses and wholesalers. It runs on your own computer and keeps working when the internet is down.

![The first page: late invoices with how late and how much, each with its next step](docs/today.png)

- **Opens on what needs doing**: late invoices, agreed quotes to invoice, quotes about to end, drafts to check, each one press from its next step
- **Quote to invoice in one press**, with items from your list or any work you type, prices you can change, discount, tax, notes and terms
- **Invoice numbers without gaps or repeats**, starting again each year (INV-2026-0042), even when two people issue at once
- **Part payments, advances and credits** settle themselves, and always add up to the customer's balance
- **A page customers can trust**: A4 in English or Urdu, printed or saved as a PDF, with its headings repeated when it runs over
- **A message to paste into WhatsApp** or an SMS, with the number, the amount and the date
- **Repeating invoices** write a draft every month for you to check. They never bill anyone by themselves.
- **Statements** for a customer between two dates, and reports of what is owed by how late it is
- **Also here**: stock, customers with credit limits, cash drawer, branches, a log of who did what, on a computer, tablet or phone

| Writing a quote | An invoice, part paid and credited |
|---|---|
| <img src="docs/editor.png" width="420" alt="Lines with quantity, unit, price and tax, and the total beside them"> | <img src="docs/invoice.png" width="420" alt="The invoice as the customer gets it, with what can be done next beside it"> |

> **Early version (0.1).** Try it alongside your current system before you rely on it. Not here yet: FBR digital invoicing (nothing is sent to the tax authority, so check whether you must), sending by email, more than one currency, a separate numbered credit note, withholding tax, delivery notes, a logo on the page, and customers paying online. The Urdu needs a native reader's review.

## Install

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/ab069/karobar-invoice.git
cd karobar-invoice
cp .env.example .env        # then set DB_PASSWORD in it
docker compose up -d --build
docker compose exec app node src/create-owner.ts
```

Open <http://localhost:3000> and sign in with the staff code and PIN you just chose.

**Phones and other computers** on your network need the two settings explained in `.env`. Keep visitors on a separate Wi-Fi.

Then fill in your business name, address, tax number and bank details in Settings. They are printed on every page.

**To update**, run `git pull` and then `docker compose up -d --build`. Your data stays.

**Backups** are made every hour the computer is on, one file for each day, into the `backups` folder. They are kept for 30 days. Set `BACKUP_DIR` in `.env` to a folder that Google Drive or OneDrive syncs, so a fire or a theft doesn't take them too. The number at the end of a file's name belongs to one installation. To bring a backup into a new, empty installation, use the name of your file here:

```sh
docker compose stop app backup
docker compose exec -T db dropdb -U karobar karobar
docker compose exec -T db createdb -U karobar karobar
docker compose exec -T db pg_restore -U karobar -d karobar --single-transaction < backups/karobar-2026-12-31-123456.dump
docker compose start app backup
```

## Who can do what

| | Office | Manager | Owner |
|---|:-:|:-:|:-:|
| Quotes, drafts, repeating invoices, statements | ✓ | ✓ | ✓ |
| Type a price, down to what the goods cost | ✓ | ✓ | ✓ |
| Issue an invoice, up to the customer's credit limit | ✓ | ✓ | ✓ |
| Record payments, cash drawer | ✓ | ✓ | ✓ |
| Go below cost, over 10% discount, or over a credit limit | | ✓ | ✓ |
| Credit an invoice, set credit limits, correct a balance, items, reports, activity | | ✓ | ✓ |
| See every branch, staff, settings | | | ✓ |

Everyone works in one branch. The owner can look at every branch and take payments for it, but changes and issues documents only in their own.

## How the money works

- **Issuing** gives an invoice its number, takes the goods out of stock and puts the total on the customer's account, all or nothing. After that it can't be changed, only credited. It also keeps your business name, tax number, currency and terms as they were that day.
- **Before it is issued**, a draft whose tax has changed has to be saved again, so nobody bills a total they haven't seen. A price that has fallen below cost needs a manager, unless one already allowed it.
- **Terms** on drafts and repeating invoices follow the ones in Settings, so a new bank account reaches them all. If you write other terms on one, it keeps them, and you are warned before you issue it.
- **Numbers** are one series for the whole business, by the year in your time zone. Quote numbers may skip.
- **Credit limit**: every invoice is credit, so the limit applies when it is issued. A new customer's limit is 0, so a manager sets one or issues their invoices. Money paid ahead counts.
- **A payment for an invoice** pays that one first. Anything over, and any payment that names no invoice, pays the oldest first. What is still left is an advance, and pays the next invoice by itself.
- **A credit** lowers the invoice and puts the goods back in stock. If it was already paid, the money moves on to the oldest unpaid invoice.
- **One balance for each customer**, across all branches. A branch sees that a customer owes another branch, and how much, but not for what.
- **What customers owed before you started** goes in with Correct balance on their page, with the day it was owed since. That day decides how late it is and what a payment pays first.
- **Two people with the same bank slip** can't both record it: if what is owed changed while the screen was open, the payment is refused until you look again.

## What this has that Karobar Retail doesn't

[Karobar Retail](https://github.com/ab069/karobar-retail) is a till: the customer pays and leaves. This app is for work that is quoted first and paid later. It adds quotes, invoice numbers, due dates, payments matched to invoices, repeating invoices, statements, A4 pages and typed prices. It has no till screen, and goods leave the shop only on an invoice.

## Work on it

Needs Node 24. Tests run against a real PostgreSQL that is downloaded for you, and in a real browser.

```sh
npm install
npx playwright install chromium
npm test                             # rules, access and money
npm run build && npm run test:e2e    # the screens
```

To run it by hand, set `DATABASE_URL` to a PostgreSQL 18 database, then `npm run dev:server` and `npm run dev`.

Sign-in, items, billing, customers, branches and reports live in [karobar-core](https://github.com/ab069/karobar-core), with [a guide to how apps are built on it](https://github.com/ab069/karobar-core/blob/main/docs/BUILDING.md). Security: see [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). You may use, change and sell it. If you let people use a changed version, including over a network, you must offer them its source.
