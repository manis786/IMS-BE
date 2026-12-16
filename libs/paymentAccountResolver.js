import Account from '../models/accounts.model.js';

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

const findLevel4Account = async (filter, session = null) => {
  const query = Account.findOne({
    $and: [filter, { level: 4, isGroup: false }]
  });
  if (session) query.session(session);
  return query.lean();
};

export const resolvePaymentAccount = async (
  paymentMethod,
  { session = null, explicitTarget = null } = {}
) => {
  const { normalized, bucket } = normalizeMethod(paymentMethod);
  const envMap = parseEnvMap();

  const candidates = [];

  const mappedTarget =
    explicitTarget ||
    envMap[paymentMethod] ||
    envMap[normalized] ||
    envMap[bucket];

  if (mappedTarget) {
    candidates.push(String(mappedTarget).trim());
  }

  if (paymentMethod) candidates.push(String(paymentMethod).trim());
  if (normalized && normalized !== paymentMethod) candidates.push(normalized);

  for (const target of candidates) {
    if (!target) continue;

    const exactMatched = await findLevel4Account(
      {
        $or: [
          { code: target },
          { name: { $regex: new RegExp(`^${escapeRegex(target)}$`, 'i') } }
        ]
      },
      session
    );

    if (exactMatched) {
      return {
        account: exactMatched,
        paymentMethod: normalized,
        bucket
      };
    }

    const partialMatched = await findLevel4Account(
      {
        name: { $regex: new RegExp(escapeRegex(target), 'i') }
      },
      session
    );

    if (partialMatched) {
      return {
        account: partialMatched,
        paymentMethod: normalized,
        bucket
      };
    }
  }

  let fallbackFilter = null;
  if (bucket === 'CASH') {
    fallbackFilter = {
      $or: [
        { name: { $regex: /cash in hand/i } },
        { name: { $regex: /\bcash\b/i }, type: 'Asset' }
      ]
    };
  } else if (bucket === 'BANK') {
    fallbackFilter = {
      name: { $regex: /bank|wallet|easypaisa|jazzcash|savings/i }
    };
  } else if (bucket === 'CARD') {
    fallbackFilter = {
      $or: [
        { name: { $regex: /card|pos/i } },
        { name: { $regex: /accounts receivable/i } }
      ]
    };
  } else if (bucket === 'CREDIT') {
    fallbackFilter = {
      name: { $regex: /accounts receivable/i }
    };
  }

  if (fallbackFilter) {
    const fbAccount = await findLevel4Account(fallbackFilter, session);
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

export const resolveAccountByRole = async (role, session = null) => {
  const roleFilters = {
    REVENUE: [
      { name: { $regex: /merchandise sales/i } },
      { type: 'Revenue' }
    ],
    COGS: [
      { name: { $regex: /cost of goods sold/i } },
      { type: 'Expense' }
    ],
    INVENTORY: [
      { name: { $regex: /inventory assets/i } },
      { name: { $regex: /inventory/i }, type: 'Asset' }
    ],
    TAX: [
      { name: { $regex: /sales tax payable/i } },
      { name: { $regex: /tax payable/i } }
    ],
    DELIVERY: [
      { name: { $regex: /delivery fees/i } },
      { name: { $regex: /delivery/i }, type: 'Revenue' }
    ],
    DISCOUNT: [
      { name: { $regex: /sales discounts/i } },
      { name: { $regex: /discount/i }, type: 'Revenue' }
    ],
    RECEIVABLE: [
      { name: { $regex: /accounts receivable/i } }
    ],
    PAYABLE: [
      { name: { $regex: /accounts payable/i } }
    ]
  };

  const filters = roleFilters[role] || [];
  for (const filter of filters) {
    const acc = await findLevel4Account(filter, session);
    if (acc) return acc;
  }
  return null;
};
