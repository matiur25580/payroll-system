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

module.exports = { calculatePayroll, buildPayrollUpsertOperations };
