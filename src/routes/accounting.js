import {ownerCenter} from '../controllers/ownerCenter.js'
import {financeGuard} from '../middleware/financePolicy.js'
import {dailyEntry} from '../controllers/dailyMoney.js';
import capitalRoutes from './capital.js';
import { tripFunds } from '../controllers/tripFunds.js';
import {dashboard,evidence} from '../controllers/books053.js';
import { Router } from 'express';
import { requireLogin } from '../middleware/auth.js';
import { days, reopen, updateDay, index, entries, transfer, details, change, history } from '../controllers/accountingController.js';

const router = Router();
router.use(requireLogin);
router.get('/owner',financeGuard.owner,ownerCenter);
router.use('/capital',capitalRoutes);
router.post('/daily', financeGuard.post, dailyEntry);
router.get(['/overview','/funds','/trips','/due','/profit'],financeGuard.view,dashboard);
router.get('/file/:id',financeGuard.view,evidence);
router.get('/trip-funds', financeGuard.view, tripFunds);
router.get('/', financeGuard.view, index);
router.post('/entries', financeGuard.post, entries);
router.post('/transfer', financeGuard.post, transfer);
const manage = financeGuard.manage;
router.get('/days', financeGuard.view, days);
router.post('/days/rates', manage, updateDay(false));
router.post('/days/close', financeGuard.owner, updateDay(true));
router.post('/days/reopen', financeGuard.owner, reopen);
router.get('/history', financeGuard.view, history);
router.get('/entries/:id', manage, details);
router.post('/entries/:id/edit', manage, change('EDIT'));
router.post('/entries/:id/cancel', manage, change('CANCEL'));
export default router;
