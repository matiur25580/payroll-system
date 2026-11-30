const express = require('express');
const mongoose = require('mongoose');
const Employee = require('../models/Employee');
const Payroll = require('../models/Payroll');
const PDFDocument = require('pdfkit');
const { verifyToken, authorize } = require('../middlewares/auth');
const recordWorkplaceActivity = require('../utils/activity');
const recordAudit = require('../utils/audit');
const { buildPayrollUpsertOperations } = require('../utils/payroll-generation');

const router = express.Router();

router.get('/', verifyToken, authorize('admin', 'hr', 'employee'), async (req, res) => {
  try {
    const query = req.user.role === 'employee'
      ? { employeeEmail: String(req.user.email).toLowerCase() }
      : {};
    const records = await Payroll.find(query).sort({ month: -1, createdAt: -1 }).lean();
    res.json(records);
  } catch (error) {
    console.error('Could not load payroll records:', error);
    res.status(500).json({ message: 'Could not load payroll records' });
  }
});

router.get('/summary', verifyToken, authorize('admin', 'hr', 'employee'), async (req, res) => {
  try {
    const match = req.user.role === 'employee'
      ? { employeeEmail: String(req.user.email).toLowerCase() }
      : {};
    const [summary] = await Payroll.aggregate([
      { $match: match },
      { $group: { _id: null, total: { $sum: '$grossSalary' } } },
    ]);
    return res.json({ total: summary?.total ?? 0 });
  } catch (error) {
    console.error('Could not load payroll summary:', error);
    return res.status(500).json({ message: 'Could not load payroll summary.' });
  }
});

