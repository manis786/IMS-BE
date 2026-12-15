/**
 * Sets standard HTTP security headers without external dependencies.
 */
export const securityHeaders = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
};

/**
 * Lightweight fixed-window rate limiter middleware (per IP + route bucket).
 */
export const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 60,
  message = 'Too many requests, please try again later.'
} = {}) => {
  const hits = new Map();
  const MAX_TRACKED_KEYS = 5000;

  const middleware = (req, res, next) => {
    const now = Date.now();
    const forwarded = req.headers?.['x-forwarded-for'];
    const clientIp =
      (typeof forwarded === 'string' && forwarded.split(',')[0].trim()) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';

    if (hits.size > MAX_TRACKED_KEYS) {
      for (const [k, entry] of hits.entries()) {
        if (entry.resetAt <= now) hits.delete(k);
      }
      if (hits.size > MAX_TRACKED_KEYS) hits.clear();
    }

    let record = hits.get(clientIp);
    if (!record || record.resetAt <= now) {
      record = { count: 0, resetAt: now + windowMs };
      hits.set(clientIp, record);
    }

    record.count += 1;
    const remaining = Math.max(0, max - record.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(record.resetAt / 1000)));

    if (record.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        success: false,
        message
      });
    }

    return next();
  };

  middleware.clear = () => hits.clear();
  return middleware;
};
