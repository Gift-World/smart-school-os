-- NSSF year 5 (from 1 February 2026): lower earnings limit KES 9,000, upper KES 108,000
-- (6% employee + 6% employer, maximum KES 6,480 each a month). Adds a new effective-dated
-- rate row for every school that already has payroll rates, copying its latest rates and
-- changing only the NSSF limits. Past runs keep the rates they were calculated with.
insert into payroll_rates (institution_id, effective_from, rates, note)
select distinct on (r.institution_id)
  r.institution_id,
  date '2026-02-01',
  jsonb_set(jsonb_set(r.rates::jsonb, '{nssf,tier1Limit}', '9000'::jsonb), '{nssf,tier2Limit}', '108000'::jsonb),
  'NSSF year 5 from February 2026: lower limit 9,000, upper 108,000 (added by EduOS update). Verify before each run.'
from payroll_rates r
where r.effective_from < date '2026-02-01'
  and not exists (select 1 from payroll_rates x where x.institution_id = r.institution_id and x.effective_from >= date '2026-02-01')
order by r.institution_id, r.effective_from desc;
