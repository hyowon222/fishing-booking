// routes/trips.ts — 내 출조 기록 (로그인한 계정의 것만 보고 고칠 수 있다)
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { sessionFromRequest } from "../lib/auth";
import { addTrip, deleteTrip, listTrips, refreshTrip, updateTrip, validateTrip } from "../lib/trips";

const router: IRouter = Router();

type Handler = (owner: string, req: Request, res: Response) => Promise<void>;
const mine = (handler: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await sessionFromRequest(req);
    if (!session) {
      res.status(401).json({ error: "로그인이 필요합니다" });
      return;
    }
    await handler(session.username, req, res);
  } catch (err) {
    next(err);
  }
};

const idOf = (req: Request): number | null => {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 && id < 2_147_483_647 ? id : null;
};
const notFound = (res: Response) => void res.status(404).json({ error: "그 기록을 찾지 못했어요" });

router.get(
  "/catch/trips",
  mine(async (owner, _req, res) => {
    res.json({ trips: await listTrips(owner) });
  }),
);

router.post(
  "/catch/trips",
  mine(async (owner, req, res) => {
    const v = validateTrip(req.body);
    if (!v.ok) {
      res.status(400).json({ error: v.error });
      return;
    }
    res.json({ trip: await addTrip(owner, v.value) });
  }),
);

router.patch(
  "/catch/trips/:id",
  mine(async (owner, req, res) => {
    const id = idOf(req);
    const v = validateTrip(req.body);
    if (!v.ok) {
      res.status(400).json({ error: v.error });
      return;
    }
    const trip = id === null ? null : await updateTrip(owner, id, v.value);
    if (!trip) return notFound(res);
    res.json({ trip });
  }),
);

router.post(
  "/catch/trips/:id/refresh",
  mine(async (owner, req, res) => {
    const id = idOf(req);
    const trip = id === null ? null : await refreshTrip(owner, id);
    if (!trip) return notFound(res);
    res.json({ trip });
  }),
);

router.delete(
  "/catch/trips/:id",
  mine(async (owner, req, res) => {
    const id = idOf(req);
    if (id === null || !(await deleteTrip(owner, id))) return notFound(res);
    res.json({ ok: true });
  }),
);

export default router;