router.get('/:employeeId/payslip', verifyToken, authorize('admin', 'hr', 'employee'), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.employeeId)) {
    return res.status(400).json({ message: 'Invalid employee ID.' });
  }
  const { month } = req.query;
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ message: 'Select a valid payslip month.' });
  }

  try {
    const employee = await Employee.findById(req.params.employeeId).select('email');
    if (!employee) return res.status(404).json({ message: 'Employee not found.' });
    if (req.user.role === 'employee' && employee.email.toLowerCase() !== String(req.user.email).toLowerCase()) {
      return res.status(403).json({ message: 'You can only download your own payslips.' });
    }

    const record = await Payroll.findOne({ employeeId: employee._id, month }).lean();
    if (!record) return res.status(404).json({ message: `No payroll record found for ${month}.` });

    const da = Number.isFinite(record.da) ? record.da : record.grossSalary - record.basic - record.hra;
    const filename = `${month}-${record.employeeName.replace(/[^a-z0-9-]+/gi, '-')}-payslip.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    const document = new PDFDocument({ size: 'A4', margin: 50 });
    document.pipe(res);
    document.fontSize(20).text('Payslip', { align: 'center' });
    document.moveDown();
    document.fontSize(11)
      .text(`Employee: ${record.employeeName}`)
      .text(`Email: ${record.employeeEmail}`)
      .text(`Department: ${record.department || '—'}`)
      .text(`Pay period: ${month}`);
    document.moveDown();
    document.fontSize(12).text('Earnings and deductions', { underline: true });
    document.moveDown(0.5);
    document.fontSize(11)
      .text(`Basic salary: INR ${record.basic.toFixed(2)}`)
      .text(`HRA: INR ${record.hra.toFixed(2)}`)
      .text(`DA: INR ${da.toFixed(2)}`)
      .text(`Gross salary: INR ${record.grossSalary.toFixed(2)}`)
      .text(`Provident fund: INR ${record.pf.toFixed(2)}`)
      .text(`Tax: INR ${record.tax.toFixed(2)}`);
    if (record.deduction) document.text(`Other deductions: INR ${record.deduction.toFixed(2)}`);
    document.moveDown();
    document.fontSize(14).text(`Net pay: INR ${record.net.toFixed(2)}`);
    document.end();
    return undefined;
  } catch (error) {
    console.error('Could not generate payslip PDF:', error);
    if (res.headersSent) return res.end();
    return res.status(500).json({ message: 'Could not generate the payslip PDF.' });
  }
});

router.post('/generate', verifyToken, authorize('admin', 'hr'), async (req, res) => {
  try {
    const { month } = req.body;
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return res.status(400).json({ message: 'Select a valid payroll month' });
    }

    const employees = await Employee.find().sort({ name: 1 }).lean();
    if (!employees.length) return res.status(400).json({ message: 'Add employees before generating payroll' });
    const invalidSalaryEmployee = employees.find((employee) => !Number.isFinite(Number(employee.salary)) || Number(employee.salary) < 0);
    if (invalidSalaryEmployee) {
      return res.status(422).json({ message: `Invalid salary on ${invalidSalaryEmployee.name}'s employee record` });
    }

    // The unique (employeeId, month) index makes each upsert idempotent. A
    // single bulk operation avoids one existence query and one insert per employee.
    let result;
    let bulkError;
    try {
      result = await Payroll.bulkWrite(buildPayrollUpsertOperations(employees, month), { ordered: false });
    } catch (error) {
      bulkError = error;
      result = error.result;
    }

    // Unordered bulk writes may partially succeed. Record and return the records
    // that were actually inserted even when another operation in the batch failed.
    const rawUpsertedIds = result?.upsertedIds
      ?? result?.getUpsertedIds?.()
      ?? bulkError?.upsertedIds
      ?? [];
    const createdIds = Array.isArray(rawUpsertedIds)
      ? rawUpsertedIds.map((item) => item._id ?? item)
      : Object.values(rawUpsertedIds);
    if (!createdIds.length) {
      if (bulkError?.code === 11000 || bulkError?.writeErrors?.some((writeError) => writeError.code === 11000)) {
        return res.status(409).json({ message: 'Payroll for this month was generated by another request. Refresh the payroll register.' });
      }
      if (bulkError) throw bulkError;
      return res.status(409).json({ message: `Payroll for ${month} has already been generated` });
    }

    const records = await Payroll.find({ _id: { $in: createdIds } }).sort({ employeeName: 1 }).lean();
    await recordAudit(req, 'generated', 'payroll', undefined, `Generated ${month} payroll for ${records.length} employee(s).`);

    if (bulkError) {
      console.error('Payroll bulk generation partially failed:', bulkError);
      return res.status(207).json({
        message: `Payroll partially generated for ${records.length} employee(s). Review the payroll register and retry the remaining employees.`,
        records,
        partial: true,
      });
    }

    return res.status(201).json({ message: `Payroll generated for ${records.length} employee(s)`, records });
  } catch (error) {
    console.error('Could not generate payroll:', error);
    return res.status(500).json({ message: 'Could not generate payroll' });
  }
});

router.patch('/:id/pay', verifyToken, authorize('admin', 'hr'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid payroll record ID.' });
    // Make the state transition conditional in MongoDB so concurrent requests
    // cannot both mark the same payroll record as paid and emit duplicate audit events.
    const record = await Payroll.findOneAndUpdate(
      { _id: req.params.id, status: { $ne: 'Paid' } },
      {
        $set: {
          status: 'Paid',
          paidAt: new Date(),
          paidByEmail: String(req.user.email).toLowerCase()
        }
      },
      { new: true, runValidators: true }
    );
    if (!record) {
      const exists = await Payroll.exists({ _id: req.params.id });
      if (!exists) return res.status(404).json({ message: 'Payroll record not found' });
      return res.status(409).json({ message: 'This payroll has already been marked paid' });
    }
    await recordWorkplaceActivity(
      req,
      record.employeeEmail,
      'payroll-issued',
      `${record.month} payroll has been marked paid for ${record.employeeName}.`
    );
    await recordAudit(req, 'paid', 'payroll', record._id, `Marked ${record.month} payroll as paid for ${record.employeeName}.`);
    res.json(record);
  } catch (error) {
    console.error('Could not update payroll status:', error);
    res.status(500).json({ message: 'Could not update payroll status' });
  }
});

module.exports = router;
