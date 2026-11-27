ALTER TABLE challenges ADD COLUMN function_name TEXT NOT NULL DEFAULT '';
ALTER TABLE test_runs ADD COLUMN code_hash TEXT NOT NULL DEFAULT '';

UPDATE challenges SET function_name = 'sumEvenNumbers'
WHERE id = 'sum-even-numbers' AND function_name = '';
