// routes/ai.routes.js
import express from 'express';
import { chatWithAI } from '../controllers/ai.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/security.middleware.js';

const router = express.Router();

const aiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: 'AI chat rate limit exceeded. Please wait a minute before trying again.'
});

router.post('/chat', authenticate, aiRateLimiter, chatWithAI);

export default router;
