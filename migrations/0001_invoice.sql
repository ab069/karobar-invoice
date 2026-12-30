-- The shop's own day, which is not the server's. Every rule about dates asks here.
create function shop_today() returns date language sql stable as
  $$ select (now() at time zone (select timezone from settings))::date $$;

create table invoicing_settings (
  id         int primary key default 1 check (id = 1),
  valid_days int not null default 15 check (valid_days between 0 and 365), -- how long a new quote holds
  due_days   int not null default 14 check (due_days between 0 and 365), -- how long a customer has to pay
  terms      text not null default '' -- printed on new quotes and invoices, such as a bank account
);
insert into invoicing_settings default values;

-- Lines are { itemId, name, unit, qty, price, taxRate, listPrice }: `price` is what was typed, `listPrice` the item's own.
-- They are always written as a whole. Issuing an invoice copies them into the core's sale_lines.
-- prices_include_tax is the setting the prices were typed under, so a later change can't alter a total already agreed.
create table quotes (
  id                 uuid primary key, -- made by the browser, so a retry can't write two
  number             bigint generated always as identity unique,
  version            int not null default 1, -- goes up with every edit and every change of status, so nobody acts on what they haven't seen
  branch_id          uuid not null references branches (id),
  customer_id        uuid not null references customers (id),
  status             text not null default 'draft' check (status in ('draft', 'sent', 'accepted', 'declined')), -- expired is worked out from the date
  quoted_on          date not null,
  valid_until        date not null,
  lines              jsonb not null check (jsonb_array_length(lines) between 1 and 200),
  discount           bigint not null check (discount >= 0),
  prices_include_tax boolean not null,
  notes              text not null,
  own_terms          text, -- terms written for this one. Null follows the ones in Settings, so a new bank account reaches it.
  final_terms        text, -- as the customer got them, once it is no longer a draft
  discount_by        uuid references staff (id), -- who allowed a discount that needs a manager
  low_price_by       uuid references staff (id), -- who allowed a price below cost
  made_by            uuid not null references staff (id),
  made_at            timestamptz not null default now(),
  check (valid_until >= quoted_on),
  check ((status = 'draft') = (final_terms is null))
);
create index on quotes (branch_id, status);
create index on quotes (customer_id);

create table repeats (
  id                 uuid primary key,
  version            int not null default 1,
  branch_id          uuid not null references branches (id),
  customer_id        uuid not null references customers (id),
  day                int not null check (day between 1 and 31), -- the last day of a month too short for it
  next_on            date not null, -- when the next draft is due
  last_on            date, -- when the last one was, so that a month never gets two
  active             boolean not null default true,
  due_days           int not null check (due_days between 0 and 365),
  lines              jsonb not null check (jsonb_array_length(lines) between 1 and 200),
  discount           bigint not null check (discount >= 0),
  prices_include_tax boolean not null,
  notes              text not null,
  own_terms          text, -- terms written for this one. Null follows the ones in Settings, so a new bank account reaches it.
  discount_by        uuid references staff (id), -- who allowed a discount that needs a manager
  low_price_by       uuid references staff (id), -- who allowed a price below cost
  made_by            uuid not null references staff (id),
  made_at            timestamptz not null default now(),
  check (last_on < next_on)
);
create index on repeats (next_on) where active;

create table invoices (
  id                 uuid primary key,
  version            int not null default 1,
  branch_id          uuid not null references branches (id),
  customer_id        uuid not null references customers (id),
  quote_id           uuid unique references quotes (id), -- a quote becomes one invoice
  repeat_id          uuid references repeats (id),
  repeat_on          date, -- the day its repeat was due
  due_days           int not null check (due_days between 0 and 365),
  lines              jsonb not null check (jsonb_array_length(lines) between 1 and 200),
  discount           bigint not null check (discount >= 0),
  prices_include_tax boolean not null,
  notes              text not null,
  own_terms          text, -- terms written for this one. Null follows the ones in Settings, so a new bank account reaches it.
  discount_by        uuid references staff (id), -- who allowed a discount that needs a manager
  low_price_by       uuid references staff (id), -- who allowed a price below cost
  made_by            uuid not null references staff (id),
  made_at            timestamptz not null default now(),
  -- Null while it is a draft, and set together when it is issued.
  code               text unique, -- such as INV-2026-0042
  issued_on          date,
  due_on             date,
  sale_id            uuid unique references sales (id) check (sale_id = id), -- the core's sale has the invoice's own id
  bill_to            jsonb, -- the customer's name, phone and address as they were
  seller             jsonb, -- the business's own name, address, phone, tax number, footer and currency as they were
  final_terms        text, -- the terms as the customer got them
  check (num_nulls(code, issued_on, due_on, sale_id, bill_to, seller, final_terms) in (0, 7)),
  check ((repeat_id is null) = (repeat_on is null))
);
create index on invoices (branch_id, issued_on);
create index on invoices (customer_id);
create unique index one_draft_a_month on invoices (repeat_id, date_trunc('month', repeat_on::timestamp)) where repeat_id is not null;
create trigger issued_is_final before update or delete on invoices
  for each row when (old.sale_id is not null) execute function forbid_change();

-- The last number given out each year. A row lock makes two people issuing at once take turns,
-- and an invoice that is refused gives its number back, so there are no gaps.
create table invoice_numbers (
  year int primary key,
  last int not null check (last > 0)
);

-- Which invoice a customer's payment was for, when they said so.
create table invoice_payments (
  payment_id uuid primary key references customer_payments (id),
  invoice_id uuid not null references invoices (id)
);
create index on invoice_payments (invoice_id);
create trigger append_only before update or delete or truncate on invoice_payments
  for each statement execute function forbid_change();

-- The shop's day of each payment and credit. The core keeps only the moment, whose day would move with the time zone setting.
create table entry_days (
  id  uuid primary key, -- of a customer_payments row, or of a refund in sales
  day date not null default shop_today()
);
create trigger append_only before update or delete or truncate on entry_days
  for each statement execute function forbid_change();
create function record_entry_day() returns trigger language plpgsql as $$
begin
  insert into entry_days (id) values (new.id);
  return new;
end $$;
create trigger record_entry_day after insert on customer_payments for each row execute function record_entry_day();
create trigger record_entry_day after insert on sales for each row when (new.refund_of is not null) execute function record_entry_day();

-- Since when a customer has owed what was entered by hand, such as a debt from an old register.
create table owed_since (
  payment_id uuid primary key references customer_payments (id),
  since      date not null
);
create trigger append_only before update or delete or truncate on owed_since
  for each statement execute function forbid_change();
