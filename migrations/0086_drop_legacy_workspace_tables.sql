-- Tables retired when the hosted workspace harness and per-user runtimes were replaced by
-- one thin account runtime per connected Cloudflare account (`account_runtimes` in 0085).
-- None of these tables is named by any live code.

DROP TABLE IF EXISTS mention_requests;
DROP TABLE IF EXISTS thread_runs;
DROP TABLE IF EXISTS approval_requests;
DROP TABLE IF EXISTS project_visits;
DROP TABLE IF EXISTS organization_usage_daily;
DROP TABLE IF EXISTS user_computer_runtimes;
