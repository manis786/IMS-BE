import mongoose from 'mongoose';
import Account from '../models/accounts.model.js';
import JournalEntry from '../models/journal.model.js';
import Transaction from '../models/transactions.model.js';
import BankReconciliation from '../models/bankReconciliation.model.js';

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
  const objId = new mongoose.Types.ObjectId(accountId);

  const journals = await JournalEntry.find({ 'lines.accountId': objId })
    .sort({ date: -1, createdAt: -1 })
    .lean();

  const items = [];
  let bookBalance = 0;

  for (const je of journals) {
    for (const line of je.lines || []) {
      if (String(line.accountId) !== String(accountId)) continue;
      const debit = Number(line.debit || 0);
      const credit = Number(line.credit || 0);
      const net = debit - credit;
      bookBalance += net;

      items.push({
        itemKey: `je_${je._id}_${line._id}`,
        sourceType: 'JOURNAL',
        referenceId: String(je._id),
        referenceType: je.referenceType || 'MANUAL',
        date: je.date || je.createdAt,
        description: je.description || je.referenceType || 'Journal Entry',
        debit,
        credit,
        amount: net
      });
    }
  }

  // Include standalone bank transactions if no journal entry exists for that refId
  const journalRefSet = new Set(items.map((i) => String(i.referenceId)));
  const txns = await Transaction.find({
    $or: [{ accountId: objId }, { paymentBucket: 'BANK', accountId: null }]
  })
    .sort({ createdAt: -1 })
    .lean();

  for (const tx of txns) {
    if (tx.accountId && String(tx.accountId) !== String(accountId)) continue;
    if (tx.refId && journalRefSet.has(String(tx.refId))) continue;

    const amt = Number(tx.totalAmount || 0);
    const signedAmt = tx.direction === 'OUT' ? -Math.abs(amt) : Math.abs(amt);
    bookBalance += signedAmt;

    items.push({
      itemKey: `tx_${tx._id}`,
      sourceType: 'TRANSACTION',
      referenceId: tx.refId || String(tx._id),
      referenceType: tx.type || 'TRANSACTION',
      date: tx.createdAt,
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
    const bankAccounts = allAccounts.filter(isBankLikeAccount);
    const candidateAccounts = bankAccounts.length > 0 ? bankAccounts : allAccounts.filter((a) => a.type === 'Asset');

    const latestRecons = await BankReconciliation.find({
      accountId: { $in: candidateAccounts.map((a) => a._id) }
    })
      .sort({ statementDate: -1, createdAt: -1 })
      .lean();

    const latestByAccount = new Map();
    for (const rec of latestRecons) {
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
      const diff = Number((bankBalance - bookBalance).toFixed(2));
      const isReconciled = lastRec?.status === 'Reconciled' && Math.abs(diff) <= 0.01 && pendingCount === 0;

      summaryList.push({
        _id: acc._id,
        name: acc.name,
        code: acc.code,
        type: acc.type,
        bookBalance,
        bankBalance,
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
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getReconciliationWorkspace = async (req, res) => {
  try {
    const { accountId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(accountId)) {
      return res.status(400).json({ success: false, message: 'Invalid Account ID.' });
    }

    const account = await Account.findById(accountId).lean();
    if (!account) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    const { bookBalance, items } = await computeAccountLedgerItems(accountId);

    const history = await BankReconciliation.find({ accountId })
      .sort({ statementDate: -1, createdAt: -1 })
      .limit(10)
      .lean();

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
    const difference = Number((statementBalance - clearedBalance).toFixed(2));

    return res.status(200).json({
      success: true,
      data: {
        account,
        bookBalance,
        statementBalance,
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
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const saveReconciliation = async (req, res) => {
  try {
    const {
      accountId,
      statementDate,
      statementBalance,
      clearedItemKeys = [],
      status = 'Draft',
      notes = ''
    } = req.body;

    if (!mongoose.Types.ObjectId.isValid(accountId)) {
      return res.status(400).json({ success: false, message: 'Valid accountId is required.' });
    }

    const stmtBal = Number(statementBalance);
    if (Number.isNaN(stmtBal)) {
      return res.status(400).json({ success: false, message: 'Valid statementBalance is required.' });
    }

    const { bookBalance, items } = await computeAccountLedgerItems(accountId);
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
    const difference = Number((stmtBal - clearedBalance).toFixed(2));

    if (status === 'Reconciled' && Math.abs(difference) > 0.01) {
      return res.status(400).json({
        success: false,
        message: `Cannot mark as Reconciled while difference is ${difference}. Cleared balance must match Statement balance.`
      });
    }

    const record = await BankReconciliation.create({
      accountId,
      statementDate: statementDate ? new Date(statementDate) : new Date(),
      statementBalance: stmtBal,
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
    return res.status(500).json({ success: false, message: error.message });
  }
};