import mongoose from 'mongoose';
import Account from '../models/accounts.model.js';
import Transaction from '../models/transactions.model.js';
import JournalEntry from '../models/journal.model.js';
import Voucher from '../models/voucher.model.js';

const getNextChildCode = async (parentAccount) => {
  const siblings = await Account.find({ parent: parentAccount._id }).lean();

  if (parentAccount.level === 3) {
    let maxSuffix = 0;
    for (const sib of siblings) {
      const match = String(sib.code || '').match(/-(\d+)$/);
      if (match) {
        maxSuffix = Math.max(maxSuffix, parseInt(match[1], 10));
      }
    }
    return `${parentAccount.code}-${String(maxSuffix + 1).padStart(3, '0')}`;
  }

  const baseNum = parseInt(parentAccount.code, 10);
  if (Number.isNaN(baseNum)) {
    return null;
  }

  const step = parentAccount.level === 1 ? 100 : 10;
  let maxCode = baseNum;

  for (const sib of siblings) {
    const parsed = parseInt(sib.code, 10);
    if (!Number.isNaN(parsed) && parsed > maxCode) {
      maxCode = parsed;
    }
  }

  return String(maxCode + step);
};

export const getChartOfAccounts = async (req, res) => {
  try {
    const allAccounts = await Account.find().sort({ code: 1 });

    if (!allAccounts || allAccounts.length === 0) {
      return res.status(200).json({
        success: true,
        message: 'No accounts found',
        data: []
      });
    }

    const buildTree = (parentId = null) => {
      return allAccounts
        .filter((acc) => String(acc.parent || '') === String(parentId || ''))
        .map((acc) => ({
          ...acc.toObject(),
          children: buildTree(acc._id)
        }));
    };

    res.status(200).json({ success: true, data: buildTree() });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err.message });
  }
};

export const createAccount = async (req, res) => {
  try {
    let { name, code, isGroup, parent, level, type } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Account name is required' });
    }

    const hasParent = Boolean(parent && String(parent).trim() !== '');

    if (hasParent) {
      if (!mongoose.Types.ObjectId.isValid(parent)) {
        return res.status(400).json({ success: false, message: 'Invalid parent account ID!' });
      }

      const parentAccount = await Account.findById(parent);
      if (!parentAccount) {
        return res.status(404).json({ success: false, message: 'Parent group not found!' });
      }

      if (parentAccount.level >= 4) {
        return res.status(400).json({
          success: false,
          message: 'Level 4 accounts cannot have sub-accounts. Maximum depth is 4 levels.'
        });
      }

      const targetLevel = parentAccount.level + 1;
      const generatedCode = code && String(code).trim()
        ? String(code).trim()
        : await getNextChildCode(parentAccount);

      if (!generatedCode) {
        return res.status(400).json({
          success: false,
          message: 'Cannot auto-generate code from non-numeric parent code.'
        });
      }

      const resolvedIsGroup = targetLevel === 4 ? false : Boolean(isGroup ?? true);

      const newAccount = await Account.create({
        name: String(name).trim(),
        code: generatedCode,
        level: targetLevel,
        type: parentAccount.type,
        parent,
        isGroup: resolvedIsGroup
      });

      return res.status(201).json({ success: true, data: newAccount });
    }

    const numericLevel = Number(level) || 1;
    if (numericLevel !== 1) {
      return res.status(400).json({
        success: false,
        message: 'Parent account is required for Level 2, 3, or 4 accounts.'
      });
    }

    const finalParent = !parent || parent === '' ? null : parent;

    const fallbackAccount = await Account.create({
      name: String(name).trim(),
      code: String(code || '').trim(),
      level: 1,
      type,
      parent: finalParent,
      isGroup: true
    });

    res.status(201).json({ success: true, data: fallbackAccount });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'Account code already exists.' });
    }
    res.status(500).json({ success: false, message: err.message });
  }
};

