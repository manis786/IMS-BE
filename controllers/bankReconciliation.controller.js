import mongoose from 'mongoose';
import Account from '../models/accounts.model.js';
import JournalEntry from '../models/journal.model.js';
import Transaction from '../models/transactions.model.js';
import * as BankReconModule from '../models/bankReconciliation.model.js';

const BankReconciliation =
  BankReconModule?.default ||
  BankReconModule?.BankReconciliation ||
  (mongoose.models && mongoose.models.BankReconciliation) ||
  null;

const toObjectId = (id) => {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  const str = String(id);
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
};

const isBankLikeAccount = (acc) => {
  if (!acc || acc.isGroup) return false;
  if (acc.type && acc.type !== 'Asset') return false;
  const text = `${acc.name || ''} ${acc.code || ''}`.toLowerCase();
  return (
    text.includes('bank') ||
    text.includes('hbl') ||
    text.includes('ubl') ||
    text.includes('mcb') ||
    text.includes('meezan') ||
    text.includes('alfalah') ||
    text.includes('wallet') ||
    text.includes('easypaisa') ||
    text.includes('jazzcash') ||
    text.includes('savings') ||
    text.includes('current')
  );
};

const computeAccountLedgerItems = async (accountId) => {
  const objId = toObjectId(accountId);
  if (!objId) {
    return { bookBalance: 0, items: [] };
  }
  const accountIdStr = String(objId);

  const journals = await JournalEntry.find({ 'lines.accountId': objId })
    .sort({ date: -1, _id: -1 })
    .lean();

  const items = [];
  const postedRefIds = new Set();
  const journalSignatures = new Set();
  let bookBalance = 0;

  for (const je of journals || []) {
    if (je._id) postedRefIds.add(String(je._id));
    if (je.referenceId) postedRefIds.add(String(je.referenceId));

    for (const line of je.lines || []) {
      if (String(line.accountId) !== accountIdStr) continue;
      const debit = Number(line.debit || 0);
      const credit = Number(line.credit || 0);
      const net = debit - credit;
      bookBalance += net;

      const dayKey = new Date(je.date || je.createdAt || Date.now())
        .toISOString()
        .slice(0, 10);
      journalSignatures.add(`${dayKey}_${Math.abs(net).toFixed(2)}_${net >= 0 ? 'DR' : 'CR'}`);

      items.push({
        itemKey: `je_${je._id}_${line._id || ''}`,
        sourceType: 'JOURNAL',
        referenceId: String(je.referenceId || je._id),
        referenceType: je.referenceType || 'MANUAL',
        date: je.date || je.createdAt || new Date(),
        description: je.description || je.referenceType || 'Journal Entry',
        debit,
        credit,
        amount: net
      });
    }
  }

  const txns = await Transaction.find({
    $or: [{ accountId: objId }, { paymentBucket: 'BANK', accountId: null }]
  })
    .sort({ _id: -1 })
    .lean();

  for (const tx of txns || []) {
    if (tx.accountId && String(tx.accountId) !== accountIdStr) continue;

    const txIdStr = String(tx._id);
    const txRefStr = tx.refId ? String(tx.refId) : '';
    const amt = Math.abs(Number(tx.totalAmount || 0));
    const isOutgoing =
      tx.direction === 'OUT' ||
      tx.type === 'PAY_SUPPLIER' ||
      tx.type === 'EXPENSE' ||
      tx.type === 'WITHDRAWAL';
    const signedAmt = isOutgoing ? -amt : amt;

    const dayKey = new Date(tx.date || tx.createdAt || Date.now())
      .toISOString()
      .slice(0, 10);
    const sig = `${dayKey}_${amt.toFixed(2)}_${signedAmt >= 0 ? 'DR' : 'CR'}`;

    if (
      postedRefIds.has(txIdStr) ||
      (txRefStr && postedRefIds.has(txRefStr)) ||
      journalSignatures.has(sig)
    ) {
      continue;
    }

    bookBalance += signedAmt;

    items.push({
      itemKey: `tx_${tx._id}`,
      sourceType: 'TRANSACTION',
      referenceId: tx.refId || String(tx._id),
      referenceType: tx.type || 'TRANSACTION',
      date: tx.date || tx.createdAt || new Date(),
      description: tx.notes || tx.type || 'Bank Transaction',
      debit: signedAmt > 0 ? signedAmt : 0,
      credit: signedAmt < 0 ? Math.abs(signedAmt) : 0,
      amount: signedAmt
    });
  }

  items.sort((a, b) => new Date(b.date) - new Date(a.date));

  return {
    bookBalance: Number(bookBalance.toFixed(2)),
    items
  };
};

