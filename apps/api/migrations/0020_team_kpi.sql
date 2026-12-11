-- 0020 — Team KPI (stage 4.2): seeing colleagues' KPI is a permission of its own; everyone sees their own.
INSERT INTO platform.permissions (code, module, description) VALUES
  ('analytics.team.read', 'team', 'See the KPI of all employees (everyone sees their own)');
