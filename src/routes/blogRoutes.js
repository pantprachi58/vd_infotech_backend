import express, { Router } from "express";
import { requireAccess } from "../middleware/auth.js";
import {
  createCategory,
  deleteCategory,
  getCategory,
  listCategories,
  listPostCategories,
  updateCategory,
} from "../controllers/categoryController.js";
import { createPost, deletePost, getPost, listPosts, updatePost } from "../controllers/postController.js";
import { getStats } from "../controllers/statsController.js";
import { MAX_UPLOAD_BYTES, deleteUpload, listUploads, uploadImage } from "../controllers/uploadController.js";

const router = Router();

const posts = requireAccess("posts");
const categories = requireAccess("categories");
const postImages = requireAccess("postImages");

router.get("/stats", requireAccess("dashboard"), getStats);
router.get("/uploads", postImages, listUploads);
router.post("/uploads", postImages, express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), uploadImage);
router.delete("/uploads/:file", requireAccess("media"), deleteUpload);

// Public site requests have no key. Keyed reads must belong to the right section.
const readCategories = requireAccess("categories", { publicRead: true });
const readPosts = requireAccess("posts", { publicRead: true });
router.get("/categories", readCategories, listCategories);
router.get("/categories/:slug", readCategories, getCategory);
router.get("/post-categories", posts, listPostCategories);
router.get("/posts", readPosts, listPosts);
router.get("/posts/:slug", readPosts, getPost);

router.post("/categories", categories, createCategory);
router.route("/categories/:slug").put(categories, updateCategory).patch(categories, updateCategory).delete(categories, deleteCategory);

router.post("/posts", posts, createPost);
router.route("/posts/:slug").put(posts, updatePost).patch(posts, updatePost).delete(posts, deletePost);

export default router;
