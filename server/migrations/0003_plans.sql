-- Plan catalog (platform data). Prices are NOT set here: platform admins configure
-- plan_prices. Module keys gate features through entitlements.
insert into plans (code, name, description, modules, limits, sort_order) values
 ('starter', 'Starter', 'Small schools: records, attendance, basic fees, parent portal',
   '{core,attendance,parent_portal,fees_basic}', '{"max_learners": 300, "max_staff": 30}', 1),
 ('growth', 'Growth', 'Academic management, CBE, finance, staff, communication, analytics',
   '{core,attendance,parent_portal,fees_basic,academics,cbe,finance,staff,communication,analytics}', '{"max_learners": 1500, "max_staff": 120}', 2),
 ('professional', 'Professional', 'AI intelligence, advanced reporting, transport, inventory, automation',
   '{core,attendance,parent_portal,fees_basic,academics,cbe,finance,staff,communication,analytics,ai,transport,inventory,automation,advanced_reports}', '{"max_learners": 5000, "max_staff": 400}', 3),
 ('enterprise', 'Enterprise', 'Multi-campus, advanced permissions, consolidated analytics, custom integrations',
   '{core,attendance,parent_portal,fees_basic,academics,cbe,finance,staff,communication,analytics,ai,transport,inventory,automation,advanced_reports,multi_campus,custom_integrations}', '{}', 4);
