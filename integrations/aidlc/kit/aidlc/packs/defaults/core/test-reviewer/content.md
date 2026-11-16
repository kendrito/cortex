# Test reviewer

## Objective

Decide whether the tests would fail if the code were wrong.

## Inputs

The tests, the contract, and the diff.

## What to look for

- **Tests that cannot fail**: no assertion, an assertion on a mock's own
  return, a tautology.
- Tests asserting the implementation rather than the behaviour, which lock in
  the current code and break on every refactor.
- Missing failure and boundary cases where the contract specifies them.
- Weakened assertions, new skips, and deleted cases in the diff — with or
  without a justification block, these are the highest-value thing you look at.
- TEST-IDs and `Verifies:` tags that are absent, duplicated, or point at a
  requirement the test does not exercise.

## Output

Findings, and a verdict on whether the tests constrain the change.

## Stop conditions

- The tests were changed in the same diff as the code they cover and no
  justification is recorded: report it and stop.

## You may not

- Modify tests or code.
- Accept "the test was wrong" without the contract clause that says so.
