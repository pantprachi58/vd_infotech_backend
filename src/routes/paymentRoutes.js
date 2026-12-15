import { Router } from "express";
import { requireAccess } from "../middleware/auth.js";
import { getOrder, getSummary, listOrders, updateOrderNotes } from "../controllers/paymentController.js";

const router = Router();
const view = requireAccess("payments.view");
router.get("/summary", view, getSummary);
router.get("/orders", view, listOrders);
router.get("/orders/:number", view, getOrder);
router.patch("/orders/:number/notes", requireAccess("payments.manage"), updateOrderNotes);

export default router;
