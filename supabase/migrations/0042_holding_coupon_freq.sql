-- A holder's own answer to "how often does this bond pay?". The bonds row is a
-- catalog shared by every user, so a correction made from one person's slip must
-- not rewrite it for everyone; it lives on their holding and wins over the
-- catalog value for them only. Null = follow the catalog.
alter table public.holdings
  add column if not exists coupon_freq int check (coupon_freq in (1, 2, 4, 12));
