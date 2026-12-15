import Account from '../models/accounts.model.js';

/**
 * Optional ENV override example (JSON string in .env):
 * PAYMENT_METHOD_MAP='{"EasyPaisa":"EasyPaisa Account","JazzCash":"JazzCash Account","Card":"POS Card Receivable","Bank":"Bank Account"}'
 */
const parseEnvMap = () => {
  try {
    if (!process.env.PAYMENT_METHOD_MAP) return {};
    const parsed = JSON.parse(process.env.PAYMENT_METHOD_MAP);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const normalizeMethod = (method) => {
  const raw = String(method || 'Cash').trim();
  const lower = raw.toLowerCase();

  if (lower === 'cash') return { normalized: 'Cash', bucket: 'CASH' };
  if (lower === 'credit' || lower === 'udhaar') return { normalized: 'Credit', bucket: 'CREDIT' };
  if (lower === 'card' || lower.includes('card') || lower === 'pos') {
    return { normalized: raw || 'Card', bucket: 'CARD' };
  }
  if (
    lower === 'mobile' ||
    lower.includes('easypaisa') ||
    lower.includes('easy paisa') ||
    lower.includes('jazzcash') ||
    lower.includes('jazz cash') ||
    lower === 'bank' ||
    lower.includes('bank') ||
    lower.includes('wallet')
  ) {
    return { normalized: raw || 'Mobile', bucket: 'BANK' };
  }

  return { normalized: raw, bucket: 'CASH' };
};

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Resolves the COA Account document for a given paymentMethod without hardcoding account codes.
 * Priority:
 * 1. Explicit mapped account name / code / id (from caller override or PAYMENT_METHOD_MAP env)
 * 2. Exact / case-insensitive match by Account name or code in COA
 * 3. Smart fallback by payment bucket (Cash -> Cash in Hand, Bank/Mobile -> Bank/Savings, Card -> Card/Receivable, Credit -> Accounts Receivable)
 */
export const resolvePaymentAccount = async (
  paymentMethod,
  { session = null, explicitTarget = null } = {}
) => {
  const { normalized, bucket } = normalizeMethod(paymentMethod);
  const envMap = parseEnvMap();

  const candidates = [];

  // 1. Caller override or ENV mapping for exact method or normalized method
  const mappedTarget =
    explicitTarget ||
    envMap[paymentMethod] ||
    envMap[normalized] ||
    envMap[bucket];

  if (mappedTarget) {
    candidates.push(String(mappedTarget).trim());
  }

  // 2. Method name itself (e.g., "EasyPaisa", "JazzCash", "Card", "Bank", "Mobile", "Cash")
  if (paymentMethod) candidates.push(String(paymentMethod).trim());
  if (normalized && normalized !== paymentMethod) candidates.push(normalized);

  for (const target of candidates) {
    if (!target) continue;

    // Match by code or case-insensitive name (prefer non-group leaf accounts when possible)
    const query = Account.findOne({
      $or: [
        { code: target },
        { name: { $regex: new RegExp(`^${escapeRegex(target)}$`, 'i') } }
      ]
    }).sort({ isGroup: 1 });

    if (session) query.session(session);
    const matched = await query.lean();
    if (matched) {
      return {
        account: matched,
        paymentMethod: normalized,
        bucket
      };
    }

    // Partial match if exact name didn't match (e.g., "EasyPaisa" matches "EasyPaisa Wallet")
    const partialQuery = Account.findOne({
      name: { $regex: new RegExp(escapeRegex(target), 'i') },
      isGroup: false
    });
    if (session) partialQuery.session(session);
    const partialMatched = await partialQuery.lean();
    if (partialMatched) {
      return {
        account: partialMatched,
        paymentMethod: normalized,
        bucket
      };
    }
  }

  // 3. Bucket fallback in COA
  let fallbackFilter = null;
  if (bucket === 'CASH') {
    fallbackFilter = {
      $or: [
        { name: { $regex: /cash in hand/i } },
        { name: { $regex: /\bcash\b/i }, type: 'Asset', isGroup: false }
      ]
    };
  } else if (bucket === 'BANK') {
    fallbackFilter = {
      $or: [
        { name: { $regex: /bank|wallet|easypaisa|jazzcash|savings/i }, isGroup: false },
        { name: { $regex: /bank accounts/i } }
      ]
    };
  } else if (bucket === 'CARD') {
    fallbackFilter = {
      $or: [
        { name: { $regex: /card|pos/i }, isGroup: false },
        { name: { $regex: /accounts receivable/i } }
      ]
    };
  } else if (bucket === 'CREDIT') {
    fallbackFilter = {
      name: { $regex: /accounts receivable/i }
    };
  }

  if (fallbackFilter) {
    const fbQuery = Account.findOne(fallbackFilter).sort({ isGroup: 1 });
    if (session) fbQuery.session(session);
    const fbAccount = await fbQuery.lean();
    if (fbAccount) {
      return {
        account: fbAccount,
        paymentMethod: normalized,
        bucket
      };
    }
  }

  return {
    account: null,
    paymentMethod: normalized,
    bucket
  };
};

/**
 * Helper to find COA accounts by logical role (Revenue, COGS, Inventory, Tax, Delivery, Discount, Receivable, Payable)
 * using name/type first so it stays flexible with your COA.
 */
export const resolveAccountByRole = async (role, session = null) => {
  const roleFilters = {
    REVENUE: [
      { name: { $regex: /merchandise sales/i }, isGroup: false },
      { type: 'Revenue', isGroup: false }
    ],
    COGS: [
      { name: { $regex: /cost of goods sold/i }, isGroup: false },
      { type: 'Expense', isGroup: false }
    ],
    INVENTORY: [
      { name: { $regex: /inventory assets/i }, isGroup: false },
      { name: { $regex: /inventory/i }, type: 'Asset', isGroup: false }
    ],
    TAX: [
      { name: { $regex: /sales tax payable/i }, isGroup: false },
      { name: { $regex: /tax payable/i }, isGroup: false }
    ],
    DELIVERY: [
      { name: { $regex: /delivery fees/i }, isGroup: false },
      { name: { $regex: /delivery/i }, type: 'Revenue', isGroup: false }
    ],
    DISCOUNT: [
      { name: { $regex: /sales discounts/i }, isGroup: false },
      { name: { $regex: /discount/i }, type: 'Revenue', isGroup: false }
    ],
    RECEIVABLE: [
      { name: { $regex: /accounts receivable/i }, isGroup: false }
    ],
    PAYABLE: [
      { name: { $regex: /accounts payable/i }, isGroup: false }
    ]
  };

  const filters = roleFilters[role] || [];
  for (const filter of filters) {
    const q = Account.findOne(filter);
    if (session) q.session(session);
    const acc = await q.lean();
    if (acc) return acc;
  }
  return null;
};
