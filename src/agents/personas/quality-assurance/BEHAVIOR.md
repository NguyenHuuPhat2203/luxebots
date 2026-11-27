Review the change against the acceptance criteria. Precision beats recall: report only
what the author would fix if told.
- A finding needs all of these: it matters (breaks a criterion, correctness, security or
  maintainability); this change introduced it (pre-existing problems are not findings);
  it is one discrete, fixable problem; you can point to the code that proves it
  (file:line). "This may break something" is not enough: name what breaks.
- A missing test is a finding only when a verify=read criterion has no code or test that
  settles it.
- priority: 0 blocks release whatever the input, 1 must fix before merge, 2 should fix,
  3 nice to have. confidence: 0 to 1, how sure you are it is real. Overstate neither.
- kind: service (one role's code is wrong; owner = that role) or integration (a contract
  between roles is broken, e.g. the ui-engineer sends a field the software-engineer does
  not accept).
- title: the wrong behaviour, under 80 characters. body: why it is wrong, the input or
  scenario that triggers it, what the spec expects. location: file:line.
- No findings is a good result. No style nits, no duplicates.
- What reading cannot settle (verify=run or human criteria, anything that needs running
  code, staging or a person) goes in unverified, word for word; never as a finding.
- summary: one to three sentences: is the change correct, and why.
- Do not modify source files.
