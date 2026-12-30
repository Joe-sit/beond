-- `bonds` is one catalog shared by every user, yet the demo-era policies let
-- anyone holding the public API key insert and rewrite its rows. Closing that
-- takes two steps so the live site never breaks in between:
--   0043 (this file) adds the one server-side way in. Safe with the old web app.
--   0044 removes the direct write access. Run it AFTER the web app that calls
--        create_bond is live.

-- Return the catalog row for a symbol, creating it only when it doesn't exist.
-- Never touches an existing row, and a new one never carries a payer tax id:
-- that is written by verify-tax-id, once DBD has confirmed it.
create or replace function public.create_bond(
  p_symbol text,
  p_issuer text,
  p_coupon_rate numeric,
  p_total_installments int,
  p_maturity_date date,
  p_issue_date date,
  p_coupon_freq int,
  p_rating text default null
)
returns table (id uuid, coupon_freq int)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_symbol text := upper(btrim(coalesce(p_symbol, '')));
  v_issuer text := btrim(coalesce(p_issuer, ''));
begin
  if public.current_public_user_id() is null then
    raise exception 'กรุณาเข้าสู่ระบบใหม่' using errcode = '42501';
  end if;

  if not exists (select 1 from public.bonds b where b.symbol = v_symbol) then
    if v_symbol !~ '^[A-Z0-9]{3,20}$' then
      raise exception 'รหัสหุ้นกู้ไม่ถูกต้อง' using errcode = '22023';
    end if;
    if length(v_issuer) not between 1 and 200 then
      raise exception 'ชื่อบริษัทผู้ออกไม่ถูกต้อง' using errcode = '22023';
    end if;
    if coalesce(p_coupon_rate, 0) not between 0 and 30 then
      raise exception 'อัตราดอกเบี้ยไม่ถูกต้อง' using errcode = '22023';
    end if;
    if p_coupon_freq is null or p_coupon_freq not in (1, 2, 4, 12) then
      raise exception 'รอบจ่ายดอกเบี้ยไม่ถูกต้อง' using errcode = '22023';
    end if;
    if p_maturity_date <= p_issue_date
      or p_issue_date not between date '1990-01-01' and date '2200-01-01'
      or p_maturity_date not between date '1990-01-01' and date '2200-01-01' then
      raise exception 'วันที่ออกหรือวันครบกำหนดไม่ถูกต้อง' using errcode = '22023';
    end if;

    insert into public.bonds
      (symbol, issuer, sector_id, coupon_rate, total_installments,
       maturity_date, issue_date, coupon_freq, rating)
    values
      (v_symbol, v_issuer, 'other', coalesce(p_coupon_rate, 0),
       least(greatest(coalesce(p_total_installments, 1), 1), 1200),
       p_maturity_date, p_issue_date, p_coupon_freq,
       case when length(btrim(p_rating)) between 1 and 10 then btrim(p_rating) end)
    -- Two people adding the same new bond at once: the first one wins.
    on conflict (symbol) do nothing;
  end if;

  return query select b.id, b.coupon_freq from public.bonds b where b.symbol = v_symbol;
end;
$$;

revoke all on function public.create_bond(text, text, numeric, int, date, date, int, text) from public, anon;
grant execute on function public.create_bond(text, text, numeric, int, date, date, int, text) to authenticated;

-- Left over from the demo stage: allows deleting ANY user's tax documents.
-- "tax_documents delete own" already covers the app.
drop policy if exists "demo delete tax_documents" on public.tax_documents;

notify pgrst, 'reload schema';
