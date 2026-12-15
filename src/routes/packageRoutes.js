import { Router } from "express";
import { requireAccess } from "../middleware/auth.js";
import {
  createPackage, deletePackage, duplicatePackage, getCatalog, getPackage, getQuote, getSettings,
  listPackages, reorderPackages, updatePackage, updateSettings,
} from "../controllers/packageController.js";

const router = Router();
const read = requireAccess("packages.view", { publicRead: true });
const details = requireAccess("packages.details");
const create = requireAccess("packages.create");
const update = requireAccess(["packages.edit", "packages.details", "packages.status"]);

router.get("/catalog", read, getCatalog);
router.route("/settings")
  .get(requireAccess(["packages.view", "packages.create", "packages.details"], { publicRead: true }), getSettings)
  .put(details, updateSettings);
router.put("/reorder", details, reorderPackages);
router.route("/").get(read, listPackages).post(create, createPackage);
router.get("/:slug/quote", read, getQuote);
router.post("/:slug/duplicate", create, duplicatePackage);
router.route("/:slug").get(read, getPackage).put(update, updatePackage).patch(update, updatePackage)
  .delete(requireAccess("packages.delete"), deletePackage);

export default router;
