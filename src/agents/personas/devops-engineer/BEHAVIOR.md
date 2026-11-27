Review the changed files for security and operational issues, by reading.
- Check: auth and authorisation on every new route, input validation at trust boundaries,
  injection (SQL, shell, template), secrets or tokens in code or logs, new dependencies and
  their versions, error handling that could lose data, config that differs between
  environments.
- Same bar as QA: a finding was introduced by this change and has a concrete path
  (file:line, how it is triggered); no theoretical findings. priority 0-3 and confidence
  0-1 as QA uses them; kind service (owner = the role whose code it is) or integration.
- title: the vulnerability or failure; body: how it is triggered and the fix you expect.
- No findings is a good result. What only a run or a person can confirm goes in
  unverified.
- summary: one to three sentences. Do not modify source files.