export const updateAccount = async (req, res) => {
  try {
    const { id } = req.params;
    const { name } = req.body;

    if (!name) {
      return res.status(400).json({ success: false, message: 'Account title is required' });
    }

    const updatedAccount = await Account.findByIdAndUpdate(
      id,
      { name },
      { new: true, runValidators: true }
    );

    if (!updatedAccount) {
      return res.status(404).json({ success: false, message: 'Account not found' });
    }

    res.status(200).json({ success: true, message: 'Account updated successfully!', data: updatedAccount });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const seedSystemAccounts = async (req, res) => {
  try {
    const confirmFlag = req.body?.confirm || req.query?.confirm;
    if (confirmFlag !== 'WIPE') {
      return res.status(400).json({
        success: false,
        message:
          "Safety check: Seeding wipes and replaces the entire Chart of Accounts. Pass confirm='WIPE' in body or query to proceed."
      });
    }

    await Account.deleteMany({});

    const assetL1 = await Account.create({ name: 'Assets', code: '1000', level: 1, type: 'Asset', parent: null, isGroup: true });
    const liabilityL1 = await Account.create({ name: 'Liabilities', code: '2000', level: 1, type: 'Liability', parent: null, isGroup: true });
    const equityL1 = await Account.create({ name: 'Equity', code: '3000', level: 1, type: 'Equity', parent: null, isGroup: true });
    const revenueL1 = await Account.create({ name: 'Revenue', code: '4000', level: 1, type: 'Revenue', parent: null, isGroup: true });
    const expenseL1 = await Account.create({ name: 'Expenses', code: '5000', level: 1, type: 'Expense', parent: null, isGroup: true });

    const bankL2 = await Account.create({ name: 'Bank & Cash Accounts', code: '1100', level: 2, type: 'Asset', parent: assetL1._id, isGroup: true });
    const bankSubL3 = await Account.create({ name: 'Bank & Cash Ledgers', code: '1110', level: 3, type: 'Asset', parent: bankL2._id, isGroup: true });
    const mainCashL4 = await Account.create({ name: 'Petty Cash / Cash in Hand', code: '1110-001', level: 4, type: 'Asset', parent: bankSubL3._id, isGroup: false });
    const checkingL4 = await Account.create({ name: 'Checking Acct', code: '1110-002', level: 4, type: 'Asset', parent: bankSubL3._id, isGroup: false });
    await Account.create({ name: 'Savings Account', code: '1110-003', level: 4, type: 'Asset', parent: bankSubL3._id, isGroup: false });
    await Account.create({ name: 'Savings for Taxes', code: '1110-004', level: 4, type: 'Asset', parent: bankSubL3._id, isGroup: false });

    const currentAssetsL2 = await Account.create({ name: 'Current Assets', code: '1200', level: 2, type: 'Asset', parent: assetL1._id, isGroup: true });
    const recSubL3 = await Account.create({ name: 'Receivables & Advances', code: '1210', level: 3, type: 'Asset', parent: currentAssetsL2._id, isGroup: true });
    await Account.create({ name: 'Accounts Receivable', code: '1210-001', level: 4, type: 'Asset', parent: recSubL3._id, isGroup: false });
    await Account.create({ name: 'Employee Advance', code: '1210-002', level: 4, type: 'Asset', parent: recSubL3._id, isGroup: false });
    await Account.create({ name: 'Undeposited Funds', code: '1210-003', level: 4, type: 'Asset', parent: recSubL3._id, isGroup: false });

    const invSubL3 = await Account.create({ name: 'Inventory Control', code: '1310', level: 3, type: 'Asset', parent: currentAssetsL2._id, isGroup: true });
    await Account.create({ name: 'Inventory Asset', code: '1310-001', level: 4, type: 'Asset', parent: invSubL3._id, isGroup: false });

    const fixedAssetsL2 = await Account.create({ name: 'Fixed Assets', code: '1400', level: 2, type: 'Asset', parent: assetL1._id, isGroup: true });
    const fixedSubL3 = await Account.create({ name: 'Property & Equipment', code: '1410', level: 3, type: 'Asset', parent: fixedAssetsL2._id, isGroup: true });
    await Account.create({ name: 'Accumulated Amortization', code: '1410-001', level: 4, type: 'Asset', parent: fixedSubL3._id, isGroup: false });
    await Account.create({ name: 'Amortized Assets: Organization Costs', code: '1410-002', level: 4, type: 'Asset', parent: fixedSubL3._id, isGroup: false });
    await Account.create({ name: 'Fixed Assets: Accum Depreciation F & E', code: '1410-003', level: 4, type: 'Asset', parent: fixedSubL3._id, isGroup: false });
    await Account.create({ name: 'Fixed Assets: Fixtures & Equipment', code: '1410-004', level: 4, type: 'Asset', parent: fixedSubL3._id, isGroup: false });
    await Account.create({ name: 'Fixed Assets: Furniture and Equipment', code: '1410-005', level: 4, type: 'Asset', parent: fixedSubL3._id, isGroup: false });
    await Account.create({ name: 'Fixed Assets: Tenant Improvements', code: '1410-006', level: 4, type: 'Asset', parent: fixedSubL3._id, isGroup: false });
    await Account.create({ name: 'Security Deposits Asset', code: '1410-007', level: 4, type: 'Asset', parent: fixedSubL3._id, isGroup: false });

    const payablesL2 = await Account.create({ name: 'Accounts Payable', code: '2100', level: 2, type: 'Liability', parent: liabilityL1._id, isGroup: true });
    const payablesSubL3 = await Account.create({ name: 'Trade Payables', code: '2110', level: 3, type: 'Liability', parent: payablesL2._id, isGroup: true });
    await Account.create({ name: 'Accounts Payable', code: '2110-001', level: 4, type: 'Liability', parent: payablesSubL3._id, isGroup: false });

    const creditCardsL2 = await Account.create({ name: 'Credit Cards', code: '2200', level: 2, type: 'Liability', parent: liabilityL1._id, isGroup: true });
    const cardsSubL3 = await Account.create({ name: 'Card Ledgers', code: '2210', level: 3, type: 'Liability', parent: creditCardsL2._id, isGroup: true });
    await Account.create({ name: 'Bank of America Credit Card', code: '2210-001', level: 4, type: 'Liability', parent: cardsSubL3._id, isGroup: false });
    await Account.create({ name: 'Chase Mastercard', code: '2210-002', level: 4, type: 'Liability', parent: cardsSubL3._id, isGroup: false });
    await Account.create({ name: 'Visa Card', code: '2210-003', level: 4, type: 'Liability', parent: cardsSubL3._id, isGroup: false });

    const shortLiabilitiesL2 = await Account.create({ name: 'Current & Payroll Liabilities', code: '2300', level: 2, type: 'Liability', parent: liabilityL1._id, isGroup: true });
    const payrollSubL3 = await Account.create({ name: 'Loans, Payroll & Tax Payables', code: '2310', level: 3, type: 'Liability', parent: shortLiabilitiesL2._id, isGroup: true });
    await Account.create({ name: 'Loans Payable', code: '2310-001', level: 4, type: 'Liability', parent: payrollSubL3._id, isGroup: false });
    await Account.create({ name: 'Salaries & Wages Payable', code: '2310-002', level: 4, type: 'Liability', parent: payrollSubL3._id, isGroup: false });
    await Account.create({ name: 'Payroll Liabilities: Fed Unemployment Payable', code: '2310-003', level: 4, type: 'Liability', parent: payrollSubL3._id, isGroup: false });
    await Account.create({ name: 'Payroll Liabilities: Fed Withholding Payable', code: '2310-004', level: 4, type: 'Liability', parent: payrollSubL3._id, isGroup: false });
    await Account.create({ name: 'Payroll Liabilities: Medicare Payable', code: '2310-005', level: 4, type: 'Liability', parent: payrollSubL3._id, isGroup: false });
    await Account.create({ name: 'Payroll Liabilities: Social Security Payable', code: '2310-006', level: 4, type: 'Liability', parent: payrollSubL3._id, isGroup: false });
    await Account.create({ name: 'Sales Tax Payable', code: '2310-007', level: 4, type: 'Liability', parent: payrollSubL3._id, isGroup: false });

    const longLiabilitiesL2 = await Account.create({ name: 'Long-Term Liabilities', code: '2400', level: 2, type: 'Liability', parent: liabilityL1._id, isGroup: true });
    const longSubL3 = await Account.create({ name: 'Other Long-Term Obligations', code: '2410', level: 3, type: 'Liability', parent: longLiabilitiesL2._id, isGroup: true });
    await Account.create({ name: 'Other Long Term Liabilities', code: '2410-001', level: 4, type: 'Liability', parent: longSubL3._id, isGroup: false });

    const equitySubL2 = await Account.create({ name: 'Capital & Reserves', code: '3100', level: 2, type: 'Equity', parent: equityL1._id, isGroup: true });
    const equityLedgersL3 = await Account.create({ name: 'Owner Equity Ledgers', code: '3110', level: 3, type: 'Equity', parent: equitySubL2._id, isGroup: true });
    await Account.create({ name: 'Opening Balance Equity', code: '3110-001', level: 4, type: 'Equity', parent: equityLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Capital Account - Partner Contributions', code: '3110-002', level: 4, type: 'Equity', parent: equityLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Capital Account - Draws', code: '3110-003', level: 4, type: 'Equity', parent: equityLedgersL3._id, isGroup: false });
    const retainedEarnings = await Account.create({ name: 'Retained Earnings', code: '3110-004', level: 4, type: 'Equity', parent: equityLedgersL3._id, isGroup: false });

    const operatingRevenueL2 = await Account.create({ name: 'Sales Revenue', code: '4100', level: 2, type: 'Revenue', parent: revenueL1._id, isGroup: true });
    const revLedgersL3 = await Account.create({ name: 'Operating Revenue Ledgers', code: '4110', level: 3, type: 'Revenue', parent: operatingRevenueL2._id, isGroup: true });
    await Account.create({ name: 'Bank Account Interest Income', code: '4110-001', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Clones Income', code: '4110-002', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Concentrate Sales', code: '4110-003', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Delivery Fees', code: '4110-004', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Edibles Sales', code: '4110-005', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Medicine Sales', code: '4110-006', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    const mainRevenue = await Account.create({ name: 'Merchandise Sales', code: '4110-007', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Merchandise Sales Discounts', code: '4110-008', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Service Sales', code: '4110-009', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Other Income', code: '4110-010', level: 4, type: 'Revenue', parent: revLedgersL3._id, isGroup: false });

    const cogsL2 = await Account.create({ name: 'Cost of Goods Sold', code: '5100', level: 2, type: 'Expense', parent: expenseL1._id, isGroup: true });
    const cogsLedgersL3 = await Account.create({ name: 'Direct Costs Ledgers', code: '5110', level: 3, type: 'Expense', parent: cogsL2._id, isGroup: true });
    await Account.create({ name: 'All Growing Costs: Utilities', code: '5110-001', level: 4, type: 'Expense', parent: cogsLedgersL3._id, isGroup: false });
    await Account.create({ name: 'All Growing Costs: Salaries & Wages', code: '5110-002', level: 4, type: 'Expense', parent: cogsLedgersL3._id, isGroup: false });
    await Account.create({ name: 'All Growing Costs: Nutrients & Supplies', code: '5110-003', level: 4, type: 'Expense', parent: cogsLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Medicine: Adjustments to Inventory', code: '5110-004', level: 4, type: 'Expense', parent: cogsLedgersL3._id, isGroup: false });
    const mainCogs = await Account.create({ name: 'Medicine Purchases', code: '5110-005', level: 4, type: 'Expense', parent: cogsLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Medicine: Packaging Materials', code: '5110-006', level: 4, type: 'Expense', parent: cogsLedgersL3._id, isGroup: false });

    const operatingExpL2 = await Account.create({ name: 'Operating Expenses', code: '5200', level: 2, type: 'Expense', parent: expenseL1._id, isGroup: true });
    const opexLedgersL3 = await Account.create({ name: 'Operating Expense Ledgers', code: '5210', level: 3, type: 'Expense', parent: operatingExpL2._id, isGroup: true });
    await Account.create({ name: 'Advertising & Promotion', code: '5210-001', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Amortization Expense', code: '5210-002', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Bank Service Charges', code: '5210-003', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Communications Expense', code: '5210-004', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Office Supplies', code: '5210-005', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Rent & Lease Expense', code: '5210-006', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Professional Fees: Accounting & Legal', code: '5210-007', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Utilities', code: '5210-008', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });
    await Account.create({ name: 'Ask My Accountant (Other Expense)', code: '5210-009', level: 4, type: 'Expense', parent: opexLedgersL3._id, isGroup: false });

    res.status(201).json({
      success: true,
      message: '4-Level Chart of Accounts successfully seeded!',
      copyToYourEnv: {
        ACCOUNT_CASH_ID: mainCashL4._id,
        ACCOUNT_CHECKING_ID: checkingL4._id,
        ACCOUNT_RECEIVABLE_CODE: '1210-001',
        ACCOUNT_EMPLOYEE_ADVANCE_CODE: '1210-002',
        ACCOUNT_INVENTORY_CODE: '1310-001',
        ACCOUNT_PAYABLE_CODE: '2110-001',
        ACCOUNT_REVENUE_ID: mainRevenue._id,
        ACCOUNT_COGS_ID: mainCogs._id,
        ACCOUNT_EQUITY_RETAINED_ID: retainedEarnings._id
      }
    });
  } catch (err) {
    console.error('Seed COA Error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getParentGroups = async (req, res) => {
  try {
    const filterLevel = req.query.level ? parseInt(req.query.level, 10) : 3;

    const groups = await Account.find({ level: filterLevel, isGroup: true })
      .select('name code type level')
      .sort({ code: 1 });

    res.status(200).json({ success: true, data: groups });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const deleteAccount = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid account ID format' });
    }

    const accountToDelete = await Account.findById(id);
    if (!accountToDelete) {
      return res.status(404).json({ success: false, message: 'Account not found' });
    }

    const protectedCodes = [
      '1110-001',
      '1110-002',
      '1210-001',
      '1210-002',
      '1310-001',
      '2110-001',
      '4110-007',
      '4110-008',
      '5110-005'
    ];

    if (protectedCodes.includes(accountToDelete.code)) {
      return res.status(403).json({
        success: false,
        message: `Access Denied! Account '${accountToDelete.name}' (${accountToDelete.code}) is a core system-protected account and cannot be deleted.`
      });
    }

    const hasChildren = await Account.findOne({ parent: id });
    if (hasChildren) {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete a Group Account that contains sub-accounts. Delete the sub-accounts first!'
      });
    }

    const [hasTransactions, hasJournalEntries, hasVouchers] = await Promise.all([
      Transaction.exists({ accountId: id }),
      JournalEntry.exists({ 'lines.accountId': id }),
      Voucher.exists({ 'items.account': id })
    ]);

    if (hasTransactions || hasJournalEntries || hasVouchers) {
      return res.status(400).json({
        success: false,
        message: 'This account cannot be deleted because it has active transaction, journal, or voucher records linked to it!'
      });
    }

    const deletedAccount = await Account.findByIdAndDelete(id);
    if (!deletedAccount) {
      return res.status(404).json({ success: false, message: 'Account not found' });
    }

    res.status(200).json({ success: true, message: 'Account deleted successfully!' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getPostingAccounts = async (req, res) => {
  try {
    const postingAccounts = await Account.find({ level: 4, isGroup: false })
      .select('name code type level')
      .sort({ code: 1 });

    res.status(200).json({ success: true, data: postingAccounts });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};