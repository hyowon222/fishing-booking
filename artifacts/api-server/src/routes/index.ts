import { Router, type IRouter } from "express";
import healthRouter from "./health";
import fishingRouter from "./fishing";
import bookingRouter from "./booking";
import catchRouter from "./catch";
import tripsRouter from "./trips";

const router: IRouter = Router();

router.use(healthRouter);
router.use(fishingRouter);
router.use(bookingRouter);
router.use(catchRouter);
router.use(tripsRouter);

export default router;
