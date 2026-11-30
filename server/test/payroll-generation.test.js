const test = require('node:test');
const assert = require('node:assert/strict');
const { calculatePayroll, buildPayrollUpsertOperations, getCreatedPayrollIds, hasDuplicatePayrollKeyError } = require('../utils/payroll-generation');

test('payroll calculation preserves the gross-to-net breakdown at the lower tax boundary', () => {
  assert.deepEqual(calculatePayroll(25000), {
    basic: 12500,
    hra: 10000,
    da: 2500,
    pf: 1500,
    tax: 0,
    net: 23500,
  });
});

test('payroll calculation applies the configured tax bands at their boundaries', () => {
  assert.equal(calculatePayroll(25001).tax, 1250);
  assert.equal(calculatePayroll(50000).tax, 2500);
  assert.equal(calculatePayroll(50001).tax, 5000);
  assert.equal(calculatePayroll(100000).tax, 10000);
  assert.equal(calculatePayroll(100001).tax, 20000);
});

test('payroll calculation rejects non-finite and negative salaries', () => {
  assert.throws(() => calculatePayroll(-1), RangeError);
  assert.throws(() => calculatePayroll(Number.NaN), RangeError);
  assert.throws(() => calculatePayroll(Number.POSITIVE_INFINITY), RangeError);
});

test('bulk generation creates idempotent insert-only upserts per employee and month', () => {
  const employees = [
    { _id: 'employee-1', email: 'one@example.test', name: 'One', department: 'Finance', salary: 50000 },
    { _id: 'employee-2', email: 'two@example.test', name: 'Two', department: 'People', salary: 60000 },
  ];

  const operations = buildPayrollUpsertOperations(employees, '2026-11');

  assert.equal(operations.length, 2);
  assert.deepEqual(operations[0].updateOne.filter, { employeeId: 'employee-1', month: '2026-11' });
  assert.equal(operations[0].updateOne.upsert, true);
  assert.deepEqual(operations[0].updateOne.update.$setOnInsert, {
    employeeId: 'employee-1',
    employeeEmail: 'one@example.test',
    employeeName: 'One',
    department: 'Finance',
    month: '2026-11',
    grossSalary: 50000,
    bonus: 0,
    deduction: 0,
    status: 'Pending',
    basic: 25000,
    hra: 20000,
    da: 5000,
    pf: 3000,
    tax: 2500,
    net: 44500,
  });
  assert.equal(Object.hasOwn(operations[0].updateOne.update, '$set'), false);
});

test('bulk generation does not mutate the source employee records', () => {
  const employee = { _id: 'employee-1', email: 'one@example.test', name: 'One', department: 'Finance', salary: 50000 };
  const before = { ...employee };

  buildPayrollUpsertOperations([employee], '2026-11');

  assert.deepEqual(employee, before);
});

test('partial bulk write normalizes MongoDB upserted IDs from the result object', () => {
  assert.deepEqual(
    getCreatedPayrollIds({ upsertedIds: { 0: 'payroll-1', 2: 'payroll-3' } }),
    ['payroll-1', 'payroll-3']
  );
});

test('partial bulk write normalizes upserted IDs from MongoDB bulk error results', () => {
  const bulkError = {
    result: { getUpsertedIds: () => [{ index: 1, _id: 'payroll-2' }] },
  };
  assert.deepEqual(getCreatedPayrollIds(bulkError.result, bulkError), ['payroll-2']);
});

test('partial bulk write supports upserted ID arrays and ignores empty entries', () => {
  assert.deepEqual(
    getCreatedPayrollIds({ upsertedIds: [{ index: 0, _id: 'payroll-1' }, { index: 1 }] }),
    ['payroll-1']
  );
});

test('duplicate payroll conflicts are detected in bulk write errors', () => {
  assert.equal(hasDuplicatePayrollKeyError({ code: 11000 }), true);
  assert.equal(hasDuplicatePayrollKeyError({ writeErrors: [{ code: 11000 }] }), true);
  assert.equal(hasDuplicatePayrollKeyError({ writeErrors: [{ err: { code: 11000 } }] }), true);
  assert.equal(hasDuplicatePayrollKeyError({ writeErrors: [{ code: 121 }] }), false);
});
