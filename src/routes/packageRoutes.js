import { Router } from "express";
import { requireAccess } from "../middleware/auth.js";
import {
  createPackage,
  deletePackage,
  duplicatePackage,
  getCatalog,
  getPackage,
  getQuote,
  getSettings,
  listPackages,
  reorderPackages,
  updatePackage,
  updateSettings,
} from "../controllers/packageController.js";

const router = Router();
const managePackages = requireAccess("packages");
const readPackages = requireAccess("packages", { publicRead: true });

// Fixed paths first, so they are never read as a :slug.
router.get("/catalog", readPackages, getCatalog);
router.route("/settings").get(readPackages, getSettings).put(managePackages, updateSettings);
router.put("/reorder", managePackages, reorderPackages);

router.route("/").get(readPackages, listPackages).post(managePackages, createPackage);
router.get("/:slug/quote", readPackages, getQuote);
router.post("/:slug/duplicate", managePackages, duplicatePackage);
router
  .route("/:slug")
  .get(readPackages, getPackage)
  .put(managePackages, updatePackage)
  .patch(managePackages, updatePackage)
  .delete(managePackages, deletePackage);

export default router;