export const getBankAccountsSummary = async (req, res) => {
  try {
    const allAccounts = await Account.find({ isGroup: false }).sort({ code: 1, name: 1 }).lean();
    const bankAccounts = (allAccounts || []).filter(isBankLikeAccount);
    const candidateAccounts =
      bankAccounts.length > 0 ? bankAccounts : (allAccounts || []).filter((a) => a.type === 'Asset');

    const latestRecons =
      candidateAccounts.length && typeof BankReconciliation?.find === 'function'
        ? await BankReconciliation.find({
            accountId: { $in: candidateAccounts.map((a) => a._id) }
          })
            .sort({ statementDate: -1, _id: -1 })
            .lean()
        : [];

    const latestByAccount = new Map();
    for (const rec of latestRecons || []) {
      const key = String(rec.accountId);
      if (!latestByAccount.has(key)) {
        latestByAccount.set(key, rec);
      }
    }

    const summaryList = [];
    for (const acc of candidateAccounts) {
      const { bookBalance, items } = await computeAccountLedgerItems(acc._id);
      const lastRec = latestByAccount.get(String(acc._id)) || null;
      const clearedSet = new Set((lastRec?.clearedItems || []).map((c) => c.itemKey));
      const pendingCount = items.filter((it) => !clearedSet.has(it.itemKey)).length;

      const bankBalance = lastRec ? Number(lastRec.statementBalance) : bookBalance;
      const unclearedChecks = Number(lastRec?.unclearedChecks || 0);
      const unpaidChecks = Number(lastRec?.unpaidChecks || 0);
      const adjustedBankBalance = Number(
        (bankBalance + unclearedChecks - unpaidChecks).toFixed(2)
      );

      const diff = lastRec
        ? Number((bookBalance - adjustedBankBalance).toFixed(2))
        : Number((bankBalance - bookBalance).toFixed(2));

      const isReconciled =
        lastRec?.status === 'Reconciled' && Math.abs(diff) <= 0.01 && pendingCount === 0;

      summaryList.push({
        _id: acc._id,
        name: acc.name,
        code: acc.code,
        type: acc.type,
        bookBalance,
        bankBalance,
        unclearedChecks,
        unpaidChecks,
        adjustedBankBalance,
        difference: diff,
        pendingCount,
        status: isReconciled ? 'Reconciled' : 'Not Reconciled',
        lastReconciledAt: lastRec?.status === 'Reconciled' ? lastRec.statementDate : null,
        latestReconciliationId: lastRec?._id || null
      });
    }

    return res.status(200).json({
      success: true,
      data: summaryList
    });
  } catch (error) {
    console.error('[getBankAccountsSummary] 500 Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getReconciliationWorkspace = async (req, res) => {
  try {
    const { accountId } = req.params;
    const objId = toObjectId(accountId);
    if (!objId) {
      return res.status(400).json({ success: false, message: 'Invalid Account ID.' });
    }

    const account = await Account.findById(objId).lean();
    if (!account) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    const { bookBalance, items } = await computeAccountLedgerItems(objId);

    const history =
      typeof BankReconciliation?.find === 'function'
        ? await BankReconciliation.find({ accountId: objId })
            .sort({ statementDate: -1, _id: -1 })
            .limit(10)
            .lean()
        : [];

    const activeRecord = history[0] || null;
    const clearedMap = new Map((activeRecord?.clearedItems || []).map((c) => [c.itemKey, c]));

    const enrichedItems = items.map((item) => ({
      ...item,
      cleared: clearedMap.has(item.itemKey)
    }));

    const clearedBalance = Number(
      enrichedItems
        .filter((i) => i.cleared)
        .reduce((sum, i) => sum + Number(i.amount || 0), 0)
        .toFixed(2)
    );

    const statementBalance = activeRecord ? Number(activeRecord.statementBalance) : bookBalance;
    const unclearedChecks = Number(activeRecord?.unclearedChecks || 0);
    const unpaidChecks = Number(activeRecord?.unpaidChecks || 0);
    const adjustedBankBalance = Number(
      (statementBalance + unclearedChecks - unpaidChecks).toFixed(2)
    );
    const difference = Number((bookBalance - adjustedBankBalance).toFixed(2));

    return res.status(200).json({
      success: true,
      data: {
        account,
        bookBalance,
        statementBalance,
        unclearedChecks,
        unpaidChecks,
        adjustedBankBalance,
        statementDate: activeRecord?.statementDate || new Date().toISOString().split('T')[0],
        clearedBalance,
        difference,
        status: activeRecord?.status || 'Draft',
        notes: activeRecord?.notes || '',
        items: enrichedItems,
        history
      }
    });
  } catch (error) {
    console.error('[getReconciliationWorkspace] 500 Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const saveReconciliation = async (req, res) => {
  try {
    if (typeof BankReconciliation?.create !== 'function') {
      return res.status(500).json({
        success: false,
        message: 'BankReconciliation model is not properly exported.'
      });
    }

    const {
      accountId,
      statementDate,
      statementBalance,
      unclearedChecks = 0,
      unpaidChecks = 0,
      clearedItemKeys = [],
      status = 'Draft',
      notes = ''
    } = req.body;

    const objId = toObjectId(accountId);
    if (!objId) {
      return res.status(400).json({ success: false, message: 'Valid accountId is required.' });
    }

    const stmtBal = Number(statementBalance);
    const unclearedAmt = Number(unclearedChecks || 0);
    const unpaidAmt = Number(unpaidChecks || 0);

    if (Number.isNaN(stmtBal) || Number.isNaN(unclearedAmt) || Number.isNaN(unpaidAmt)) {
      return res.status(400).json({
        success: false,
        message: 'Valid statementBalance, unclearedChecks, and unpaidChecks are required.'
      });
    }

    const { bookBalance, items } = await computeAccountLedgerItems(objId);
    const selectedSet = new Set(Array.isArray(clearedItemKeys) ? clearedItemKeys : []);

    const clearedItems = items
      .filter((it) => selectedSet.has(it.itemKey))
      .map((it) => ({
        itemKey: it.itemKey,
        sourceType: it.sourceType,
        referenceId: it.referenceId,
        date: it.date,
        description: it.description,
        amount: it.amount,
        clearedAt: new Date()
      }));

    const clearedBalance = Number(
      clearedItems.reduce((sum, it) => sum + Number(it.amount || 0), 0).toFixed(2)
    );
    const adjustedBankBalance = Number((stmtBal + unclearedAmt - unpaidAmt).toFixed(2));
    const difference = Number((bookBalance - adjustedBankBalance).toFixed(2));

    if (status === 'Reconciled' && Math.abs(difference) > 0.01) {
      return res.status(400).json({
        success: false,
        message: `Cannot mark as Reconciled while difference is ${difference}. Book balance must match Adjusted Bank balance.`
      });
    }

    const record = await BankReconciliation.create({
      accountId: objId,
      statementDate: statementDate ? new Date(statementDate) : new Date(),
      statementBalance: stmtBal,
      unclearedChecks: unclearedAmt,
      unpaidChecks: unpaidAmt,
      adjustedBankBalance,
      bookBalance,
      clearedBalance,
      difference,
      status: status === 'Reconciled' ? 'Reconciled' : 'Draft',
      notes,
      clearedItems
    });

    return res.status(201).json({
      success: true,
      message: status === 'Reconciled' ? 'Bank account reconciled successfully.' : 'Reconciliation draft saved.',
      data: record
    });
  } catch (error) {
    console.error('[saveReconciliation] 500 Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export default {
  getBankAccountsSummary,
  getReconciliationWorkspace,
  saveReconciliation
};