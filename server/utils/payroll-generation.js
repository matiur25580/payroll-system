function calculatePayroll(salary) {
  const grossSalary = Number(salary);
  if (!Number.isFinite(grossSalary) || grossSalary < 0) {
    throw new RangeError('Salary must be a finite, non-negative number');
  }

  const basic = Math.round(grossSalary * 0.5);
  const hra = Math.round(grossSalary * 0.4);
  const da = grossSalary - basic - hra;
  const pf = Math.round(basic * 0.12);
  let tax = 0;
  if (grossSalary > 100000) tax = Math.round(grossSalary * 0.2);
  else if (grossSalary > 50000) tax = Math.round(grossSalary * 0.1);
  else if (grossSalary > 25000) tax = Math.round(grossSalary * 0.05);

  return { basic, hra, da, pf, tax, net: grossSalary - pf - tax };
}

function buildPayrollUpsertOperations(employees, month) {
  return employees.map((employee) => {
    const grossSalary = Number(employee.salary);
    return {
      updateOne: {
        filter: { employeeId: employee._id, month },
        update: {
          $setOnInsert: {
            employeeId: employee._id,
            employeeEmail: employee.email,
            employeeName: employee.name,
            department: employee.department,
            month,
            grossSalary,
            bonus: 0,
            deduction: 0,
            status: 'Pending',
            ...calculatePayroll(grossSalary),
          },
        },
        upsert: true,
      },
    };
  });
}


function getCreatedPayrollIds(result, bulkError) {
  const rawIds = result?.upsertedIds
    ?? result?.getUpsertedIds?.()
    ?? bulkError?.upsertedIds
    ?? [];
  if (Array.isArray(rawIds)) {
    return rawIds
      .map((item) => (item !== null && typeof item === 'object' ? item._id : item))
      .filter((id) => id != null);
  }
  return Object.values(rawIds).filter((id) => id != null);
}

function hasDuplicatePayrollKeyError(error) {
  return error?.code === 11000
    || error?.writeErrors?.some((writeError) => writeError.code === 11000)
    || error?.writeErrors?.some((writeError) => writeError.err?.code === 11000);
}

module.exports = { calculatePayroll, buildPayrollUpsertOperations, getCreatedPayrollIds, hasDuplicatePayrollKeyError };
