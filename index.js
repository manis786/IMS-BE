import express from "express";
import connectDB from "./config/connectDB.js";
import config from "./config/config.js";
import cors from "cors";
import productRoutes from "./routes/products.routes.js";
import categoryRoutes from "./routes/categories.routes.js";
import suppliersRoutes from "./routes/suppliers.routes.js";
import purchaseroutes from "./routes/purchases.routes.js";
import transactionsRoutes from "./routes/transactions.routes.js";
import customerRoutes from "./routes/customer.routes.js";
import salesRoutes from './routes/sales.routes.js';
import authroutes from "./routes/auth.routes.js";
import dashboardRoutes from "./routes/dashboard.routes.js";
import aiRoutes from "./routes/ai.routes.js";
import accountsRoutes from "./routes/accounts.routes.js";
import reportsRoutes from './routes/reports.routes.js';
import paymentRoutes from './routes/payments.routes.js';
import voucherRoutes from './routes/voucher.routes.js';
import expensesRoutes from './routes/expenses.routes.js';
import operationsReportsRoutes from './routes/operationsReports.routes.js';
import { securityHeaders } from './middleware/security.middleware.js';
import bankReconciliationRoutes from './routes/bankReconciliation.routes.js';
import employeeRoutes from './routes/employee.routes.js';

const app = express();

app.disable('x-powered-by');
app.use(securityHeaders);
app.use(cors());
app.use(express.json());

// Ensure MongoDB connection is established before handling any /api request (serverless-safe)
app.use('/api', async (req, res, next) => {
    try {
        await connectDB();
        return next();
    } catch (err) {
        console.error('Database connection failed:', err.message);
        return res.status(503).json({
            success: false,
            message: 'Database connection unavailable. Please try again shortly.'
        });
    }
});

// Routes
app.use('/api/products', productRoutes);
app.use('/api/bank-reconciliation', bankReconciliationRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/suppliers', suppliersRoutes);
app.use('/api/purchases', purchaseroutes);
app.use('/api/transactions', transactionsRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/sales', salesRoutes);
app.use('/api/auth', authroutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/finance/COA', accountsRoutes);
app.use('/api/finance/coa', accountsRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/vouchers', voucherRoutes);
app.use('/api/expenses', expensesRoutes);
app.use('/api/operations-reports', operationsReportsRoutes);

// Root route
app.get('/', (req, res) => {
    res.send('API is running successfully!');
});

// Global error handler (malformed JSON, unhandled route errors)
app.use((err, req, res, next) => {
    if (res.headersSent) {
        return next(err);
    }
    if (err?.type === 'entity.parse.failed') {
        return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
    }
    console.error('Unhandled Express error:', err);
    return res.status(err?.status || 500).json({
        success: false,
        message: err?.message || 'Internal server error'
    });
});

// Server listener: Only listen locally, Vercel handles serverless execution automatically
const PORT = config.PORT || 5000;

if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    app.listen(PORT, async () => {
        console.log(`Server Is UP and Running on PORT : ${PORT}`);
        try {
            await connectDB();
        } catch (err) {
            console.error('Startup Database connection failed:', err.message);
        }
    });
}

export default app;